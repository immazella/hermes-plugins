# Alt ajanları Kanban kartında gösterme — uygulama planı

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Alt ajanlar bağlı oldukları ana oturumun kartında durum, görev ve süreyle listelensin.

**Architecture:** Yeni `subagents` tablosu (Store) `subagent_start`/`subagent_stop`/`pre_tool_call` kancalarıyla dolar.
REST `/board`, `state.db`'den geriye dönük doldurmayı (idempotent, `INSERT OR IGNORE`) ve takılı satır uzlaştırmasını
yapıp `subagents` alanını döndürür. Masaüstü kartta liste + rozet eki çizer.

**Tech Stack:** Python 3 stdlib (sqlite3, unittest), FastAPI TestClient, düz ESM + node:test.

**Spec:** `docs/superpowers/specs/2026-11-15-subagents-design.md`

## Global Constraints
- Alt ajan, ana kartın aşama/alt durumunu değiştirmez; kart açmaz; WIP sayısına girmez.
- `state.db` yalnız okunur (`mode=ro`).
- Durum değerleri (iç): `running`, `completed`, `failed`, `interrupted`, `unknown`. Simgeler: ⟳ ✓ ✗ ⏸ ?.
- Özet en çok 300 karakter; görev metni saklanır, UI'da kısaltılır.
- Kanca adaptörleri istisna fırlatmaz (mevcut `safe` sarmalayıcı).

## Review Focus
- Ebeveyni kartı olmayan (sınıflandırılmamış) oturumun alt ajanları yine listelenir → API testi.
- İç içe alt ajan (ebeveyn = başka alt ajanın oturumu) en üst köke bağlanır → store testi.
- `subagent_stop` önce gelir / `start` hiç gelmez → satır yine oluşur, durum doğru → store testi.
- `running` satırı ama `state.db` oturumu `ended_at` taşıyor → `unknown` → API testi.
- Sıkıştırma alias'ı olan ebeveyn → kök `store.resolve` ile çözülür → store testi.

---

### Task 1: Store — `subagents` tablosu ve sorgular

**Files:** Modify `session_board_core/store.py`; Test `tests/test_subagents.py` (yeni)

**Interfaces — Produces:**
- `Store.subagent_started(child_id: str, *, parent_id: str, subagent_id: str|None=None, parent_subagent_id: str|None=None, role: str|None=None, goal: str="", started_at: float|None=None) -> dict`
- `Store.subagent_stopped(child_id: str, *, parent_id: str|None=None, status: str, summary: str|None=None, duration_ms: int|None=None, tool_count: int|None=None) -> dict`
- `Store.subagent_tool(child_id: str, tool_name: str) -> bool` (satır yoksa False)
- `Store.is_subagent(session_id: str) -> bool`
- `Store.subagents_for(ids: Iterable[str]) -> dict[str, list[dict]]` (anahtar: istenen id; kök çözülür; `started_at` sırası; satırda `depth`)
- `Store.import_subagent(row: dict) -> bool` (`INSERT OR IGNORE`, geriye dönük doldurma)
- `Store.mark_subagents_unknown(child_ids: Iterable[str]) -> int` (yalnız `running` olanlar)

