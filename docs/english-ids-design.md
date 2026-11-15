# English identifiers + system-language Auto — design

Date: 2026-11-16. Supersedes the "stored identifiers stay Turkish" invariant of `docs/i18n-design.md`.

## User decisions

- **All identifiers are English**: stored data, REST API, agent tools, skill, system-prompt guidance, README.
  Turkish appears only on screen when the UI language is Turkish.
- **Auto language = the computer's system language** (macOS: first entry of `AppleLanguages`), for both plugins'
  UI; can be overridden in settings (`auto | tr | en`).

## Identifier tables (old Turkish → new English). The English value is the only one written from now on.

### session-board stages
| old | new |
|---|---|
| fikir | idea |
| tanimli | defined |
| yapay-zekada | with-ai |
| incelemede | in-review |
| duzeltmede | fixing |
| bitti | done |

### session-board substates
| old | new |
|---|---|
| okunuyor | reading |
| okundu-yazilmadi | read-not-written |
| yaziliyor | writing |
| yazildi-test-edilmedi | written-not-tested |
| onay-bekliyor | awaiting-approval |
| bilgi-bekliyor | awaiting-info |
| erisim-bekliyor | awaiting-access |
| yazildi-incelenmedi | written-not-reviewed |
| duzeltme-istendi | changes-requested |
| onaylandi | approved |

### session-board labels
| key | old → new |
|---|---|
| delegation | ben → human, yz-destekli → ai-assisted, yz-yapar-ben-onaylarim → ai-does-human-approves, otonom → autonomous |
| risk | dusuk → low, orta → medium, yuksek → high |
| verification | test → test, goz → visual, kaynak → sources, uzman → expert |
| work_type | kod → code, arastirma → research, veri → data, yazi → writing, tasarim → design |

### Activity groups (`activity_log.grp`, `activity.GROUPS`) — lowercase ids
Okuma → read, Kod → code, Sınama → specs, Test → test, Belge → docs, Git → git, Commit → commit, Derleme → build,
Çalıştırma → run, Web → web, Görsel → image, Düşünme → thinking, Plan → plan, Soru → ask, Ajan → agent,
Hafıza → memory, Diğer → other.

### Activity verbs (`activity_log.verb`, `cards.activity.verb`, `subagents.last_tool` prefix)
okuyor → reading; arıyor → searching; görsel inceliyor → viewing image; test yazıyor → writing tests;
plan yazıyor → writing plan; tasarım yazıyor → writing design; doküman yazıyor → writing docs;
ayar yazıyor → writing config; arayüz yazıyor → writing UI; kod yazıyor → writing code; dosya yazıyor → writing file;
test koşuyor → running tests; derliyor → building; kuruyor → installing; başlatıyor → starting; komut → command;
kod çalıştırıyor → running code; araştırıyor → researching; sayfa okuyor → reading page; tarayıcıda → in browser;
alt ajan başlatıyor → starting subagent; soru soruyor → asking; skill okuyor → reading skill;
plan güncelliyor → updating plan; pano güncelliyor → updating board; skill güncelliyor → updating skill;
hafıza yazıyor → writing memory; düşünüyor → thinking; yanıt yazıyor → replying; düşündü → thought;
yanıt yazdı → replied; hafıza inceliyor → reviewing memory; hafıza incelemesi → memory review.
Templates: `araç: <name>` → `tool: <name>`; `git <sub>` unchanged. Item prefixes: `arama: ` → `search: `,
`pano: ` → `board: `.

### Backend messages (canonical English; the desktop translates them to Turkish)
- REWRITE_NOTE: `kriter yeniden yazılmalı` → `acceptance criteria must be rewritten`
- `risk yüksekken delegasyon 'otonom' seçilemez` → `delegation 'autonomous' is not allowed while risk is 'high'`
- `risk yüksek: oturum 'incelemede' aşamasını atlayamaz` → `high risk: the session cannot skip the 'in-review' stage`
- `'bitti' yalnızca kullanıcı onayıyla olur (…)` → `'done' needs user approval (an automatic move needs low risk + test verification + passing tests)`

Unchanged (already English): activity `kind`, subagent `status`, settings keys/values, REST paths, `actor` values.

## Compatibility

- **Input aliases (forever):** every tool argument, REST body and setting value accepts the old Turkish id and
  normalizes it to English (`session_board_core/ids.py`: `normalize_stage`, `normalize_substate`,
  `normalize_label(key, value)`). Output is always English.
- **Data migration (once, idempotent):** `PRAGMA user_version` 0/1 → 2. Before migrating, copy the database with the
  sqlite backup API to `data.db.bak-v1-<unix>` next to it. Migrate: `cards.stage/substate/delegation/risk/
  verification/work_type`, `cards.note` (= REWRITE_NOTE and the three rule texts), `cards.activity` JSON `verb`
  (+ `group` if present), `turns.waiting` JSON values that are substates, `activity_log.verb/grp`, `activity_log.target`
  prefixes `arama: `/`pano: ` if stored there, `subagents.last_tool` (`<verb>` or `<verb>: <target>` or `araç: x`).
  Unknown values are left untouched. A failure rolls back the transaction and keeps the old data.
- The desktop keeps a legacy Turkish → English map so that a backend still on the old version (gateway not restarted)
  renders correctly; this map can be dropped later.

## System language (Auto)

- Backend helper `system_language() -> 'tr' | 'en'` (both plugins carry their own copy; no cross-plugin import):
  macOS `defaults read -g AppleLanguages` → first entry; else `AppleLocale`; else env `LC_ALL`, `LC_MESSAGES`, `LANG`
  (ignore `C`, `POSIX`, `C.UTF-8`); else Python `locale.getlocale()`. `tr*` → `tr`, anything else → `en`.
  Cached for the process; 2 s subprocess timeout; never raises.
- session-board: `/board` and `/settings` responses carry `system_language`. Desktop `resolveLang(pref, system,
  appLocale)`: pref `tr|en` wins; Auto → `system_language` from the backend; if absent (old backend) → app locale
  → `navigator.language` → `en`.
- audit-center: snapshot `meta.system_lang`, plus `GET /locale` → `{system_language}`. Backend default `lang` when the
  request has none = system language. Desktop Auto uses the backend value with the same fallbacks.
- Agent-facing text is English regardless of language (user decision).

## Review fixes (2026-11-16)

- The v1 backup is taken **inside** the migration's write lock (`BEGIN IMMEDIATE` + `user_version` recheck) through
  a separate read-only connection, created with `O_CREAT|O_EXCL`; an existing `<db>.bak-v1-*` is reused, so there is
  exactly one backup holding the original Turkish data even with concurrent openers.
- Mixed versions: every read path normalizes old Turkish ids; every open (and at most every 5 min while open) runs a
  cheap check and rewrites leftover Turkish ids written by a not-yet-restarted old process (no backup for this).
- Lock contention: migration/rewrite waits at most 0.5 s for the lock; if busy it writes nothing and retries later.
- `system_language` is `null` when nothing usable is detected (UI falls back to the app locale); `Turkish*` → `tr`.
  The detector runs off the event loop; macOS uses `/usr/bin/defaults`.
- A backend response without the `system_language` key is treated as an old backend: the desktop maps outgoing
  stage/substate/label ids back to Turkish.
- English UI shows column/label names inside backend rule messages (e.g. 'In review'); backend text is unchanged.
