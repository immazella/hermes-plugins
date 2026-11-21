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

from session_board_core import hooks, procs  # noqa: E402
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


if __name__ == "__main__":
    unittest.main()
