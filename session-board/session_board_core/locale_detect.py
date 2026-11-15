"""The computer's system language for the UI's Auto setting: ``'tr'``, ``'en'`` or ``None`` (unknown).

Order: macOS ``/usr/bin/defaults read -g AppleLanguages`` (first entry) → ``AppleLocale`` → env ``LC_ALL`` /
``LC_MESSAGES`` / ``LANG`` (``C``, ``POSIX``, ``C.UTF-8``, ``POSIX.UTF-8`` ignored) → Python ``locale.getlocale()``.
``tr*`` / ``Turkish*`` (Windows ``Turkish_Türkiye``) → ``'tr'``, any other usable value → ``'en'``; nothing usable →
``None`` (the desktop then falls back to the app locale). Cached for the process (``None`` too); the subprocess has a
2 s timeout and no stdin; never raises.
"""

from __future__ import annotations

import locale
import os
import re
import subprocess
import sys
import threading
from typing import Any, Callable, Mapping, Optional

TIMEOUT_S = 2
DEFAULTS = "/usr/bin/defaults"  # absolute: never a `defaults` found first on PATH
_IGNORED = {"c", "posix"}  # compared without the ".UTF-8" / "@modifier" part
_TAG = re.compile(r"[A-Za-z]{2,3}(?:[-_@.][A-Za-z0-9=]+)*")

_lock = threading.Lock()
_UNSET: Any = object()
_cached: Any = _UNSET


def run_defaults(args: list[str]) -> str:
    return subprocess.run(args, capture_output=True, text=True, timeout=TIMEOUT_S, check=True,
                          stdin=subprocess.DEVNULL).stdout


def _code(tag: Optional[str]) -> Optional[str]:
    tag = (tag or "").strip().strip("\"'").strip()
    base = re.split(r"[.@]", tag, maxsplit=1)[0].strip().lower()
    if not base or base in _IGNORED:
        return None
    return "tr" if base.startswith("tr") or base.startswith("turkish") else "en"


def _first_language(text: str) -> Optional[str]:
    body = text.strip()
    if body.startswith("("):
        body = body[1:body.rfind(")")] if ")" in body else body[1:]
    match = _TAG.search(body)
    return match.group(0) if match else None


def detect(*, runner: Callable[[list[str]], str] = run_defaults, env: Optional[Mapping[str, str]] = None,
           getlocale: Callable[[], tuple] = locale.getlocale, platform: str = sys.platform) -> Optional[str]:
    """Uncached detection with injectable sources (tests)."""
    env = os.environ if env is None else env
    if platform == "darwin":
        for key, parse in (("AppleLanguages", _first_language), ("AppleLocale", lambda t: t.strip())):
            try:
                code = _code(parse(runner([DEFAULTS, "read", "-g", key]) or ""))
            except Exception:  # noqa: BLE001 — missing key, timeout, no `defaults` binary
                code = None
            if code:
                return code
    for key in ("LC_ALL", "LC_MESSAGES", "LANG"):
        code = _code(env.get(key))
        if code:
            return code
    try:
        return _code((getlocale() or (None,))[0])
    except Exception:  # noqa: BLE001
        return None


def _detect_default() -> Optional[str]:
    return detect()


def system_language() -> Optional[str]:
    global _cached
    with _lock:
        if _cached is _UNSET:
            try:
                value = _detect_default()
                _cached = value if value in ("tr", "en") else None
            except Exception:  # noqa: BLE001
                _cached = None
        return _cached


def reset_cache() -> None:
    global _cached
    with _lock:
        _cached = _UNSET
