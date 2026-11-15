# session-board — tasarım kaydı (2026-11-15)

Kaynak: kullanıcının spesifikasyonu (oturum = birim; rozet + Kanban sayfası) + aşağıdaki kararlar.

## Kullanıcı kararları (2026-11-15)
- Backend `dashboard/plugin_api.py` + `dashboard/manifest.json` (Hermes yalnızca `dashboard/` altını mount eder;
  `web_server_dashboard.py::_safe_plugin_api_relpath`).
- Rota `/session-board`, kenar çubuğu etiketi `Kanban` (yerleşik Kanban eklentisi `/kanban` kullanır).
- Tur sonunda yazma var + test yok → `yapay-zekada|duzeltmede / yazildi-test-edilmedi`; incelemeye ancak test
  koşunca ya da elle geçer.
- Gateway yeniden başlatmayı kullanıcı elle yapar.

## Yaklaşımlar
1. **Seçilen:** birleşik paket (agent yarısı + `dashboard/` REST + `desktop/plugin.js`), tek SQLite
   (`plugin-data/session-board/data.db`), kurallar Python'da tek yerde; masaüstü kural ihlalini REST'in 409
   yanıtından okur.
2. Kuralları JS'te de çoğaltmak — reddedildi: iki kaynak kayar.
3. Durumu `ctx.storage`'da tutmak — reddedildi: ajan kancaları göremez.

## Mimari
- `session_board_core/` (saf Python, hermes'e bağımlılık yok):
  - `rules.py` — aşamalar, alt durumlar, etiket değerleri, `validate_labels`, `validate_transition`,
    `stage_for_substate`, `is_stale`.
  - `store.py` — SQLite (cards, turns, aliases, settings); `Store(conn, now=..., on_change=...)`.
  - `deriver.py` — kanca olaylarından durum türetme (`Deriver(store)`), araç sınıflandırması.
- `__init__.py` — `register(ctx)`: kancalar → `Deriver`, 3 araç, skill.
- `dashboard/plugin_api.py` — `/board`, `/cards/{id}/stage|substate|labels`, `/settings`.
- `desktop/plugin.js` — rozet (`SESSION_ROW_AREAS.trailing`), rota + nav, ayar sayfası.
- Canlı yansıma: `broadcast_plugin_event('session-board','card.changed')` → `host.onEvent`; yedek olarak 5 sn
  `useQuery` yoklaması.

## Benim kararlarım (düzeltilebilir)
- Kart anahtarı = durable lineage kökü. `post_compaction` ile `aliases(yeni→kök)`. Masaüstü önce kökü, sonra
  `session.list` tip id'sini dener.
- Kart yalnızca `pre_llm_call` ile ve `parent_session_id` boşken açılır (alt ajan oturumları kart açmaz; ana
  kartın altında listelenir — bkz. `docs/superpowers/specs/2026-11-15-subagents-design.md`).
- Sınıflandırılmamış = `delegation/risk/verification` boş. Rozet soluk "sınıflandırılmamış"; türetilen durum
  tooltip'te görünür. Kartı olmayan oturumlar board'da `fikir` kolonunda, sınıflandırılmamış.
- Tur başı (kullanıcı mesajı): aşama aktif (`yapay-zekada`, düzeltmedeyse `duzeltmede`), alt durum `okunuyor`.
- `incelemede → duzeltmede` geçişi (türetilmiş ya da elle) `rounds += 1`. `rounds >= 3` → `fikir` +
  `needs_rewrite` ("kriter yeniden yazılmalı"); `session_define` ya da elle değişiklik kilidi kaldırır.
- `okundu-yazilmadi`: okuma sonrası ilk metin akışı (`on_stream_delta kind=text` / `on_interim_message`),
  henüz yazma yoksa.
- `bilgi-bekliyor`: `clarify` (`on_human_input_request kind=clarify`) ya da ajan aracı. Metindeki soru işareti
  sezgisi yok.
- `onay-bekliyor`: `on_human_input_request kind=approval|sudo`; çözülünce önceki alt duruma döner.
- `erisim-bekliyor`: `api_request_error` 401/403 ya da araç sonucunda yetki/anahtar deseni; sonraki araç
  çağrısı ezer, tur sonunda bekleme durumu korunur.
- Test = komut deseni listesi (ayarlanabilir); `exit_code == 0` → geçti.
- Elle `bitti` (sürükle / menü) = kullanıcı onayı. Ajan aracı `onaylandi`'yı yalnızca otomatik koşul
  (risk dusuk + verification test + bu turda testler geçti) sağlanırsa koyabilir.
- WIP limiti reddetmez, kolon başlığını uyarı rengine çevirir (limit aşılınca: sayı > limit).
- Ayarlar SQLite `settings` tablosunda; masaüstü ayar sayfası `ctx.rest` ile yazar.
- Arşivlenmiş oturumlar: `session.list` zaten dışlar; "Arşivlenenleri göster" açıkken kartı olan arşivli
  oturumlar `state.db`'den (salt okuma, yalnız üst veri) gelir.

## Hedef dışı
- Oturum içeriği kopyalamak; çekirdek dosyaları değiştirmek; yerleşik Kanban ile entegrasyon.
