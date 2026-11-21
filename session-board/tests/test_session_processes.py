"""Session processes: background processes the agent started (terminal background=true) per session."""

import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import hooks, procs, tools  # noqa: E402
from session_board_core.deriver import Deriver  # noqa: E402
from session_board_core.store import _SCHEMA, Store  # noqa: E402


class Helpers(unittest.TestCase):
    def test_started_from_background_terminal(self):
        r = procs.started("terminal", {"command": "uvicorn x", "background": True, "workdir": "/p"},
                          {"output": "Background process started", "session_id": "proc_ab", "pid": 42})
        self.assertEqual(r, {"proc_id": "proc_ab", "pid": 42, "command": "uvicorn x", "cwd": "/p"})

    def test_started_cwd_falls_back_to_result(self):
        r = procs.started("terminal", {"command": "x", "background": "true"},
                          {"session_id": "proc_c", "pid": 7, "cwd": "/q"})
        self.assertEqual(r, {"proc_id": "proc_c", "pid": 7, "command": "x", "cwd": "/q"})
        r = procs.started("terminal", {"command": "x", "background": True}, {"session_id": "proc_c", "pid": 7})
        self.assertIsNone(r["cwd"])

    def test_foreground_or_failed_terminal_ignored(self):
        self.assertIsNone(procs.started("terminal", {"command": "ls"}, {"output": "", "exit_code": 0}))
        self.assertIsNone(procs.started("terminal", {"command": "x", "background": True}, {"error": "boom"}))
        self.assertIsNone(procs.started("terminal", {"command": "x", "background": True},
                                        {"session_id": "abc", "pid": 1}))
        self.assertIsNone(procs.started("terminal", {"command": "x", "background": True},
                                        {"session_id": "proc_a", "pid": "1"}))
        self.assertIsNone(procs.started("write_file", {"background": True}, {"session_id": "proc_a", "pid": 1}))
        self.assertIsNone(procs.started("terminal", {"command": "x", "background": True},
                                        {"session_id": "proc_a", "pid": 1, "error": "failed"}))

    def test_managed_exit_and_kill(self):
        self.assertEqual(procs.managed("process_manage", {"action": "wait", "session_id": "proc_a"},
                                       {"status": "exited", "exit_code": 0}), ("proc_a", "exited", 0))
        self.assertEqual(procs.managed("process", {"action": "kill", "session_id": "proc_a"}, {"success": True}),
                         ("proc_a", "stopped", None))
        self.assertIsNone(procs.managed("process", {"action": "poll", "session_id": "proc_a"}, {"status": "running"}))

    def test_managed_kill_of_finished_process_is_exited(self):
        self.assertEqual(procs.managed("process_manage", {"action": "kill", "session_id": "proc_a"},
                                       {"status": "already_exited", "exit_code": 3}), ("proc_a", "exited", 3))
        self.assertEqual(procs.managed("process", {"action": "kill", "session_id": "proc_a"},
                                       {"status": "already_exited"}), ("proc_a", "exited", None))

    def test_leading_cd_absolute_quoted_and_home(self):
        self.assertEqual(procs.leading_cd("cd /w/demo && uvicorn app"), "/w/demo")
        self.assertEqual(procs.leading_cd("  cd '/w/my app'; npm run dev"), "/w/my app")
        self.assertEqual(procs.leading_cd('cd "/w/x y" && python -m http.server'), "/w/x y")
        self.assertEqual(procs.leading_cd("cd ~/proj && make"), os.path.expanduser("~/proj"))
        self.assertEqual(procs.leading_cd("cd ~ && make"), os.path.expanduser("~"))
        self.assertEqual(procs.leading_cd("cd /w/demo\nuvicorn app"), "/w/demo")

    def test_leading_cd_ignores_relative_missing_or_later_cd(self):
        for command in ("cd rel && x", "cd ./a && x", "cd $HOME/a && x", "cd && x", "cd - && x", "uvicorn app",
                        "ls && cd /w && x", "cd /a /b && x", "cd '/unterminated && x", "", None, 42):
            self.assertIsNone(procs.leading_cd(command), command)

    def test_managed_ignores_errors_and_other_tools(self):
        self.assertIsNone(procs.managed("process", {"action": "kill", "session_id": "proc_a"}, {"error": "no such"}))
        self.assertIsNone(procs.managed("terminal", {"action": "kill", "session_id": "proc_a"}, {"success": True}))
        self.assertIsNone(procs.managed("process", {"action": "kill"}, {"success": True}))

    def test_notices(self):
        text = ('[IMPORTANT: Background process proc_1 completed normally (exit code 0).\nCommand: x]\n'
                '[IMPORTANT: Background process proc_2 terminated by Hermes (exit code ?).]\n'
                '[IMPORTANT: Background process proc_3 matched watch pattern "ready".]')
        self.assertEqual(procs.notices(text), [("proc_1", "exited", 0), ("proc_2", "stopped", None)])

    def test_notices_empty(self):
        self.assertEqual(procs.notices(""), [])
        self.assertEqual(procs.notices(None), [])

    def test_notices_from_multimodal_content_parts(self):
        parts = [{"type": "image_url", "image_url": {"url": "data:x"}},
                 {"type": "text", "text": "[IMPORTANT: Background process proc_1 completed normally (exit code 0).]"},
                 "[IMPORTANT: Background process proc_2 terminated by Hermes (exit code ?).]",
                 {"type": "text", "text": 5}, 7, None]
        self.assertEqual(procs.notices(parts), [("proc_1", "exited", 0), ("proc_2", "stopped", None)])
        self.assertEqual(procs.notices({"type": "text"}), [])
        self.assertEqual(procs.notices(42), [])

    def test_notice_must_start_a_line(self):
        quoted = 'He wrote "[IMPORTANT: Background process proc_1 completed normally (exit code 0).]" earlier'
        self.assertEqual(procs.notices(quoted), [])
        self.assertEqual(procs.notices("hi\n" + quoted.split('"')[1]), [("proc_1", "exited", 0)])

    def test_started_from_yielded_foreground_command(self):
        r = procs.started("terminal", {"command": "npm run dev", "workdir": "/p"},
                          {"output": "", "exit_code": None, "error": None, "status": "yielded_to_background",
                           "session_id": "proc_y", "pid": 9})
        self.assertEqual(r, {"proc_id": "proc_y", "pid": 9, "command": "npm run dev", "cwd": "/p"})
        self.assertIsNone(procs.started("terminal", {"command": "x"},
                                        {"status": "yielded_to_background", "session_id": "proc_y", "pid": 9,
                                         "error": "boom"}))

    def test_record_start_of_old_unrelated_pid_is_none(self):
        self.assertIsNotNone(procs.pid_start(1))  # pid 1 runs, but is neither our child nor fresh
        self.assertFalse(procs.started_recently(1))
        self.assertNotEqual(procs.parent_pid(1), os.getpid())
        self.assertIsNone(procs.record_start(1))

    def test_record_start_of_own_child(self):
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        self.addCleanup(lambda: (p.poll() is None and p.kill(), p.wait()))
        self.assertEqual(procs.parent_pid(p.pid), os.getpid())
        self.assertTrue(procs.started_recently(p.pid))
        self.assertEqual(procs.record_start(p.pid), procs.pid_start(p.pid))
        self.assertTrue(procs.record_start(p.pid))

    def test_record_start_of_fresh_non_child(self):
        with mock.patch.object(procs, "parent_pid", return_value=1), \
                mock.patch.object(procs, "started_recently", return_value=True), \
                mock.patch.object(procs, "pid_start", return_value="Sat Nov 21 10:00:00 2026"):
            self.assertEqual(procs.record_start(77), "Sat Nov 21 10:00:00 2026")
        with mock.patch.object(procs, "parent_pid", return_value=1), \
                mock.patch.object(procs, "started_recently", return_value=False), \
                mock.patch.object(procs, "pid_start", return_value="Sat Nov 21 10:00:00 2026"):
            self.assertIsNone(procs.record_start(77))

    def test_elapsed_seconds_parses_etime(self):
        for text, secs in (("00:07", 7), ("1:02:03", 3723), ("2-01:00:00", 176400), ("  05:00 ", 300)):
            self.assertEqual(procs._etime_seconds(text), secs, text)
        self.assertIsNone(procs._etime_seconds(""))
        self.assertIsNone(procs._etime_seconds("x:y"))

    def test_alive_detects_pid_reuse_and_stop(self):
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        self.addCleanup(lambda: p.poll() is None and p.kill())
        start = procs.pid_start(p.pid)
        self.assertTrue(start)
        self.assertTrue(procs.alive(p.pid, start))
        self.assertFalse(procs.alive(p.pid, None))
        self.assertFalse(procs.alive(p.pid, "Mon Jan  1 00:00:00 2001"))
        self.assertEqual(procs.stop(p.pid, start, grace=2), "stopped")
        p.wait(5)
        self.assertFalse(procs.alive(p.pid, start))
        with self.assertRaises(ProcessLookupError):
            procs.stop(p.pid, start)

    def test_stop_escalates_to_sigkill(self):
        # Ignores SIGTERM, so only SIGKILL after the grace period ends it.
        p = subprocess.Popen([sys.executable, "-c",
                              "import signal,sys,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); "
                              "print('ready', flush=True); time.sleep(30)"],
                             stdout=subprocess.PIPE, start_new_session=True)
        self.addCleanup(lambda: (p.poll() is None and p.kill(), p.stdout.close()))
        p.stdout.readline()
        start = procs.pid_start(p.pid)
        t0 = time.monotonic()
        self.assertEqual(procs.stop(p.pid, start, grace=0.5), "stopped")
        self.assertEqual(p.wait(5), -9)
        self.assertGreaterEqual(time.monotonic() - t0, 0.4)

    def test_zombie_is_not_alive(self):
        # macOS still prints an unreaped zombie's lstart; it must count as dead.
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        self.addCleanup(lambda: p.poll() is None and p.kill())
        start = procs.pid_start(p.pid)
        os.kill(p.pid, 9)
        time.sleep(0.3)  # not reaped: the pid stays a zombie until p.wait()
        self.assertIsNone(procs.pid_start(p.pid))
        self.assertFalse(procs.alive(p.pid, start))
        p.wait(5)

    def test_pid_start_of_missing_pid(self):
        p = subprocess.Popen(["true"])
        p.wait(5)
        self.assertIsNone(procs.pid_start(p.pid))
        self.assertFalse(procs.alive(None, "x"))

    def test_listening_ports_of_child_server(self):
        p = subprocess.Popen([sys.executable, "-u", "-m", "http.server", "0", "--bind", "127.0.0.1"],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)

        def cleanup():
            if p.poll() is None:
                p.kill()
                p.wait(5)
            p.stdout.close()
        self.addCleanup(cleanup)
        line = p.stdout.readline().decode()
        m = re.search(r"port (\d+)", line)
        self.assertIsNotNone(m, line)
        port = int(m.group(1))
        deadline = time.monotonic() + 5
        ports = []
        while time.monotonic() < deadline:
            ports = procs.listening_ports(p.pid)
            if port in ports:
                break
            time.sleep(0.1)
        self.assertIn(port, ports)

    def test_listening_ports_includes_descendants(self):
        # A shell parent whose grandchild owns the socket.
        code = "import http.server as h; s=h.HTTPServer(('127.0.0.1',0),h.SimpleHTTPRequestHandler); " \
               "print(s.server_port, flush=True); s.serve_forever()"
        p = subprocess.Popen(["/bin/sh", "-c", f'"{sys.executable}" -c "{code}"; :'],
                             stdout=subprocess.PIPE, start_new_session=True)

        def cleanup():
            if p.poll() is None:
                os.killpg(p.pid, 9)
                p.wait(5)
            p.stdout.close()
        self.addCleanup(cleanup)
        port = int(p.stdout.readline().decode().strip())
        deadline = time.monotonic() + 5
        ports = []
        while time.monotonic() < deadline:
            ports = procs.listening_ports(p.pid)
            if port in ports:
                break
            time.sleep(0.1)
        self.assertIn(port, ports)

    def test_listening_ports_without_lsof(self):
        with mock.patch("shutil.which", return_value=None):
            self.assertEqual(procs.listening_ports(os.getpid()), [])

    def test_listening_ports_on_timeout(self):
        with mock.patch("subprocess.run", side_effect=subprocess.TimeoutExpired("lsof", 2)):
            self.assertEqual(procs.listening_ports(os.getpid()), [])


