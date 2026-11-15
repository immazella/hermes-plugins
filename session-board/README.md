# session-board

> **English summary.** A Kanban for Hermes Desktop where the unit is a *session*. Agent hooks move each card through
> `fikir → tanimli → yapay-zekada → incelemede → duzeltmede → bitti` (idea → defined → with the AI → in review → fixing → done)
> and set a sub-state such as "reading", "writing", "written, not tested" or "waiting for approval". A badge shows that state
> on every sidebar row. Labels (delegation, risk, verification, work type) and a few rules decide what the card may skip.
> Subagents are listed inside their parent card. Hovering a badge opens a scrollable panel with the session's last 50
> actions in time order, each tagged with one of 17 colour-coded groups (read, code, test, git, thinking, memory, …),
> plus duration, ✓/✗ and line delta. The UI is Turkish; the rest of this file is the Turkish reference.
>
> Install: `hermes plugins install immazella/hermes-plugins/session-board --enable` → restart the gateway →
> **Capabilities → Plugins → Rescan** → turn on **Session Board**.

![Kanban](docs/screenshots/board.png)

<sub>Ekran görüntüleri demo verisiyle alınmıştır: eklentinin gerçek `desktop/plugin.js` dosyası sahte bir SDK ve basit bir kenar çubuğuyla tarayıcıda çizildi (`../tools/preview/`). Kenar çubuğu ve pencere çerçevesi gerçek uygulamadan sadedir.</sub>

## Ekran görüntüleri

| | |
|---|---|
| **Rozetin üzerine gelince.** Durum satırları ve son işlemler: zaman sırasında, renkli grup adı, hedef, satır farkı, süre, ✓/✗; test sonuçları hap olarak. Fare panele geçince açık kalır, kaydırılır. ![rozet paneli](docs/screenshots/badge-tooltip.png) | **Rozete tıklayınca.** Aşama ve alt durum tek menüden değişir. Kurala aykırı seçim reddedilir. ![rozet menüsü](docs/screenshots/badge-menu.png) |
| **Risk kulvarları.** "Grupla" ile iş türü / delegasyon / risk / proje kulvarları. ![risk gruplama](docs/screenshots/group-risk.png) | **Beni bekleyenler.** Yalnız onay bekleyen, bilgi bekleyen ve incelenmemiş kartlar. ![beni bekleyenler](docs/screenshots/waiting-on-me.png) |
| **Alt ajanlar.** `Alt ajanlar 2/4 · ⟳1 · ✗1` özeti, satır başına durum, görev ve süre. İç içe alt ajan girintili gösterilir. ![alt ajanlar](docs/screenshots/subagents.png) | **Ayarlar** (Settings → Plugins → Session Board). WIP limiti, süre eşiği, araç listeleri, test desenleri, varsayılan gruplama, rozet metni. ![ayarlar](docs/screenshots/settings.png) |

## Ne yapar

Hermes Desktop için oturum Kanban'ı. Birim **oturumdur** (sohbet). İki yüzey:

1. **Oturum satırı rozeti:** sol kenar çubuğundaki her oturum satırında alt durum çipi. Rengi aşamadan
   gelir; onay, bilgi ya da erişim bekleyen oturumlar sarı/kırmızı ve kalın gösterilir. Durum renk
   olmadan, metinden de okunur. Model çalışırken rozet anlık işi yazar ("test yazıyor · 2/4") ve o işin
   grup rengini alır. Üzerine gelince son işlemler paneli açılır (aşağıda). Tıklayınca aşama ve alt
   durumu değiştiren bir menü açılır.
2. **Kanban sayfası:** sol menüde `Kanban` satırı açar (rota `/session-board`). Altı aşama kolonu,
   gruplama kulvarları (yok / iş türü / delegasyon / risk / proje), filtreler, "Beni bekleyenler" hazır
   filtresi ve sürükle-bırak vardır. Kuralları ihlal eden bırakma reddedilir ve nedeni kartın üstünde
   yazar.

Ajan tarafındaki kancalar alt durumu otomatik türetir. `session_classify`, `session_define` ve
`session_set_substate` araçları ile `session-board:session-board` skill'i ajanı yönlendirir.

### Otomatik sınıflandırma (ana ajan)

Sınıflandırmayı ana ajan yapar; ayrı bir model çağrısı yoktur.

- Sistem istemi kuralı (`session-board.guidance`): ajan bir işe başlarken, ilk yanıtından önce
  `session_classify` ve `session_define` çağırır.
