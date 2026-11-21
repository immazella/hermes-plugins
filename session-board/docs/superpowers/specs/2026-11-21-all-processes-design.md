# Arka plan sekmesi: tüm sohbetler — kısa tasarım

Tarih: 2026-11-21 · Durum: kullanıcı onayladı ("kalanların hepsi onaylandı") · Boyut: küçük değişiklik
Önceki: `2026-11-21-background-processes-design.md` (tek sohbet). Önizleme: `docs/screenshots/all-processes-mockup.png`.

## Kullanıcı kararları
- Sekme **bütün sohbetlerin** arka plan işlerini tek ekranda gösterir.
- Her satırda: işin **hangi sohbete ve projeye** ait olduğu, **ne zamandır sürdüğü**, **çok kısa açıklama** (ne işe yaradığı).
- Açıklama kaynağı: **ajan yazar** — arka plan işi başlatınca bir satırlık açıklamayı eklentiye kaydeder. Yazmazsa
  (ya da iş başka yerden başladıysa) **komuttan tahmin** edilir.
- Önizlemedeki ekler de onaylandı: "Hepsi / Bu sohbet" filtresi; açık sohbetin işinde "bu sohbet" etiketi;
  "Çalışıyor" ve "Son bitenler" grupları; biten işler 24 saat listede kalır; sol sohbet listesinde arka planda işi
  olan sohbetin yanında yeşil sayı.

## Yaklaşımlar (açıklama kaynağı)
1. **Ajan yazar + komuttan tahmin yedeği (seçildi).**
2. Yalnız komuttan tahmin — maliyetsiz ama genel kalır.
3. Model özetler — ek maliyet ve gecikme.

## Tasarım (AI önerisi)
- **Veri:** `session_processes`'e `description TEXT`, `project TEXT` sütunları (eski tabloya ALTER; tablo isteğe bağlı
  olduğundan yokken de çalışır).
- **Proje:** iş başlarken işin klasörünün git kökünün adı, yoksa klasör adı; o da yoksa sohbetin projesi.
- **Açıklama aracı:** `session_process_note(proc_id, description)` (≤80 karakter) — yalnız bu sohbette kayıtlı işe
  yazar. Sistem istemi kuralına bir cümle: arka plan işi başlatınca açıklamasını kaydet.
- **Yedek açıklama:** `procs.describe(command, project)` kural tablosu (uvicorn/gunicorn → "<proje> web sunucusu",
  vite/npm run dev → "<proje> geliştirme sunucusu", pytest/unittest → "<proje> testleri", worker/celery →
  "<proje> arka plan işçisi", python x.py → "<proje> · x.py", diğer → komutun ilk kelimesi).
- **REST:** `GET /processes` — tüm sohbetler; çalışanlar + son 24 saatte bitenler; her satırda `session_id`,
  `session_title`, `project`, `description` (+ önceki alanlar). Sohbet adı state.db'den (`_session_meta`).
  Eski `GET /processes/{id}` ve `/stop` aynen kalır (durdurma hâlâ işin kendi sohbetine göre doğrulanır).
- **Masaüstü:** sekme önizlemedeki düzen: başlık "Tüm sohbetler · N çalışıyor", filtre Hepsi/Bu sohbet (varsayılan
  Hepsi), gruplar, satır: durum noktası · kalın açıklama · sağda "2 sa 14 dk · 16:07'den beri" / bitenlerde
  "bitti · 0 · 5 dk 42 sn"; ikinci satır proje etiketi · sohbet adı · "bu sohbet"; üçüncü satır soluk komut; Aç :port /
  Durdur. Sohbet satırı rozetinde çalışan iş sayısı (yeşil). Dil TR/EN.

## Hedef olmayanlar
Uzak (sandbox) süreçleri durdurmak; başka profillerin işleri; açıklamayı arayüzden düzenlemek.

## Bilinen sınır
Yeni araç ve kural gateway yeniden başlatma sonrası yeni sohbetlerde etkin; önceki işler yedek açıklamayla görünür.
