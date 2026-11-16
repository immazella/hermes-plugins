# Oturum dosyaları sekmesi — kısa tasarım

Tarih: 2026-11-16 · Durum: onay bekliyor · Boyut: küçük değişiklik (tek eklenti, tek sekme)

## Amaç
Masaüstü sağ panelinde (Changes / Terminal / Files yanında) açık oturumda ajanın ürettiği dosyaları
gösteren bir sekme. Tıklanan dosya VS Code'da açılır. Neden: oturumun çıktısına klasör ağacında aramadan
tek tıkla ulaşmak.

## Kullanıcı kararları
- Sekme sağ panelde, ekran görüntüsündeki kenar listesi düzeninde.
- Tıklayınca dosya **VS Code'da** açılır.
- Kapsam **A**: yalnız odaktaki (açık) oturum; sohbet değişince liste değişir.
- Yaklaşım **2**: session-board kancaları ajan çalışırken her yazmayı kendi veritabanına kaydeder.

## Yaklaşımlar
1. state.db'den okuma anında türetmek — eski oturumlarda da çalışır, yeni veri yok. Seçilmedi.
2. **Kancalarla canlı kayıt (seçildi)** — anlık ve hızlı; yalnız bundan sonraki oturumlar dolar.
3. Ayrı eklenti — altyapı tekrarı, ikinci eklenti yönetimi. Seçilmedi.

## Hedefler / hedef olmayanlar
- Hedef: `write_file` ve `patch` ile yazılan dosyalar + asistan yanıtındaki `MEDIA:` yolları.
- Hedef değil: terminal komutlarıyla oluşan dosyalar; tüm oturumların listesi; eski oturumlar için geriye
  dönük doldurma; dosya silme/yeniden adlandırma.
- Başarısızlık sayılır: listede ajanın üretmediği bir dosya görünmesi; aç ucuyla rastgele bir yolun
  açılabilmesi.

## Tasarım (AI önerisi, düzeltilebilir)
- **Veri:** `data.db`'de yeni `session_files` tablosu: `root_id, path (mutlak), kind (created|edited|media),
  first_ts, last_ts, count`; anahtar `(root_id, path)`. Kart anahtarı mevcut lineage/alias çözümüyle
  (`store.resolve`) — sıkıştırma sonrası aynı kart. Alt ajanların yazdıkları ana kartın listesine girer.
- **Kayıt:** `post_tool_call` başarılı `write_file`/`patch` için yolu yazar. Dosya çağrıdan önce yoksa
  `created`, varsa `edited` (bunun için `pre_tool_call`'da var olup olmadığı not edilir); bir kez
  `created` olan sonradan düzenlense de `created` kalır. Tur sonunda (`post_llm_call`) asistan metnindeki
  `MEDIA:/mutlak/yol` satırları `media` olarak eklenir. Başarısız çağrılar kaydedilmez.
- **REST** (`dashboard/plugin_api.py`): `GET /files/{session_id}` → en yeni üstte liste, dosya hâlâ var mı
  bilgisiyle. `POST /files/{session_id}/open {path}` → yol o oturumun tablosunda yoksa 404; varsa
  `code <yol>` (bulunamazsa `open -a "Visual Studio Code" <yol>`), argüman listesiyle, kabuk yok.
- **Masaüstü** (`desktop/plugin.js`): `panes` alanına sağa yerleşen "Dosyalar / Files" sekmesi; odaktaki
  oturumu SDK'nın odak durumundan okur, 5 sn'de bir yeniler. Satır: dosya adı · kısa klasör (proje köküne
  göreli, yoksa `~`) · saat · `yeni` / `düzenlendi` / `paylaşıldı`. Silinmiş dosya soluk ve tıklanamaz.
  Boş durum: "Bu oturumda henüz dosya üretilmedi". Dil: eklentinin mevcut TR/EN ayarı.
- **Test:** çekirdek (kayıt, created/edited, media ayrıştırma, alias) ve REST (liste, aç ucunun yol
  doğrulaması) Python testleri test-önce; masaüstü sekmesi node testi + önizleme sayfasında göz kontrolü.

## Kurucuya bırakılanlar
Tablo/indeks ayrıntısı, satır stili, `code` bulunamazsa hata mesajı metni, liste üst sınırı (öneri 500).

## Bilinen sınır
Canlı sekme gateway yeniden başlatma + Plugins → Rescan ister (kullanıcı yapar).
