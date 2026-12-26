from __future__ import annotations

import hashlib
import os
import re
import sys
import time

HOST = "hermes"
GRANT_COMMAND = "hermes config set plugins.entries.plannotator.allow_gateway_injection true"
LOCAL_SURFACES = frozenset({"cli", "tui", "desktop", "acp"})
DIRECT_CHAT_TYPES = frozenset({"dm", "direct", "private"})
# Hermes puts these in what a chat, a job or another agent starts: a Hermes that has one was not opened by the person.
STARTED_BY_HERMES = ("HERMES_SESSION_KEY", "HERMES_SESSION_PLATFORM", "HERMES_SESSION_CHAT_ID", "HERMES_SESSION_USER_ID", "HERMES_CRON_SESSION", "HERMES_KANBAN_TASK", "HERMES_SINGLE_QUERY_SESSION")
WINDOW_WAIT_S = 25.0
NOT_OWNER = "The Plannotator Inbox belongs to the person who runs this Hermes. It is only available in their own sessions: the terminal, the TUI, the Desktop app, and their own direct messages, never a sub-agent."
NOT_OWNER_TERMINAL_ONLY = "The Plannotator Inbox belongs to the person who runs this Hermes. With this version of Hermes it is only available in the conversation they have open in a terminal (hermes or hermes --tui), not in a background task, a scheduled job, a sub-agent, the Desktop app, the dashboard or a chat."


def session_value(name: str) -> str:
    from gateway.session_context import get_session_env

    return (get_session_env(name, "") or "").strip()


def session_key() -> str:
    return session_value("HERMES_SESSION_KEY")


def inbox_session(key: str) -> str:
    readable = key.replace(":", ".")
    if "." not in key and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", readable):
        return readable
    return f"hermes-{hashlib.sha256(key.encode('utf-8')).hexdigest()[:32]}"


def _ids(raw) -> set:
    if raw is None:
        return set()
    items = raw if isinstance(raw, (list, tuple, set, frozenset)) else str(raw).split(",")
    return {str(item).strip() for item in items if str(item).strip()}


def owner_ids(platform: str) -> set:
    extra = {}
    try:
        from gateway.config import Platform, load_gateway_config

        extra = getattr(load_gateway_config().platforms.get(Platform(platform)), "extra", None) or {}
    except Exception:
        extra = {}
    admins = _ids(extra.get("allow_admin_from"))
    if admins:
        return admins
    allowed = _ids(os.environ.get(f"{platform.upper()}_ALLOWED_USERS")) | _ids(extra.get("allow_from"))
    return allowed if len(allowed) == 1 and "*" not in allowed else set()


def opened_by_the_person(*also) -> bool:
    return not any(os.environ.get(name, "").strip() for name in (*STARTED_BY_HERMES, *also)) and not session_value("HERMES_CRON_SESSION")


def on_a_terminal() -> bool:
    try:
        return os.isatty(0) and os.isatty(1)
    except OSError:
        return False


def window(ctx):
    """The classic window of a Hermes that runs its agent in the window's own process (v2026.9.24), at the person's terminal."""
    cli = getattr(getattr(ctx, "_manager", None), "_cli_ref", None)
    if cli is None or getattr(cli, "_single_query_mode", False) or not opened_by_the_person("HERMES_GATEWAY_SESSION") or not on_a_terminal():
        return None
    return cli


def window_session(cli) -> str:
    return str(getattr(getattr(cli, "agent", None), "session_id", None) or getattr(cli, "session_id", None) or "")


def compressed_from(db, session: str, earlier: str) -> bool:
    """Whether `session` is `earlier` after Hermes compressed it: the same conversation under a new id."""
    try:
        for _ in range(100):
            parent = (db.get_session(session) or {}).get("parent_session_id")
            if not parent or (db.get_session(parent) or {}).get("end_reason") != "compression":
                return False
            if parent == earlier:
                return True
            session = parent
    except Exception:
        pass
    return False


