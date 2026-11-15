# hermes-plugins

Plugins I built for [Hermes Agent](https://hermes-agent.nousresearch.com/docs) and its desktop app.

| Plugin | What it does | Status |
|---|---|---|
| [`session-board`](session-board/) | Per-session Kanban for Hermes Desktop: stage / sub-state / label tracking derived automatically from agent hooks, a badge on every session row, a `/session-board` board page and subagent lists on cards. Ships `session_classify`, `session_define`, `session_set_substate` tools and a skill. | v0.1.0 · 119 Python + 15 desktop tests |
| [`audit-center`](audit-center/) | Read-only audit dashboard for one Hermes profile: token costs (real / estimated / subscription / unknown kept apart), operation history, approvals & permissions, sanitized JSON/CSV exports. | v1.0.0 · 10 backend + desktop contract tests |

UI text and the session-board docs are in Turkish.

## Install

Each plugin lives in its own folder, so install it with the subdirectory form:

```bash
hermes plugins install immazella/hermes-plugins/session-board --enable
hermes plugins install immazella/hermes-plugins/audit-center --enable
```

Then restart the gateway (or use **Capabilities → Plugins → Rescan** in the desktop app) and turn the plugin's desktop switch on.

To pin a version, add `--ref <40-char commit SHA>`.

### Manual install

```bash
git clone https://github.com/immazella/hermes-plugins.git
ln -s "$PWD/hermes-plugins/session-board" ~/.hermes/plugins/session-board
hermes plugins enable session-board
```

## Tests

See each plugin's README. In short:

```bash
# session-board (needs the gateway venv for fastapi)
cd session-board
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY -m unittest discover -s tests
node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs

# audit-center (needs a hermes-agent source checkout; override with HERMES_AGENT_ROOT)
cd audit-center
~/.hermes/hermes-agent/.hermes/bin/hermes --run-module unittest discover -s tests
node tests/test_desktop_plugin.mjs
```

## Also in my setup

My Hermes also runs **beyin-v3** (Obsidian "second brain" memory). It is not mine, so it isn't copied here; get it from upstream: [avenoxai/avenoxbeyin](https://github.com/avenoxai/avenoxbeyin) (MIT).

## License

MIT, see [LICENSE](LICENSE).

---

### Türkçe özet

Hermes Agent için yazdığım eklentiler. `session-board`: masaüstünde oturum başına Kanban ve otomatik durum takibi. `audit-center`: tek profil için salt-okunur maliyet, işlem geçmişi, onay ve rapor paneli. Kurulum: `hermes plugins install immazella/hermes-plugins/<eklenti> --enable`, sonra gateway restart veya Rescan. `beyin-v3` başkasına ait olduğu için burada yok; [avenoxai/avenoxbeyin](https://github.com/avenoxai/avenoxbeyin) adresinden alınır.