- [ ] Step 1: Testler: start→running satırı, root=resolve(parent); stop→status/summary[:300]/duration/ended_at; stop'suz start ve start'sız stop; iç içe (torun → kök, depth 2); alias'lı ebeveyn; `subagent_tool` sayaç+last_tool; `import_subagent` var olanı ezmez; `mark_subagents_unknown` yalnız running'i değiştirir; `subagents_for` kartı olmayan id'de de çalışır.
- [ ] Step 2: `python -m unittest tests.test_subagents -v` → FAIL.
- [ ] Step 3: Şemaya `subagents` tablosu (spec'teki kolonlar) + metotlar. Kök: ebeveyn bir alt ajansa onun `root_id`'si, değilse `resolve(parent)`; depth = ebeveyn depth + 1 (kök çocuğu 1). Her yazımda `_changed(root_id)`.
- [ ] Step 4: Tüm unittest'ler → PASS. Step 5: commit `feat(store): subagents table`.

### Task 2: Kancalar ve Deriver

**Files:** Modify `session_board_core/deriver.py`, `session_board_core/hooks.py`, `plugin.yaml` (hooks listesi); Test `tests/test_subagents.py`, `tests/test_register.py`

**Interfaces — Consumes:** Task 1 metotları. **Produces:** `Deriver.on_subagent_start(**kw)`, `Deriver.on_subagent_stop(**kw)`; hooks `subagent_start`, `subagent_stop`.

- [ ] Step 1: Testler: Hermes kwargs'ı (`parent_session_id, child_session_id, child_subagent_id, parent_subagent_id, child_role, child_goal`) → satır; stop kwargs (`child_status, child_summary, duration_ms, tool_call_history`) → status + `tool_count=len(history)`; child oturumda `pre_tool_call` → kart açılmaz, `last_tool` güncellenir, ebeveyn kartın alt durumu değişmez; `child_session_id` yoksa sessizce no-op; register testi yeni kancaları görür.
- [ ] Step 2: FAIL. Step 3: uygula (`on_tool_start` başında `store.subagent_tool` dene; True ise dön). Bilinmeyen `child_status` → `unknown`.
- [ ] Step 4: PASS. Step 5: commit `feat: subagent hooks`.

### Task 3: REST — geriye dönük doldurma, uzlaştırma, `/board.subagents`

**Files:** Create `session_board_core/backfill.py`; Modify `dashboard/plugin_api.py`; Test `tests/test_api.py`

**Interfaces — Produces:** `backfill.sync_from_state(store: Store, conn: sqlite3.Connection, ids: list[str]) -> None`; `/board` yanıtında `subagents: {id: [row]}`.

- [ ] Step 1: Testler (`make_state_db`'ye `parent_session_id, ended_at, message_count` kolonları + `messages(session_id, role, content, id)` tablosu): `Subagent: X` başlıklı çocuk → goal `X`, summary = son asistan mesajı[:300], `ended_at` var → `completed`, yok → `unknown`; canlı satır ezilmez; `running` + `ended_at` → `unknown`; kartı olmayan ebeveyn için liste döner; `state.db` yoksa `subagents: {}`.
- [ ] Step 2: FAIL. Step 3: `sync_from_state` ids'in alt ağacını (BFS, parent_session_id ile) okur, `import_subagent` + `mark_subagents_unknown`; board handler `_session_meta` gibi ro bağlantı açar.
- [ ] Step 4: PASS. Step 5: commit `feat(api): subagents in board + backfill`.

### Task 4: Masaüstü — kart listesi ve rozet eki

**Files:** Modify `desktop/plugin.js`; Test `tests/desktop_smoke.test.mjs`

**Interfaces — Consumes:** `/board.subagents`. **Produces (export):** `SUBAGENT_ICON`, `subagentCounts(list) -> {total, done, running, failed}`, `subagentLine(row, now) -> string`; `buildItems` her item'a `subagents: []` ekler (kök + idsOf ile arar).

- [ ] Step 1: node testleri: `buildItems` alt ajan listesini bağlar; `subagentCounts`; `subagentLine` çalışırken `⟳ … · terminal`, bitince süre; kart çiziminde `Alt ajanlar 2/3` metni ve 5'ten fazlada `+k daha`; RowBadge running>0 iken `⟳2`.
- [ ] Step 2: FAIL. Step 3: `SubagentList` bileşeni (`depth`'e göre 10px girinti, tooltip: tam görev, rol, özet), KanbanCard altına; RowBadge yanına ek.
- [ ] Step 4: PASS. Step 5: commit `feat(desktop): subagent list on cards`.

### Task 5: Belgeler, tam doğrulama, canlı yükleme

- [ ] README "Alt ajanlar" bölümü + durum tablosuna satır; design.md'deki "alt ajan kart açmaz" notu yanına liste bilgisi.
- [ ] Tüm testler: `$PY -m unittest discover -s tests -v`, node smoke, `hermes plugins doctor`, `hermes plugins validate` → temiz.
- [ ] Gateway'de eklentiyi yeniden yükle; `/board`'u gerçek `state.db` ile çağırıp BüsProje oturumunda 4 alt ajan döndüğünü doğrula.
- [ ] Commit `docs: subagents`.
