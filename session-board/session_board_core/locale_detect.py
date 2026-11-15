"""The computer's system language for the UI's Auto setting: ``'tr'`` or ``'en'``.

Order: macOS ``defaults read -g AppleLanguages`` (first entry) → ``AppleLocale`` → env ``LC_ALL`` / ``LC_MESSAGES`` /
``LANG`` (``C``, ``POSIX``, ``C.UTF-8`` ignored) → Python ``locale.getlocale()``. ``tr*`` → ``'tr'``, anything else
(or nothing found) → ``'en'``. Cached for the process; the subprocess has a 2 s timeout; never raises.
"""

from __future__ import annotations

import locale
import os
import re
import subprocess
import sys
import threading
from typing import Callable, Mapping, Optional

TIMEOUT_S = 2
_IGNORED = {"c", "posix", "c.utf-8", "c.utf8"}
_TAG = re.compile(r"[A-Za-z]{2,3}(?:[-_@.][A-Za-z0-9=]+)*")

_lock = threading.Lock()
_cached: Optional[str] = None


def run_defaults(args: list[str]) -> str:
    return subprocess.run(args, capture_output=True, text=True, timeout=TIMEOUT_S, check=True).stdout


def _code(tag: Optional[str]) -> Optional[str]:
    tag = (tag or "").strip().strip("\"'")
    if not tag or tag.lower() in _IGNORED:
        return None
    return "tr" if tag.lower().startswith("tr") else "en"


def _first_language(text: str) -> Optional[str]:
    body = text.strip()
    if body.startswith("("):
        body = body[1:body.rfind(")")] if ")" in body else body[1:]
    match = _TAG.search(body)
    return match.group(0) if match else None


def detect(*, runner: Callable[[list[str]], str] = run_defaults, env: Optional[Mapping[str, str]] = None,
           getlocale: Callable[[], tuple] = locale.getlocale, platform: str = sys.platform) -> str:
    """Uncached detection with injectable sources (tests)."""
    env = os.environ if env is None else env
    if platform == "darwin":
        for key, parse in (("AppleLanguages", _first_language), ("AppleLocale", lambda t: t.strip())):
            try:
                code = _code(parse(runner(["defaults", "read", "-g", key]) or ""))
            except Exception:  # noqa: BLE001 — missing key, timeout, no `defaults` binary
                code = None
            if code:
                return code
    for key in ("LC_ALL", "LC_MESSAGES", "LANG"):
        code = _code(env.get(key))
        if code:
            return code
    try:
        code = _code((getlocale() or (None,))[0])
    except Exception:  # noqa: BLE001
        code = None
    return code or "en"


def _detect_default() -> str:
    return detect()


def system_language() -> str:
    global _cached
    with _lock:
        if _cached is None:
            try:
                value = _detect_default()
                _cached = value if value in ("tr", "en") else "en"
            except Exception:  # noqa: BLE001
                _cached = "en"
        return _cached


def reset_cache() -> None:
    global _cached
    with _lock:
        _cached = None
