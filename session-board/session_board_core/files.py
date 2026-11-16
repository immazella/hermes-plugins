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
_MEDIA = re.compile(r"MEDIA:[^\S\n]*")
_QUOTED = re.compile(r"""`([^`\n]+)`|"([^"\n]+)"|'([^'\n]+)'""")
_TRAILING = " \t`'\"*_)]}.,;:!?"


def _real(path: str) -> str:
    """Fully resolved (symlinks too), like Hermes reports written paths — so one file is one row."""
    return os.path.realpath(path)


def _absolute(path) -> Optional[str]:
    if not isinstance(path, str) or not path.strip():
        return None
    path = os.path.expanduser(path.strip())
    return _real(path) if os.path.isabs(path) else None


def resolve_arg(path, task_id: Optional[str] = None) -> Optional[str]:
    """A tool's ``path`` argument resolved the way Hermes resolves it. Relative paths need the task's cwd, which only
    Hermes knows: its resolver is used when importable (the plugin runs in the agent process); otherwise None."""
    absolute = _absolute(path)
    if absolute or not isinstance(path, str) or not path.strip():
        return absolute
    try:
        from tools.file_tools_paths import _resolve_path_for_task  # Hermes internal; optional
        return _real(str(_resolve_path_for_task(path.strip(), task_id or "default")))
    except Exception:  # noqa: BLE001
        return None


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


def pre_existing(tool_name: str, args: dict, task_id: Optional[str] = None) -> Optional[tuple[str, bool]]:
    """Before a write: ``(resolved_path, existed)``; None when the path cannot be resolved."""
    if tool_name not in WRITE_TOOLS:
        return None
    path = resolve_arg((args or {}).get("path"), task_id)
    return (path, os.path.exists(path)) if path else None


def _existing_file(raw: str) -> Optional[str]:
    path = _absolute(raw.strip().rstrip(_TRAILING)) if raw else None
    return path if path and os.path.isfile(path) else None


def media_paths(text: str) -> list[str]:
    """Existing files named after ``MEDIA:`` in a reply (Hermes' delivery forms: optional space after the colon,
    quotes / backticks, emphasis, several tags on a line, paths with spaces). A path is taken only when it is an
    existing file; for unquoted paths the longest whitespace-bounded prefix that is one wins."""
    out: list[str] = []
    text = text or ""
    for match in _MEDIA.finditer(text):
        end = text.find("\n", match.end())
        rest = text[match.end():end if end >= 0 else len(text)]
        nxt = rest.find("MEDIA:")
        if nxt >= 0:
            rest = rest[:nxt]
        chosen = None
        quoted = _QUOTED.match(rest)
        if quoted:
            chosen = _existing_file(next(g for g in quoted.groups() if g))
        else:
            cuts = [m.start() for m in re.finditer(r"\s", rest)] + [len(rest)]
            for cut in reversed(cuts):
                chosen = _existing_file(rest[:cut])
                if chosen:
                    break
        if chosen and chosen not in out:
            out.append(chosen)
    return out