class Clock:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


def make_store(case):
    clock = Clock()
    conn = sqlite3.connect(":memory:", check_same_thread=False)
    case.addCleanup(conn.close)
    return Store(conn, now=clock), clock


def proc(proc_id, pid=100, command="uvicorn app", cwd="/p"):
    return {"proc_id": proc_id, "pid": pid, "command": command, "cwd": cwd}


class StoreProcesses(unittest.TestCase):
    def test_no_card_is_ignored(self):
        store, _ = make_store(self)
        self.assertFalse(store.record_process("ghost", proc("proc_a"), "t0"))
        self.assertEqual(store.processes_for("ghost"), [])

    def test_record_list_newest_first(self):
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1.0
        self.assertTrue(store.record_process("s1", proc("proc_a", pid=11), "start-a"))
        clock.t = 2.0
        self.assertTrue(store.record_process("s1", proc("proc_b", pid=22, command="npm run dev", cwd=None), None))
        rows = store.processes_for("s1")
        self.assertEqual([r["proc_id"] for r in rows], ["proc_b", "proc_a"])
        self.assertEqual(rows[1], {"proc_id": "proc_a", "pid": 11, "pid_start": "start-a", "command": "uvicorn app",
                                   "cwd": "/p", "started_at": 1.0, "ended_at": None, "exit_code": None,
                                   "state": "running"})
        self.assertIsNone(rows[0]["pid_start"])
        self.assertIsNone(rows[0]["cwd"])
        self.assertEqual(len(store.processes_for("s1", limit=1)), 1)

    def test_record_is_upsert(self):
        store, clock = make_store(self)
        store.ensure("s1")
        store.record_process("s1", proc("proc_a", pid=11), "x")
        clock.t = 5.0
        store.record_process("s1", proc("proc_a", pid=12), "y")
        rows = store.processes_for("s1")
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["pid"], rows[0]["pid_start"], rows[0]["state"]), (12, "y", "running"))

    def test_update_sets_state_exit_and_end(self):
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1.0
        store.record_process("s1", proc("proc_a"), "t")
        clock.t = 9.0
        self.assertTrue(store.update_process("proc_a", "exited", 3))
        row = store.process("s1", "proc_a")
        self.assertEqual((row["state"], row["exit_code"], row["ended_at"]), ("exited", 3, 9.0))
        self.assertFalse(store.update_process("proc_missing", "exited", 0))

    def test_repeat_terminal_update_keeps_first_end_and_known_exit(self):
        store, clock = make_store(self)
        store.ensure("s1")
        store.record_process("s1", proc("proc_a"), "t")
        clock.t = 5.0
        self.assertTrue(store.update_process("proc_a", "exited", 0))
        clock.t = 8.0
        store.update_process("proc_a", "exited", None)
        row = store.process("s1", "proc_a")
        self.assertEqual((row["state"], row["exit_code"], row["ended_at"]), ("exited", 0, 5.0))

    def test_stopped_not_overwritten_by_exited(self):
        store, clock = make_store(self)
        store.ensure("s1")
        store.record_process("s1", proc("proc_a"), "t")
        clock.t = 4.0
        self.assertTrue(store.update_process("proc_a", "stopped"))
        clock.t = 6.0
        store.update_process("proc_a", "exited", -15)
        row = store.process("s1", "proc_a")
        self.assertEqual((row["state"], row["ended_at"]), ("stopped", 4.0))

    def test_subagent_process_goes_to_parent_root(self):
        store, _ = make_store(self)
        store.ensure("p1")
        store.subagent_started("c1", parent_id="p1")
        self.assertTrue(store.record_process("c1", proc("proc_c"), None))
        self.assertEqual([r["proc_id"] for r in store.processes_for("p1")], ["proc_c"])
        self.assertIsNotNone(store.process("c1", "proc_c"))

    def test_process_lookup_is_per_session(self):
        store, _ = make_store(self)
        store.ensure("s1")
        store.ensure("other")
        store.record_process("s1", proc("proc_a"), None)
        self.assertEqual(store.process("s1", "proc_a")["proc_id"], "proc_a")
        self.assertIsNone(store.process("other", "proc_a"))
        self.assertIsNone(store.process("s1", "proc_zz"))

    def test_readers_tolerate_missing_table(self):
        store, _ = make_store(self)
        store.ensure("s1")
        store.conn.execute("DROP TABLE session_processes")
        store.conn.commit()
        self.assertEqual(store.processes_for("s1"), [])
        self.assertIsNone(store.process("s1", "proc_a"))

    def test_schema_added_to_existing_db(self):
        conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(conn.close)
        Store(conn)
        conn.execute("DROP TABLE session_processes")
        conn.commit()
        store = Store(conn)
        names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master")}
        self.assertIn("session_processes", names)
        self.assertIn("session_processes_recent", names)
        store.ensure("s1")
        self.assertTrue(store.record_process("s1", proc("proc_a"), None))
        self.assertIn("session_processes", _SCHEMA)


