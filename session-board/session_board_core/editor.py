"""Open a file in VS Code from the REST side (the desktop plugin has no door to launch apps).

The gateway is started by launchd with a minimal PATH, so ``code`` is looked up on PATH and then at its usual
install locations; without it, macOS ``open -a "Visual Studio Code"`` is used. Always an argument list, never a
shell; the caller passes only paths it has already checked against the session's own file list.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from typing import Callable, Optional

CODE_CANDIDATES = (
    "/opt/homebrew/bin/code",
    "/usr/local/bin/code",
    "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
)


def find_code(which: Callable[[str], Optional[str]] = shutil.which,
              exists: Callable[[str], bool] = os.path.exists) -> Optional[str]:
    found = which("code")
    if found:
        return found
    for candidate in CODE_CANDIDATES:
        if exists(candidate):
            return candidate
    return None


def open_in_vscode(path: str, *, popen=subprocess.Popen, find: Callable[[], Optional[str]] = find_code) -> str:
    """Launch VS Code on ``path`` without waiting; returns ``"code"`` or ``"open"``. Raises ``OSError``."""
    code = find()
    argv = [code, path] if code else ["/usr/bin/open", "-a", "Visual Studio Code", path]
    popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
          start_new_session=True)
    return "code" if code else "open"