def own_tui(ctx, key: str):
    """The id and record of a `hermes --tui` session in a Hermes without `session_surface` (v2026.9.24): only the terminal this
    process serves over its own pipe, never one reached over the network or shown in the dashboard."""
    if hasattr(ctx, "session_surface") or not key or not opened_by_the_person() or os.environ.get("HERMES_TUI_SIDECAR_URL", "").strip():
        return None
    server = sys.modules.get("tui_gateway.server")
    pipe = getattr(server, "_stdio_transport", None)
    if pipe is None:
        return None
    mine = [(sid, session) for sid, session in list(getattr(server, "_sessions", {}).items()) if session.get("transport") is pipe]
    for sid, session in mine:
        if session.get("session_key") == key:
            return sid, session
    # Compression gives the session a new key; an answer can still be for the old one.
    for sid, session in mine:
        if compressed_from(getattr(session.get("agent"), "_session_db", None), str(session.get("session_key") or ""), key):
            return sid, session
    return None


def same_conversation(db, now: str, session) -> bool:
    """/bg tasks, scheduled jobs and sub-agents run in the same process, some under the same key, each with a session id of its own."""
    return bool(now and session) and (now == session or compressed_from(db, now, session) or compressed_from(db, session, now))


def sub_agent(ctx) -> bool:
    # It runs in a copy of its parent's context, session key and surface included.
    ask = getattr(ctx, "in_delegated_child", None)
    return callable(ask) and bool(ask())


def refusal(ctx) -> str:
    return NOT_OWNER if callable(getattr(ctx, "session_surface", None)) else NOT_OWNER_TERMINAL_ONLY


def session_cwd(ctx) -> str:
    read = getattr(ctx, "session_cwd", None)
    if callable(read):
        return read() or ""
    tui = own_tui(ctx, session_key())
    return str((tui[1].get("cwd") if tui else "") or os.getcwd())


def owner_session(ctx, session=None) -> bool:
    """`session` is the id of the agent that calls."""
    if sub_agent(ctx):
        return False
    key = session_key()
    if not key:
        cli = window(ctx)
        return cli is not None and same_conversation(getattr(cli, "_session_db", None), window_session(cli), session)
    read = getattr(ctx, "session_surface", None)
    if not callable(read):
        tui = own_tui(ctx, key)
        agent = tui[1].get("agent") if tui else None
        return agent is not None and same_conversation(getattr(agent, "_session_db", None), str(getattr(agent, "session_id", None) or ""), session)
    surface = (read() or "").strip().lower()
    if surface in LOCAL_SURFACES:
        return True
    if not surface or session_value("HERMES_SESSION_CHAT_TYPE").lower() not in DIRECT_CHAT_TYPES:
        return False
    actor = session_value("HERMES_SESSION_ACTOR_ID")
    return bool(actor) and actor in owner_ids(surface)


def injection_granted(ctx) -> bool:
    try:
        from hermes_cli.config import load_config

        entries = ((load_config() or {}).get("plugins") or {}).get("entries") or {}
        return (entries.get(ctx.plugin_id) or {}).get("allow_gateway_injection") is True
    except Exception:
        return False


class NotNow(Exception):
    """The reply did not go in; the Inbox keeps it and hands it out again."""


def command_ahead(cli) -> bool:
    """/new or /resume, waiting or asking for its confirmation, moves the window before what is queued behind it is read."""
    if getattr(cli, "_slash_confirm_state", None) or getattr(cli, "_command_running", False):
        return True
    waiting = cli._pending_input
    with waiting.mutex:
        items = list(waiting.queue)
    texts = (item[0] if isinstance(item, tuple) and item else item for item in items)
    return any(isinstance(text, str) and text.startswith("/") for text in texts)


def let_window_rest(cli) -> None:
    deadline = time.monotonic() + WINDOW_WAIT_S
    while getattr(cli, "_agent_running", False) and time.monotonic() < deadline:
        time.sleep(0.2)


def wake_window(cli, text: str) -> bool:
    # inject_message puts it here too while the window rests, but interrupts a running turn. This is where a next turn waits.
    cli._pending_input.put(text)
    return True


def wake(ctx, key: str, text: str) -> bool:
    tui = own_tui(ctx, key)
    if tui is not None:
        submit = sys.modules["tui_gateway.server"]._methods["prompt.submit"]
        answer = submit("plannotator", {"session_id": tui[0], "text": text, "queued": True})
        return isinstance(answer, dict) and "result" in answer and "error" not in answer
    return bool(ctx.inject_message(text, role="user", session_key=key))
