import json
import os
import queue
import stat
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import host

FAKE = Path(__file__).resolve().parent / "fake_plannotator.py"


def requests(log: Path) -> list:
    if not log.exists():
        return []
    return [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines() if line.strip()]


def until(check, seconds: float = 5.0) -> bool:
    deadline = time.time() + seconds
    while time.time() < deadline:
        if check():
            return True
        time.sleep(0.02)
    return check()


class PluginTest(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp(prefix="hermes-plugin-"))
        self.log = self.dir / "log.jsonl"
        FAKE.chmod(FAKE.stat().st_mode | stat.S_IXUSR)
        self.saved = {key: os.environ.get(key) for key in ("PLANNOTATOR_BIN", "FAKE_PLANNOTATOR_LOG", "FAKE_NEVER_RAN", "TELEGRAM_ALLOWED_USERS", "DISCORD_ALLOWED_USERS")}
        os.environ["PLANNOTATOR_BIN"] = str(FAKE)
        os.environ["FAKE_PLANNOTATOR_LOG"] = str(self.log)
        for key in ("TELEGRAM_ALLOWED_USERS", "DISCORD_ALLOWED_USERS"):
            os.environ.pop(key, None)
        host.reset_platforms()
        host.grant(True)
        self.started: list = []

    def tearDown(self):
        for hermes in self.started:
            hermes.unload()
        for entry in getattr(sys.modules.get("_plannotator_hermes_kept"), "plugins", {}).values():
            entry["timer"].cancel()
            entry["link"].stop()
        sys.modules.pop("_plannotator_hermes_kept", None)
        for key, value in self.saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        host.reset_platforms()
        host.grant(False)

    def start(self, follow: bool = False, manifest=None) -> host.FakeHermes:
        hermes = host.FakeHermes()
        plugin = host.load_plugin()
        if follow:
            plugin.REFRESH_S = 0.05
            plugin.RETRY_S = 0.05
        if manifest is not None:
            plugin.MANIFEST = manifest
        plugin.register(hermes)
        self.started.append(hermes)
        return hermes

    def connections(self) -> list:
        return [r["argv"] for r in requests(self.log) if "argv" in r]

    def call(self, hermes, key, surface, chat_type="", actor="", action="send_message"):
        with hermes.turn(key, surface, cwd=str(self.dir), chat_type=chat_type, actor=actor):
            return hermes.call_tool("plannotator_inbox", {"action": action, "body": "Ship it?"})

    def calls(self) -> list:
        return [r for r in requests(self.log) if r.get("type") == "call"]

    def test_local_sessions_get_the_tool_signed_as_their_own_session(self):
        hermes = self.start()
        self.assertIn("plannotator_inbox", hermes.tools)
        self.assertEqual(requests(self.log)[0]["argv"], ["inbox", "connection", "--host", "hermes", "--plugin-version", "0.28.62"])
        for surface in ("cli", "tui", "desktop"):
            result = self.call(hermes, f"ses_{surface}", surface)
            self.assertEqual(json.loads(result)["signed"], f"ses_{surface}")
        self.assertEqual([c["session"] for c in self.calls()], ["ses_cli", "ses_tui", "ses_desktop"])

    def test_only_the_owner_direct_messages_reach_the_inbox(self):
        host.platform("telegram", allow_admin_from=["111"])
        hermes = self.start()
        self.assertEqual(json.loads(self.call(hermes, "agent:main:telegram:dm:111", "telegram", "dm", "111"))["signed"], "agent.main.telegram.dm.111")
        for key, chat_type, actor in (
            ("agent:main:telegram:dm:222", "dm", "222"),
            ("agent:main:telegram:group:9", "group", "111"),
            ("agent:main:telegram:dm:111", "dm", ""),
        ):
            refused = json.loads(self.call(hermes, key, "telegram", chat_type, actor))
            self.assertIn("only available in their own sessions", refused["error"])
        self.assertEqual(len(self.calls()), 1)

    def test_a_single_allowlisted_user_is_the_owner_and_a_shared_bot_has_none(self):
        hermes = self.start()
        os.environ["TELEGRAM_ALLOWED_USERS"] = "111"
        self.assertIn("signed", json.loads(self.call(hermes, "k1", "telegram", "dm", "111")))
        os.environ["TELEGRAM_ALLOWED_USERS"] = "111,222"
        self.assertIn("error", json.loads(self.call(hermes, "k2", "telegram", "dm", "111")))
        os.environ["TELEGRAM_ALLOWED_USERS"] = "*"
        self.assertIn("error", json.loads(self.call(hermes, "k3", "telegram", "dm", "111")))
        self.assertIn("error", json.loads(self.call(hermes, "k4", "discord", "dm", "111")))
        self.assertEqual([c["session"] for c in self.calls()], ["k1"])

    def test_a_reply_goes_into_its_own_session_as_a_user_turn_once_it_is_idle(self):
        hermes = self.start()
        self.call(hermes, "ses_tui", "tui")
        self.assertTrue(hermes.injected_event.wait(5))
        self.assertEqual(hermes.injected, [("ses_tui", "Plannotator Inbox: a reply (msg_reply)\nYes, ship it.")])
        self.assertTrue(until(lambda: any(r.get("type") == "delivered" for r in requests(self.log))))
        acks = [r for r in requests(self.log) if r.get("type") in ("delivered", "failed")]
        self.assertEqual(acks, [{"type": "delivered", "session": "ses_tui", "id": "msg_reply_1", "why": None}])
        kinds = [(r.get("type"), r.get("busy")) for r in requests(self.log) if r.get("type") in ("open", "state")]
        self.assertEqual(kinds[:2], [("open", None), ("state", True)])
        self.assertIn(("state", False), kinds)

    def test_a_turn_that_ends_well_sends_its_answer_as_words_and_a_failed_one_does_not(self):
        hermes = self.start()
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir), answer="Half a thought", completed=False):
            pass
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir), answer="Added the retry on 409."):
            pass
        kinds = lambda: [(r.get("type"), r.get("text"), r.get("busy")) for r in requests(self.log) if r.get("type") in ("words", "state")]
        self.assertTrue(until(lambda: kinds()[-2:] == [("words", "Added the retry on 409.", None), ("state", None, False)]))
        self.assertEqual([k for k in kinds() if k[0] == "words"], [("words", "Added the retry on 409.", None)])

    def test_what_a_session_runs_on_goes_once_per_change_and_never_from_its_subagent(self):
        hermes = self.start()
        answered = lambda model, tokens, platform="cli": hermes.fire("post_api_request", session_id="ses_cli", platform=platform, model=model, usage={"total_tokens": tokens}, context_length=200_000)
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir)):
            answered("kimi-k3", 50_000)
            answered("kimi-k3", 50_100)
            answered("small-helper", 1_000, platform="subagent")
            hermes.fire("post_api_request", session_id="ses_cli", platform="cli", model="kimi-k3", usage=None, context_length=200_000)
        facts = lambda: [r for r in requests(self.log) if r.get("type") == "facts"]
        self.assertTrue(until(lambda: len(facts()) >= 2))
        self.assertEqual(facts(), [{"type": "facts", "session": "ses_cli", "model": "kimi-k3", "context": 25}, {"type": "facts", "session": "ses_cli", "model": "kimi-k3"}])

    def test_a_background_review_never_passes_for_the_session_it_shares(self):
        hermes = self.start()
        answered = lambda model, turn, tokens: hermes.fire("post_api_request", session_id="ses_cli", platform="cli", turn_id=turn, model=model, usage={"total_tokens": tokens}, context_length=200_000)
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir), turn_id="t1"):
            answered("kimi-k3", "t1", 50_000)
        answered("cheap-review-model", "review", 2_000)
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir), turn_id="t2"):
            answered("kimi-k3", "t2", 60_000)
        facts = lambda: [(r["model"], r["context"]) for r in requests(self.log) if r.get("type") == "facts"]
        self.assertTrue(until(lambda: ("kimi-k3", 30) in facts()))
        self.assertEqual(facts(), [("kimi-k3", 25), ("kimi-k3", 30)])

    def test_a_stranger_session_never_opens_a_wake(self):
        hermes = self.start()
        self.call(hermes, "agent:main:telegram:dm:222", "telegram", "dm", "222")
        self.assertEqual([r for r in requests(self.log) if r.get("type") in ("open", "state")], [])

    def test_without_the_grant_nothing_wakes_and_the_agent_is_told_once(self):
        host.grant(False)
        hermes = self.start()
        self.assertEqual(requests(self.log)[0]["argv"][-1], "--no-wake")
        first = self.call(hermes, "ses_cli", "cli")
        second = self.call(hermes, "ses_cli", "cli")
        self.assertIn("allow_gateway_injection true", first)
        self.assertNotIn("allow_gateway_injection", second)
        self.assertEqual([r for r in requests(self.log) if r.get("type") in ("open", "state")], [])
        self.assertEqual([c["wakes"] for c in self.calls()], [False, False])

    def test_the_grant_given_while_hermes_runs_turns_wakes_on_without_a_restart(self):
        host.grant(False)
        hermes = self.start(follow=True)
        self.assertEqual(self.connections()[-1][-1], "--no-wake")
        host.grant(True)
        self.assertTrue(until(lambda: len(self.connections()) == 2 and self.connections()[-1][-1] != "--no-wake"))
        self.call(hermes, "ses_tui", "tui")
        self.assertTrue(hermes.injected_event.wait(5))
        self.assertEqual(hermes.injected[0][0], "ses_tui")

    def test_an_inbox_first_run_after_hermes_started_brings_the_tool_and_unload_ends_the_connection(self):
        never_ran = self.dir / "never-ran"
        never_ran.write_text("")
        os.environ["FAKE_NEVER_RAN"] = str(never_ran)
        hermes = self.start(follow=True)
        self.assertEqual(hermes.tools, {})
        never_ran.unlink()
        self.assertTrue(until(lambda: "plannotator_inbox" in hermes.tools))
        self.assertEqual(len(hermes.hooks["pre_llm_call"]), 1)
        link = hermes.tools["plannotator_inbox"]["handler"].__self__.link
        sys.modules["plannotator_under_test"].KEEP_S = 0.2
        hermes.unload()
        self.assertTrue(until(lambda: not link.alive()))

    def ends(self) -> list:
        return [r for r in requests(self.log) if r.get("type") == "close"]

    def test_a_reload_keeps_the_open_session_and_its_answer_goes_in_once(self):
        hermes = self.start()
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir)):
            json.loads(hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"}))
            for _ in range(3):
                hermes.reload()
                self.assertTrue(hermes.tools["plannotator_inbox"]["check_fn"]())
        self.assertTrue(hermes.injected_event.wait(5))
        self.assertTrue(until(lambda: any(r.get("type") == "delivered" for r in requests(self.log))))
        self.assertEqual([key for key, _ in hermes.injected], ["ses_cli"])
        self.assertEqual(len(self.connections()), 1)
        self.assertEqual(self.ends(), [])
        hermes.fire("on_session_finalize", session_id="ses_cli")
        self.assertTrue(until(lambda: len(self.ends()) == 1))

    def test_a_reload_in_the_middle_of_a_delivery_neither_loses_nor_repeats_it(self):
        for updated in (False, True):
            with self.subTest(updated=updated):
                self.tearDown()
                self.setUp()
                hermes = self.start()
                entered, go = threading.Event(), threading.Event()
                plain = hermes.inject_message

                def slow(*args, **kwargs):
                    entered.set()
                    go.wait(10)
                    return plain(*args, **kwargs)

                hermes.inject_message = slow
                self.call(hermes, "ses_cli", "cli")
                self.assertTrue(entered.wait(5))
                before = hermes.tools["plannotator_inbox"]["handler"].__self__
                if updated:
                    before.mark = "an earlier version of the plugin"
                hermes.reload()
                go.set()
                acks = lambda: [r["type"] for r in requests(self.log) if r.get("type") in ("delivered", "failed")]
                self.assertTrue(until(lambda: acks()))
                time.sleep(0.3)
                self.assertEqual(acks(), ["delivered"])
                self.assertEqual([key for key, _ in hermes.injected], ["ses_cli"])
                self.assertEqual(len(self.connections()), 2 if updated else 1)
                if updated:
                    self.assertEqual([r["session"] for r in requests(self.log) if r.get("type") == "open"][-1], "ses_cli")
                    self.assertTrue(until(lambda: not before.link.alive()))

    def test_a_turn_that_ended_while_no_plugin_was_loaded_does_not_hold_the_answer_back(self):
        hermes = self.start()
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir)):
            hermes.unload()
            hermes.hooks.clear()
        plugin = host.load_plugin()
        plugin.DOUBT_S = 0.1
        plugin.REFRESH_S = 0.05
        plugin.register(hermes)
        self.assertTrue(hermes.injected_event.wait(5))
        self.assertEqual([key for key, _ in hermes.injected], ["ses_cli"])

    def test_no_answer_goes_into_a_turn_that_started_while_no_plugin_was_loaded(self):
        hermes = self.start()
        hermes.unload()
        hermes.hooks.clear()
        with hermes.turn("ses_cli", "cli", cwd=str(self.dir)):
            host.load_plugin().register(hermes)
            hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"})
            busy = [r["busy"] for r in requests(self.log) if r.get("type") == "state"]
            self.assertEqual(busy, [True])
        self.assertTrue(hermes.injected_event.wait(5))

    def window(self):
        """Hermes v2026.9.24's classic window: no session key, no session_surface, one input queue whatever session is named."""
        hermes = host.FakeHermes()
        hermes.session_surface = hermes.session_cwd = None
        sessions = {}

        class Typed(queue.Queue):
            def put(self, text):
                super().put(text)
                hermes.injected.append((cli.agent.session_id, text, cli._agent_running))
                hermes.injected_event.set()

        cli = SimpleNamespace(agent=SimpleNamespace(session_id="20260924_1"), session_id="20260924_1", _agent_running=False, _pending_input=Typed(), _session_db=SimpleNamespace(get_session=sessions.get), sessions=sessions)
        hermes._manager = SimpleNamespace(_cli_ref=cli)

        host.load_plugin().register(hermes)
        self.started.append(hermes)
        return hermes, cli

    def ask(self, hermes, session, ends=True):
        hermes.fire("pre_llm_call", session_id=session, platform="cli")
        result = json.loads(hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"}, session_id=session))
        if ends:
            hermes.fire("on_session_end", session_id=session, completed=True, platform="cli")
        return result

    def test_the_classic_window_is_the_persons_only_at_their_own_terminal(self):
        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            self.assertEqual(self.ask(hermes, "20260924_1")["signed"], "20260924_1")
            self.assertTrue(hermes.injected_event.wait(5))
            for name in ("HERMES_SESSION_KEY", "HERMES_SESSION_PLATFORM", "HERMES_SESSION_CHAT_ID", "HERMES_GATEWAY_SESSION", "HERMES_CRON_SESSION", "HERMES_KANBAN_TASK", "HERMES_SINGLE_QUERY_SESSION"):
                with mock.patch.dict(os.environ, {name: "1"}):
                    self.assertIn("error", self.ask(hermes, "20260924_1"), name)
        with mock.patch("os.isatty", side_effect=lambda fd: fd != 0):
            self.assertIn("error", self.ask(hermes, "20260924_1"))
        self.assertEqual(len(self.calls()), 1)

    def test_a_scheduled_job_in_the_windows_process_is_not_the_person(self):
        from gateway.session_context import set_session_vars

        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            for session in ("cron_ab12_20260924", "20260924_1"):
                set_session_vars(cron_session="1")
                try:
                    self.assertIn("not in a background task, a scheduled job", self.ask(hermes, session)["error"])
                finally:
                    host.unset_session_vars()
            self.assertEqual([r for r in requests(self.log) if r.get("type") in ("call", "open", "state")], [])
            self.assertIn("signed", self.ask(hermes, "20260924_1"))

    def test_a_background_task_or_sub_agent_neither_speaks_for_the_window_nor_ends_its_turn(self):
        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            hermes.fire("pre_llm_call", session_id="20260924_1", platform="cli")
            cli._agent_running = True
            for session, platform in (("bg_120000_ab12cd", "cli"), ("20260924_child", "subagent")):
                hermes.fire("pre_llm_call", session_id=session, platform=platform)
                self.assertIn("error", json.loads(hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"}, session_id=session)))
                hermes.fire("on_session_end", session_id=session, completed=True, platform=platform)
                hermes.fire("on_session_finalize", session_id=session)
            time.sleep(0.3)
            self.assertEqual([r["busy"] for r in requests(self.log) if r.get("type") == "state"], [True])
            self.assertEqual((self.calls(), self.ends(), hermes.injected), ([], [], []))
            cli._agent_running = False
            hermes.fire("on_session_end", session_id="20260924_1", completed=True, platform="cli")
            self.assertTrue(hermes.injected_event.wait(5))

    def test_an_answer_for_a_window_that_keeps_working_waits_for_its_next_turn_instead_of_getting_lost(self):
        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            self.ask(hermes, "20260924_1", ends=False)
            sys.modules["plannotator_under_test.hermes"].WINDOW_WAIT_S = 0.2
            cli._agent_running = True
            hermes.fire("on_session_end", session_id="20260924_1", completed=True, platform="cli")
            self.assertTrue(hermes.injected_event.wait(5))
            self.assertTrue(until(lambda: any(r.get("type") == "delivered" for r in requests(self.log))))
            self.assertEqual(len(hermes.injected), 1)

    def test_an_answer_never_waits_behind_a_command_that_moves_the_window(self):
        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            self.ask(hermes, "20260924_1", ends=False)
            queue.Queue.put(cli._pending_input, "/new")
            hermes.fire("on_session_end", session_id="20260924_1", completed=True, platform="cli")
            later = lambda: [r["why"] for r in requests(self.log) if r.get("type") == "failed" and r.get("later")]
            self.assertTrue(until(lambda: len(later()) == 1))
            plugin = hermes.tools["plannotator_inbox"]["handler"].__self__
            NotNow = sys.modules["plannotator_under_test.hermes"].NotNow
            cli._pending_input.get()
            cli._slash_confirm_state = {"choices": []}
            with self.assertRaises(NotNow):
                plugin.put_in("20260924_1", "while /new asks for its confirmation")
            cli._slash_confirm_state = None
            hermes.fire("on_session_finalize", session_id="20260924_1")
            with self.assertRaises(NotNow):
                plugin.put_in("20260924_1", "while /new changes the conversation")
            self.assertEqual(hermes.injected, [])
            self.ask(hermes, "20260924_1", ends=False)
            self.assertTrue(plugin.put_in("20260924_1", "back with /resume"))

    def test_an_app_that_cannot_hand_a_reply_out_again_gets_it_queued_unless_the_window_moved(self):
        with mock.patch("os.isatty", return_value=True), mock.patch.dict(os.environ, {"FAKE_BEFORE_LATER": "1"}):
            hermes, cli = self.window()
            self.ask(hermes, "20260924_1", ends=False)
            cli._slash_confirm_state = {"choices": []}
            hermes.fire("on_session_end", session_id="20260924_1", completed=True, platform="cli")
            self.assertTrue(until(lambda: any(r.get("type") == "delivered" for r in requests(self.log))))
            self.assertEqual(len(hermes.injected), 1)
            hermes.fire("on_session_finalize", session_id="20260924_1")
            with self.assertRaises(sys.modules["plannotator_under_test.hermes"].NotNow):
                hermes.tools["plannotator_inbox"]["handler"].__self__.put_in("20260924_1", "after an approved /new")
            self.assertEqual(len(hermes.injected), 1)

    def test_a_sub_agent_does_not_speak_for_its_parent(self):
        hermes = self.start()
        hermes.in_delegated_child = lambda: True
        with hermes.turn("ses_tui", "tui", cwd=str(self.dir)):
            self.assertIn("error", json.loads(hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "From a sub-agent"})))
            self.assertEqual(self.calls(), [])
            hermes.in_delegated_child = lambda: False
            self.assertIn("signed", json.loads(hermes.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"})))

    def test_a_reload_whose_register_fails_leaves_no_connection_behind(self):
        hermes = self.start()
        link = hermes.tools["plannotator_inbox"]["handler"].__self__.link
        hermes.register_tool = mock.Mock(side_effect=RuntimeError("no"))
        with self.assertRaises(RuntimeError):
            hermes.reload()
        self.assertTrue(until(lambda: not link.alive()))

    def test_an_answer_stays_with_its_conversation_when_the_classic_window_compresses_or_resumes(self):
        with mock.patch("os.isatty", return_value=True):
            hermes, cli = self.window()
            self.ask(hermes, "20260924_1", ends=False)
            cli.sessions.update({"20260924_1": {"end_reason": "compression"}, "20260924_2": {"parent_session_id": "20260924_1"}})
            cli.agent.session_id = "20260924_2"
            cli._agent_running = True
            hermes.fire("on_session_end", session_id="20260924_2", completed=True, platform="cli")
            time.sleep(0.5)
            self.assertEqual(hermes.injected, [])
            cli._agent_running = False
            self.assertTrue(hermes.injected_event.wait(5))
            self.assertEqual([(session, running) for session, _, running in hermes.injected], [("20260924_2", False)])
            self.assertEqual(self.ends(), [])
            self.ask(hermes, "20260924_2", ends=False)
            plugin = hermes.tools["plannotator_inbox"]["handler"].__self__
            cli.agent.session_id = "20251111_other"
            with self.assertRaises(sys.modules["plannotator_under_test.hermes"].NotNow):
                plugin.put_in("20260924_1", "An answer for the first conversation")
            self.assertEqual(len(hermes.injected), 1)
            self.assertTrue(until(lambda: [r["session"] for r in self.ends()] == ["20260924_1"]))

    def test_a_tui_without_session_surface_is_the_persons_only_over_its_own_pipe(self):
        pipe, submitted, sessions = object(), [], {}
        agent = SimpleNamespace(session_id="ses_tui", _session_db=SimpleNamespace(get_session=sessions.get))
        server = SimpleNamespace(_stdio_transport=pipe, _sessions={"ui1": {"session_key": "ses_tui", "transport": pipe, "cwd": "/work", "agent": agent}, "ui2": {"session_key": "ses_far", "transport": object()}}, _methods={"prompt.submit": lambda rid, params: submitted.append(params) or {"result": {"status": "queued"}}})
        old = type("OldHermes", (), {name: getattr(host.FakeHermes, name) for name in ("plugin_id", "on_unload", "unload", "register_tool", "register_hook", "inject_message", "fire", "call_tool", "turn", "__init__")})()
        with mock.patch.dict(sys.modules, {"tui_gateway.server": server}):
            host.load_plugin().register(old)
            self.started.append(old)
            self.assertIn("error", json.loads(self.call(old, "ses_far", "")))
            with mock.patch.dict(os.environ, {"HERMES_TUI_SIDECAR_URL": "ws://dashboard"}):
                self.assertIn("error", json.loads(self.call(old, "ses_tui", "")))
            with old.turn("ses_tui", "", cwd=str(self.dir)):
                self.assertIn("error", json.loads(old.call_tool("plannotator_inbox", {"action": "send_message", "body": "From a sub-agent"}, session_id="ses_child")))
                self.assertEqual(json.loads(old.call_tool("plannotator_inbox", {"action": "send_message", "body": "Ship it?"}, session_id="ses_tui"))["signed"], "ses_tui")
            self.assertTrue(until(lambda: submitted))
            sessions.update(ses_tui={"end_reason": "compression"}, ses_tui2={"parent_session_id": "ses_tui"})
            server._sessions["ui1"]["session_key"] = agent.session_id = "ses_tui2"
            plugin = old.tools["plannotator_inbox"]["handler"].__self__
            self.assertTrue(plugin.put_in("ses_tui", "An answer to a question from before the compression"))
        self.assertEqual([(p["session_id"], p["queued"]) for p in submitted], [("ui1", True), ("ui1", True)])
        self.assertEqual(self.calls()[-1]["cwd"], "/work")

    def test_a_plugin_removed_while_hermes_runs_ends_its_connection_and_hides_the_tool(self):
        manifest = self.dir / "plugin.yaml"
        manifest.write_text("version: 0.1.0\n")
        hermes = self.start(follow=True, manifest=manifest)
        link = hermes.tools["plannotator_inbox"]["handler"].__self__.link
        self.assertTrue(hermes.tools["plannotator_inbox"]["check_fn"]())
        manifest.unlink()
        host.grant(False)
        self.assertTrue(until(lambda: not link.alive()))
        self.assertFalse(hermes.tools["plannotator_inbox"]["check_fn"]())
        self.assertEqual(len(self.connections()), 1)

    def test_the_switch_hides_the_tool_and_stops_wakes(self):
        os.environ["FAKE_SWITCH"] = "0"
        try:
            hermes = self.start()
        finally:
            os.environ.pop("FAKE_SWITCH", None)
        self.assertFalse(hermes.tools["plannotator_inbox"]["check_fn"]())
        with hermes.turn("ses_tui", "tui", cwd=str(self.dir)):
            pass
        self.assertEqual([r for r in requests(self.log) if r.get("type") in ("open", "state")], [])

    def test_no_plannotator_means_no_tool(self):
        os.environ["PLANNOTATOR_BIN"] = str(self.dir / "missing")
        hermes = self.start()
        self.assertEqual(hermes.tools, {})


if __name__ == "__main__":
    unittest.main()
