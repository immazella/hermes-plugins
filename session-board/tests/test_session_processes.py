"""Session processes: background processes the agent started (terminal background=true) per session."""

import os
import re
import subprocess
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import procs  # noqa: E402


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

    def test_managed_exit_and_kill(self):
        self.assertEqual(procs.managed("process_manage", {"action": "wait", "session_id": "proc_a"},
                                       {"status": "exited", "exit_code": 0}), ("proc_a", "exited", 0))
        self.assertEqual(procs.managed("process", {"action": "kill", "session_id": "proc_a"}, {"success": True}),
                         ("proc_a", "stopped", None))
        self.assertIsNone(procs.managed("process", {"action": "poll", "session_id": "proc_a"}, {"status": "running"}))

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


if __name__ == "__main__":
    unittest.main()
