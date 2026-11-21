"""Background processes a session started (pure helpers; the deriver records them per session).

A process is started by ``terminal`` with ``background`` truthy (the result carries ``session_id: proc_…``
and ``pid``). It ends through a ``process`` / ``process_manage`` result (``status: exited`` or a successful
``kill``) or through an ``[IMPORTANT: Background process …]`` completion notice injected into the chat.

Liveness is checked against the PID's start time (``ps -o lstart=``) so a reused PID is never mistaken for
the recorded process, and never signalled by ``stop``.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import time
from typing import Optional

START_TOOLS = ("terminal",)
MANAGE_TOOLS = ("process", "process_manage")
_TIMEOUT = 2
_NOTICE = re.compile(
    r"\[IMPORTANT: Background process (\S+) ([^(\n]*?)\s*\(exit code (-?\d+|\?)"
)


def _truthy(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def started(tool_name: str, args: dict, parsed: dict) -> Optional[dict]:
    """``{proc_id, pid, command, cwd}`` when a background ``terminal`` start succeeded, else None."""
    if tool_name not in START_TOOLS or not isinstance(args, dict) or not isinstance(parsed, dict):
        return None
    if not _truthy(args.get("background")) or parsed.get("error"):
        return None
    proc_id, pid = parsed.get("session_id"), parsed.get("pid")
    if not isinstance(proc_id, str) or not proc_id.startswith("proc_"):
        return None
    if not isinstance(pid, int) or isinstance(pid, bool):
        return None
    return {
        "proc_id": proc_id,
        "pid": pid,
        "command": args.get("command"),
        "cwd": args.get("workdir") or parsed.get("cwd") or None,
    }


def managed(tool_name: str, args: dict, parsed: dict) -> Optional[tuple]:
    """``(proc_id, state, exit_code)`` for a process-management result that ended the process, else None."""
    if tool_name not in MANAGE_TOOLS or not isinstance(args, dict) or not isinstance(parsed, dict):
        return None
    proc_id = args.get("session_id")
    if not isinstance(proc_id, str) or not proc_id:
        return None
    if parsed.get("status") in ("exited", "already_exited"):  # already_exited: a kill after the process ended
        code = parsed.get("exit_code")
        return (proc_id, "exited", code if isinstance(code, int) and not isinstance(code, bool) else None)
    if args.get("action") == "kill" and not parsed.get("error"):
        return (proc_id, "stopped", None)
    return None


def notices(text: str) -> list:
    """``[(proc_id, state, exit_code)]`` from completion notices; watch-pattern / heartbeat notices yield nothing."""
    out = []
    for m in _NOTICE.finditer(text or ""):
        state = "stopped" if m.group(2).startswith("terminated") else "exited"
        code = None if m.group(3) == "?" else int(m.group(3))
        out.append((m.group(1), state, code))
    return out


def pid_start(pid: int) -> Optional[str]:
    """The PID's start time as ``ps -o lstart=`` prints it, or None when it is not running.

    ``stat`` is read too: macOS still prints a zombie's (exited, unreaped) start time, which must count as dead.
    """
    try:
        r = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(int(pid))],
                           capture_output=True, text=True, timeout=_TIMEOUT)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return None
    parts = r.stdout.strip().split(None, 1)
    if len(parts) < 2 or parts[0].startswith("Z"):
        return None
    return parts[1].strip() or None


def alive(pid: Optional[int], start: Optional[str]) -> bool:
    """True only when ``pid`` runs and is the same process that started at ``start``."""
    if pid is None or start is None:
        return False
    current = pid_start(pid)
    return bool(current) and current == start


def _children(pid: int) -> list:
    r = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True, timeout=_TIMEOUT)
    return [int(x) for x in r.stdout.split() if x.isdigit()]


def listening_ports(pid: int) -> list:
    """Sorted TCP ports in LISTEN state owned by ``pid`` or its descendants; ``[]`` on any failure."""
    try:
        if not shutil.which("lsof"):
            return []
        pids, queue = [], [int(pid)]
        while queue and len(pids) < 256:
            p = queue.pop()
            if p in pids:
                continue
            pids.append(p)
            if shutil.which("pgrep"):
                queue.extend(_children(p))
        r = subprocess.run(["lsof", "-nP", "-a", "-p", ",".join(map(str, pids)), "-iTCP", "-sTCP:LISTEN", "-Fn"],
                           capture_output=True, text=True, timeout=_TIMEOUT)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return []
    ports = set()
    for line in r.stdout.splitlines():
        if line.startswith("n") and ":" in line:
            tail = line.rsplit(":", 1)[1]
            if tail.isdigit():
                ports.add(int(tail))
    return sorted(ports)


def _signal(pid: int, sig: int, group: bool) -> None:
    try:
        if group:
            os.killpg(pid, sig)
        else:
            os.kill(pid, sig)
    except ProcessLookupError:
        pass


def stop(pid: int, start: str, grace: float = 5.0) -> str:
    """SIGTERM the process (its group when it leads one), SIGKILL after ``grace`` s; ``"stopped"``.

    Raises ProcessLookupError when ``pid`` is not the recorded, still running process.
    """
    if not alive(pid, start):
        raise ProcessLookupError(pid)
    try:
        group = os.getpgid(pid) == pid
    except ProcessLookupError:
        raise
    except OSError:
        group = False
    _signal(pid, signal.SIGTERM, group)
    deadline = time.monotonic() + max(0.0, grace)
    while time.monotonic() < deadline:
        if not alive(pid, start):
            return "stopped"
        time.sleep(0.1)
    if alive(pid, start):
        _signal(pid, signal.SIGKILL, group)
    return "stopped"
