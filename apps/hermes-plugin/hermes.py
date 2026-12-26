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
    return not any(os.environ.get(name, "").strip() for name in (*STARTED_BY_HERMES, *also))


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


def compressed_from(cli, session: str, earlier: str) -> bool:
    """Whether `session` is `earlier` after Hermes compressed it: the same conversation under a new id."""
    try:
        for _ in range(100):
            parent = (cli._session_db.get_session(session) or {}).get("parent_session_id")
            if not parent or (cli._session_db.get_session(parent) or {}).get("end_reason") != "compression":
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
    for sid, session in list(getattr(server, "_sessions", {}).items()):
        if session.get("session_key") == key and session.get("transport") is pipe:
            return sid, session
    return None


def session_cwd(ctx) -> str:
    read = getattr(ctx, "session_cwd", None)
    if callable(read):
        return read() or ""
    tui = own_tui(ctx, session_key())
    return str((tui[1].get("cwd") if tui else "") or os.getcwd())


def owner_session(ctx) -> bool:
    key = session_key()
    if not key:
        return window(ctx) is not None
    read = getattr(ctx, "session_surface", None)
    if not callable(read):
        return own_tui(ctx, key) is not None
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


def window_rests(cli) -> bool:
    # Hermes takes a message to a working window as an interruption.
    deadline = time.monotonic() + WINDOW_WAIT_S
    while getattr(cli, "_agent_running", False):
        if time.monotonic() > deadline:
            return False
        time.sleep(0.2)
    return True


def wake(ctx, key: str, text: str) -> bool:
    tui = own_tui(ctx, key)
    if tui is not None:
        submit = sys.modules["tui_gateway.server"]._methods["prompt.submit"]
        answer = submit("plannotator", {"session_id": tui[0], "text": text, "queued": True})
        return isinstance(answer, dict) and "result" in answer and "error" not in answer
    return bool(ctx.inject_message(text, role="user", session_key=key))
