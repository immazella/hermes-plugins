# session-board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** Oturum başına aşama/alt durum/etiket tutan; sol çubukta rozet, `/session-board` rotasında Kanban
gösteren Hermes eklentisi.
**Architecture:** Saf Python çekirdek (`session_board_core`: rules/store/deriver) → agent kancaları ve
`dashboard/plugin_api.py` aynı SQLite'ı kullanır; `desktop/plugin.js` REST + gateway RPC ile çizer.
**Tech Stack:** Python 3.14 stdlib (sqlite3, unittest), FastAPI (gateway'de var), düz ESM + `@hermes/plugin-sdk`.
**Spec:** `docs/design.md` + kullanıcı spesifikasyonu.

## Global Constraints
- Aşamalar: `fikir, tanimli, yapay-zekada, incelemede, duzeltmede, bitti`.
- Alt durumlar: aktif `okunuyor, okundu-yazilmadi, yaziliyor, yazildi-test-edilmedi`; bekleme `onay-bekliyor,
  bilgi-bekliyor, erisim-bekliyor`; inceleme `yazildi-incelenmedi, duzeltme-istendi`; bitti `onaylandi`.
- Etiketler: delegation `ben|yz-destekli|yz-yapar-ben-onaylarim|otonom`; risk `dusuk|orta|yuksek`;
  verification `test|goz|kaynak|uzman`; work_type `kod|arastirma|veri|yazi|tasarim`.
- Varsayılanlar: WIP(incelemede)=3, süre eşiği=15 dk, gruplama=yok, rozet=kısa.
- Çekirdek Hermes dosyaları değişmez; JS yalnız `@hermes/plugin-sdk`, `react`, `react/jsx-runtime` içe aktarır;
  sabit renk yok (`var(--ui-*)`).
- Testler stdlib `unittest` (venv'de pytest yok).

## Review Focus
1. Sıkıştırma sonrası yeni session id → kök karta yazmalı (alias).
2. Alt ajan oturumları kart açmamalı.
3. manual_override açıkken hiçbir kanca kartı ezmemeli; sonraki kullanıcı mesajı kilidi kaldırmalı.
4. Onay/bilgi beklemesi çözülünce önceki alt duruma dönülmeli.
5. Kural reddi 409 + Türkçe neden; masaüstü kartta göstermeli.

---

### Task 1: rules.py — sabitler + kural doğrulama
Files: `session_board_core/rules.py`, `tests/test_rules.py`
Produces: `STAGES, SUBSTATES, ACTIVE_SUBSTATES, WAITING_SUBSTATES, LABEL_VALUES,
validate_labels(card:dict, changes:dict)->str|None` (hata metni ya da None),
`validate_transition(card, to_stage, *, actor:'user'|'agent'|'auto', tests_passed=False)->str|None`,
`stage_for_substate(card, substate)->str`, `is_stale(card, now, minutes)->bool`, `is_classified(card)->bool`.
Tests (her kural geçen + reddedilen): yuksek+otonom reddi/orta+otonom geçer; yuksek iken incelemede dışından
bitti reddi/incelemeden geçer; otomatik bitti dusuk+test+geçti geçer / orta reddedilir / test geçmedi reddedilir;
ajan bitti koymaz / kullanıcı koyar; stale 16 dk true / 14 dk false / başka alt durum false.

### Task 2: store.py — SQLite deposu
Files: `session_board_core/store.py`, `tests/test_store.py`
Produces: `Store(conn, now=time.time, on_change=None)`; `get(sid)`, `ensure(sid)`, `update(sid, **fields)`,
`resolve(sid)`, `add_alias(new, old)`, `turn(sid)`/`set_turn(sid, **f)`/`reset_turn(sid)`,
`settings()`/`set_settings(dict)`, `apply_user_stage/substate/labels(sid, ...)->(card, error)`,
`count_stage(stage)`, `all_cards()`. `update` substate değişince `substate_changed_at` yazar; `rounds>=3`
kuralını ve `incelemede→duzeltmede` rounds artışını tek yerde (`_transition`) uygular.

### Task 3: deriver.py — otomatik türetme
Files: `session_board_core/deriver.py`, `tests/test_deriver.py`
Produces: `Deriver(store)` metotları `on_user_message(session_id, parent_session_id=None, model=None)`,
`on_tool_start(session_id, tool_name, args)`, `on_tool_end(session_id, tool_name, args, result)`,
`on_text(session_id)`, `on_human_input(session_id, kind, request_id)`, `on_human_input_resolved(session_id, request_id)`,
`on_api_error(session_id, status_code)`, `on_turn_end(session_id)`, `on_compaction(old, new)`.
Her türetme kuralı için bir senaryo testi + override + alt ajan + alias.

### Task 4: agent yarısı — plugin.yaml, __init__.py, araçlar, skill
Files: `plugin.yaml`, `__init__.py`, `session_board_core/tools.py`, `skills/session-board/SKILL.md`,
`tests/test_tools.py`
Araçlar: `session_set_substate(substate, note?)`, `session_classify(delegation, risk, verification, work_type?)`,
`session_define(acceptance_criteria, context_refs)`; handler `(args, session_id=None)` → JSON string.

### Task 5: REST — dashboard/plugin_api.py
Files: `dashboard/manifest.json`, `dashboard/plugin_api.py`, `dashboard/dist/index.js`, `tests/test_api.py`
Routes: `POST /board {ids, include_archived}`, `POST /cards/{id}/stage|substate|labels`, `GET/PUT /settings`.
Red → 409 `{detail: neden}`.

### Task 6: desktop/plugin.js
Rozet + menü, `/session-board` sayfası (kolonlar, kulvarlar, filtreler, DnD, canlı yenileme), ayar sayfası.
Test: `tests/desktop_smoke.test.mjs` (node, sahte SDK) — modül yüklenir, register beklenen alanları kaydeder,
saf yardımcılar (gruplama/filtre/süre) doğru.

### Task 7: teslim
README; `hermes plugins doctor/validate`; `hermes plugins enable session-board`; sahte SDK'lı sayfada ekran
görüntüsü; kullanıcı gateway'i yeniden başlatıp masaüstü yarısını açınca gerçek ekran görüntüsü.
