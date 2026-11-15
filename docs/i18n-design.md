# Bilingual UI (Turkish / English) and English repository — design

Date: 2026-11-16. Scope: both plugins in this monorepo (`session-board`, `audit-center`) and `tools/preview`.

## User decisions

- Both plugins get a Turkish/English UI.
- Language choice: **Auto** (follow the Hermes Desktop app language) plus a manual override in the plugin's
  settings: `Auto / Türkçe / English`.
- The whole repository becomes English: READMEs, docs, code comments/docstrings, test names, agent-facing tool
  descriptions, skill text, system-prompt guidance and the per-turn nudge.
- Work happens on branch `feat/i18n` in `~/hermes-plugins`; push only after the user approves.

## Invariants (never translated)

- Stored data and protocol identifiers: stage / substate / label values (`yapay-zekada`, `yazildi-incelenmedi`,
  `yz-destekli`, …), activity `kind`, stored activity `verb` strings, stored group ids (`Okuma`, `Kod`, …),
  REST paths, JSON keys, setting keys, database columns, event names, file names.
- User data: session titles, notes typed by the user, acceptance criteria, file names, commands, model thinking
  snippets (shown in the model's own language).
- Existing rows in `data.db` keep working unchanged. Turkish strings that are stored identifiers stay in code as
  data; they are translated only at the presentation boundary (desktop UI).

## Language resolution (desktop)

```
pref  = setting 'language' ∈ {'auto', 'tr', 'en'}   (default 'auto')
app   = sdk.useI18n?.().locale  ?? navigator.language ?? 'en'
lang  = pref === 'tr' || pref === 'en' ? pref : (String(app).toLowerCase().startsWith('tr') ? 'tr' : 'en')
```

- Exported pure helper `resolveLang(pref, appLocale)`; a hook `useLang()` combines the setting with the app locale.
- Catalogs are plain objects in the plugin: `MESSAGES = { tr: {...}, en: {...} }`, `t(lang, key, vars?)` with
  `{name}` interpolation; missing key → English → key. No DOM rewriting.
- Identifier → label maps per language (stages, substates short/long, label values, groups, activity verbs,
  known backend messages such as rule rejections and `kriter yeniden yazılmalı`). Unknown verbs fall back to the
  raw stored text; the `araç: <name>` template maps to `tool: <name>`.
- Number/time formatting follows `lang` (`0,4 sn` vs `0.4 s`, `3 dk` vs `3 min`).
- Tests: catalog coverage (every key in `tr` exists in `en` and vice versa), `resolveLang` table, and rendering the
  Kanban page / badge panel / settings in both languages without Turkish leftovers in the English render
  (a residual check over Turkish-only letters `ğüşıöçİ` for UI chrome, excluding user data in fixtures).

## Where the preference lives

- **session-board:** backend setting `language` (`auto|tr|en`, default `auto`) in `DEFAULT_SETTINGS`, validated
  like `badge_text`; shown in the settings page as a segmented control labelled `Language / Dil`. `/board` already
  returns settings, so every surface reads it.
- **audit-center:** a plugin settings surface if it has one, otherwise `ctx.storage` key `language`
  (`auto|tr|en`) with an in-page selector; same `resolveLang` contract.

## Backend

- Agent-facing text (tool descriptions and parameter docs, skill, system-prompt section, the classification nudge)
  is English. The model still answers the user in the user's language.
- Human-readable backend messages that the UI shows (rule rejections, notes) keep a stable source text; the desktop
  maps known messages to the active language and shows unknown ones verbatim.
- audit-center report/CSV text: the desktop sends the chosen language; the backend accepts a `lang` query/body
  parameter (`tr|en`, default keeps today's behaviour) for generated report text. Column keys stay stable.

## Out of scope

- Translating stored history, model output, or data already in `data.db`.
- Languages other than Turkish and English (the catalog shape allows adding more).