NOTICE = ("[IMPORTANT: Background process proc_x completed normally (exit code 2).\nCommand: sleep 1]\n"
          "hello")


class DeriverProcesses(unittest.TestCase):
    def setUp(self):
        self.store, self.clock = make_store(self)
        self.d = Deriver(self.store)
        self.d.on_user_message("s1", model="claude")

    def start(self, sid="s1", status=None, pid=None):
        self.d.on_tool_end(sid, "terminal", {"command": "sleep 1", "background": True},
                           json.dumps({"session_id": "proc_x", "pid": pid or os.getpid()}), status=status)

    def child(self):
        p = subprocess.Popen(["sleep", "30"], start_new_session=True)
        self.addCleanup(lambda: (p.poll() is None and p.kill(), p.wait()))
        return p

    def test_background_terminal_recorded(self):
        p = self.child()
        self.start(pid=p.pid)
        rows = self.store.processes_for("s1")
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["proc_id"], rows[0]["pid"], rows[0]["command"], rows[0]["state"]),
                         ("proc_x", p.pid, "sleep 1", "running"))
        self.assertEqual(rows[0]["pid_start"], procs.pid_start(p.pid))
        self.assertTrue(rows[0]["pid_start"])

    def test_sandbox_pid_of_unrelated_host_process_has_no_start(self):
        self.start(pid=1)  # a docker/ssh/modal in-sandbox pid that names an old host process (launchd/init)
        row = self.store.process("s1", "proc_x")
        self.assertEqual((row["pid"], row["state"]), (1, "running"))
        self.assertIsNone(row["pid_start"])

    def test_yielded_foreground_command_recorded(self):
        p = self.child()
        self.d.on_tool_end("s1", "terminal", {"command": "npm run dev"},
                           json.dumps({"status": "yielded_to_background", "session_id": "proc_y", "pid": p.pid,
                                       "exit_code": None, "error": None}))
        row = self.store.process("s1", "proc_y")
        self.assertEqual((row["command"], row["state"], row["pid_start"]), ("npm run dev", "running",
                                                                             procs.pid_start(p.pid)))

    def test_cwd_and_project_from_leading_cd_when_no_workdir(self):
        with mock.patch.object(procs, "project_of", return_value="demo") as project_of:
            self.d.on_tool_end("s1", "terminal", {"command": "cd /w/demo && uvicorn app", "background": True},
                               json.dumps({"session_id": "proc_cd", "pid": 1}))
        project_of.assert_called_once_with("/w/demo")
        row = self.store.processes_all(self.clock.t)[0]
        self.assertEqual((row["cwd"], row["project"]), ("/w/demo", "demo"))

    def test_leading_cd_wins_over_workdir(self):
        with mock.patch.object(procs, "project_of", return_value="other") as project_of:
            self.d.on_tool_end("s1", "terminal", {"command": "cd /other && x", "background": True, "workdir": "/w"},
                               json.dumps({"session_id": "proc_wd", "pid": 1}))
        project_of.assert_called_once_with("/other")
        row = self.store.processes_all(self.clock.t)[0]
        self.assertEqual((row["cwd"], row["project"]), ("/other", "other"))

    def test_workdir_kept_without_absolute_leading_cd(self):
        with mock.patch.object(procs, "project_of", return_value="w") as project_of:
            self.d.on_tool_end("s1", "terminal", {"command": "cd rel && x", "background": True, "workdir": "/w"},
                               json.dumps({"session_id": "proc_rel", "pid": 1}))
        project_of.assert_called_once_with("/w")
        self.assertEqual(self.store.processes_all(self.clock.t)[0]["cwd"], "/w")

    def test_project_recorded_from_cwd(self):
        with mock.patch.object(procs, "project_of", return_value="demo") as project_of:
            self.d.on_tool_end("s1", "terminal", {"command": "sleep 1", "background": True, "workdir": "/w/demo"},
                               json.dumps({"session_id": "proc_p", "pid": 1}))
        project_of.assert_called_once_with("/w/demo")
        self.assertEqual(self.store.processes_all(self.clock.t)[0]["project"], "demo")

    def test_failed_status_not_recorded(self):
        self.start(status="error")
        self.assertEqual(self.store.processes_for("s1"), [])

    def test_unknown_session_not_recorded(self):
        self.start(sid="ghost")
        self.assertEqual(self.store.processes_for("ghost"), [])

    def test_process_manage_exit_updates(self):
        self.start()
        self.d.on_tool_end("s1", "process_manage", {"action": "wait", "session_id": "proc_x"},
                           json.dumps({"status": "exited", "exit_code": 0}))
        row = self.store.process("s1", "proc_x")
        self.assertEqual((row["state"], row["exit_code"]), ("exited", 0))
        self.assertIsNotNone(row["ended_at"])

    def test_process_kill_stops(self):
        self.start()
        self.d.on_tool_end("s1", "process", {"action": "kill", "session_id": "proc_x"}, json.dumps({"success": True}))
        self.assertEqual(self.store.process("s1", "proc_x")["state"], "stopped")

    def test_notice_in_user_message_updates(self):
        self.start()
        h = hooks.make_hooks(lambda: self.d, resolve_session_key=lambda _k: None)
        h["pre_llm_call"](session_id="s1", turn_id="t2", user_message=NOTICE)
        row = self.store.process("s1", "proc_x")
        self.assertEqual((row["state"], row["exit_code"]), ("exited", 2))

    def test_pre_llm_call_return_unchanged_by_notice(self):
        self.start()
        h = hooks.make_hooks(lambda: self.d, resolve_session_key=lambda _k: None)
        with_notice = h["pre_llm_call"](session_id="s2", turn_id="t1", user_message=NOTICE)
        d2 = Deriver(make_store(self)[0])
        h2 = hooks.make_hooks(lambda: d2, resolve_session_key=lambda _k: None)
        self.assertEqual(with_notice, h2["pre_llm_call"](session_id="s2", turn_id="t1", user_message="hi"))

    def test_list_user_message_still_starts_the_turn(self):
        self.start()
        parts = [{"type": "text", "text": NOTICE}, {"type": "image_url", "image_url": {"url": "data:x"}}]
        h = hooks.make_hooks(lambda: self.d, resolve_session_key=lambda _k: None)
        got = h["pre_llm_call"](session_id="s3", turn_id="t1", user_message=parts)
        self.assertIsNotNone(self.store.get("s3"), "card created: on_user_message ran")
        d2 = Deriver(make_store(self)[0])
        h2 = hooks.make_hooks(lambda: d2, resolve_session_key=lambda _k: None)
        self.assertEqual(got, h2["pre_llm_call"](session_id="s3", turn_id="t1", user_message="hi"))
        self.assertIsNotNone(got)
        row = self.store.process("s1", "proc_x")  # the notice in the text part still ends the row
        self.assertEqual((row["state"], row["exit_code"]), ("exited", 2))

    def test_notice_failure_never_blocks_the_turn(self):
        h = hooks.make_hooks(lambda: self.d, resolve_session_key=lambda _k: None)
        with mock.patch.object(procs, "notices", side_effect=TypeError("boom")):
            got = h["pre_llm_call"](session_id="s4", turn_id="t1", user_message="hi")
        self.assertIsNotNone(self.store.get("s4"))
        d2 = Deriver(make_store(self)[0])
        h2 = hooks.make_hooks(lambda: d2, resolve_session_key=lambda _k: None)
        self.assertEqual(got, h2["pre_llm_call"](session_id="s4", turn_id="t1", user_message="hi"))

    def test_on_process_notices_tolerates_empty(self):
        self.start()
        self.d.on_process_notices("s1", "")
        self.d.on_process_notices("s1", None)
        self.assertEqual(self.store.process("s1", "proc_x")["state"], "running")

    def test_foreground_terminal_not_recorded(self):
        self.d.on_tool_end("s1", "terminal", {"command": "ls"}, json.dumps({"output": "a", "exit_code": 0}))
        self.assertEqual(self.store.processes_for("s1"), [])


