"""activity: araç + argüman → fiil/hedef; test çıktısı ayrıştırma; gizli bilgi maskeleme."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import activity as act  # noqa: E402
from session_board_core.store import DEFAULT_SETTINGS  # noqa: E402

TESTS = DEFAULT_SETTINGS["test_patterns"]


def d(tool, **args):
    return act.describe(tool, args, TESTS)


class EditVerb(unittest.TestCase):
    def test_table(self):
        cases = {
            "tests/test_api.py": "test yazıyor", "pkg/foo_test.py": "test yazıyor", "src/a.test.ts": "test yazıyor",
            "src/b.spec.js": "test yazıyor", "web/__tests__/c.js": "test yazıyor", "test_x.py": "test yazıyor",
            "docs/superpowers/plans/p.md": "plan yazıyor", "docs/x/specs/d.md": "tasarım yazıyor",
            "notes/ui-design.md": "tasarım yazıyor", "README.md": "doküman yazıyor", "a/notes.txt": "doküman yazıyor",
            "conf/a.yaml": "ayar yazıyor", ".env.local": "ayar yazıyor", "Dockerfile": "ayar yazıyor",
            "pyproject.toml": "ayar yazıyor", "web/x.css": "arayüz yazıyor", "web/i.svg": "arayüz yazıyor",
            "app/x.py": "kod yazıyor", "desktop/plugin.js": "kod yazıyor", "a/b.tsx": "kod yazıyor",
            "data/x.bin": "dosya yazıyor",
        }
        for path, verb in cases.items():
            self.assertEqual(act.edit_verb(path), verb, path)


class Describe(unittest.TestCase):
    def test_edit_tools_use_basename_target(self):
        self.assertEqual(d("patch", path="/Users/x/repo/tests/test_api.py", old_string="a", new_string="b"),
                         {"kind": "edit", "verb": "test yazıyor", "target": "test_api.py"})
        self.assertEqual(d("write_file", path="docs/README.md", content="x")["verb"], "doküman yazıyor")

    def test_read_and_search(self):
        self.assertEqual(d("read_file", path="/a/b/store.py"), {"kind": "read", "verb": "okuyor", "target": "store.py"})
        self.assertEqual(d("search_files", pattern="def subagent"), {"kind": "read", "verb": "arıyor",
                                                                     "target": "def subagent"})

    def test_terminal_commands(self):
        self.assertEqual(d("terminal", command="cd x && python -m unittest discover -s tests")["verb"], "test koşuyor")
        self.assertEqual(d("terminal", command="git commit -m 'feat: x'"),
                         {"kind": "git", "verb": "git commit", "target": "git commit"})
        self.assertEqual(d("terminal", command="npm run build")["verb"], "derliyor")
        self.assertEqual(d("terminal", command="pip install requests")["verb"], "kuruyor")
        self.assertEqual(d("terminal", command="uvicorn app:main --port 8000")["verb"], "başlatıyor")
        self.assertEqual(d("terminal", command="ls -la /tmp"), {"kind": "command", "verb": "komut", "target": "ls -la"})

    def test_secrets_never_reach_target(self):
        for cmd in ("API_KEY=abc123 npm test", "curl -H 'Authorization: Bearer abc' https://x",
                    "export GITHUB_TOKEN=ghp_x", "mysql --password=hunter2 db"):
            target = d("terminal", command=cmd)["target"]
            for bad in ("abc123", "abc", "ghp_x", "hunter2", "API_KEY", "TOKEN", "password"):
                self.assertNotIn(bad, target, (cmd, target))

    def test_other_tools(self):
        q = "GLiNER Türkçe model karşılaştırması ve lisans durumu 2026"
        out = d("web_search", query=q)
        self.assertEqual((out["kind"], out["verb"]), ("web", "araştırıyor"))
        self.assertLessEqual(len(out["target"]), 40)
        self.assertEqual(d("web_extract", urls=["https://docs.python.org/3/library/sqlite3.html"])["target"],
                         "docs.python.org")
        self.assertEqual(d("execute_code", code="print(1)")["verb"], "kod çalıştırıyor")
        self.assertEqual(d("delegate_task", tasks=[{"goal": "x"}])["verb"], "alt ajan başlatıyor")
        self.assertEqual(d("clarify", questions=[])["verb"], "soru soruyor")
        self.assertEqual(d("skill_view", name="superpowers:brainstorming"),
                         {"kind": "skill", "verb": "skill okuyor", "target": "superpowers:brainstorming"})
        self.assertEqual(d("todo_list", todos=[])["verb"], "plan güncelliyor")
        self.assertEqual(d("browser_exec", code="x")["verb"], "tarayıcıda")
        self.assertEqual(d("frobnicate"), {"kind": "tool", "verb": "araç: frobnicate", "target": ""})


class ReviewFixes(unittest.TestCase):
    def test_space_separated_secret_flags_never_promote_value(self):
        cases = {"mysql --password hunter2 db": "mysql", "stripe --api-key sk_live_ABC listen": "stripe",
                 "npm --token abc123 publish": "npm", "openssl enc --key s3cr3t": "openssl enc",
                 "psql postgres://admin:pw@db.local/x": "psql postgres://db.local/x",
                 "curl https://user:pw@host/x": "curl https://host/x"}
        for cmd, want in cases.items():
            self.assertEqual(d("terminal", command=cmd)["target"], want, cmd)

    def test_query_and_url_secrets_dropped(self):
        self.assertNotIn("ghp_abcdef123", d("web_search", query="rotate token ghp_abcdef123 now")["target"])
        self.assertEqual(d("web_extract", urls=["https://user:pw@example.com/a"])["target"], "example.com")
        self.assertNotIn("hunter2", d("search_files", pattern="password hunter2")["target"])

    def test_bare_key_word_filtered(self):
        self.assertNotIn("zzz", d("web_search", query="ssh key zzz")["target"])

    def test_mixed_runners_sum_and_any_failure_fails(self):
        text = "Ran 10 tests in 0.1s\n\nFAILED (failures=1)\nℹ tests 18\nℹ pass 18\nℹ fail 0"
        self.assertEqual(act.parse_test_output(text, 0), {"passed": 27, "total": 28, "ok": False})

    def test_jest_line_not_double_counted(self):
        self.assertEqual(act.parse_test_output("Tests:       9 passed, 9 total", 0),
                         {"passed": 9, "total": 9, "ok": True})


class ParseTests(unittest.TestCase):
    def test_unittest(self):
        self.assertEqual(act.parse_test_output("....\nRan 119 tests in 0.2s\n\nOK", 0),
                         {"passed": 119, "total": 119, "ok": True})
        self.assertEqual(act.parse_test_output("Ran 10 tests in 0.1s\n\nFAILED (failures=2, errors=1)", 1),
                         {"passed": 7, "total": 10, "ok": False})

    def test_pytest(self):
        self.assertEqual(act.parse_test_output("===== 3 passed, 1 failed in 0.5s =====", 1),
                         {"passed": 3, "total": 4, "ok": False})
        self.assertEqual(act.parse_test_output("===== 12 passed in 0.5s =====", 0),
                         {"passed": 12, "total": 12, "ok": True})

    def test_node(self):
        self.assertEqual(act.parse_test_output("ℹ tests 15\nℹ pass 15\nℹ fail 0", 0),
                         {"passed": 15, "total": 15, "ok": True})

    def test_jest(self):
        self.assertEqual(act.parse_test_output("Tests:       1 failed, 9 passed, 10 total", 1),
                         {"passed": 9, "total": 10, "ok": False})

    def test_no_numbers_uses_exit_code(self):
        self.assertEqual(act.parse_test_output("done", 0), {"passed": None, "total": None, "ok": True})
        self.assertEqual(act.parse_test_output("boom", 2), {"passed": None, "total": None, "ok": False})
        self.assertIsNone(act.parse_test_output("", None))


class Label(unittest.TestCase):
    def test_short_long(self):
        a = {"kind": "edit", "verb": "test yazıyor", "target": "test_api.py"}
        self.assertEqual(act.label(a, "short"), "test yazıyor")
        self.assertEqual(act.label(a, "long"), "test yazıyor: test_api.py")
        self.assertEqual(act.label({"kind": "ask", "verb": "soru soruyor", "target": ""}, "long"), "soru soruyor")

    def test_finished_test_shows_result(self):
        a = {"kind": "test", "verb": "test koşuyor", "target": "python -m", "result": {"passed": 5, "total": 6, "ok": False}}
        self.assertEqual(act.label(a, "short"), "test koşuyor 5/6 ✗")
        a["result"] = {"passed": None, "total": None, "ok": True}
        self.assertEqual(act.label(a, "short"), "test koşuyor ✓")


if __name__ == "__main__":
    unittest.main()
