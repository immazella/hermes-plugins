"""Background processes a session started (pure helpers; the deriver records them per session).

A process is started by ``terminal`` with ``background`` truthy, or by a foreground ``terminal`` command Hermes
moved to the background (``status: yielded_to_background``); the result carries ``session_id: proc_…`` and
``pid``. It ends through a ``process`` / ``process_manage`` result (``status: exited`` or a successful
``kill``) or through an ``[IMPORTANT: Background process …]`` completion notice injected into the chat.

Liveness is checked against the PID's start time (``ps -o lstart=``) so a reused PID is never mistaken for
the recorded process, and never signalled by ``stop``. A start time is recorded only for a PID that is the
agent's own child or started moments ago (``record_start``): sandbox backends (docker/ssh/modal) report an
in-sandbox PID that may name an unrelated host process.
"""

from __future__ import annotations

import os
import re
import shlex
import shutil
import signal
import subprocess
import time
from typing import Optional

START_TOOLS = ("terminal",)
MANAGE_TOOLS = ("process", "process_manage")
_TIMEOUT = 2
_RECENT_S = 10.0
_NOTICE = re.compile(  # only at the start of a line: a notice quoted mid-sentence ends nothing
    r"^\[IMPORTANT: Background process (\S+) ([^(\n]*?)\s*\(exit code (-?\d+|\?)", re.M
)


def _truthy(value) -> bool:
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return bool(value)


def started(tool_name: str, args: dict, parsed: dict) -> Optional[dict]:
    """``{proc_id, pid, command, cwd}`` when a background ``terminal`` start succeeded, else None."""
    if tool_name not in START_TOOLS or not isinstance(args, dict) or not isinstance(parsed, dict):
        return None
    if parsed.get("error"):
        return None
    if not _truthy(args.get("background")) and parsed.get("status") != "yielded_to_background":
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


def _message_text(message) -> str:
    """The text of a user message: a str, or a multimodal list of parts (str or ``{type: text, text: str}``)."""
    if isinstance(message, str):
        return message
    if not isinstance(message, list):
        return ""
    texts = [p if isinstance(p, str) else p.get("text") for p in message
             if isinstance(p, str) or (isinstance(p, dict) and p.get("type") == "text")]
    return "\n".join(t for t in texts if isinstance(t, str))


def notices(text) -> list:
    """``[(proc_id, state, exit_code)]`` from completion notices; watch-pattern / heartbeat notices yield nothing.

    ``text`` is the user message (a str or a list of content parts); anything else yields nothing."""
    out = []
    for m in _NOTICE.finditer(_message_text(text)):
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


def _ps_field(pid: int, field: str) -> str:
    try:
        r = subprocess.run(["ps", "-o", f"{field}=", "-p", str(int(pid))],
                           capture_output=True, text=True, timeout=_TIMEOUT)
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        return ""
    return r.stdout.strip()


def parent_pid(pid: int) -> Optional[int]:
    """The PID's parent PID, or None when it is not running."""
    out = _ps_field(pid, "ppid")
    return int(out) if out.isdigit() else None


def _etime_seconds(text: str) -> Optional[int]:
    """Seconds from ``ps -o etime=`` (``[[dd-]hh:]mm:ss``; macOS and Linux), None when unparsable."""
    text = (text or "").strip()
    days, _, clock = text.rpartition("-")
    parts = clock.split(":")
    if not text or len(parts) not in (2, 3) or not all(p.isdigit() for p in parts) or (days and not days.isdigit()):
        return None
    secs = 0
    for p in parts:
        secs = secs * 60 + int(p)
    return secs + int(days or 0) * 86400


def started_recently(pid: int, within: float = _RECENT_S) -> bool:
    """True when the PID runs and started at most ``within`` seconds ago."""
    secs = _etime_seconds(_ps_field(pid, "etime"))
    return secs is not None and secs <= within


def record_start(pid: int) -> Optional[str]:
    """``pid_start`` to record for a just-started process, or None when the PID cannot be ours.

    Only the agent's own child, or a PID that started moments ago, is trusted: a sandbox backend's in-sandbox
    PID may name an old, unrelated host process, which must never be shown running or stopped."""
    start = pid_start(pid)
    if start is None:
        return None
    if parent_pid(pid) == os.getpid() or started_recently(pid):
        return start
    return None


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


