"""Tool call → readable activity ("test yazıyor: test_api.py"), test output → result. Pure; no Hermes dependency.

Privacy: at most the first two (meaningful) words of a command and only the base name of a file are kept; words
containing ``=`` or token/key/secret/password/bearer/authorization are never written.

Stored identifiers: the ``verb`` strings produced here (e.g. "test yazıyor", "okuyor", "araç: <name>"), the
``kind`` values and the group ids in ``GROUPS`` are persisted in ``data.db`` and mapped to the active language by
the desktop UI. They are Turkish data keys — do not translate them.
"""

from __future__ import annotations

import difflib
import os
import posixpath
import re
from typing import Any, Optional
from urllib.parse import urlparse

TARGET_LIMIT = 40

_SECRET = re.compile(r"token|secret|passw|bearer|authoriz|api[_-]?key|credential|cookie|"
                     r"\bkey\b|[-_]key\b|\bpass\b|[-_]pass\b|[-_]pw\b|\bpw\b", re.IGNORECASE)
_USERINFO = re.compile(r"(\w[\w+.-]*://)[^/@\s]+@")
_SKIP_PREFIX = {"sudo", "env", "exec", "time", "nohup", "command"}
_CODE_EXT = {
    "py", "js", "mjs", "cjs", "ts", "tsx", "jsx", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs",
    "rb", "php", "sh", "bash", "zsh", "sql", "vue", "svelte", "lua", "dart", "scala", "m", "mm", "r", "jl", "ex", "exs",
}
_DOC_EXT = {"md", "markdown", "txt", "rst", "adoc"}
_CONFIG_EXT = {"json", "jsonc", "yaml", "yml", "toml", "ini", "cfg", "conf", "plist", "lock"}
_UI_EXT = {"css", "scss", "sass", "less", "html", "htm", "svg"}

_BUILD = re.compile(r"(^|\s)(npm|pnpm|yarn|bun)\s+(run\s+)?build\b|\btsc\b|\bwebpack\b|\bvite\s+build\b|^make\b|"
                    r"\bcargo\s+build\b|\bgo\s+build\b|\bpython3?\s+-m\s+build\b|"
                    r"\b(?:docker|podman)(?:\s+compose)?\s+build\b|\bdocker-compose\s+build\b")
_INSTALL = re.compile(r"\b(pip3?|uv\s+pip|npm|pnpm|yarn|bun|brew|apt(-get)?|cargo|poetry|gem|go)\s+(install|add|i|get)\b")
_START = re.compile(r"\b(uvicorn|gunicorn|hypercorn|flask\s+run|runserver|serve)\b|"
                    r"\b(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|preview)\b|^vite\b|\bstreamlit\s+run\b")


def _secret(word: str) -> bool:
    return "=" in word or bool(_SECRET.search(word))


