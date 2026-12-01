# Denetim Döngüsü (Audit Loop)

Amaç: Mimari her güncellendiğinde denetle; Critical/High kalmayana ve iki ardışık delta denetimi TEMİZ
dönene kadar döngüyü sürdür.

## Döngü
1. **Güncelle** → `docs/ARCHITECTURE.md` (tek kanonik dosya; sürüm başlıkta, delta zinciri yok).
2. **Denetle** → her sürümde en az 3 mercek:
   - Tutarlılık (çelişki, şema↔metin, sayı tekrarı)
   - Dağıtık doğruluk (durum makineleri, yüklemler, lease/fence, merge)
   - Güvenlik (güven kökü, injection, ağ, yayın)
   - Ürün/MVP (vaat–kapsam uyuşmazlığı) — büyük kapsam değişiminde
   - Ön büro (planlama/anayasa/context) — o katman değiştiğinde
3. **Triyaj** → her bulgu: Critical / High / Medium / Low + sahte-pozitif gerekçesi.
4. **Düzelt** → her düzeltme mekanizma + referans + negatif test adlandırır.
5. **Delta denetimi** → yalnız değişen bölümler + bir tam tutarlılık geçişi.
6. **Tekrar** → TEMİZ olana kadar.

## "Sorun kalmadı" tanımı (bitiş kuralı)
- Açık **Critical/High = 0**
- Açık **Medium = 0** veya her biri §19'da gerekçeli "kabul edildi" olarak kayıtlı
- **İki ardışık delta denetimi** yeni çelişki/regresyon bildirmiyor
- Low'lar backlog'a yazılır; bitişi engellemez

Bu tanım olmadan döngü sonsuza gider; "sıfır bulgu" gerçekçi değil, "sıfır kritik + kayıtlı kabul" gerçekçi.

## Sertlik kuralları
- Her bulgu bir alıntıya/satıra bağlanır; genel tavsiye ("daha fazla test") geçersiz.
- Düzeltme prose ile değil, mekanizma ile yapılır: zorlayan bileşen + referans değer + negatif test.
- Aynı bulgu iki turda düzelmiyorsa: ya tasarım yanlış ya bulgu yanlış; ikisi de yazılır.
- Bir turda 3'ten fazla yeni Critical çıkarsa sürüm "yeniden tasarla" kapsamına alınır.
- Denetçi sayısı en fazla 4; her biri kendi merceğinde, kesişim yalnızca sınırlarda.

## Bütçe
- Sürüm başına en fazla 3 döngü.
- 3 döngüde temizlenmiyorsa: kapsam küçültülür (özellik ertelenir) ve temiz kalan çekirdek yayınlanır.
- Bu, "her şeyi düzelt" ile "asla bitirme" arasındaki dengeyi korur.

## Kayıt
- Her sürüm için: ARCHITECTURE-vN.md, AUDIT-vN-<mercek>.md, CHANGELOG satırı.
- Kabul edilen Medium'lar §19'da: bulgu, gerekçe, tekrar değerlendirme tarihi.

## Yasaklar
- Denetimi "onay töreni"ne çevirmek (auditor found nothing because it was told to).
- Bulguları düzeltmeden "kabul edildi" yazmak.
- Yeni özellik eklerken denetimi atlamak.
- Bir önceki denetimin kapanmamış bulgusunu sessizce silmek.