- Tur başı hatırlatması: kart sınıflandırılmamışsa ya da kabul kriteri yoksa `pre_llm_call`, kullanıcı
  mesajına tek satırlık bir not ekler. Sistem istemi değişmez, önbellek bozulmaz. Bu not eski oturumlarda
  da çalışır. En çok 3 tur gösterilir (`classify_nudges`); sınıflandırma yapılınca hemen kesilir. Alt
  ajan oturumlarına eklenmez.
- Ajanın ya da kullanıcının koyduğu etiketi hiçbir otomatik süreç değiştirmez.

### Son işlemler paneli

Rozetin üzerine gelince açılan panel; fare panele geçince kapanmaz, en çok 460 px yüksekliğindedir ve
kaydırılır. Kanban kartı değişmez, ayrıntı yalnız bu paneldedir.

- Üstte aşama, etiketler, tur, anlık iş ve tek satırlık plan (`Plan 6/8 · şu anki adım`).
- Altında oturumun son 50 işlemi zaman sırasında. Her satır: saat, renkli grup adı, hedef (dosya adı ya da
  komutun ilk iki kelimesi), satır farkı (`+12 −9`), süre ve ✓/✗. Test koşuları ve alt ajanlar ayrıca hap olarak
  (`● test · 21/21`, `● ajan · 1/3 ⟳2`).
- 17 tek kelimelik grup: Okuma, Kod, Sınama (test dosyası yazma), Test (test koşusu), Belge, Git (bakış),
  Commit (değişiklik + push/pull), Derleme, Çalıştırma, Web, Görsel, Düşünme, Plan, Soru, Ajan, Hafıza, Diğer.
- **Düşünme:** her model çağrısının süresi; satırda modelin düşünme metninin ilk cümlesi (`state.db`'den salt
  okunur, ≤90 karakter, gizli görünen kelimeler maskeli). Metin modelin dilindedir.
- **Hafıza:** vault / memory / skill yazımı ve Hermes'in arka plan hafıza/skill incelemesi. İnceleme aynı
  `session_id` ile ayrı bir `turn_id`'de çalışır; rozeti "hafıza inceliyor" yapar, alt durumu ve tur sayaçlarını
  değiştirmez, bitince `hafıza incelemesi · süre` satırı yazılır.
