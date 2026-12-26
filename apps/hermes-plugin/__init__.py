from __future__ import annotations

import hashlib
import json
import logging
import os
import sys
import threading
import time
import types
from pathlib import Path

from . import hermes
from .link import Link, plannotator_command

logger = logging.getLogger(__name__)

NO_WAKE = f"Replies will not come back into this session by themselves: Hermes has not allowed the Plannotator plugin to start turns. Read them later with read_thread, or tell the person to run: {hermes.GRANT_COMMAND}"
START_TIMEOUT_S = 5.0
REFRESH_S = 5.0
RETRY_S = 30.0
KEEP_S = 30.0
DOUBT_S = 120.0
MANIFEST = Path(__file__).parent / "plugin.yaml"


def plugin_version() -> str:
    try:
        for line in MANIFEST.read_text(encoding="utf-8").splitlines():
            if line.startswith("version:"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return ""


def fingerprint() -> str:
    seen = hashlib.sha256()
    for source in sorted(MANIFEST.parent.glob("*.py")):
        seen.update(source.read_bytes())
    for part in plannotator_command():
        try:
            stat = os.stat(part)
            seen.update(f"{part} {stat.st_ino} {stat.st_size} {stat.st_mtime_ns}".encode())
        except OSError:
            seen.update(part.encode())
    return seen.hexdigest()


def kept() -> tuple:
    # Hermes drops every module of a plugin it reloads; this one is not the plugin's, so it stays.
    module = sys.modules.setdefault("_plannotator_hermes_kept", types.ModuleType("_plannotator_hermes_kept"))
    return module.__dict__.setdefault("lock", threading.Lock()), module.__dict__.setdefault("plugins", {})


class InboxPlugin:
    def __init__(self, ctx):
        self.ctx = ctx
        self.link = None
        self.stale = False
        self.mark = fingerprint()
        self.recall({})
        self.lock = threading.Lock()
        self.hooked = False
        self.failed = None
        self.said = None
        self.stopped = threading.Event()

    def recall(self, known: dict) -> None:
        """What the plugin knows of its sessions. A reload hands these same objects on, so a call still in the old code writes here too."""
        self.known = known
        self.opened: dict = known.setdefault("opened", {})
        self.keys: dict = known.setdefault("keys", {})
        self.turns: dict = known.setdefault("turns", {})
        self.routes: dict = known.setdefault("routes", {})
        self.words: dict = known.setdefault("words", {})
        self.facts: dict = known.setdefault("facts", {})
        self.busy: dict = known.setdefault("busy", {})
        self.window: dict = known.setdefault("window", {})
        self.told: set = known.setdefault("told", set())

    def start(self) -> None:
        try:
            self.adopt()
            self.refresh()
            on_unload = getattr(self.ctx, "on_unload", None)
            if callable(on_unload):
                on_unload(self.unload)
        except BaseException:
            self.stop()
            raise
        threading.Thread(target=self.follow, name="plannotator-follow", daemon=True).start()

    def stop(self) -> None:
        self.stopped.set()
        link, self.link = self.link, None
        if link is not None:
            link.stop()

    def unload(self) -> None:
        """Hermes unloads a plugin to reload it and to turn it off, and does not say which: the connection waits for the next register."""
        with self.lock:
            link = self.link
            keep = link is not None and not self.stopped.is_set() and MANIFEST.exists()
            self.stopped.set()
        if not keep:
            self.stop()
            return
        home = str(MANIFEST.parent)
        entry = {"link": link, "known": self.known, "mark": self.mark}
        lock, plugins = kept()

        def give_up():
            with lock:
                if plugins.get(home) is not entry:
                    return
                del plugins[home]
            link.stop()

        entry["timer"] = threading.Timer(KEEP_S, give_up)
        entry["timer"].daemon = True
        with lock:
            plugins[home] = entry
        entry["timer"].start()

    def adopt(self) -> None:
        lock, plugins = kept()
        with lock:
            entry = plugins.pop(str(MANIFEST.parent), None)
        if entry is None:
            return
        entry["timer"].cancel()
        self.recall(entry["known"])
        # A turn may have ended while no plugin was loaded.
        doubt = time.monotonic() + DOUBT_S
        for key in list(self.busy):
            self.busy[key] = doubt
        link = entry["link"]
        if link.alive() and link.tool is not None:
            link.on_event = self.on_event
            self.link = link
            self.stale = entry["mark"] != self.mark
            self.offer(link.tool)

    def follow(self) -> None:
        while not self.stopped.wait(REFRESH_S):
            try:
                self.refresh()
            except Exception as error:
                logger.warning("plannotator: %s", error)

    def refresh(self) -> None:
        if not MANIFEST.exists():
            self.stop()
            return
        self.settle_doubts()
        wakes = hermes.injection_granted(self.ctx)
        link = self.link
        healthy = link is not None and link.tool is not None and link.alive() and not self.stale
        if healthy and link.wakes == wakes:
            return
        if self.failed is not None and time.monotonic() - self.failed < RETRY_S:
            return
        argv = plannotator_command()
        if argv:
            version = plugin_version()
            argv = [*argv, "inbox", "connection", "--host", hermes.HOST, *(["--plugin-version", version] if version else [])]
            if not wakes:
                argv.append("--no-wake")
        fresh = Link(argv, self.on_event, wakes)
        if not fresh.start(START_TIMEOUT_S):
            self.failed = time.monotonic()
            fresh.stop()
            if fresh.why != self.said:
                self.said = fresh.why
                logger.info("plannotator: no Inbox tool: %s", fresh.why)
            return
        with self.lock:
            late = self.stopped.is_set()
            if not late:
                self.link = fresh
        if late:
            fresh.stop()
            return
        self.said = None
        self.failed = None
        self.stale = False
        self.offer(fresh.tool)
        if wakes:
            with self.lock:
                opened = list(self.opened.items())
            for key, cwd in opened:
                fresh.send({"type": "open", "session": self.inbox_session(key), "cwd": cwd})
                facts = self.facts.get(key)
                if facts:
                    fresh.send({"type": "facts", "session": self.inbox_session(key), **facts})
                if key in self.busy:
                    fresh.send({"type": "state", "session": self.inbox_session(key), "busy": True})
        if link is not None:
            for key in list(self.opened):
                link.send({"type": "close", "session": self.inbox_session(key)})
            threading.Thread(target=link.retire, name="plannotator-retire", daemon=True).start()

    def settle_doubts(self) -> None:
        cli = hermes.window(self.ctx) if self.window else None
        if cli is not None:
            self.window_key(cli)
        now = time.monotonic()
        for key, doubt in list(self.busy.items()):
            if doubt is None:
                continue
            idle = not getattr(cli, "_agent_running", False) if cli is not None and key == self.window.get("key") else now > doubt
            if idle:
                self.set_busy(key, False)

    def set_busy(self, key: str, busy: bool) -> None:
        if busy:
            self.busy[key] = None
        else:
            self.busy.pop(key, None)
        link = self.link
        if link is not None:
            link.send({"type": "state", "session": self.inbox_session(key), "busy": busy})

    def seen_working(self, key: str) -> None:
        if self.busy.get(key) is not None:
            self.busy[key] = time.monotonic() + DOUBT_S

    def session_key(self) -> str:
        key = hermes.session_key()
        if key:
            return key
        cli = hermes.window(self.ctx)
        return self.window_key(cli) if cli is not None else ""

    def window_key(self, cli) -> str:
        """The classic window's session. Compression gives the same conversation a new id; /resume and /branch move the window to another."""
        now = hermes.window_session(cli)
        if now and self.window.get("id") != now:
            key = self.window.get("key")
            if key and hermes.compressed_from(cli._session_db, now, self.window["id"]):
                self.window["id"] = now
            else:
                self.window.update(id=now, key=now)
                if key:
                    self.close(key)
        return self.window.get("key", "")

    def offer(self, tool: dict) -> None:
        self.ctx.register_tool(
            name=tool["name"],
            toolset="plannotator",
            schema={"name": tool["name"], "description": tool["description"], "parameters": tool["parameters"]},
            handler=self.handle,
            check_fn=self.switched_on,
            description=tool["description"],
        )
        if not self.hooked:
            self.hooked = True
            self.ctx.register_hook("pre_llm_call", self.turn_started)
            self.ctx.register_hook("post_api_request", self.model_answered)
            self.ctx.register_hook("post_llm_call", self.turn_answered)
            self.ctx.register_hook("on_session_end", self.turn_ended)
            self.ctx.register_hook("on_session_finalize", self.session_closed)

    def switched_on(self) -> bool:
        link = self.link
        return link is not None and link.on

    def inbox_session(self, key: str) -> str:
        session = hermes.inbox_session(key)
        self.routes[session] = key
        return session

    def watch(self, link, key: str) -> None:
        cwd = hermes.session_cwd(self.ctx)
        with self.lock:
            self.opened[key] = cwd
        link.send({"type": "open", "session": self.inbox_session(key), "cwd": cwd})

    def handle(self, args, session_id=None, **kwargs):
        if not hermes.owner_session(self.ctx, session_id):
            return json.dumps({"error": hermes.refusal(self.ctx)})
        link = self.link
        if link is None:
            return json.dumps({"error": "The Plannotator Inbox connection is not running."})
        key = self.session_key()
        self.seen_working(key)
        wakes = hermes.injection_granted(self.ctx)
        if wakes:
            self.watch(link, key)
            if key not in self.busy:
                # The turn started while no plugin was loaded.
                self.set_busy(key, True)
                self.busy[key] = time.monotonic() + DOUBT_S
        text, is_error = link.call(self.inbox_session(key), hermes.session_cwd(self.ctx), args if isinstance(args, dict) else {}, wakes)
        if is_error:
            return json.dumps({"error": text})
        if not wakes and key not in self.told and (args or {}).get("action") == "send_message":
            self.told.add(key)
            text = f"{text}\n\n{NO_WAKE}"
        return text

    def turn_started(self, session_id=None, turn_id=None, platform=None, **kwargs):
        link = self.link
        if platform == "subagent" or link is None or not link.on or not hermes.owner_session(self.ctx, session_id) or not hermes.injection_granted(self.ctx):
            return None
        key = self.session_key()
        if session_id:
            self.keys[session_id] = key
            self.turns[session_id] = turn_id
        self.watch(link, key)
        self.set_busy(key, True)
        return None

    def model_answered(self, session_id=None, model=None, usage=None, context_length=None, platform=None, turn_id=None, **kwargs):
        key = self.keys.get(session_id)
        link = self.link
        if link is None or key not in self.opened or platform == "subagent":
            return
        # Hermes's background review shares the session's id and platform, but its turn never started here.
        started = self.turns.get(session_id)
        if turn_id and started and turn_id != started:
            return
        self.seen_working(key)
        facts = {"model": model} if isinstance(model, str) and model else {}
        used = (usage or {}).get("total_tokens")
        if isinstance(used, int) and used > 0 and isinstance(context_length, int) and context_length > 0:
            facts["context"] = min(100, round(used * 100 / context_length))
        if facts != self.facts.get(key):
            self.facts[key] = facts
            link.send({"type": "facts", "session": self.inbox_session(key), **facts})

    def turn_answered(self, session_id=None, assistant_response=None, **kwargs):
        if session_id and isinstance(assistant_response, str) and assistant_response.strip():
            self.words[session_id] = assistant_response

    def turn_ended(self, session_id=None, completed=False, platform=None, **kwargs):
        if platform == "subagent":
            return
        key = self.keys.get(session_id) or (self.session_key() if hermes.owner_session(self.ctx, session_id) else "")
        words = self.words.pop(session_id, None)
        link = self.link
        if link is not None and key in self.opened:
            if completed is True and words:
                link.send({"type": "words", "session": self.inbox_session(key), "text": words})
            self.set_busy(key, False)

    def session_closed(self, session_id=None, **kwargs):
        key = self.keys.pop(session_id, None)
        self.turns.pop(session_id, None)
        if key:
            self.close(key)

    def close(self, key: str) -> None:
        link = self.link
        with self.lock:
            if self.opened.pop(key, None) is None:
                return
        self.facts.pop(key, None)
        self.busy.pop(key, None)
        if link is not None:
            link.send({"type": "close", "session": self.inbox_session(key)})

    def put_in(self, session: str, text: str) -> bool:
        key = self.routes.get(session)
        if key is None:
            return False
        if not self.window:
            return hermes.wake(self.ctx, key, text)
        cli = hermes.window(self.ctx)
        if cli is None:
            return False
        hermes.let_window_rest(cli)
        # It goes into whatever conversation the window shows when it is read. An app before `later` would never hand it out again.
        if self.link is not None and self.link.later and hermes.command_ahead(cli):
            raise hermes.NotNow("a command waits in the window")
        if self.window_key(cli) != key or key not in self.opened:
            raise hermes.NotNow("the window shows another conversation")
        return hermes.wake_window(cli, text)

    def on_event(self, link, event: dict) -> None:
        session = event.get("session") or ""
        if event.get("type") == "deliver":
            try:
                ok = self.put_in(session, str(event.get("text") or ""))
            except hermes.NotNow as why:
                link.send({"type": "failed", "later": True, "session": session, "id": event.get("id"), "why": str(why)})
                return
            except Exception as error:
                ok = False
                logger.warning("plannotator: a reply could not go into %s (%s)", session, error)
            link.send({"type": "delivered" if ok else "failed", "session": session, "id": event.get("id"), "why": None if ok else "Hermes did not take it"})
        elif event.get("type") == "notify":
            logger.info("plannotator: %s", event.get("text"))


def register(ctx):
    InboxPlugin(ctx).start()