_OLD_PROCESSES = """
CREATE TABLE IF NOT EXISTS session_processes (
    root_id TEXT, proc_id TEXT, pid INTEGER, pid_start TEXT, command TEXT, cwd TEXT,
    started_at REAL, ended_at REAL, exit_code INTEGER, state TEXT NOT NULL DEFAULT 'running',
    PRIMARY KEY (root_id, proc_id)
);
CREATE INDEX IF NOT EXISTS session_processes_recent ON session_processes (root_id, started_at);
"""


class Describe(unittest.TestCase):
    def test_uvicorn_line_from_this_project(self):
        cmd = "cd ~/x && unset PYTHONPATH; exec .venv/bin/python -m uvicorn app.main:app --port 8765"
        self.assertEqual(procs.describe(cmd, "is-basvuru-asistani"), "is-basvuru-asistani web sunucusu")

    def test_kinds(self):
        self.assertEqual(procs.describe("python -m pytest -q tests", "p"), "p testleri")
        self.assertEqual(procs.describe("pytest -x", "p"), "p testleri")
        self.assertEqual(procs.describe("node --test tests/a.mjs", "p"), "p testleri")
        self.assertEqual(procs.describe("npm test", "p"), "p testleri")
        self.assertEqual(procs.describe("gunicorn app:app", "p"), "p web sunucusu")
        self.assertEqual(procs.describe("flask run --port 5000", "p"), "p web sunucusu")
        self.assertEqual(procs.describe("python manage.py runserver", "p"), "p web sunucusu")
        self.assertEqual(procs.describe("npm run dev", "p"), "p geliştirme sunucusu")
        self.assertEqual(procs.describe("env NODE_ENV=dev npx vite --port 3000", "p"), "p geliştirme sunucusu")
        self.assertEqual(procs.describe("next dev", "p"), "p geliştirme sunucusu")
        self.assertEqual(procs.describe("celery -A app worker", "p"), "p arka plan işçisi")
        self.assertEqual(procs.describe("rq worker", "p"), "p arka plan işçisi")
        self.assertEqual(procs.describe("python bench.py --x", "Maskeleme"), "Maskeleme · bench.py")
        self.assertEqual(procs.describe("/usr/bin/tail -f log", "p"), "p · tail")

    def test_no_project_drops_prefix(self):
        self.assertEqual(procs.describe("sleep 30", ""), "sleep")
        self.assertEqual(procs.describe("python bench.py", ""), "bench.py")
        self.assertEqual(procs.describe("uvicorn app:app", ""), "Web sunucusu")
        self.assertEqual(procs.describe("pytest", ""), "Testler")

    def test_length_and_odd_input(self):
        self.assertLessEqual(len(procs.describe("uvicorn a", "x" * 200)), 80)
        self.assertNotIn("\n", procs.describe("python a.py\nmore", "p\nq"))
        self.assertEqual(procs.describe("", ""), "")
        self.assertEqual(procs.describe(None, "p"), "p")
        self.assertEqual(procs.describe("echo 'unbalanced", "p"), "p · echo")


