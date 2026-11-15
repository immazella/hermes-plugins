# İşlem grupları — rozet ipucunda (tasarım)

Onaylı görsel taslak: `~/hermes-plugins/tools/preview/session-board/islem-gruplari-ipucu.html`.

## Kullanıcı kararları (2026-11-15)
- Kanban tablosu aynı kalır. Ayrıntı yalnız rozetin fare ipucunda: düz "Son işlemler" listesi yerine gruplu görünüm.
- Her işlemde saat + dosya/hedef kalır; ayrıca süre, ✓/✗, satır farkı (+n −m).
- Grup adları tek kelime; 16 grup: Okuma, Kod, Sınama, Test, Belge, Git, Commit, Derleme, Çalıştırma, Web, Görsel,
  Düşünme, Plan, Soru, Ajan, Hafıza (+ Diğer). Uzak/Kabuk/Arama/Arayüz/Ayar ayrı grup değil.
- Her grubun kendi rengi; ✗ her zaman kırmızı, bekleme (onay?/bilgi?/erişim?) önde ve kendi renginde.
- Rozet rengi model çalışırken anlık işin grubunun rengi.
- Test ve Ajan ipucunda hap: `● test · 21/21`, `● ajan · 1/3 ⟳2`.
- Düşünme grubu: "düşündü / yanıt yazdı" + süre; art arda gelenler tek satır.

## Eşleme (activity.group)
| Grup | Kaynak |
|---|---|
| Okuma | read_file, search_files, ls/find/tree/rg komutları |
| Kod | kod / arayüz / ayar / diğer dosya yazımı |
| Sınama | test dosyası yazımı |
| Belge | doküman / tasarım / plan dokümanı yazımı |
| Test | test komutları |
| Git | git status/log/diff/show/branch/blame/remote/config… |
| Commit | git add/commit/merge/checkout/switch/stash/push/pull/fetch/clone/rebase/reset/tag/restore… |
| Derleme | build, install, sunucu başlatma |
| Çalıştırma | execute_code, diğer kabuk komutları (cat/head/grep/rm/mv/node…) |
| Web | web_search, web_extract, browser_* |
| Görsel | vision_analyze |
| Düşünme | model düşünmesi, yanıt yazımı |
| Plan | todo_list, skill_view, session_* araçları |
| Soru | clarify |
| Ajan | delegate_task |
| Hafıza | memory, context_notes, skill_manage, vault altındaki dosya yazımı, beyin.py |
| Diğer | kalanlar (araç adıyla) |

## Veri
- `activity_log` yeni kolonlar: `grp`, `ms`, `ok`, `added`, `removed`. Sınır 20 → 50.
- Süre ve ✓/✗ `post_tool_call`'dan (`duration_ms`, `status`, `tool_call_id` ile eşlenir; yoksa araç adına göre FIFO).
- Satır farkı: patch (old/new_string, V4A patch metni) ve write_file (yalnız +satır). İçerik saklanmaz.
- Heredoc gövdesi komut sayılmaz.
- `/board` kart başına `log` yerine `groups` özeti: toplam, süre, ✗ sayısı, son 3 test koşusu, en çok 6 grup
  (yeniden eskiye), her grupta en çok 3 işlem, kalan gruplar ad+sayı.
- Eski kayıtlar: grup fiil/türden tahmin; süre/✓✗/satır farkı yok.

## Gizlilik
Komuttan en çok ilk iki kelime, dosyadan yalnız ad (mevcut kurallar). Satır farkı yalnız sayı.