def _clip(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def sanitize(text: Any, limit: int = TARGET_LIMIT) -> str:
    """Free text (query, pattern): a secret-looking word AND the word after it are dropped; user:password@ in URLs is
    removed."""
    words = [_USERINFO.sub(r"\1", w.strip("'\"")) for w in str(text or "").split()]
    kept, skip = [], False
    for w in words:
        if skip:
            skip = False
            continue
        if _secret(w):
            skip = True
            continue
        if w:
            kept.append(w)
    return _clip(" ".join(kept), limit)


def _name(path: Any) -> str:
    return posixpath.basename(str(path or "").replace("\\", "/").rstrip("/"))


def edit_verb(path: str) -> str:
    """File path → stored edit verb (stored identifier / UI maps this text; do not translate)."""
    p = "/" + str(path or "").replace("\\", "/").lstrip("/").lower()
    name = posixpath.basename(p)
    ext = name.rsplit(".", 1)[-1] if "." in name.lstrip(".") else ""
    if (any(seg in p for seg in ("/tests/", "/test/", "/__tests__/")) or name.startswith("test_")
            or re.search(r"_test\.[a-z0-9]+$", name) or re.search(r"\.(test|spec)\.[a-z0-9]+$", name)):
        return "test yazıyor"
    if "/docs/" in p and "/plans/" in p:
        return "plan yazıyor"
    if ("/docs/" in p and "/specs/" in p) or ("design" in name and ext in _DOC_EXT):
        return "tasarım yazıyor"
    if ext in _DOC_EXT or name.startswith("readme"):
        return "doküman yazıyor"
    if ext in _CONFIG_EXT or name.startswith(".env") or name in ("dockerfile", "makefile", ".gitignore"):
        return "ayar yazıyor"
    if ext in _UI_EXT:
        return "arayüz yazıyor"
    if ext in _CODE_EXT:
        return "kod yazıyor"
    return "dosya yazıyor"


def _heredoc_delim(text: str, i: int) -> tuple[Optional[str], int]:
    """Read the heredoc delimiter when ``text[i:i+2] == '<<'`` (``<<EOF``, ``<<-'EOF'``, ``<<\\EOF``)."""
    j = i + 2
    if j < len(text) and text[j] == "-":
        j += 1
    while j < len(text) and text[j] in " \t":
        j += 1
    if j < len(text) and text[j] == "\\":
        j += 1
    quote = text[j] if j < len(text) and text[j] in "'\"" else ""
    j += 1 if quote else 0
    m = re.match(r"[A-Za-z_][A-Za-z0-9_]*", text[j:])
    if not m:
        return None, i + 2
    j += m.end()
    if quote and j < len(text) and text[j] == quote:
        j += 1
    return m.group(0), j


def split_command(command: str) -> list[str]:
    """Split a shell command into segments: ``&& || ; | \\n`` only outside quotes; ``\\⏎`` continuation lines are
    joined; heredoc bodies (data) are dropped; ``<<<`` and ``$(( a << b ))`` are not heredocs."""
    text = re.sub(r"\\\r?\n", " ", str(command or ""))
    parts: list[str] = []
    buf: list[str] = []
    quote = ""
    arith = 0
    pending: list[str] = []
    i, n = 0, len(text)

    def cut():
        seg = "".join(buf).strip()
        if seg:
            parts.append(seg)
        buf.clear()

    while i < n:
        ch = text[i]
        if quote:
            if ch == "\\" and quote == '"' and i + 1 < n:
                buf.append(text[i:i + 2])
                i += 2
                continue
            if ch == quote:
                quote = ""
            buf.append(ch)
            i += 1
            continue
        if ch in "'\"":
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if text.startswith("$((", i):
            arith += 1
            buf.append("$((")
            i += 3
            continue
        if arith and text.startswith("))", i):
            arith -= 1
            buf.append("))")
            i += 2
            continue
        if not arith and text.startswith("<<", i) and not text.startswith("<<<", i) and (i == 0 or text[i - 1] != "<"):
            delim, j = _heredoc_delim(text, i)
            if delim:
                pending.append(delim)
                buf.append(text[i:j])
                i = j
                continue
        if ch == "\n":
            cut()
            i += 1
            for delim in pending:  # skip body lines up to the delimiter
                while i < n:
                    eol = text.find("\n", i)
                    line = text[i:] if eol < 0 else text[i:eol]
                    i = n if eol < 0 else eol + 1
                    if line.strip() == delim:
                        break
            pending.clear()
            continue
        if text.startswith("&&", i) or text.startswith("||", i):
            cut()
            i += 2
            continue
        if ch in ";|":
            cut()
            i += 1
            continue
        buf.append(ch)
        i += 1
    cut()
    return parts


def strip_heredocs(command: str) -> str:
    """Backward compatibility: the command with heredoc bodies removed (segments one per line)."""
    return "\n".join(split_command(command))


def _mask_quotes(segment: str) -> str:
    """Blank out quoted text (commit messages, -c code) so it never matches a test pattern."""
    return re.sub(r"'[^']*'|\"(?:\\.|[^\"\\])*\"", lambda m: m.group(0)[0] + " " * (len(m.group(0)) - 2) + m.group(0)[0],
                  segment)


def _segments(command: str) -> list[str]:
    return [s for s in split_command(command) if not re.match(r"^(cd|source|\.|export|set|PY=)\b", s)]


def is_test_command(command: str, test_patterns: list[str]) -> bool:
    return any(re.search(p, _mask_quotes(seg)) for seg in split_command(command) for p in test_patterns)


def _head(segment: str) -> str:
    """First two raw words of a command (three for ``python -m x``). Leading ``VAR=`` and sudo/env are skipped; it
    STOPS at a secret-looking word (the next word is not pulled forward, so the value cannot leak)."""
    words = [_USERINFO.sub(r"\1", w.strip("'\"")) for w in segment.split()]
    words = [w for w in words if w]
    while words and ("=" in words[0] or words[0] in _SKIP_PREFIX):
        words.pop(0)
    take = 3 if len(words) > 2 and words[1] == "-m" else 2
    kept = []
    for w in words[:take]:
        if _secret(w):
            break
        kept.append(w)
    return _clip(" ".join(kept), TARGET_LIMIT)


_FILTERS = {"head", "tail", "grep", "egrep", "rg", "sort", "uniq", "wc", "cut", "tr", "less", "more", "jq", "column",
            "sleep", "true", "echo", "xargs", "tee", "awk"}
_GIT_OPT_WITH_ARG = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"}


def _git_verb(segment: str) -> Optional[str]:
    """``git [global options] <subcommand>`` → ``git <subcommand>`` (``-C path``, ``--no-pager`` are skipped)."""
    words = [w.strip("'\"") for w in segment.split()]
    while words and ("=" in words[0] or words[0] in _SKIP_PREFIX):
        words.pop(0)
    if not words or words[0] != "git":
        return None
    k = 1
    while k < len(words) and words[k].startswith("-"):
        k += 2 if words[k] in _GIT_OPT_WITH_ARG else 1
    sub = words[k] if k < len(words) else ""
    return f"git {sub}" if re.fullmatch(r"[a-z][a-z-]*", sub) else "git"


def _command(command: str, test_patterns: list[str]) -> dict:
    # verbs below are stored identifiers / UI maps this text; do not translate
    segments = _segments(command) or [str(command or "").strip()]
    for seg in segments:
        if any(re.search(p, _mask_quotes(seg)) for p in test_patterns):
            return {"kind": "test", "verb": "test koşuyor", "target": _head(seg)}
    # trailing pipe filters (| head, | grep …) and sleep must not hide the real work
    real = [x for x in segments if (x.split() or [""])[0] not in _FILTERS]
    seg = (real or segments)[-1]
    head = _head(seg)
    verb = _git_verb(seg)
    if verb:
        return {"kind": "git", "verb": verb, "target": verb}
    for kind, pattern, verb in (("build", _BUILD, "derliyor"), ("install", _INSTALL, "kuruyor"),
                                ("start", _START, "başlatıyor")):
        if pattern.search(_mask_quotes(seg)):
            return {"kind": kind, "verb": verb, "target": head}
    return {"kind": "command", "verb": "komut", "target": head}


def describe(tool_name: str, args: Optional[dict], test_patterns: list[str]) -> dict:
    """Tool call → {kind, verb, target}. ``kind``/``verb`` are stored identifiers / UI maps this text; do not translate."""
    args = args if isinstance(args, dict) else {}
    tool = tool_name or ""
    if tool in ("patch", "write_file"):
        path = args.get("path") or args.get("file_path") or ""
        return {"kind": "edit", "verb": edit_verb(path), "target": _name(path)}
    if tool == "read_file":
        return {"kind": "read", "verb": "okuyor", "target": _name(args.get("path"))}
    if tool == "search_files":
        return {"kind": "read", "verb": "arıyor", "target": sanitize(args.get("pattern"))}
    if tool == "terminal":
        return _command(str(args.get("command") or ""), test_patterns)
    if tool == "execute_code":
        return {"kind": "code", "verb": "kod çalıştırıyor", "target": ""}
    if tool == "web_search":
        return {"kind": "web", "verb": "araştırıyor", "target": sanitize(args.get("query"))}
    if tool == "web_extract":
        urls = args.get("urls") or []
        host = (urlparse(str(urls[0])).hostname or "") if urls else ""
        return {"kind": "web", "verb": "sayfa okuyor", "target": host}
    if tool.startswith("browser"):
        return {"kind": "browser", "verb": "tarayıcıda", "target": ""}
    if tool == "delegate_task":
        return {"kind": "delegate", "verb": "alt ajan başlatıyor", "target": ""}
    if tool == "clarify":
        return {"kind": "ask", "verb": "soru soruyor", "target": ""}
    if tool == "skill_view":
        return {"kind": "skill", "verb": "skill okuyor", "target": sanitize(args.get("name"))}
    if tool == "todo_list":
        return {"kind": "plan", "verb": "plan güncelliyor", "target": ""}
    if tool == "vision_analyze":
        return {"kind": "read", "verb": "görsel inceliyor", "target": ""}
    if tool.startswith("session_"):
        return {"kind": "board", "verb": "pano güncelliyor", "target": sanitize(args.get("substate") or "")}
    if tool == "skill_manage":
        ops = args.get("operations") or []
        name = ops[0].get("name") if ops and isinstance(ops[0], dict) else args.get("name")
        return {"kind": "memory", "verb": "skill güncelliyor", "target": sanitize(name or "")}
    if tool in ("memory", "context_notes"):
        return {"kind": "memory", "verb": "hafıza yazıyor", "target": ""}
    if tool == "tool_call":
        calls = args.get("calls") or []
        if calls and isinstance(calls[0], dict):
            return describe(str(calls[0].get("name") or ""), calls[0].get("arguments") or {}, test_patterns)
    return {"kind": "tool", "verb": f"araç: {tool}", "target": ""}


def _ints(pattern: str, text: str) -> int:
    return sum(int(x) for x in re.findall(pattern, text))


def parse_test_output(text: Any, exit_code: Optional[int]) -> Optional[dict]:
    """A command may run several runners (``unittest ; node --test``): all found runs are summed; if any of them
    failed the result is ✗."""
    text = str(text or "")
    exit_ok = exit_code in (None, 0)
    runs: list[tuple[int, int]] = []  # (passed, failed)
    for line in re.findall(r"Tests:\s+[^\n]*?\d+\s+total", text):  # jest / vitest
        failed = _ints(r"(\d+)\s+failed", line)
        total = int(re.search(r"(\d+)\s+total", line).group(1))  # type: ignore[union-attr]
        runs.append((total - failed, failed))
    rest = re.sub(r"Tests:\s+[^\n]*", "", text)
    node_pass = re.findall(r"(?:ℹ|#)\s+pass\s+(\d+)", rest)
    if node_pass:  # node:test / TAP
        runs.append((int(node_pass[-1]), int((re.findall(r"(?:ℹ|#)\s+fail\s+(\d+)", rest) or ["0"])[-1])))
    for ran in re.finditer(r"Ran\s+(\d+)\s+tests?", rest):  # unittest (there may be several runs)
        tail = rest[ran.end():]
        nxt = re.search(r"Ran\s+\d+\s+tests?", tail)
        block = tail[: nxt.start()] if nxt else tail
        summary = re.search(r"FAILED\s*\(([^)]*)\)", block)
        failed = _ints(r"(?:failures|errors)=(\d+)", summary.group(1)) if summary else 0
        runs.append((int(ran.group(1)) - failed, failed))
    if re.search(r"\d+\s+passed|\d+\s+failed", rest):  # pytest
        failed = _ints(r"(\d+)\s+failed", rest) + _ints(r"(\d+)\s+errors?\b", rest)
        runs.append((_ints(r"(\d+)\s+passed", rest), failed))
    if not runs:
        if exit_code is None:
            return None
        return {"passed": None, "total": None, "ok": exit_code == 0}
    passed = sum(p for p, _ in runs)
    failed = sum(f for _, f in runs)
    return {"passed": passed, "total": passed + failed, "ok": failed == 0 and exit_ok}


def label(activity: Optional[dict], mode: str = "short") -> str:
    if not activity:
        return ""
    text = activity.get("verb") or ""
    target = activity.get("target") or ""
    if mode == "long" and target and target != text:
        text = f"{text}: {target}"
    result = activity.get("result")
    if activity.get("kind") == "test" and isinstance(result, dict):
        mark = "✓" if result.get("ok") else "✗"
        if result.get("total") is not None:
            text += f" {result.get('passed')}/{result.get('total')} {mark}"
        else:
            text += f" {mark}"
    return text


# ── action groups (badge tooltip) ─────────────────────────────────────────────────────────────
# Group ids are stored identifiers (activity_log.grp) / UI maps this text; do not translate.
# Okuma=Reading, Kod=Code, Sınama=Tests (writing), Test=Test runs, Belge=Docs, Git, Commit, Derleme=Build,
# Çalıştırma=Run, Web, Görsel=Images, Düşünme=Thinking, Plan, Soru=Questions, Ajan=Agents, Hafıza=Memory, Diğer=Other.
GROUPS = ("Okuma", "Kod", "Sınama", "Test", "Belge", "Git", "Commit", "Derleme", "Çalıştırma", "Web", "Görsel",
          "Düşünme", "Plan", "Soru", "Ajan", "Hafıza", "Diğer")
_GIT_LOOK = {"status", "log", "diff", "show", "branch", "blame", "remote", "config", "describe", "shortlog",
             "reflog", "ls-files", "rev-parse", "grep", "check-ignore", "worktree"}
_LISTING = {"ls", "find", "tree", "fd", "rg", "pwd", "du", "stat"}
_MEMORY_TOOLS = {"memory", "context_notes", "skill_manage"}
_BOARD_TOOLS_PREFIX = "session_"


def _norm_path(path: str) -> str:
    p = str(path or "").replace("\\", "/")
    return posixpath.normpath(os.path.expanduser(p)) if p else ""


def _under(path: str, roots) -> bool:
    p = _norm_path(path)
    for root in roots or ():
        r = _norm_path(root).rstrip("/")
        if r and (p == r or p.startswith(r + "/")):
            return True
    return False


def group_for(info: Optional[dict], tool_name: str = "", args: Optional[dict] = None, vault_roots=()) -> str:
    """Activity → one-word group id. Without ``args``/``vault_roots`` (old rows) it is inferred from kind/verb only."""
    info = info or {}
    kind = info.get("kind") or ""
    verb = str(info.get("verb") or "")
    target = str(info.get("target") or "")
    args = args or {}
    if kind in ("think", "reply"):
        return "Düşünme"
    if kind == "review":
        return "Hafıza"
    if kind == "edit":
        if _under(args.get("path") or args.get("file_path") or "", vault_roots):
            return "Hafıza"
        if verb == "test yazıyor":
            return "Sınama"
        if verb in ("doküman yazıyor", "tasarım yazıyor", "plan yazıyor"):
            return "Belge"
        return "Kod"
    if kind == "read":
        return "Görsel" if verb == "görsel inceliyor" else "Okuma"
    if kind == "test":
        return "Test"
    if kind == "git":
        sub = verb.split()[1] if len(verb.split()) > 1 else ""
        return "Git" if sub in _GIT_LOOK else "Commit"
    if kind in ("build", "install", "start"):
        return "Derleme"
    if kind == "command":
        if "beyin.py" in target or "beyin.py" in str(args.get("command") or ""):
            return "Hafıza"
        return "Okuma" if target.split()[:1] and target.split()[0] in _LISTING else "Çalıştırma"
    if kind == "code":
        return "Çalıştırma"
    if kind in ("web", "browser"):
        return "Web"
    if kind in ("plan", "skill", "board"):
        return "Plan"
    if kind == "ask":
        return "Soru"
    if kind == "delegate":
        return "Ajan"
    if kind == "memory":
        return "Hafıza"
    if kind == "tool":  # old rows: "araç: <name>"
        name = verb.split(":", 1)[-1].strip() if ":" in verb else tool_name
        if name.startswith(_BOARD_TOOLS_PREFIX):
            return "Plan"
        if name in _MEMORY_TOOLS:
            return "Hafıza"
    return "Diğer"


def line_delta(tool_name: str, args: Optional[dict]) -> Optional[tuple[int, int]]:
    """Line delta of an edit tool (+added, −removed); content is never stored, only the counts."""
    args = args if isinstance(args, dict) else {}
    if tool_name == "write_file":
        content = str(args.get("content") or "")
        return (len(content.splitlines()), 0)
    if tool_name != "patch":
        return None
    text = args.get("patch")
    if isinstance(text, str) and text.strip():  # V4A
        added = removed = 0
        for line in text.splitlines():
            if line.startswith("***") or line.startswith("@@"):
                continue
            if line.startswith("+"):
                added += 1
            elif line.startswith("-"):
                removed += 1
        return (added, removed)
    old = str(args.get("old_string") or "").splitlines()
    new = str(args.get("new_string") or "").splitlines()
    added = removed = 0
    for line in difflib.ndiff(old, new):
        if line.startswith("+ "):
            added += 1
        elif line.startswith("- "):
            removed += 1
    return (added, removed)


def outcome(status: Optional[str], parsed: Optional[dict]) -> Optional[bool]:
    """Tool outcome: True ✓ / False ✗ / None (moved to the background, result unknown)."""
    parsed = parsed if isinstance(parsed, dict) else {}
    if status not in (None, "", "ok", "success"):
        return False
    if parsed.get("error"):
        return False
    if parsed.get("success") is False:
        return False
    code = parsed.get("exit_code")
    if isinstance(code, int) and not isinstance(code, bool) and code != 0:
        return False  # a known exit code wins over background markers (process_manage poll)
    if (parsed.get("session_id") or parsed.get("pid") or parsed.get("process_id")
            or str(parsed.get("status") or "") == "yielded_to_background"):
        return None
    return True


def _item_text(e: dict) -> str:
    # 'arama: ' / 'pano: ' prefixes are stored-format text the UI maps; do not translate
    verb = str(e.get("verb") or "")
    target = str(e.get("target") or "")
    if verb == "arıyor":
        return f"arama: {target}" if target else verb
    if e.get("kind") == "board":
        return f"pano: {target}" if target else verb
    if e.get("kind") == "think" and target:  # short thinking snippet (from state.db, added by /board)
        return target
    if e.get("kind") in ("think", "reply", "git", "review"):
        return verb
    return target or verb


def _with_ok(e: dict) -> dict:
    """Old / fallback-path test rows: when ``ok`` is empty it is taken from the test result."""
    if e.get("ok") is None and isinstance(e.get("result"), dict) and e["result"].get("ok") is not None:
        return {**e, "ok": bool(e["result"]["ok"])}
    return e


def summarize(entries: list[dict], max_groups: int = len(GROUPS), max_items: int = 50) -> dict:
    """Log (oldest → newest) → badge tooltip summary: groups newest first, the last ``max_items`` actions each."""
    out = {"total": len(entries), "span": 0, "failed": 0, "tests": [], "tests_more": 0, "groups": [], "hidden": [],
           "timeline": []}
    if not entries:
        return out
    first = min(float(e.get("at") or 0) for e in entries)
    last = max(float(e.get("at") or 0) + float(e.get("ms") or 0) / 1000 for e in entries)
    out["span"] = round(max(0.0, last - first))
    entries = [_with_ok(e) for e in entries]
    out["failed"] = sum(1 for e in entries if e.get("ok") is False)
    by: dict[str, dict] = {}
    timeline: list[dict] = []
    for e in entries:
        name = e.get("grp") or group_for(e)
        g = by.setdefault(name, {"group": name, "count": 0, "failed": 0, "added": 0, "removed": 0, "ms": 0,
                                 "at": 0, "items": []})
        g["count"] += 1
        g["failed"] += 1 if e.get("ok") is False else 0
        if e.get("ok") is False:  # a failed edit did not change the file: its line delta is not counted
            e = {**e, "added": None, "removed": None}
        g["added"] += int(e.get("added") or 0)
        g["removed"] += int(e.get("removed") or 0)
        g["ms"] += int(e.get("ms") or 0)
        g["at"] = max(g["at"], float(e.get("at") or 0))
        item = {"at": e.get("at"), "text": _item_text(e), "ms": e.get("ms"), "ok": e.get("ok"),
                "added": e.get("added"), "removed": e.get("removed"), "result": e.get("result")}
        g["items"].append(item)
        timeline.append({**item, "group": name})
    for g in by.values():
        g["items"] = list(reversed(g["items"]))[:max_items]
    # timeline: all groups mixed, newest first; log order is kept within the same second
    order = sorted(range(len(timeline)), key=lambda i: (float(timeline[i]["at"] or 0), i), reverse=True)
    out["timeline"] = [timeline[i] for i in order[:max_items]]
    ordered = sorted(by.values(), key=lambda g: g["at"], reverse=True)
    out["groups"] = ordered[:max_groups]
    out["hidden"] = [{"group": g["group"], "count": g["count"]} for g in ordered[max_groups:]]
    runs = [e for e in entries if e.get("kind") == "test"]
    for e in reversed(runs[-3:]):
        res = e.get("result") if isinstance(e.get("result"), dict) else {}
        out["tests"].append({"at": e.get("at"), "target": e.get("target") or "", "passed": res.get("passed"),
                             "total": res.get("total"), "ok": res.get("ok") if res else e.get("ok"), "ms": e.get("ms")})
    out["tests_more"] = max(0, len(runs) - 3)
    return out


_MD = re.compile(r"[*`#>]+")


def thought_snippet(text: Any, limit: int = 90) -> str:
    """Very short snippet of the model's thinking: first sentence, markup stripped, secret-looking words masked.
    Shown in the model's own language (user data; never translated)."""
    raw = _MD.sub("", str(text or "")).strip()
    if not raw:
        return ""
    first = re.split(r"(?<=[.!?])\s+|\n+", raw, maxsplit=1)[0].strip()
    return sanitize(first, limit)