class ProjectOf(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.dir = tempfile.mkdtemp()
        import shutil
        self.addCleanup(shutil.rmtree, self.dir, True)

    def test_git_repo_subdir_gives_repo_name(self):
        repo = os.path.join(self.dir, "my-repo")
        sub = os.path.join(repo, "a", "b")
        os.makedirs(sub)
        subprocess.run(["git", "init", "-q", repo], check=True)
        self.assertEqual(procs.project_of(sub), "my-repo")

    def test_non_git_dir_gives_basename(self):
        plain = os.path.join(self.dir, "plain-dir")
        os.makedirs(plain)
        self.assertEqual(procs.project_of(plain), "plain-dir")
        self.assertEqual(procs.project_of(plain + "/"), "plain-dir")
        self.assertEqual(procs.project_of(os.path.join(self.dir, "missing")), "missing")

    def test_none_or_empty(self):
        self.assertEqual(procs.project_of(None), "")
        self.assertEqual(procs.project_of(""), "")

    def test_git_failure_falls_back(self):
        with mock.patch.object(procs.subprocess, "run", side_effect=subprocess.TimeoutExpired("git", 2)):
            self.assertEqual(procs.project_of("/a/b/c"), "c")


class StoreAll(unittest.TestCase):
    def setUp(self):
        import tempfile
        self.dir = tempfile.mkdtemp()
        import shutil
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.path = os.path.join(self.dir, "data.db")

    def old_db(self):
        """A complete current database whose session_processes table is the previous version (no new columns)."""
        conn = sqlite3.connect(self.path)
        Store(conn)
        conn.close()
        raw = sqlite3.connect(self.path)
        raw.execute("DROP TABLE session_processes")
        raw.executescript(_OLD_PROCESSES)
        raw.execute("INSERT INTO session_processes (root_id, proc_id, pid, command, started_at, state) "
                    "VALUES ('s1', 'proc_old', 5, 'uvicorn a', 90000.0, 'running')")
        raw.commit()
        raw.close()

    def open(self):
        conn = sqlite3.connect(self.path, check_same_thread=False)
        self.addCleanup(conn.close)
        clock = Clock(100000.0)
        return Store(conn, now=clock), conn, clock

    def columns(self, conn):
        return {r[1] for r in conn.execute("PRAGMA table_info(session_processes)")}

    def test_columns_added_to_previous_schema(self):
        self.old_db()
        self.assertNotIn("description", self.columns(sqlite3.connect(self.path)))
        store, conn, _ = self.open()
        self.assertTrue({"description", "project"} <= self.columns(conn))
        rows = store.processes_all(100000.0)
        self.assertEqual([r["proc_id"] for r in rows], ["proc_old"])
        self.assertEqual((rows[0]["root_id"], rows[0]["description"], rows[0]["project"]), ("s1", None, None))

    def test_busy_open_keeps_readers_working_and_adds_columns_later(self):
        self.old_db()
        holder = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False)
        self.addCleanup(holder.close)
        holder.execute("BEGIN IMMEDIATE")
        started = time.monotonic()
        store, conn, _ = self.open()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertNotIn("description", self.columns(conn))
        rows = store.processes_all(100000.0)
        self.assertEqual((rows[0]["proc_id"], rows[0]["description"], rows[0]["project"]), ("proc_old", None, None))
        self.assertEqual(store.processes_for("s1")[0]["proc_id"], "proc_old")
        holder.rollback()
        store.ensure("s1")
        self.assertTrue(store.set_description("s1", "proc_old", "Web"))
        self.assertTrue({"description", "project"} <= self.columns(conn))
        self.assertEqual(store.processes_all(100000.0)[0]["description"], "Web")

    def test_record_stores_project(self):
        store, clock = make_store(self)
        store.ensure("s1")
        store.record_process("s1", dict(proc("proc_a"), project="demo"), "t")
        row = store.processes_all(clock.t)[0]
        self.assertEqual((row["root_id"], row["project"], row["description"]), ("s1", "demo", None))

    def test_set_description_only_for_own_session(self):
        store, _ = make_store(self)
        store.ensure("s1")
        store.ensure("s2")
        store.record_process("s1", proc("proc_a"), "t")
        self.assertFalse(store.set_description("s2", "proc_a", "hijack"))
        self.assertFalse(store.set_description("s1", "proc_missing", "x"))
        self.assertFalse(store.set_description("s1", "proc_a", "   "))
        self.assertTrue(store.set_description("s1", "proc_a", "  Ana\nsunucu  " + "x" * 200))
        desc = store.processes_all(0)[0]["description"]
        self.assertTrue(desc.startswith("Ana sunucu x"))
        self.assertLessEqual(len(desc), 80)
        self.assertNotIn("\n", desc)

    def test_processes_all_window_and_order(self):
        store, clock = make_store(self)
        store.ensure("s1")
        store.ensure("s2")
        clock.t = 1000.0
        store.record_process("s1", proc("proc_running_old"), "t")
        clock.t = 2000.0
        store.record_process("s2", proc("proc_ended_long_ago"), "t")
        store.record_process("s1", proc("proc_ended_recent"), "t")
        store.update_process("proc_ended_long_ago", "exited", 0)
        now = 2000.0 + 25 * 3600
        clock.t = now - 3600
        store.update_process("proc_ended_recent", "stopped")
        clock.t = now - 1800
        store.record_process("s2", proc("proc_new"), "t")
        rows = store.processes_all(now)
        self.assertEqual([r["proc_id"] for r in rows], ["proc_new", "proc_running_old", "proc_ended_recent"])
        self.assertEqual([r["root_id"] for r in rows], ["s2", "s1", "s1"])
        self.assertEqual(len(store.processes_all(now, limit=1)), 1)
        self.assertEqual([r["proc_id"] for r in store.processes_all(now, keep_s=60)],
                         ["proc_new", "proc_running_old"])

    def test_old_running_row_survives_limit(self):
        """Running rows are ordered first before LIMIT, so newer finished rows cannot push one out."""
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1000.0
        store.record_process("s1", proc("proc_running_old"), "t")
        for i in range(201):
            clock.t = 2000.0 + i
            store.record_process("s1", proc(f"proc_done_{i}"), "t")
            store.update_process(f"proc_done_{i}", "exited", 0)
        now = clock.t + 10
        ids = [r["proc_id"] for r in store.processes_all(now, limit=3)]
        self.assertEqual(ids[0], "proc_running_old")
        self.assertEqual(len(ids), 3)
        self.assertIn("proc_running_old", [r["proc_id"] for r in store.processes_all(now)])

    def test_running_without_pid_start_expires_after_keep(self):
        """A running row nobody can verify (no pid_start) is listed only within keep_s of its start."""
        store, clock = make_store(self)
        store.ensure("s1")
        clock.t = 1000.0
        store.record_process("s1", proc("proc_unverified"), None)
        store.record_process("s1", proc("proc_verified"), "t")
        now = 1000.0 + 25 * 3600
        ids = [r["proc_id"] for r in store.processes_all(now)]
        self.assertNotIn("proc_unverified", ids)
        self.assertIn("proc_verified", ids)
        self.assertIn("proc_unverified", [r["proc_id"] for r in store.processes_all(1000.0 + 3600)])


