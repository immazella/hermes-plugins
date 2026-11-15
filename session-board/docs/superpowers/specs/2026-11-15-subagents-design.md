# Alt ajanları Kanban kartında gösterme — kısa tasarım

## Amaç
Bir oturum `delegate_task` ile alt ajan çalıştırdığında hangi alt ajanların hangi oturuma bağlı olduğu, ne iş
yaptığı ve şu an ne durumda olduğu Kanban'da görünsün. Bugün eklenti `parent_session_id` dolu oturumları
tamamen atlıyor; alt ajan işi panoda görünmüyor.

## Yaklaşımlar
- **A — Ana kartın içinde bağlı görev listesi (seçilen, kullanıcı kararı 2026-11-15).** Pano kalabalıklaşmaz,
  WIP değişmez; alt ajanın çıktısını ana ajan değerlendirdiği için onay ana kartta kalır.
- B — Her alt ajan ayrı kart: görünür ama tek oturum 5 kart üretebilir; onaylanmayan kartlar İncelemede birikir.
- C — A varsayılan + "ayrı kart" seçeneği: B'nin sorunlarını taşır, şimdilik gereksiz.

## Hedefler
- Ana kartta: `Alt ajanlar 2/3 ✓` özeti + satır başına durum simgesi (⟳ çalışıyor, ✓ tamamlandı, ✗ başarısız,
  ⏸ kesildi, ? bilinmiyor), görev metni (kısaltılmış), süre ya da çalışırken son araç.
- Satırın üstüne gelince: tam görev, rol, sonuç özetinin başı (≤300 karakter), süre.
- Oturum satırı rozetinde çalışan alt ajan varsa `⟳2` eki.
- İç içe alt ajanlar (alt ajanın alt ajanı) en üstteki ana karta bağlanır, girinti ile gösterilir.
- Geçmiş 6 alt ajan oturumu `state.db`'den bir kez geriye dönük doldurulur.

## Hedef dışı / istenmeyenler
- Alt ajan için ayrı kart, ayrı onay, ayrı etiket yok.
- Alt ajan durumu ana kartın aşamasını/alt durumunu **değiştirmez** (kurallar aynen kalır).
- Alt ajanın konuşma içeriği kopyalanmaz; yalnızca üst veri + kancanın zaten redakte ettiği özetin başı.

## Nasıl (kararlaştırılan + benim kararlarım)
- **Kaynak:** Hermes'in `subagent_start` (parent_session_id, child_session_id, child_subagent_id,
  parent_subagent_id, child_role, child_goal) ve `subagent_stop` (child_status, child_summary, duration_ms,
  tool_call_history) kancaları. Senkron ve arka plan delegasyonların ikisi de `_finalize_child_results`
  üzerinden `subagent_stop` tetikliyor.
- **Canlı etkinlik (benim kararım):** `pre_tool_call` alt ajan oturum kimliğiyle gelirse kart açılmaz; yalnız
  o alt ajan satırının `last_tool` ve `tool_count` alanı güncellenir.
- **Depo:** yeni `subagents` tablosu (`child_session_id` PK, `root_id`, `parent_session_id`, `subagent_id`,
  `parent_subagent_id`, `depth`, `goal`, `role`, `status`, `summary`, `last_tool`, `tool_count`,
  `started_at`, `ended_at`, `duration_ms`). `root_id` = ana oturumun lineage kökü; ana oturum kendisi bir alt
  ajansa onun `root_id`'si.
- **Takılı kalanlar (benim kararım):** gateway çökerse `stop` gelmeyebilir. Pano isteğinde `running` satırın
  `state.db` oturumu `ended_at` taşıyorsa durum `bilinmiyor` olur.
- **Geriye dönük doldurma (benim kararım):** eklenti ilk yüklenişte (ayar anahtarı `subagents_backfilled`)
  `state.db`'deki `parent_session_id` dolu, başlığı `Subagent:` ile başlayan oturumları okur: görev = başlık
  (önek atılmış), özet = son asistan mesajının başı, durum = `ended_at` varsa `tamamlandı`, yoksa `bilinmiyor`.
  Sadece okuma; `state.db`'ye yazılmaz.
- **REST:** `/board` yanıtına `subagents: {istenen_id: [satırlar]}` eklenir (kartı olmayan oturumlar dahil).
- **Masaüstü:** `KanbanCard` altına liste (en çok 5 satır, fazlası `+k daha`, tıklayınca açılır);
  tooltip'e özet. Satıra tıklama ana oturumu açar (alt ajan oturumları kenar çubuğunda gizli).
- **Testler:** store, deriver/kanca (sentetik kwargs), API (`/board` alt ajan alanı, takılı satır), geriye dönük
  doldurma (sahte `state.db`), node smoke (kart listesi + rozet eki). Mevcut 88 Python + node testleri geçmeye
  devam eder.

## İnşa edene kalan
Satır görünümünün ince ayarı (renk, yazı boyutu) mevcut kart stilini izler.
