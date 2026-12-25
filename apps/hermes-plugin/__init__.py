from __future__ import annotations

import json
import logging
import threading
import time
from pathlib import Path

from . import hermes
from .link import Link, plannotator_command

logger = logging.getLogger(__name__)

NOT_OWNER = "The Plannotator Inbox belongs to the person who runs this Hermes. It is only available in their own sessions: the terminal, the TUI, the Desktop app, and their own direct messages."
NO_WAKE = f"Replies will not come back into this session by themselves: Hermes has not allowed the Plannotator plugin to start turns. Read them later with read_thread, or tell the person to run: {hermes.GRANT_COMMAND}"
START_TIMEOUT_S = 5.0
REFRESH_S = 5.0
RETRY_S = 30.0
MANIFEST = Path(__file__).parent / "plugin.yaml"


def plugin_version() -> str:
    try:
        for line in MANIFEST.read_text(encoding="utf-8").splitlines():
            if line.startswith("version:"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return ""


class InboxPlugin:
    def __init__(self, ctx):
        self.ctx = ctx
        self.link = None
        self.opened: dict = {}
        self.keys: dict = {}
        self.turns: dict = {}
        self.routes: dict = {}
        self.words: dict = {}
        self.facts: dict = {}
        self.told: set = set()
        self.lock = threading.Lock()
        self.hooked = False
        self.failed = None
        self.said = None
        self.stopped = threading.Event()

    def start(self) -> None:
        self.refresh()
        on_unload = getattr(self.ctx, "on_unload", None)
        if callable(on_unload):
            on_unload(self.stop)
        threading.Thread(target=self.follow, name="plannotator-follow", daemon=True).start()

    def stop(self) -> None:
        self.stopped.set()
        link, self.link = self.link, None
        if link is not None:
            link.stop()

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
        wakes = hermes.injection_granted(self.ctx)
        link = self.link
        healthy = link is not None and link.tool is not None and link.alive()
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
        if self.stopped.is_set():
            fresh.stop()
            return
        self.said = None
        self.failed = None
        self.link = fresh
        self.offer(fresh.tool)
        if wakes:
            with self.lock:
                opened = list(self.opened.items())
            for key, cwd in opened:
                fresh.send({"type": "open", "session": self.inbox_session(key), "cwd": cwd})
                facts = self.facts.get(key)
                if facts:
                    fresh.send({"type": "facts", "session": self.inbox_session(key), **facts})
        if link is not None:
            link.stop()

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
        cwd = self.ctx.session_cwd() or ""
        with self.lock:
            self.opened[key] = cwd
        link.send({"type": "open", "session": self.inbox_session(key), "cwd": cwd})

    def handle(self, args, **kwargs):
        if not hermes.owner_session(self.ctx):
            return json.dumps({"error": NOT_OWNER})
        link = self.link
        if link is None:
            return json.dumps({"error": "The Plannotator Inbox connection is not running."})
        key = hermes.session_key()
        wakes = hermes.injection_granted(self.ctx)
        if wakes:
            self.watch(link, key)
        text, is_error = link.call(self.inbox_session(key), self.ctx.session_cwd() or "", args if isinstance(args, dict) else {}, wakes)
        if is_error:
            return json.dumps({"error": text})
        if not wakes and key not in self.told and (args or {}).get("action") == "send_message":
            self.told.add(key)
            text = f"{text}\n\n{NO_WAKE}"
        return text

    def turn_started(self, session_id=None, turn_id=None, **kwargs):
        link = self.link
        if link is None or not link.on or not hermes.owner_session(self.ctx) or not hermes.injection_granted(self.ctx):
            return None
        key = hermes.session_key()
        if session_id:
            self.keys[session_id] = key
            self.turns[session_id] = turn_id
        self.watch(link, key)
        link.send({"type": "state", "session": self.inbox_session(key), "busy": True})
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

    def turn_ended(self, session_id=None, completed=False, **kwargs):
        key = self.keys.get(session_id) or hermes.session_key()
        words = self.words.pop(session_id, None)
        link = self.link
        if link is not None and key in self.opened:
            if completed is True and words:
                link.send({"type": "words", "session": self.inbox_session(key), "text": words})
            link.send({"type": "state", "session": self.inbox_session(key), "busy": False})

    def session_closed(self, session_id=None, **kwargs):
        key = self.keys.pop(session_id, None)
        self.turns.pop(session_id, None)
        link = self.link
        if key and key in self.opened:
            with self.lock:
                self.opened.pop(key, None)
            self.facts.pop(key, None)
            if link is not None:
                link.send({"type": "close", "session": self.inbox_session(key)})

    def on_event(self, link, event: dict) -> None:
        session = event.get("session") or ""
        if event.get("type") == "deliver":
            try:
                ok = session in self.routes and hermes.wake(self.ctx, self.routes[session], str(event.get("text") or ""))
            except Exception as error:
                ok = False
                logger.warning("plannotator: a reply could not go into %s (%s)", session, error)
            link.send({"type": "delivered" if ok else "failed", "session": session, "id": event.get("id"), "why": None if ok else "Hermes did not take it"})
        elif event.get("type") == "notify":
            logger.info("plannotator: %s", event.get("text"))


def register(ctx):
    InboxPlugin(ctx).start()
