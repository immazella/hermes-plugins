# Anlık iş, ilerleme ve plan aşaması — kısa tasarım

## Amaç (kullanıcının sözleriyle)
"Cidden ne yaptığını bilmek istiyorum": oturumun **şu an ne yaptığı**, **ne kadar ilerlediği** ve bir plana göre
çalışıyorsa **planın hangi aşamasında olduğu** sembolik olarak görünsün — Kanban kartında **ve** kenar çubuğundaki
oturum rozetinde. Bugün rozet yalnız 10 sabit alt durumdan birini gösteriyor ("yazıyor", "test yok"…).

## Yaklaşımlar
- **A — Araç olayları + Hermes `todo_list` (seçilen, kullanıcı kararı 2026-11-15).** Anlık iş araç argümanlarından,
  plan `todo_list` sonucundan türetilir; ajanın ek bir şey bildirmesi gerekmez.
- B — A + `docs/superpowers/plans/*.md` ayrıştırma: eklentiyi bir dosya biçimine bağlar; superpowers zaten görev başına
  todo açtırıyor.
- C — Ajanın `session_progress` aracıyla bildirmesi: ajan unutursa bilgi bayatlar, her bildirim ek araç çağrısı.

## Biçim (kullanıcı kararı 2026-11-15: emoji yok)
Etkinlikler düz metin: `test yazıyor: test_api.py`, `test koşuyor 119/119 ✓`. Yalnız plan adımları (●◐○✕) ve
test/alt ajan sonucu (✓ ✗ ⟳ ?) için tek karakterlik tipografik işaretler kalır; alt ajandaki ⏸ yerine `‖`.

## Ne görünür
**Kenar çubuğu rozeti (dar, ~110 px):** ajan çalışırken alt durum metni yerine `simge + hedef`, plan varsa `· 3/5`:
`plugin.js · 3/5`, `119/119 ✓`, `store.py`, `git commit`, `GLiNER Türkçe`. Bekleme durumları
(onay?/bilgi?/erişim?) ve inceleme/onaylı durumları **öncelikli** kalır — aynen bugünkü gibi görünür.
Tur bitince rozet alt duruma döner (incele, test yok…).

**Kanban kartı:** üç satır.
```
düzenliyor: desktop/plugin.js            (çalışırken; değilse "son: 119/119 ✓ · 3 dk önce")
Plan ●●●◐○  3/5 · Görev 4: Masaüstü listesi  (todo_list varsa)
Bu tur: 4 dosya · 119/119 ✓ · 18 araç · 12 dk
```
**İpucu (rozet ve kart):** alt durum + plan adımlarının tam listesi (●/◐/○/✕) + son 8 işlemin zaman akışı.

## "Yazıyor" ne yazıyor? (kullanıcı isteği 2026-11-15: "test yazıyor gibi")
Düzenleme (patch, write_file) dosya yoluna göre fiile çevrilir; ilk eşleşen kazanır:
| Yol | Rozet |
|---|---|
| `tests/`, `test_*.py`, `*_test.py`, `*.test.*`, `*.spec.*`, `__tests__/` | test yazıyor |
| `docs/**/plans/**` | plan yazıyor |
| `docs/**/specs/**`, `*design*.md` | tasarım yazıyor |
| `*.md`, `*.txt`, `*.rst`, `README*` | doküman yazıyor |
| `*.json`, `*.yaml`, `*.yml`, `*.toml`, `*.ini`, `*.cfg`, `.env*`, `Dockerfile` | ayar yazıyor |
| `*.css`, `*.scss`, `*.html`, `*.svg` | arayüz yazıyor |
| diğer kod uzantıları (py, js, ts, tsx, go, rs, …) | kod yazıyor |
| geri kalan | dosya yazıyor |

Aynı ayrım komutlarda: test deseni → test koşuyor (bitince `119/119 ✓`), `git` → git commit/push…, derleme
(`build`, `tsc`, `vite build`) → derliyor, kurulum (`pip/npm install`) → kuruyor, sunucu başlatma
(`run`, `dev`, `serve`, `uvicorn`) → başlatıyor, diğer → ilk iki kelime.
Rozet metni ayarı (`kısa`/`uzun`, mevcut ayar): **kısa** → `test yazıyor · 3/5`; **uzun** → `test yazıyor: test_api.py · 3/5`.
Kartın ilk satırı her zaman hedefi de gösterir.

## Etkinlik sınıfları (simge → kaynak)
okuyor (read_file, search_files: dosya adı / desen) · düzenliyor (patch, write_file: dosya adı) ·
test (terminal'de test deseni; bitince `geçen/toplam ✓|✗`, sayı çıkmazsa çıkış koduna göre ✓/✗) ·
komut (terminal: ilk 1–2 kelime, ör. `git commit`, `npm run build`) · kod çalıştırıyor (execute_code) ·
araştırıyor (web_search/web_extract: sorgu ya da alan adı) · tarayıcı (browser_*) · alt ajan (delegate_task) ·
soru (clarify) · skill (skill_view: ad) · plan (todo_list) · diğer araçlar: araç adı.
Test sonucu ayrıştırma: unittest (`Ran N` + `OK`/`FAILED (failures=, errors=)`), pytest (`x passed, y failed`),
node:test (`ℹ pass/fail`), jest/vitest (`Tests: … passed, … total`).

## Hedef dışı / istenmeyenler
- Komutun ya da dosyanın içeriği saklanmaz; komuttan yalnız ilk iki kelime, hedeflerden yalnız dosya adı / ≤40 karakter.
  `KEY=`, `token`, `--password` vb. içeren parçalar hiç yazılmaz.
- Aşama/alt durum kuralları değişmez; etkinlik yalnız gösterimdir.
- Pano her araçta ek yenilenmez (mevcut kart güncellemesi zaten yayın yapıyor; ek yayın yok).

## Benim kararlarım (düzeltilebilir)
- **Plan kaynağı:** `todo_list`'in *sonucu* (liste + durumlar; merge'ü doğru kapsar). Liste tamamen bitince/boşalınca
  plan satırı "✓ plan tamam 5/5" olarak tur sonuna kadar kalır, sonraki kullanıcı mesajında boş liste gizlenir.
- **Ajan kuralı:** sistem istemi bölümüne "3+ adımlı işte todo_list kullan, adım durumlarını güncel tut" eklenir
  (600 karakter sınırı içinde; yeni oturumlarda etkili).
- **Depo:** kartlara `activity` (son işlem JSON) ve `plan` (JSON) kolonları; `turns` tablosuna tur sayaçları
  (dosyalar, araç sayısı, son test, tur başı); yeni `activity_log` tablosu (oturum başına son 20 kayıt).
- **Alt ajanlar:** alt ajan satırındaki "son araç" da aynı simge+hedef biçimini kullanır.
- **Ayar:** "Rozette anlık işi göster" (varsayılan açık).

## Testler
Sınıflandırıcı (araç + argüman → simge/hedef, gizli bilgi maskeleme), test çıktısı ayrıştırıcı, deriver/kanca
(todo sonucu → plan; tur sayaçları; tur sonu temizliği), API (`/board` alanları), node (rozet önceliği, kart satırları,
ipucu). Mevcut 119 Python + 15 node testi geçmeye devam eder.