class NoteTool(unittest.TestCase):
    def setUp(self):
        self.store, self.clock = make_store(self)
        self.store.ensure("s1")
        self.store.ensure("s2")
        self.store.record_process("s1", proc("proc_a"), "t")
        self.call = lambda args, sid="s1": json.loads(tools.session_process_note(self.store, args, session_id=sid))

    def description(self, proc_id="proc_a"):
        return {r["proc_id"]: r["description"] for r in self.store.processes_all(0)}[proc_id]

    def test_writes_for_own_session(self):
        out = self.call({"proc_id": "proc_a", "description": "  İş Başvuru Asistanı\nweb arayüzü  "})
        self.assertEqual(out, {"ok": True, "proc_id": "proc_a", "description": "İş Başvuru Asistanı web arayüzü"})
        self.assertEqual(self.description(), "İş Başvuru Asistanı web arayüzü")

    def test_long_description_trimmed_to_limit(self):
        out = self.call({"proc_id": "proc_a", "description": "x" * 200})
        self.assertTrue(out["ok"])
        self.assertEqual(len(out["description"]), 80)
        self.assertEqual(out["description"], self.description())

    def test_foreign_or_missing_proc_refused(self):
        out = self.call({"proc_id": "proc_a", "description": "hijack"}, sid="s2")
        self.assertFalse(out["ok"])
        self.assertIn("proc_a", out["error"])
        self.assertIsNone(self.description())
        self.assertFalse(self.call({"proc_id": "proc_missing", "description": "x"})["ok"])

    def test_empty_or_missing_args_refused(self):
        for args in ({"proc_id": "proc_a", "description": "   "}, {"proc_id": "proc_a"}, {"description": "x"},
                     {"proc_id": "  ", "description": "x"}, {}):
            out = self.call(args)
            self.assertFalse(out["ok"], args)
            self.assertTrue(out["error"])
        self.assertIsNone(self.description())
        self.assertFalse(self.call({"proc_id": "proc_a", "description": "x"}, sid=None)["ok"])

    def test_schema(self):
        schema = tools.SCHEMAS["session_process_note"]
        self.assertIs(tools.HANDLERS["session_process_note"], tools.session_process_note)
        self.assertEqual(schema["name"], "session_process_note")
        self.assertEqual(schema["parameters"]["required"], ["proc_id", "description"])
        props = schema["parameters"]["properties"]
        self.assertEqual((props["proc_id"]["type"], props["description"]["type"]), ("string", "string"))
        self.assertEqual(props["description"]["description"],
                         "≤80 chars: what the process is for, e.g. 'İş Başvuru Asistanı web arayüzü'")


if __name__ == "__main__":
    unittest.main()