DESCRIPTION_LIMIT = 80
_SETUP_WORDS = ("cd", "unset", "export", "source", ".", "set", "pushd")
_PREFIX_WORDS = ("exec", "nohup", "time", "command")
_ASSIGN = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
_PYTHON = re.compile(r"^python(\d+(\.\d+)?)?$")
_KINDS = {"web": "web sunucusu", "dev": "geliştirme sunucusu", "test": "testleri", "worker": "arka plan işçisi"}
_KINDS_BARE = {"web": "Web sunucusu", "dev": "Geliştirme sunucusu", "test": "Testler", "worker": "Arka plan işçisi"}


def one_line(text, limit: int = DESCRIPTION_LIMIT) -> str:
    """``text`` on one line with collapsed whitespace, at most ``limit`` characters (``…`` when cut)."""
    text = " ".join(str(text or "").split())
    return text if len(text) <= limit else text[:limit - 1].rstrip() + "…"


def project_of(cwd: Optional[str]) -> str:
    """The name of the git repository holding ``cwd``, else the folder's name, else ``""``; never raises."""
    if not isinstance(cwd, str) or not cwd.strip():
        return ""
    path = os.path.expanduser(cwd.strip())
    try:
        r = subprocess.run(["git", "-C", path, "rev-parse", "--show-toplevel"],
                           capture_output=True, text=True, timeout=_TIMEOUT)
        top = r.stdout.strip() if r.returncode == 0 else ""
        if top:
            return os.path.basename(top.rstrip("/\\")) or top
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return os.path.basename(path.rstrip("/\\"))


def leading_cd(command) -> Optional[str]:
    """The directory of a leading ``cd <dir>`` (``cd /w/app && uvicorn …``) when it is absolute or ``~``-based,
    else None — agents often launch as ``cd <dir> && …`` without ``workdir``. Relative paths, ``$VAR`` paths and
    ``cd`` later in the command are ignored; never raises."""
    if not isinstance(command, str):
        return None
    first = re.split(r"&&|\|\||;|\n|\|", command, maxsplit=1)[0]
    try:
        words = shlex.split(first)
    except ValueError:
        return None
    if len(words) != 2 or words[0] != "cd":
        return None
    path = os.path.expanduser(words[1]) if words[1].startswith("~") else words[1]
    return path if os.path.isabs(path) else None


def _words(command: str) -> list:
    """The words of the command that does the work: setup segments (``cd … &&``, ``unset …;``) and prefixes
    (``exec``, ``env VAR=…``, ``VAR=…``) are skipped; a word's directory (``.venv/bin/``) is dropped."""
    for segment in re.split(r"&&|\|\||;|\n|\|", command):
        try:
            words = shlex.split(segment)
        except ValueError:
            words = segment.split()
        while words and (words[0] in _PREFIX_WORDS or words[0] == "env" or _ASSIGN.match(words[0])):
            words = words[1:]
        if not words or words[0] in _SETUP_WORDS:
            continue
        return [os.path.basename(words[0]) or words[0]] + words[1:]
    return []


def _kind(words: list) -> Optional[str]:
    first, rest = words[0], words[1:]
    module = rest[1] if _PYTHON.match(first) and len(rest) > 1 and rest[0] == "-m" else None
    if first in ("npx", "pnpx", "bunx") and rest:
        first, rest = os.path.basename(rest[0]), rest[1:]
    name = module or first
    if name in ("uvicorn", "gunicorn", "hypercorn", "daphne") or (name == "flask" and "run" in words) \
            or (any(w.endswith("manage.py") for w in words) and "runserver" in words):
        return "web"
    if name == "vite" or (name == "next" and "dev" in rest) or \
            (name in ("npm", "pnpm", "yarn", "bun") and rest[:2] == ["run", "dev"]) or \
            (name in ("pnpm", "yarn", "bun") and rest[:1] == ["dev"]):
        return "dev"
    if name in ("pytest", "unittest", "jest", "vitest") or (name == "node" and "--test" in rest) or \
            (name in ("npm", "pnpm", "yarn", "bun") and (rest[:1] == ["test"] or rest[:2] == ["run", "test"])):
        return "test"
    if name in ("celery", "rq") or "worker" in words:
        return "worker"
    return None


def describe(command, project: str) -> str:
    """A one-line description of a background command when the agent gave none (≤ 80 characters)."""
    project = one_line(project)
    words = _words(command) if isinstance(command, str) else []
    if not words:
        return one_line(project)
    kind = _kind(words)
    if kind:
        return one_line(f"{project} {_KINDS[kind]}" if project else _KINDS_BARE[kind])
    detail = words[0]
    if _PYTHON.match(detail) and len(words) > 1 and words[1].endswith(".py"):
        detail = os.path.basename(words[1])
    return one_line(f"{project} · {detail}" if project else detail)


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
