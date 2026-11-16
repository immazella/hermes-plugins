"""Which files a tool call or a reply produced (pure helpers; the deriver records them per session).

Paths come from the tool *result* first (Hermes reports the absolute ``resolved_path`` / ``files_modified`` /
``files_created``), so a relative ``path`` argument never ends up in the list. ``MEDIA:`` paths come from the
assistant's final reply.
"""

from __future__ import annotations

import os
import re
from typing import Optional

WRITE_TOOLS = ("write_file", "patch")
_MEDIA = re.compile(r"MEDIA:(\S[^\n]*)")
_TRAILING = " \t`'\")].,;:!?"


def _absolute(path) -> Optional[str]:
    if not isinstance(path, str) or not path.strip():
        return None
    path = os.path.expanduser(path.strip())
    return os.path.normpath(path) if os.path.isabs(path) else None


def written_paths(tool_name: str, args: dict, parsed: dict) -> list[tuple[str, Optional[bool]]]:
    """``(absolute_path, created_flag)`` for a successful write; ``created_flag`` True only when the result lists
    the path under ``files_created``. Empty for failed / no-op calls."""
    if tool_name not in WRITE_TOOLS or not isinstance(parsed, dict):
        return []
    if parsed.get("error") or parsed.get("success") is False or parsed.get("no_change"):
        return []
    out: dict[str, Optional[bool]] = {}
    for key, flag in (("files_created", True), ("files_modified", None), ("resolved_path", None)):
        value = parsed.get(key)
        for raw in (value if isinstance(value, list) else [value]):
            path = _absolute(raw)
            if path and path not in out:
                out[path] = flag
    if not out:
        path = _absolute((args or {}).get("path"))
        if path:
            out[path] = None
    return list(out.items())


def pre_existing(tool_name: str, args: dict) -> Optional[tuple[str, bool]]:
    """Before a write: ``(absolute_path, existed)`` when the ``path`` argument is absolute (or ``~``)."""
    if tool_name not in WRITE_TOOLS:
        return None
    path = _absolute((args or {}).get("path"))
    return (path, os.path.exists(path)) if path else None


def media_paths(text: str) -> list[str]:
    """Absolute paths after ``MEDIA:`` in a reply. The rest of the line is taken when it names an existing file
    (paths may contain spaces); otherwise the first word, if absolute."""
    out: list[str] = []
    for match in _MEDIA.finditer(text or ""):
        rest = match.group(1).rstrip(_TRAILING)
        candidates = [rest, rest.split()[0].rstrip(_TRAILING) if rest.split() else ""]
        chosen = None
        for raw in candidates:
            path = _absolute(raw)
            if path and os.path.exists(path):
                chosen = path
                break
        if chosen is None:
            chosen = _absolute(candidates[1])
        if chosen and chosen not in out:
            out.append(chosen)
    return out
