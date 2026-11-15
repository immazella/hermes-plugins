"""system_language(): macOS AppleLanguages → AppleLocale → env → locale.getlocale(); tr* / Turkish* → 'tr',
anything else → 'en', nothing usable → None (the desktop then uses the app locale)."""

import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from session_board_core import locale_detect as ld  # noqa: E402


def runner(outputs):
    """Fake ``defaults`` runner: key → stdout, or an exception instance to raise."""
    calls = []

    def run(args):
        calls.append(args)
        out = outputs.get(args[-1])
        if isinstance(out, BaseException):
            raise out
        if out is None:
            raise subprocess.CalledProcessError(1, args)
        return out

    run.calls = calls
    return run


def detect(outputs=None, env=None, getlocale=lambda: (None, None), platform="darwin"):
    return ld.detect(runner=runner(outputs or {}), env=env or {}, getlocale=getlocale, platform=platform)


class AppleLanguages(unittest.TestCase):
    def test_first_entry_wins(self):
        self.assertEqual(detect({"AppleLanguages": '(\n    "en-TR",\n    "tr-TR"\n)\n'}), "en")
        self.assertEqual(detect({"AppleLanguages": '("en-TR", "tr-TR")'}), "en")
        self.assertEqual(detect({"AppleLanguages": '("tr-TR")'}), "tr")
        self.assertEqual(detect({"AppleLanguages": '(\n    tr,\n    en\n)'}), "tr")
        self.assertEqual(detect({"AppleLanguages": '("de-DE", "tr-TR")'}), "en")

    def test_apple_locale_when_languages_missing(self):
        self.assertEqual(detect({"AppleLocale": "tr_TR@calendar=gregorian\n"}), "tr")
        self.assertEqual(detect({"AppleLanguages": "()", "AppleLocale": "en_US"}), "en")

    def test_runner_failure_falls_back_to_env(self):
        self.assertEqual(detect({"AppleLanguages": OSError("no defaults")}, env={"LANG": "tr_TR.UTF-8"}), "tr")
        self.assertEqual(detect({"AppleLanguages": subprocess.TimeoutExpired("defaults", 2)},
                                env={"LANG": "en_GB.UTF-8"}), "en")

    def test_not_macos_skips_defaults(self):
        fake = runner({"AppleLanguages": '("tr-TR")'})
        out = ld.detect(runner=fake, env={"LANG": "en_US.UTF-8"}, getlocale=lambda: (None, None), platform="linux")
        self.assertEqual(out, "en")
        self.assertEqual(fake.calls, [])

    def test_runner_is_called_with_a_timeout_free_signature(self):
        fake = runner({"AppleLanguages": '("tr")'})
        detect_out = ld.detect(runner=fake, env={}, getlocale=lambda: (None, None), platform="darwin")
        self.assertEqual(detect_out, "tr")
        self.assertEqual(fake.calls[0], ["/usr/bin/defaults", "read", "-g", "AppleLanguages"])


class EnvAndLocale(unittest.TestCase):
    def test_env_order_and_ignored_values(self):
        self.assertEqual(detect(env={"LC_ALL": "tr_TR.UTF-8", "LANG": "en_US.UTF-8"}), "tr")
        self.assertEqual(detect(env={"LC_ALL": "C", "LC_MESSAGES": "tr_TR", "LANG": "en_US"}), "tr")
        self.assertEqual(detect(env={"LC_ALL": "POSIX", "LANG": "C.UTF-8"}, getlocale=lambda: ("tr_TR", "UTF-8")),
                         "tr")

    def test_getlocale_last_and_unknown_is_none(self):
        self.assertEqual(detect(getlocale=lambda: ("en_US", "UTF-8")), "en")
        self.assertIsNone(detect())

        def broken():
            raise ValueError("bad locale")

        self.assertIsNone(detect(getlocale=broken))

    def test_windows_getlocale_names(self):
        self.assertEqual(detect(getlocale=lambda: ("Turkish_Türkiye", "1254")), "tr")
        self.assertEqual(detect(getlocale=lambda: ("Turkish_Turkey", "1254")), "tr")
        self.assertEqual(detect(getlocale=lambda: ("English_United States", "1252")), "en")

    def test_posix_utf8_is_ignored(self):
        self.assertEqual(detect(env={"LANG": "POSIX.UTF-8"}, getlocale=lambda: ("tr_TR", "UTF-8")), "tr")
        self.assertIsNone(detect(env={"LC_ALL": "POSIX.UTF-8", "LANG": "C.UTF-8"}))


class Cached(unittest.TestCase):
    def tearDown(self):
        ld.reset_cache()

    def test_cached_for_the_process(self):
        calls = []

        def fake_detect():
            calls.append(1)
            return "tr"

        ld.reset_cache()
        original = ld._detect_default
        ld._detect_default = fake_detect
        try:
            self.assertEqual(ld.system_language(), "tr")
            self.assertEqual(ld.system_language(), "tr")
        finally:
            ld._detect_default = original
        self.assertEqual(len(calls), 1)

    def test_never_raises(self):
        ld.reset_cache()
        original = ld._detect_default
        ld._detect_default = lambda: 1 / 0
        try:
            self.assertIsNone(ld.system_language())
        finally:
            ld._detect_default = original

    def test_unknown_is_cached_too(self):
        calls = []

        def fake_detect():
            calls.append(1)
            return None

        ld.reset_cache()
        original = ld._detect_default
        ld._detect_default = fake_detect
        try:
            self.assertIsNone(ld.system_language())
            self.assertIsNone(ld.system_language())
        finally:
            ld._detect_default = original
        self.assertEqual(len(calls), 1)

    def test_default_runner_uses_timeout(self):
        seen = {}

        def fake_run(args, **kw):
            seen.update(kw)
            return subprocess.CompletedProcess(args, 0, stdout='("tr-TR")', stderr="")

        original = ld.subprocess.run
        ld.subprocess.run = fake_run
        try:
            self.assertEqual(ld.run_defaults(["defaults", "read", "-g", "AppleLanguages"]), '("tr-TR")')
        finally:
            ld.subprocess.run = original
        self.assertEqual(seen.get("timeout"), 2)
        self.assertIs(seen.get("stdin"), subprocess.DEVNULL)  # never inherits (or waits on) the server's stdin


if __name__ == "__main__":
    unittest.main()
