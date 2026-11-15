---
name: session-board
description: Use when starting or progressing work in a session tracked by session-board. Classify, define, update substate.
---

# session-board — oturum iş akışı

Her oturum bir karttır. Aşamalar: `fikir → tanimli → yapay-zekada → incelemede → (duzeltmede) → bitti`.
Kancalar alt durumu çoğunlukla kendisi türetir (okuma, yazma, test, onay, tur sonu). Senin işin, kancaların
göremediği bilgiyi vermek.

## Yeni bir işe başlarken (ilk turda, çalışmaya geçmeden önce — zorunlu)

Oturum sınıflandırılmamışsa ilk yanıtından önce aşağıdaki iki aracı çağır. Kullanıcı mesajında
`[session-board] Bu oturum henüz sınıflandırılmamış…` notu görürsen bu adımı atlamışsın demektir:
şimdi yap.

1. `session_classify(delegation, risk, verification, work_type?)`
   - delegation: `ben` | `yz-destekli` | `yz-yapar-ben-onaylarim` | `otonom`
   - risk: `dusuk` (geri alınır) | `orta` | `yuksek` (geri alınmaz / dışarı gider: yayın, ödeme, e-posta, silme)
   - verification: `test` | `goz` | `kaynak` | `uzman`
   - work_type: `kod` | `arastirma` | `veri` | `yazi` | `tasarim`
   - Kural: risk `yuksek` iken delegation `otonom` olamaz. Emin değilsen riski yüksek seç.
2. `session_define(acceptance_criteria, context_refs)` — kabul kriteri doğrulanabilir olsun ("testler geçer",
   "X dosyası Y'yi içerir"); `context_refs` dosya yolları / URL'ler.

Kullanıcı sınıflandırmayı ya da kriteri zaten verdiyse onu kullan; tahmin edemiyorsan tek bir soruyla sor.

## Çalışırken

- Kullanıcıdan bilgi bekleyerek duruyorsan: `session_set_substate("bilgi-bekliyor", note=...)`.
- Erişim/anahtar eksikse: `session_set_substate("erisim-bekliyor", note=...)`.
- Kod yazdıysan doğrulama komutunu (test) çalıştır; test koşmadan biten tur kartı
  `yazildi-test-edilmedi`de bırakır ve incelemeye geçmez.
- `onaylandi` / `bitti`yi sen koyamazsın: yalnızca kullanıcı onaylar (ya da risk `dusuk` + verification
  `test` iken testler geçince otomatik olur).
- Aynı iş 3 inceleme turunda kabul edilmezse kart `fikir`e döner ("kriter yeniden yazılmalı"): kullanıcıyla
  kriteri netleştirip `session_define` ile yeniden yaz.