- Gizlilik: komuttan en çok ilk iki kelime, dosyadan yalnız ad; heredoc gövdesi, tırnak içi metin ve `\` devam
  satırları komut sayılmaz; `token`/`key`/`password` benzeri kelimeler ve ardındaki değer yazılmaz. Dosya
  içeriği saklanmaz, satır farkı yalnız sayıdır.

### Alt ajanlar

Bir oturum `delegate_task` ile alt ajan çalıştırırsa alt ajanlar ayrı kart açmaz; ana kartın altında
listelenir: `Alt ajanlar 2/3` özeti, satır başına durum (⟳ çalışıyor, ✓ tamamlandı, ✗ başarısız, ⏸ kesildi,
? bilinmiyor), görev ve süre (çalışırken son araç). İlk 5 satır görünür, fazlası `+k daha` ile açılır; satırın
üstüne gelince rol, araç sayısı ve sonuç özetinin başı (≤300 karakter) çıkar. İç içe alt ajanlar en üstteki ana
karta girintili bağlanır. Çalışan alt ajan varsa oturum satırı rozetinin yanında `⟳N` görünür.

- Kaynak: `subagent_start` / `subagent_stop` kancaları; alt ajan oturumundaki `pre_tool_call` yalnız satırın son
  aracını günceller. Alt ajan ana kartın aşamasını, alt durumunu ve WIP sayısını değiştirmez.
- Geçmiş: `/board` her istekte `state.db`'yi salt okunur tarar ve eksik alt ajanları ekler (`parent_session_id`
  dolu + `model_config._delegate_from` ya da `Subagent:` başlığı). Var olan kayıtları ezmez; oturumu bitmiş ama
  `running` kalan satırı (gateway çökmesi) `bilinmiyor` yapar. Geçmiş alt ajanlarda kesin sonuç olmadığından
  oturumu kapanmış olan `tamamlandı` sayılır.

## Paket yapısı

```
~/.hermes/plugins/session-board/
├── plugin.yaml                 ajan yarısı manifest (araçlar + kancalar)
├── __init__.py                 register(ctx): kancalar, araçlar, skill, kısa sistem istemi bölümü
├── session_board_core/         saf Python çekirdek (kurallar, SQLite deposu, türetme)
├── dashboard/
│   ├── manifest.json           {"api": "plugin_api.py"} — Hermes yalnızca dashboard/ altını mount eder
│   ├── plugin_api.py           /api/plugins/session-board/* REST
│   └── dist/index.js           web paneli için boş yer tutucu (sekme gizli)
├── desktop/plugin.js           masaüstü yarısı (düz ESM, derleme yok)
├── skills/session-board/       ajan yönergesi
├── tests/                      unittest + node:test
└── docs/                       tasarım ve plan
```

Veri `$HERMES_HOME/plugin-data/session-board/data.db` dosyasında durur (tek doğruluk kaynağı). Oturum
içeriği kopyalanmaz; yalnızca kimlik ve üst veri tutulur. Başlık, model, klasör ve arşiv bayrağı
`state.db`'den salt okunur okunur.

## Kurulum ve etkinleştirme

GitHub'dan:

```bash
hermes plugins install immazella/hermes-plugins/session-board --enable
```

Elle (geliştirme):

1. Klasör `~/.hermes/plugins/session-board/` altında olmalı (kopya ya da monorepodan symlink).
2. Ajan yarısını ve REST arka ucunu etkinleştir:
   ```bash
   hermes plugins enable session-board
   ```
3. Gateway'i yeniden başlat. Kancalar ve `/api/plugins/session-board` rotaları başlangıçta yüklenir:
   `hermes gateway restart` (ya da masaüstü uygulamasındaki "Restart gateway" komutu).
4. Masaüstü yarısını aç. Uygulama `desktop/plugin.js` dosyasını `~/.hermes/desktop-plugins/session-board/`
   klasörüne kopyalar; bu yarı varsayılan olarak **kapalıdır**:
   **Capabilities → Plugins → Rescan**, ardından **Session Board** anahtarını aç.
5. Sol menüde **Kanban** satırı ve oturum satırlarında rozetler görünür. Ayarlar:
   **Settings → Plugins → Session Board** (WIP limiti, süre eşiği, okuma/yazma araç listeleri, test
   desenleri, varsayılan gruplama, rozet metni kısa/uzun).

`desktop/plugin.js` düzenlendikten sonra kopyanın yenilenmesi için **Rescan** gerekir. Ya da klasörü bir
geliştirme kopyasından symlink'le bağlarsan her kayıtta yeniden yüklenir.

## Ajan araçları

| Araç | Parametreler | Ne zaman |
|---|---|---|
| `session_classify` | `delegation` (`ben` / `yz-destekli` / `yz-yapar-ben-onaylarim` / `otonom`), `risk` (`dusuk` / `orta` / `yuksek`), `verification` (`test` / `goz` / `kaynak` / `uzman`), `work_type?` (`kod` / `arastirma` / `veri` / `yazi` / `tasarim`) | Yeni işe başlarken, ilk yanıttan önce. `yuksek` + `otonom` reddedilir. |
| `session_define` | `acceptance_criteria`, `context_refs[]` | Sınıflandırmadan hemen sonra; doğrulanabilir kabul kriteri. Kart `fikir → tanimli`. |
| `session_set_substate` | `substate`, `note?` | Kancaların göremediği durumlar: bilgi/erişim bekleme, inceleme için hazır vb. `onaylandi` konamaz. |

`skills/session-board/SKILL.md` ajana bu akışı öğretir. Sistem istemine tek paragraflık bir kural eklenir (önbellek
dostu, oturum boyunca sabit).

## Sorun giderme

| Belirti | Neden / çözüm |
|---|---|
| Kanban sayfası "404" ya da boş | REST arka ucu yüklenmemiş: `hermes plugins enable session-board` ve gateway restart. |
| Sol menüde Kanban yok, rozetler yok | Masaüstü yarısı kapalı: Capabilities → Plugins → Rescan → Session Board anahtarı. |
| Kartlar hareket etmiyor | Kancalar gateway başlangıcında yüklenir; etkinleştirmeden sonra restart gerekir. Kartı elle değiştirdiysen (`manual_override`) bir sonraki kullanıcı mesajına kadar kancalar dokunmaz. |
| Eski oturumlar "sınıflandırılmamış" | Normal. Oturumda ajanın `session_classify` çağırmasını bekle (en çok 3 tur hatırlatılır). |
| Sürükle-bırak reddedildi | Kart üstündeki kırmızı metin hangi kuralın engellediğini söyler (ör. yüksek riskli kart incelemeyi atlayamaz). |

## Durum modeli

| Aşama | Alt durumlar |
|---|---|
| fikir, tanimli | — |
| yapay-zekada, duzeltmede | okunuyor, okundu-yazilmadi, yaziliyor, yazildi-test-edilmedi |
| (her aşamada, aşama değişmez) | onay-bekliyor, bilgi-bekliyor, erisim-bekliyor |
| incelemede | yazildi-incelenmedi, duzeltme-istendi |
| bitti | onaylandi |

### Otomatik türetme (kancalar)

| Olay | Sonuç |
|---|---|
| Kullanıcı mesajı (`pre_llm_call`) | aktif aşama / okunuyor; `incelemede` iken → `duzeltmede`, `rounds += 1`; `manual_override` kalkar |
| Okuma aracı (`pre_tool_call`) | okunuyor (henüz yazma yoksa) |
| Metin akışı başlar, yazma yok (`on_stream_delta`, `on_interim_message`) | okundu-yazilmadi |
| Yazma / düzenleme / komut aracı | yaziliyor |
| Tur sonu (`post_llm_call`): yazma var, test yok | yazildi-test-edilmedi (aşama değişmez; incelemeye test koşunca ya da elle geçer) |
| Tur sonu: risk dusuk + verification test + testler geçti | bitti / onaylandi |
| Tur sonu: diğer | incelemede / yazildi-incelenmedi |
| Onay ya da sudo istemi (`on_human_input_request`) | onay-bekliyor → çözülünce önceki alt duruma döner |
| `clarify` sorusu | bilgi-bekliyor |
| `api_request_error` 401/403 ya da araç sonucunda yetki/anahtar hatası | erisim-bekliyor (tur sonunda korunur) |
| `post_compaction` | yeni oturum kimliği lineage köküne bağlanır |

Okuma ve yazma araç listeleri, test komutu desenleri ve erişim hatası desenleri ayarlardan değiştirilir.
Alt ajan oturumları (`parent_session_id` dolu ve alias yok) kart açmaz.

### Kurallar

- risk `yuksek` iken delegation `otonom` olamaz; `yuksek` riskli oturum `incelemede`yi atlayıp `bitti`ye geçemez.
- risk `dusuk` ve verification `test` ise testler geçince doğrudan `bitti/onaylandi`. Diğer durumlarda
  `bitti` yalnızca kullanıcı onayıyla olur (sürükle-bırak ya da rozet menüsü). Ajan aracı `onaylandi`
  koyamaz.
- `incelemede` WIP limiti 3'tür (ayarlanabilir). Sayı limiti aşınca kolon başlığı uyarı rengine döner.
- `rounds` 3'e ulaşınca kart `fikir`e döner ve "kriter yeniden yazılmalı" notu çıkar. `session_define`
  ya da elle bir değişiklik yapılana kadar otomatik türetme kartı ezmez.
- `okundu-yazilmadi` durumunda süre eşiğinden (15 dk) uzun kalan kart ⚠ ile işaretlenir.
- Elle değişiklik `manual_override = true` yapar; bir sonraki kullanıcı mesajına kadar kancalar o
  oturuma dokunmaz.

## REST

| Yöntem | Yol | Gövde |
|---|---|---|
| POST | `/board` | `{ids: [...], include_archived?: bool}` → kartlar (her kartta `groups` / `timeline`: son işlemler özeti), üst veri, arşivliler, ayarlar, `subagents: {id: [satır]}` |
| POST | `/cards/{id}/stage` | `{stage}`; kural ihlalinde 409 `{detail}` |
| POST | `/cards/{id}/substate` | `{substate}` |
| POST | `/cards/{id}/labels` | `{delegation?, risk?, verification?, work_type?}` (`null` temizler) |
| GET/PUT | `/settings` | ayarlar; geçersiz değerde 422 |

Her değişiklik `plugin.session-board.card.changed` olayını yayınlar. Masaüstü buna göre yeniler; ayrıca
5 sn aralıkla yoklama yapar.

## Testler

```bash
cd ~/.hermes/plugins/session-board
# fastapi + ruamel gereken testler için gateway'in venv python'u (ps / installs/*/environments/*/venv)
PY=$(ls -td ~/.hermes/installs/*/environments/*/venv/bin/python | head -1)
$PY -m unittest discover -s tests -v
node --import ./tests/desktop/register.mjs --test tests/desktop_smoke.test.mjs
hermes plugins doctor ~/.hermes/plugins/session-board
hermes plugins validate ~/.hermes/plugins/session-board
```
