"""session-board — agent side: substate derivation from hooks + session classification tools."""

from __future__ import annotations

from pathlib import Path

from .session_board_core import hooks as _hooks
from .session_board_core import runtime
from .session_board_core import tools as _tools

# System-prompt section (agent-facing, English). Label values such as 'high' / 'autonomous' / 'awaiting-info' are
# English identifiers. The model still answers the user in the user's language.
_GUIDANCE = (
    "Sessions are tracked by session-board. RULE: when starting work, if the session is not classified yet, call "
    "session_classify(delegation, risk, verification, work_type) before your first reply; then write verifiable "
    "acceptance criteria with session_define(topic, purpose, acceptance_criteria, context_refs); keep topic to 1–2 short words. If unsure, pick risk 'high'; "
    "delegation can never be 'autonomous' while risk is 'high'. When waiting for info call "
    "session_set_substate('awaiting-info'). For work with 3+ steps use todo_list and keep step statuses current "
    "(the plan bar reads it). Details: skill_view('session-board:session-board'). After starting a background "
    "process (terminal background=true), call session_process_note(proc_id, description) with a ≤80-char "
    "description of what it is for."
)
_GUIDANCE_MAX_CHARS = 800


def _tool_handler(fn):
    def handler(args, session_id=None, **_kw):
        return fn(runtime.get_store(), args or {}, session_id=session_id)
    handler.__name__ = fn.__name__
    return handler


def register(ctx):
    for name, schema in _tools.SCHEMAS.items():
        ctx.register_tool(name=name, toolset="session_board", schema=schema,
                          handler=_tool_handler(_tools.HANDLERS[name]),
                          description=schema["description"], emoji="🗂️")
    for hook_name, fn in _hooks.make_hooks(runtime.get_deriver).items():
        ctx.register_hook(hook_name, fn)
    skill = Path(__file__).parent / "skills" / "session-board" / "SKILL.md"
    if skill.is_file():
        ctx.register_skill("session-board", skill, description="Classify the session, write criteria, update the substate.")
    if hasattr(ctx, "register_system_prompt_section"):
        ctx.register_system_prompt_section("session-board.guidance", _GUIDANCE, position="after_memory",
                                         max_chars=_GUIDANCE_MAX_CHARS)
