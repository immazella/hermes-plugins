# Arka plan işleri sekmesi — kısa tasarım

Tarih: 2026-11-21 · Durum: onay bekliyor · Boyut: küçük değişiklik (tek eklenti, tek sekme)

## Amaç
Masaüstü sağ panelinde, odaktaki sohbette ajanın arka planda başlattığı işleri (`terminal(background=true)`)
durumlarıyla gösteren bir liste. Neden: hangi sunucunun/testin açık kaldığını sohbeti kaydırmadan görmek,
sunucuyu tek tıkla açmak ya da kapatmak (ör. İş Başvuru Asistanı :8765, uzun pytest koşusu).

## Kullanıcı kararları
- Sağ panelde, sohbetin yanında bir **liste** (uygulamanın kendi ekranı gömülmez).
- Kapsam: **bu sohbette** arka planda çalıştırılan işler ve durumları.
- Yer: session-board eklentisinin sağ panel sekmesi (yaklaşım A).

## Yaklaşımlar
- **A. session-board'a sekme (seçildi):** sağ panel, REST ve kanca altyapısı hazır (Oturum dosyaları sekmesi).
- B. Ayrı eklenti: temiz ayrım ama altyapı tekrarı. Seçilmedi.
- C. Yalnız sohbet satırı rozeti: liste isteğini karşılamaz. Seçilmedi.

## Hedefler / hedef olmayanlar
- Hedef: başlatılan her arka plan işi; durum (çalışıyor / bitti · çıkış kodu / durduruldu / bilinmiyor),
  süre, kısa komut, klasör, dinlediği yerel port.
- Düğmeler: port varsa **Aç** (tarayıcıda `http://127.0.0.1:<port>`); çalışıyorsa **Durdur** (onaysız).
- Hedef değil: canlı çıktı akışı (Hermes çıktıyı eklentiye vermiyor); başka sohbetlerin ya da Hermes dışında
  başlatılan süreçlerin listesi; süreci yeniden başlatma.
- Başarısızlık sayılır: Durdur'un bu sohbette kaydedilmemiş bir süreci (ya da PID'i yeniden kullanılmış başka
  bir süreci) öldürebilmesi; ölmüş bir işin "çalışıyor" görünmesi.

## Tasarım (AI önerisi, düzeltilebilir)
- **Neden kanca:** REST uçları panel sunucusunda, arka plan işleri gateway sürecinin belleğinde; ikisi ayrı
  süreç. Bu yüzden session-board kancaları işi başlarken kendi `data.db`'sine yazar (dosyalar sekmesiyle aynı).
- **Veri:** yeni isteğe bağlı `session_processes` tablosu: `root_id, proc_id, pid, pid_start, command, cwd,
  started_ts, ended_ts, exit_code, state`; anahtar `(root_id, proc_id)`; kart anahtarı `store.resolve` ile.
- **Kayıt:** `post_tool_call` — başarılı `terminal` çağrısı `background=true` ve sonucunda `session_id`+`pid`
  varsa satır eklenir; PID'in başlangıç zamanı (`ps -o lstart`) da saklanır. `process_manage` sonuçları
  (`poll/wait/kill` → `exited`, `exit_code`) ve tur başındaki "Background process … exited/matched" bildirimleri
  durumu günceller.
- **Canlı durum (okuma anında):** PID yaşıyor ve başlangıç zamanı aynıysa çalışıyor; değilse kayıtlı çıkış kodu
  ile bitti, kod bilinmiyorsa "bitti". Port: PID ve alt süreçlerinin dinlediği TCP portları (`lsof`).
- **REST:** `GET /processes/{session_id}` (yeni üstte). `POST /processes/{session_id}/stop {proc_id}` → kayıt o
  oturumda yoksa 404; PID başlangıç zamanı tutmuyorsa 409 (yeniden kullanılmış PID); tutuyorsa süreç grubuna
  SIGTERM, 5 sn sonra hâlâ yaşıyorsa SIGKILL; durum `stopped`.
- **Masaüstü:** sağ panelde "Arka plan" sekmesi (Oturum dosyaları yanına), odaktaki oturum, 3 sn'de bir yenileme.
  Satır: durum noktası · kısa komut · port · süre · klasör; Aç / Durdur. Boş durum: "Bu sohbette arka planda
  çalışan iş yok". Dil: eklentinin TR/EN ayarı.
- **Test:** çekirdek (kayıt, durum güncelleme, PID yeniden kullanımı, port bulma) ve REST (liste, durdurmada
  oturum + PID doğrulaması) Python test-önce; masaüstü node testi + önizleme sayfasında göz kontrolü.

## Bağımlılık
`feat/session-files` dalı (sağ panel sekme altyapısı) henüz main'e birleşmedi ve kurulu kopyada yok; bu iş o
dalın üstüne (`feat/session-processes`) kurulur. Canlıya almak için ikisi birlikte kurulu kopyaya aktarılır.

## Kurucuya bırakılanlar
Tablo/indeks ayrıntısı, satır stili, komut kısaltma kuralı, liste üst sınırı.

## Bilinen sınır
Eski sohbetler boş kalır (yalnız bundan sonra başlatılan işler). Canlı sekme gateway yeniden başlatma +
Plugins → Rescan ister (kullanıcı yapar).
