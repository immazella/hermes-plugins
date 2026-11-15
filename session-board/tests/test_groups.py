"""Action groups: mapping, heredoc, new tool verbs, line delta, outcome, summary.

Group ids and verbs are Turkish stored identifiers (see activity.GROUPS); the assertions compare them verbatim.
"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import activity as act  # noqa: E402
from session_board_core.store import DEFAULT_SETTINGS  # noqa: E402

TESTS = DEFAULT_SETTINGS["test_patterns"]


def g(tool, vault=(), **args):
    info = act.describe(tool, args, TESTS)
    return act.group_for(info, tool, args, vault)


class GroupTable(unittest.TestCase):
    def test_every_group(self):
        cases = [
            (("read_file",), {"path": "/r/a.py"}, "read"),
            (("search_files",), {"pattern": "def x"}, "read"),
            (("terminal",), {"command": "ls -la src"}, "read"),
            (("terminal",), {"command": "find . -name '*.py'"}, "read"),
            (("patch",), {"path": "/r/app/x.py", "old_string": "a", "new_string": "b"}, "code"),
            (("write_file",), {"path": "/r/web/x.css", "content": "a"}, "code"),
            (("write_file",), {"path": "/r/pyproject.toml", "content": "a"}, "code"),
            (("patch",), {"path": "/r/tests/test_a.py", "old_string": "a", "new_string": "b"}, "specs"),
            (("write_file",), {"path": "/r/README.md", "content": "a"}, "docs"),
            (("write_file",), {"path": "/r/docs/superpowers/plans/p.md", "content": "a"}, "docs"),
            (("terminal",), {"command": "python -m unittest discover"}, "test"),
            (("terminal",), {"command": "node --import ./tests/desktop/register.mjs --test tests/a.test.mjs"}, "test"),
            (("terminal",), {"command": "git status --short"}, "git"),
            (("terminal",), {"command": "git log --oneline"}, "git"),
            (("terminal",), {"command": "git diff HEAD"}, "git"),
            (("terminal",), {"command": "git commit -m x"}, "commit"),
            (("terminal",), {"command": "git push origin main"}, "commit"),
            (("terminal",), {"command": "git checkout -b feat/x"}, "commit"),
            (("terminal",), {"command": "npm run build"}, "build"),
            (("terminal",), {"command": "pip install requests"}, "build"),
            (("terminal",), {"command": "uvicorn app:main"}, "build"),
            (("execute_code",), {"code": "print(1)"}, "run"),
            (("terminal",), {"command": "cat a.txt"}, "run"),
            (("terminal",), {"command": "rm -rf build"}, "run"),
            (("terminal",), {"command": "node shoot.mjs"}, "run"),
            (("web_search",), {"query": "x"}, "web"),
            (("web_extract",), {"urls": ["https://a.com/x"]}, "web"),
            (("browser_exec",), {"code": "x"}, "web"),
            (("vision_analyze",), {"image_url": "/a.png"}, "image"),
            (("todo_list",), {"todos": []}, "plan"),
            (("skill_view",), {"name": "x"}, "plan"),
            (("session_set_substate",), {"substate": "writing"}, "plan"),
            (("session_classify",), {"risk": "medium"}, "plan"),
            (("clarify",), {"questions": []}, "ask"),
            (("delegate_task",), {"tasks": []}, "agent"),
            (("memory",), {"action": "add"}, "memory"),
            (("context_notes",), {"operations": []}, "memory"),
            (("skill_manage",), {"operations": [{"name": "session-board-ops"}]}, "memory"),
            (("terminal",), {"command": "cd ~/Documents/cr7 && python3 beyin.py sync"}, "memory"),
            (("frobnicate",), {}, "other"),
        ]
        for (tool,), args, want in cases:
            self.assertEqual(g(tool, **args), want, (tool, args))

    def test_vault_writes_are_memory(self):
        vault = ("/Users/u/Documents/cr7",)
        self.assertEqual(g("write_file", vault, path="/Users/u/Documents/cr7/Log/2026-11-15.md", content="x"), "memory")
        self.assertEqual(g("patch", vault, path="/Users/u/Documents/cr7x/a.md", old_string="a", new_string="b"), "docs")

    def test_model_states(self):
        self.assertEqual(act.group_for({"kind": "think", "verb": "thought"}), "thinking")
        self.assertEqual(act.group_for({"kind": "reply", "verb": "replied"}), "thinking")

    def test_old_rows_without_args_still_grouped(self):
        self.assertEqual(act.group_for({"kind": "edit", "verb": "writing tests", "target": "a.py"}), "specs")
        self.assertEqual(act.group_for({"kind": "git", "verb": "git push", "target": "git push"}), "commit")
        self.assertEqual(act.group_for({"kind": "read", "verb": "viewing image", "target": ""}), "image")
        self.assertEqual(act.group_for({"kind": "tool", "verb": "tool: session_set_substate", "target": ""}), "plan")
        self.assertEqual(act.group_for({"kind": "tool", "verb": "tool: skill_manage", "target": ""}), "memory")
        self.assertEqual(act.group_for({}), "other")

    def test_group_names_single_word(self):
        for name in act.GROUPS:
            self.assertNotIn(" ", name)
        self.assertEqual(len(act.GROUPS), 17)


class NewVerbs(unittest.TestCase):
    def test_board_memory_and_page_tools(self):
        self.assertEqual(act.describe("session_set_substate", {"substate": "awaiting-approval"}, TESTS),
                         {"kind": "board", "verb": "updating board", "target": "awaiting-approval"})
        # an old Turkish substate argument is logged with its English id
        self.assertEqual(act.describe("session_set_substate", {"substate": "onay-bekliyor"}, TESTS)["target"],
                         "awaiting-approval")
        self.assertEqual(act.describe("skill_manage", {"operations": [{"name": "session-board-ops", "action": "patch"}]},
                                      TESTS), {"kind": "memory", "verb": "updating skill", "target": "session-board-ops"})
        self.assertEqual(act.describe("memory", {"action": "add"}, TESTS)["verb"], "writing memory")
        self.assertEqual(act.describe("web_extract", {"urls": ["https://a.com/x"]}, TESTS)["verb"], "reading page")


class Heredoc(unittest.TestCase):
    def test_heredoc_body_is_not_a_command(self):
        cmd = "cat > a.mjs <<'EOF'\nimport x from 'y'; const b = 1\nawait b.close()\nEOF\nnode a.mjs"
        info = act.describe("terminal", {"command": cmd}, TESTS)
        self.assertEqual(info["target"], "node a.mjs")
        cmd2 = "cd v && cat >> Log/x.md <<EOF\n- Test ve; diğer satır\nEOF\ntail -2 Log/x.md"
        info2 = act.describe("terminal", {"command": cmd2}, TESTS)
        self.assertNotIn("test", info2["target"])
        self.assertEqual(info2["target"], "cat >>")  # the trailing tail is a filter: the real work is appending

    def test_test_pattern_inside_heredoc_is_ignored(self):
        cmd = "cat > t.sh <<'EOF'\npython -m unittest discover\nEOF\nls"
        self.assertNotEqual(act.describe("terminal", {"command": cmd}, TESTS)["kind"], "test")


class LineDelta(unittest.TestCase):
    def test_patch_old_new(self):
        self.assertEqual(act.line_delta("patch", {"old_string": "a\nb\nc", "new_string": "a\nB\nc\nd"}), (2, 1))

    def test_write_file_counts_only_added(self):
        self.assertEqual(act.line_delta("write_file", {"path": "x", "content": "1\n2\n3\n"}), (3, 0))

    def test_v4a_patch_text(self):
        text = "*** Begin Patch\n*** Update File: a.py\n@@\n-x = 1\n+x = 2\n+y = 3\n*** End Patch"
        self.assertEqual(act.line_delta("patch", {"mode": "patch", "patch": text}), (2, 1))

    def test_other_tools_none(self):
        self.assertIsNone(act.line_delta("read_file", {"path": "a"}))


class Outcome(unittest.TestCase):
    def test_status_and_result(self):
        self.assertTrue(act.outcome("ok", {"output": "x", "exit_code": 0}))
        self.assertFalse(act.outcome("error", {}))
        self.assertFalse(act.outcome(None, {"exit_code": 2}))
        self.assertFalse(act.outcome(None, {"error": "boom"}))
        self.assertFalse(act.outcome(None, {"success": False}))
        self.assertTrue(act.outcome(None, {"success": True}))
        self.assertIsNone(act.outcome(None, {"status": "yielded_to_background", "session_id": "p1"}))


def e(at, kind, verb, target="", **kw):
    row = {"at": at, "kind": kind, "verb": verb, "target": target, "result": None}
    row.update(kw)
    return row


class Summarize(unittest.TestCase):
    def test_groups_newest_first_with_items_and_stats(self):
        entries = [
            e(100, "read", "reading", "a.py", grp="read", ms=5, ok=True),
            e(110, "edit", "writing code", "a.py", grp="code", ms=40, ok=True, added=12, removed=9),
            e(120, "test", "running tests", "python -m unittest", grp="test", ms=4100, ok=False,
              result={"passed": 18, "total": 21, "ok": False}),
            e(130, "edit", "writing code", "b.py", grp="code", ms=30, ok=False),
            e(140, "think", "thought", grp="thinking", ms=18000),
        ]
        s = act.summarize(entries)
        self.assertEqual(s["total"], 5)
        self.assertEqual(s["failed"], 2)
        self.assertEqual([x["group"] for x in s["groups"]], ["thinking", "code", "test", "read"])
        kod = s["groups"][1]
        self.assertEqual((kod["count"], kod["failed"], kod["added"], kod["removed"]), (2, 1, 12, 9))
        self.assertEqual([i["text"] for i in kod["items"]], ["b.py", "a.py"])
        self.assertEqual(s["groups"][0]["ms"], 18000)
        self.assertEqual(s["tests"], [{"at": 120, "target": "python -m unittest", "passed": 18, "total": 21,
                                       "ok": False, "ms": 4100}])
        self.assertEqual(s["span"], 58)  # 100 → 140 + 18 s

    def test_limits_and_hidden_groups(self):
        names = ["read", "code", "specs", "docs", "git", "commit", "web", "plan"]
        entries = [e(i, "x", "v", f"t{i}", grp=names[i % len(names)]) for i in range(40)]
        s = act.summarize(entries, max_groups=6, max_items=3)
        self.assertEqual(len(s["groups"]), 6)
        self.assertTrue(all(len(x["items"]) <= 3 for x in s["groups"]))
        self.assertEqual(sum(h["count"] for h in s["hidden"]) + sum(x["count"] for x in s["groups"]), 40)

    def test_old_rows_and_search_text(self):
        s = act.summarize([e(1, "read", "searching", "def x"), e(2, "git", "git status", "git status")])
        texts = {x["group"]: x["items"][0]["text"] for x in s["groups"]}
        self.assertEqual(texts, {"read": "search: def x", "git": "git status"})
        board = act.summarize([e(1, "board", "updating board", "writing"), e(2, "board", "updating board", "")])
        self.assertEqual([i["text"] for i in board["groups"][0]["items"]], ["updating board", "board: writing"])
        self.assertEqual(s["failed"], 0)

    def test_tests_last_three_and_more(self):
        entries = [e(i, "test", "running tests", "pytest", grp="test", result={"passed": i, "total": 5, "ok": True})
                   for i in range(5)]
        s = act.summarize(entries)
        self.assertEqual([t["passed"] for t in s["tests"]], [4, 3, 2])
        self.assertEqual(s["tests_more"], 2)

    def test_timeline_newest_first_across_groups(self):
        entries = [
            e(100, "read", "reading", "a.py", grp="read"),
            e(110, "edit", "writing code", "a.py", grp="code", ok=False, added=3, removed=1),
            e(120, "think", "thought", grp="thinking", ms=3000),
            e(130, "edit", "writing code", "b.py", grp="code", added=2),
        ]
        s = act.summarize(entries)
        self.assertEqual([(i["at"], i["group"], i["text"]) for i in s["timeline"]],
                         [(130, "code", "b.py"), (120, "thinking", "thought"), (110, "code", "a.py"),
                          (100, "read", "a.py")])
        self.assertIsNone(s["timeline"][2]["added"], "a failed edit carries no line delta")

    def test_timeline_limit_and_same_time_keeps_log_order(self):
        entries = [e(i // 2, "x", "v", f"t{i}", grp="read") for i in range(8)]
        s = act.summarize(entries, max_items=3)
        self.assertEqual([i["text"] for i in s["timeline"]], ["t7", "t6", "t5"])

    def test_empty(self):
        self.assertEqual(act.summarize([]), {"total": 0, "span": 0, "failed": 0, "tests": [], "tests_more": 0,
                                             "groups": [], "hidden": [], "timeline": []})


if __name__ == "__main__":
    unittest.main()


class ReviewFixes(unittest.TestCase):
    def t(self, cmd):
        return act.describe("terminal", {"command": cmd}, TESTS)

    def test_continuation_lines_do_not_leak_args(self):
        for cmd, bad in (('gh secret set FOO --body \\\n  "s3cr3tvalue"', "s3cr3tvalue"),
                         ("mysql -u root \\\n hunter2pw db", "hunter2pw"),
                         ("curl https://x \\\n sk_live_123 extra", "sk_live_123")):
            self.assertNotIn(bad, self.t(cmd)["target"], cmd)

    def test_multiline_quoted_commit_message_stays_commit(self):
        info = self.t('git commit -m "Fix login\n\nCustomer ACME Corp reported"')
        self.assertEqual((info["kind"], info["verb"]), ("git", "git commit"))
        self.assertNotIn("ACME", info["target"])
        self.assertEqual(act.group_for(info), "commit")

    def test_continued_node_test_detected(self):
        self.assertEqual(self.t("node --import x \\\n  --test t.mjs")["kind"], "test")
        self.assertTrue(act.is_test_command("node --import x \\\n  --test t.mjs", TESTS))

    def test_heredoc_lookalikes_keep_following_commands(self):
        for cmd in ("grep x <<< hello\npytest", 'python3 -c "print(1<<n)"\npytest', "echo $((1 << SHIFT))\npytest"):
            self.assertEqual(self.t(cmd)["kind"], "test", cmd)
            self.assertTrue(act.is_test_command(cmd, TESTS), cmd)

    def test_backslash_heredoc_body_ignored(self):
        cmd = "cat > t.py <<\\EOF\nimport unittest\nEOF\nls"
        self.assertNotEqual(self.t(cmd)["kind"], "test")
        self.assertFalse(act.is_test_command(cmd, TESTS))

    def test_test_words_inside_quotes_are_not_tests(self):
        for cmd in ('git commit -m "fix: node --import x --test test"', "git commit -m 'pytest düzeltildi'"):
            self.assertEqual(self.t(cmd)["kind"], "git", cmd)
            self.assertFalse(act.is_test_command(cmd, TESTS), cmd)
        self.assertTrue(act.is_test_command('pytest -k "login and not slow"', TESTS))

    def test_git_global_options_skipped(self):
        for cmd, verb in (("git -C /repo status", "git status"), ("git --no-pager log -5", "git log"),
                          ("git -c core.pager=cat diff", "git diff"), ("git -C /r commit -m x", "git commit")):
            info = self.t(cmd)
            self.assertEqual(info["verb"], verb, cmd)
            self.assertNotIn("/repo", info["target"])
        self.assertEqual(act.group_for(self.t("git -C /repo status")), "git")

    def test_outcome_known_exit_code_beats_background_markers(self):
        self.assertFalse(act.outcome(None, {"session_id": "p1", "exit_code": 1}))
        self.assertFalse(act.outcome(None, {"session_id": "p1", "error": "x"}))
        self.assertIsNone(act.outcome(None, {"session_id": "p1", "status": "yielded_to_background"}))

    def test_vault_tilde_paths(self):
        home = os.path.expanduser("~")
        info = act.describe("write_file", {"path": "~/Documents/cr7/x.md", "content": "a"}, TESTS)
        self.assertEqual(act.group_for(info, "write_file", {"path": "~/Documents/cr7/x.md"}, (f"{home}/Documents/cr7",)),
                         "memory")
        self.assertEqual(act.group_for(info, "write_file", {"path": f"{home}/Documents/cr7/x.md"}, ("~/Documents/cr7/",)),
                         "memory")

    def test_summarize_failed_from_result_and_failed_delta_ignored(self):
        s = act.summarize([
            e(1, "test", "running tests", "pytest", result={"passed": 3, "total": 4, "ok": False}),
            e(2, "edit", "writing code", "a.py", grp="code", ok=False, added=120, removed=1),
            e(3, "edit", "writing code", "a.py", grp="code", ok=True, added=2, removed=1),
        ])
        self.assertEqual(s["failed"], 2)
        test_group = next(g for g in s["groups"] if g["group"] == "test")
        self.assertEqual((test_group["failed"], test_group["items"][0]["ok"]), (1, False))
        kod = next(g for g in s["groups"] if g["group"] == "code")
        self.assertEqual((kod["added"], kod["removed"]), (2, 1))
        self.assertEqual(kod["items"][1]["added"], None)


class FilterSegments(unittest.TestCase):
    def test_trailing_filters_and_sleep_do_not_hide_the_real_command(self):
        def t(cmd):
            return act.describe("terminal", {"command": cmd}, TESTS)
        self.assertEqual(t("sleep 2; git -C ~/r status --short | head -3")["verb"], "git status")
        self.assertEqual(t("node build.cjs && ls -la x | grep bundle | wc -l")["target"], "ls -la")
        self.assertEqual(t("cat a.txt | head")["target"], "cat a.txt")
        self.assertEqual(t("tail -5 log.txt")["target"], "tail -5")


class ThoughtSnippet(unittest.TestCase):
    def test_first_sentence_clipped_and_clean(self):
        text = ("I'm checking whether the **SDK** `Tip` component supports hovering into it, since the tooltip needs "
                "to stay open. Then I'll look at the popover.")
        out = act.thought_snippet(text)
        self.assertTrue(out.startswith("I'm checking whether the SDK Tip component supports hovering"), out)
        self.assertLessEqual(len(out), 90)
        self.assertNotIn("popover", out)
        self.assertNotIn("*", out)

    def test_secrets_and_empty(self):
        self.assertNotIn("sk_live_9", act.thought_snippet("The api_key sk_live_9 must not leak here."))
        self.assertEqual(act.thought_snippet(""), "")
        self.assertEqual(act.thought_snippet(None), "")

    def test_summarize_think_text_uses_snippet(self):
        s = act.summarize([e(1, "think", "thought", "Checking the hover card", grp="thinking", ms=3000),
                           e(5, "think", "thought", "", grp="thinking", ms=2000)])
        self.assertEqual([i["text"] for i in s["groups"][0]["items"]], ["thought", "Checking the hover card"])

    def test_summarize_defaults_show_everything(self):
        names = ["read", "code", "specs", "docs", "git", "commit", "web", "plan"]
        entries = [e(i, "x", "v", f"t{i}", grp=names[i % len(names)]) for i in range(40)]
        s = act.summarize(entries)
        self.assertEqual((len(s["groups"]), s["hidden"]), (8, []))
        self.assertEqual(sum(len(g["items"]) for g in s["groups"]), 40)


class DockerBuild(unittest.TestCase):
    def test_docker_build_is_build_group(self):
        for cmd in ("docker build -t app .", "docker compose build", "podman build ."):
            info = act.describe("terminal", {"command": cmd}, TESTS)
            self.assertEqual(act.group_for(info), "build", cmd)


class SnippetUnderscore(unittest.TestCase):
    def test_identifiers_keep_underscores(self):
        self.assertIn("_attach_thoughts", act.thought_snippet("Calling `_attach_thoughts` on real data."))


class AwkFilter(unittest.TestCase):
    def test_awk_at_pipe_end_is_a_filter(self):
        info = act.describe("terminal", {"command": "lsof -nP -iTCP | grep -i python | awk '{print $1}' | head"}, TESTS)
        self.assertEqual(info["target"], "lsof -nP")
