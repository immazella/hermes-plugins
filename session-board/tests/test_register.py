"""register(ctx): are the tools, hooks, skill and system-prompt section registered correctly."""

import importlib.util
import json
import os
import sqlite3
import sys
import unittest
from pathlib import Path

PKG = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PKG))


def load_package():
    spec = importlib.util.spec_from_file_location("sb_test_pkg", PKG / "__init__.py",
                                                  submodule_search_locations=[str(PKG)])
    mod = importlib.util.module_from_spec(spec)
    sys.modules["sb_test_pkg"] = mod
    spec.loader.exec_module(mod)
    return mod


class FakeCtx:
    def __init__(self):
        self.tools, self.hooks, self.skills, self.sections = {}, {}, {}, {}

    def register_tool(self, name, toolset, schema, handler, **kw):
        self.tools[name] = (toolset, schema, handler)

    def register_hook(self, name, fn):
        self.hooks[name] = fn

    def register_skill(self, name, path, description=""):
        self.skills[name] = Path(path)

    def register_system_prompt_section(self, section_id, content, position="after_memory", max_chars=4000):
        self.sections[section_id] = content
        self.max_chars = max_chars


class Register(unittest.TestCase):
    def setUp(self):
        self.pkg = load_package()
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.addCleanup(self.conn.close)
        self.pkg.runtime.use_connection_for_tests(self.conn)
        self.addCleanup(self.pkg.runtime.use_connection_for_tests, None)
        self.ctx = FakeCtx()
        self.pkg.register(self.ctx)

    def test_tools_registered_with_schemas(self):
        self.assertEqual(set(self.ctx.tools), {"session_set_substate", "session_classify", "session_define",
                                                "session_process_note"})
        toolset, schema, _ = self.ctx.tools["session_classify"]
        self.assertEqual(toolset, "session_board")
        self.assertEqual(schema["name"], "session_classify")

    def test_tool_handler_uses_session_id_kwarg(self):
        _, _, handler = self.ctx.tools["session_classify"]
        out = json.loads(handler({"delegation": "human", "risk": "low", "verification": "visual"}, session_id="s9"))
        self.assertTrue(out["ok"])
        self.assertEqual(self.pkg.runtime.get_store().get("s9")["delegation"], "human")

    def test_hooks_registered_and_match_manifest(self):
        from ruamel.yaml import YAML  # available in the hermes environment
        manifest = YAML(typ="safe").load((PKG / "plugin.yaml").read_text())
        self.assertEqual(set(self.ctx.hooks), set(manifest["provides_hooks"]))
        self.assertEqual(set(self.ctx.tools), set(manifest["provides_tools"]))
        self.assertTrue({"subagent_start", "subagent_stop"} <= set(self.ctx.hooks))

    def test_skill_and_prompt_section(self):
        self.assertTrue(self.ctx.skills["session-board"].is_file())
        text = self.ctx.sections["session-board.guidance"]
        self.assertIn("session_classify", text)
        self.assertIn("session_define", text)
        self.assertIn("first reply", text.lower())
        self.assertLessEqual(len(text), self.ctx.max_chars)
        self.assertIn("After starting a background process (terminal background=true), call "
                      "session_process_note(proc_id, description) with a ≤80-char description of what it is for.", text)
        self.assertIn("todo_list", text)
        for new in ("'high'", "'autonomous'", "'awaiting-info'"):
            self.assertIn(new, text)
        for old in ("yuksek", "otonom", "bilgi-bekliyor"):
            self.assertNotIn(old, text)


if __name__ == "__main__":
    unittest.main()
