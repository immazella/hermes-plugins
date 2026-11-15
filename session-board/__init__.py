"""session-board — ajan tarafı: kancalarla alt durum türetme + oturum sınıflandırma araçları."""

from __future__ import annotations

from pathlib import Path

from .session_board_core import hooks as _hooks
from .session_board_core import runtime
from .session_board_core import tools as _tools

_GUIDANCE = (
    "Bu oturum session-board ile izleniyor. Yeni bir işe başlarken: session_classify ile sınıflandır "
    "(delegation/risk/verification/work_type), session_define ile kabul kriterini ve bağlam referanslarını yaz. "
    "Kullanıcıdan bilgi beklerken ya da aşama değiştiğinde session_set_substate kullan. Ayrıntı: "
    "skill_view('session-board:session-board')."
)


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
        ctx.register_skill("session-board", skill, description="Oturumu sınıflandır, kriter yaz, alt durumu güncelle.")
    if hasattr(ctx, "register_system_prompt_section"):
        ctx.register_system_prompt_section("session-board.guidance", _GUIDANCE, position="after_memory", max_chars=600)
