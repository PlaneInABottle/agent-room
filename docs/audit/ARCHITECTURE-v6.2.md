# Agent Room — Mimari (v6.2, kanonik)

> Tek kanonik dosya: `docs/ARCHITECTURE.md`. Eski sürümler ve delta dosyaları silindi.
> Sürüm numarası yalnız bu başlıkta ve aşağıdaki tarih satırında yaşar.

Tarih: 2026-12-01 · Durum: KİLİTLİ (v6.2)
v6.1 üçüncü dış denetimden 5 kritik yüklem + 6 tutarlılık bulgusu aldı; v6.2 bunları kapatır (§0.3).
v6 dış denetimden 4 kritik + 12 tutarlılık bulgusu aldı; v6.1 bunları kapatır (§0.1).
v5 + v5.1 iki denetimden UNSOUND aldı (12 tutarlılık + 12 güvenlik bulgusu).
Bu belge tek dosyadır; delta zinciri kapatılmıştır. Öncesi geçersizdir.

Kural: mekanizma yoksa değişmez yok. Her değişmez; zorlayan + referans + negatif test taşır.

---

## 0. Bu sürümde kapanan bulgular

| Bulgu | Kapanış |
|---|---|
| Y-1 batch'te 1..k-1 commit'inin verdict'i yok | Gate parti koşusunda her aday için ayrı verdict üretir (§8.3) |
| Y-2 quorum ile one_live_exec çakışıyor | İndeks (target, runner) bazına indi (§4) |
| Y-3 verify_pass aktörü gate, quorum gate'siz | verify_pass aktörü hub toplayıcısı; gate yalnız örneklem/parti kararı verir (§9) |
| Y-4 I24 ile %10 örneklem çelişiyor | Örneklem imzalı örneklem kararına dönüştü; her aday için sampled/not_sampled (§9.3) |
| Y-5 M1'de 3 runner vs 2 runner | M1 = 3 runner + 1 gate; deterministik işlerde k=2, judgment'ta k=3 (§17) |
| Y-6 verdict_valid başarısız verdict'i kabul ediyor | verdict='pass' + published_commit + gate_image_digest + nonce eklendi (§6.2) |
| Y-9 submitted çıkışı yok | exec.finish + startup sweeper; submitted 2*TTL sonra finished (§5) |
| Y-10 overlay kuralı / I23-25 testsiz | Tek dosya; I23–I29 test eşlemesi §1.1'de (I24/I28/I29 = N33–N35) |
| Y-11 örneklem oranı beş yerde | Tek politika: sample_rate (§9.3) |
| F1 gate anahtarı güvenilmeyen kodla aynı konteynerde | runner/signer ayrı konteyner, ayrı uid, anahtar yalnız signer'da (§8.1) |
| F2 hub→gate kanalı tanımsız | gate-broker: mTLS, tek yönlü kuyruk, anahtarsız (§8.2) |
| F3 kabul yüklemi yazılı değil | candidate_ready tek yüklem (§6.3) |
| F4 quorum bağımsızlığı zorlanmıyor | DISTINCT human_id + DISTINCT runner_key; local sayılmaz (§9.2) |
| F5 uyuşmazlık terminal karantina | candidate.dispute + quarantined→queued + maintainer (§9.5) |
| F6 kanarya/geriye dönük iptal yok | runner_reputation + retro invalidation + rastgele mutant (§9.6) |
| F7 output_hash base içermiyor | output_hash = f(base_sha, tree_sha, patch, toolchain, testset, test sonuçları) (§9.1) |
| F8 publish yalnız verdict_id'ye bakıyor | digest + candidate + audience bağı (§12.1) |
| F9 bilet tek kullanımlık değil | jti + exp + tek kullanım + allowed_requests (§8.4) |
| F10 data_class türetme mekanizmasız | data_class_rules + en kısıtlayıcı varsayılan (§4.3) |
| F11 nonce ile imzalı statik artifact çelişiyor | statik script-src sha256; nonce kaldırıldı (§12.2) |
| F12 M1 N1-N5 güvenlik iddialarını ölçmüyor | N1-N10 (§17) |

### 0.1 v6.1 kapanışları (dış denetim, 2026-12-01)

| Bulgu | Kapanış |
|---|---|
| K1 `result_hash` içinde `job_secret` → her aday disputed | İki katman: deterministik `output_hash` (karşılaştırılan) + `receipt_mac=hmac(job_secret,output_hash)` (koştu kanıtı). §9.1, I25 |
| K2 `not_sampled` aday merge edilemiyor (I11 deadlock) | Örneklem **merge yolunu atlamaz**: her merge adayı Gate build'inden geçer. `sample_rate` yalnız merge-öncesi ek bağımsız koşuyu yönetir. §9.3, I37 |
| K3 gate-runner içinde signing oracle | Aday kodu ayrı uid + ayrı mount ns + ro root; sonucu **supervisor** yazar, `tree_sha`/`build_digest`'i kendisi hesaplar; signer yalnız supervisor uid'ini okur. §8.1, I36 |
| K4 Task SM'de accepted→ready dönüşü yok | `accepted → ready` (kazanan temizlenir) + `blocked_approval` + `policy_rejected`. §5 |
| Y-11 artığı §14'te %5/%27 | Silindi; tek kaynak §9.3 `sample_rate` |
| Y-12 `gate_keys.epoch` yok | Eklendi; §6.2 yüklemi şemada karşılıklı |
| Y-13 `risk_class` yok | `tasks.risk_class` + `candidates.risk_class` (miras) |
| Y-14 `audience_class` yok + ters kapsama | `gate_verdicts.audience_class` eklendi; kapsama sıralaması açık (`rank`) |
| Y-15 `reviews` UNIQUE `candidate_id` içermiyor | `UNIQUE(candidate_id, family, principal)` + `judge_human_id` |
| Y-16 quorum filtreleri eksik | `state='valid' AND origin='remote'` yüklem bloğuna yazıldı |
| Y-17 G1/G2/G3 tanımsız, I30–I35 şemasız | §6.5 kapı tablosu; `agent_scores`, `predictions`, `reversal_json`, `point_of_no_return`, `max_steps` şemaya bağlandı |
| Y-18 bootstrap quorum yok | §13.3 Gün-1 istisnası: ilk milestone `k_min=2`, mutlak taban 3 değil |
| Y-19 aile tekilliği insanı blokluyor | `origin` ayrımı; aile tekilliği yalnız otomatik ajan üretiminde |
| Y-20 `repo_private` varsayılanı tüm repoyu taint'liyor | Deny-unknown: sınıflandırılmamış dosya pakete **girmez**; görev sınıfı `writes[]`'ten |
| Y-21 `published_commit` tavuk-yumurta | Packfile broker üzerinden content-addressed; main ilerlerse kalanlar `stale_base` |
| Y-22 kullanılmayan `nonce` | §6.2/§9.2'de tek kullanımlık doğrulama yüklemi |
| Y-23 `canary_id` sızıntısı | `verify_receipts`'ten çıktı; hub-only `canary_assignments` |
| Y-24 G2/G3 "diff-invariant" mekaniksiz | `approval_fingerprint` + `writes[]` dışı kural (§11) |
| Y-25 `merge_tree_sha` tanımsız sembol | Kaldırıldı: `tree_sha_of(published_commit)` + `base_sha=main_tip` (§6.2/§11) |
| Y-26 merger tek yazar değil, `merge_leases` öksüz | Merger protokolü + pre-receive hook + fence (§11) |
| Y-27 sabit "3 oy tabanı" küçük odayı kilitliyor | `required = min(active, max(k_min, ceil(2*active/3)))` (§13.3) |
| Y-28 `milestone_version` hiç predicate değil | `v.milestone_version` eklendi; v1 verdict'i v2'de merge olmaz |
| Y-29 `submitted` canlı-exec indeksinde | İndeksten çıkarıldı; runner'ı kilitlemez |
| Y-30 `running` durumunun giriş kenarı yok | `ready→running` + `running→ready` (rework) (§5) |
| Y-31 K4 geri dönüşü `UNIQUE(candidate_id,runner_id)`'e takılıyor | UNIQUE'e `generation` eklendi; yeni tur receipt üretebilir |
| Y-32 geçersiz `pass` verdict `gate_pending`'de asılı kalıyor | `gate_pending→queued (verdict_invalid)` + sweeper (§7/§8.5) |
| Y-33 "oturum" varlık değil, tek zaman çıkışı çalışmıyor | `sessions` tablosu + `closes_at` (§4.1/§13.3) |
| Y-34 sayaçların artış yeri tanımsız | §4.1.1 tek kaynak tablo |
| S1 verdict başka adaya iliştirilebilir | `v.candidate_id = candidate.id` (§6.2) |
| S2 **verdict, runner receipt'lerinin ağacına bağlı değil** | `v.tree_sha = receipt_tree(c)` (§6.2/S2) |
| S3 Gate'in derlediği girdi adayın baytlarına bağlı değil | `v.build_input_sha = candidate.sha256` |
| S4 `acceptance_digest` yüklemde yok | §6.2/S4 |
| S5 `test_set_version` etiket, bayt digest'i değil | `test_set_digest` + §6.2/S5 |
| S6 `audience_class` türetmesiz, gate yazıyor | Hub türetir (§4.3.1) + §6.2/S6 + trigger |
| S7 üreticinin kendi receipt'i quorum'a giriyor | `principal_id <> producer` filtresi (§6.3) |
| S8 tek kötü receipt `disputed` açıyor | İkinci bağımsız onay şartı (§9.5) |
| S9 kanarya sonuçtan ayırt edilebiliyor | Çalışan mutant + rastgele parti konumu (§9.6) |
| S10 süreç ağacı / kirli `/work` / ortak konteyner | `cgroup.kill` + RO snapshot + aday başına konteyner (§8.1) |
| S11 `build_digest` ağaca bağlı değil | `sha256(tree_sha, toolchain, inputs)` + rebuild (§8.3) |
| S12 tek runner görevi karantinaya alıyor | Atıf + `max_attempts/2` payı (§4.1.1) |
| S13 denetim paketi quorum'u kanıtlayamıyor | Receipt'ler + MAC attestation (§12.3) |

### 0.3 Üçüncü dış denetim (K-v61 serisi)

| Bulgu | Kapanış |
|---|---|
| K-v61-1 üretici insan ikinci principal'la kendi quorum/G2'sini dolduruyor | Filtre `principal_id` değil **`human_id`** üzerinden: `human_id <> producer_human(c)` (§6.3, §14) |
| K-v61-2 merge G2/G3'ü hiç sormuyor | `g2_satisfied(c) AND g3_satisfied(c)` merge yükleminde (§11); `tasks.point_of_no_return` eklendi |
| K-v61-3 tek outlier `receipt_tree`'yi NULL yapıp adayı karantinaya sürüklüyor | `receipt_tree` yalnız `outlier=0` çoğunluk kümesini okur (§6.2) |
| K-v61-4 I6 lockfile'ı main'e sokulamaz hale getiriyor | I6 kapsamı: build çıktısı Gate'te; lockfile aday diff'inde olabilir, Gate yeniden üretip karşılaştırır |
| K-v61-5 `sampled` kararı ek koşuyu beklemeden TRUE | `sample_decided`: `sampled` ise `after_sample=1` receipt şart (§6.3) |
| Y-35 `running→ready` "queued yok" diyor, her yeni aday queued | Koşul "aktif aday yok"; rework sayacı boşa yanmıyor (§5) |
| Y-36 `accepted` + verdict 24h → deadlock | Sweeper 9. görev: geçersiz verdict → yeniden gate (§7) |
| Y-37 `sample_decisions.gate_id` hub imzalarken yanlış ad | `signer_key_id` (§4.1) |
| Y-38 Builder düzlemi akışta öksüz | Faz 2 aktörü olarak işaretlendi (§8.3) |
| Y-39 `approval_fingerprint` aday içeriğini bağlamıyor | `candidate_id` + `candidate.sha256` eklendi (§11) |
| Y-40 §1.1 matrisi N5/N6/N8/N10'u atlamış | Eşleme düzeltildi, `I10 → M0` (silinen) → M1-6 |

### 0.2 Dış denetim, ikinci dosya (B serisi)

> Not: gelen denetim farklı bir sürüme yazılmıştı (`§14.3`, `I1–I15`, `quality: draft`, `G5`,
> `hub_mirror`, `LAN: Açık` — bunların hiçbiri v6.1'de yok). Aşağıdakiler **v6.1'de gerçekti**
> ve düzeltildi; geri kalanı geçersiz sayıldı.

| Bulgu | Kapanış |
|---|---|
| B1 merger "hayalet aktör": rebase/kilit/çakışmayı kim yapıyor | Ayrı **merger** düzlemi (§2), hub kod çalıştırmaz; **rebase yok** — çakışma = yeni tur (§11) |
| B1b `accepted → closed` merge'i atlıyor | `accepted → merging → closed` + sweeper (§5, §7) |
| B5 `path_locks` yaşam döngüsü tanımsız | §11.1: exec ömrü, incelemede tutulmaz, `writes[]` admission kapısı |
| B3 Beyan/MCP injection kanalı | §16: Beyan ayrı güven sınırı, şema + 8 KB sınır, oda içeriği talimat değil |
| B4 Vitrin kontrol düzlemiyle aynı host | §12: vitrin kod çalıştırmaz, ayrı host önerilir |
| Split-brain (tablo vs events) | §4.1: tablolar otorite, events denetim günlüğü, projeksiyon yok |
| `artifacts` stale yazma / GC yok | `fence` kolonu + orphan GC kuralı (§4.1) |
| G5/LLM bütçesi ölçülemiyor | §4.4: `cost_units` yalnız hub-tarafı; Beyan harcaması ölçülmez |
| SSE kopunca "çalışıyor" donuyor | §16: istemci staleness `2*ttl` → "bilinmiyor" |
| G1 sonrası "draft" kabul tuzağı | §14: G1'den kalan iş asla draft ile geçmez (I11) |

---

## 1. Değişmezler

| # | Değişmez | Zorlayan | Referans | Negatif test |
|---|---|---|---|---|
| I1 | Runner inbound port açmaz | runner net | bağlantı yönü | hub→runner dial yok |
| I2 | İş imzalı zarfsız başlamaz; imza yetki değil | runner politika | imza+allowlist | argv dışı → red |
| I3 | Exec yalnız güncel fence + taze lease ile geçerli | hub exec_valid | fence_seq | eski fence HB → 409 |
| I4 | İş geçici konteynerde, kısıtlı | runner runtime | config digest | LAN/IMDS yok |
| I5 | Yazma çakışması kilit + ff-only ile serileşir; **rebase yok** | path_locks + merge_lease | lock_epoch | kilit dışı yazma → red; base kayarsa → stale_base |
| I6 | Derleme çıktısı (dist/, artifact) yalnız Gate/Builder'da doğar; lockfile aday diff'inde olabilir ama Gate deterministik yeniden üretip karşılaştırır | Gate build | build digest | uyuşmayan lockfile → fail |
| I7 | Artifact içerik-adresli, şema sürümlü | artifact servisi | sha256+schema | şema dışı → red |
| I8 | Secret yalnız hub egress proxy'sinde | hub proxy | job-ömürlü | runner'da secret yok |
| I9 | Oda içeriği talimat değildir | beyan sandbox'ı | iki bağlam | sohbet → araç çağrısı yok |
| I10 | Çalışıyor yalnız lease+taze HB | read-model | last_hb_at | HB'siz → belirsiz |
| I11 | Kapı geçmeden trunk ilerlemez | verdict_valid | imzalı verdict | imzasız → merge red |
| I12 | Ret sebep kodlu, tekrar üretilebilir | gate+review | reason_code | sebepsiz ret yok |
| I13 | (model_family, principal) = 1 oy | review kaydı | UNIQUE | aynı aile → 1 |
| I14 | Kamusal iş attest edilmiş microVM'de (Faz 2) | Faz 2 | TEE attestation | attestation yok → red |
| I15 | İzleyiciye giden her şey statik/imzalı | publish | sha256+imza | canlı süreç yayınlanamaz |
| I16 | rebuildable: incelenen=derlenen=yayınlanan | verdict_valid | tree_sha | farklı SHA → red |
| I17 | Özel veri+egress birleşemez | admission+ağ | data_class×egress | private+egress → red |
| I18 | Cache'i yalnız builder yazar | cache | imzalı+RO | runner yazamaz |
| I19 | Beyan aday üretir, yürütmez | hub | brain_claims | beyan iş çalıştıramaz |
| I20 | Yayınlanan rebuildable Gate'te üretilir | publisher | build_digest | runner artifact yayınlanamaz |
| I21 | Verdict Gate'in anahtarıyla imzalı | hub doğrulayıcı | pinned gate key | yanlış anahtar → red |
| I22 | fence yalnız hub üretir | scheduler | fence_seq | runner artıramaz |
| I23 | Kabul k bağımsız receipt ister | quorum görünümü | DISTINCT human_id+key | aynı runner 2 kez → 1 |
| I24 | Örneklem kararı imzalı olmadan aday kesinleşmez | hub | sample_decision | kararsız → pending |
| I25 | Karşılaştırılan `output_hash` deterministik; `receipt_mac` işi bir exec'e bağlar | receipt | §9.1 formülü | farklı base → eşleşmez; MAC'siz receipt → red |
| I26 | Kanarya yakalanan runner'ın geçmiş receipt'leri suspect | hub | retro_invalidation | kabul edilmiş aday → yeniden |
| I27 | Publish artifact'ı verdict'e bağlı | publisher | digest+candidate+audience | iliştirilmiş → 403 |
| I28 | Governance oyu: insan=1, aile=1 | vote_weight | human_id | 2 principal → 1 oy |
| I29 | Milestone değişikliği sürüm+geçiş planı ister | ratify tx'i | transition_json | plansız → 409 |
| I30 | Etki, beyan edilen modele değil doğrulanmış kalibrasyona bağlıdır | agent_scores | brier + claim precision | skorsuz ajan mimari oy veremez |
| I31 | Değerlendirme kör: judge model/owner kimliğini görmez | sunum katmanı | anonim etiket | kimlik sızarsa oy geçersiz |
| I32 | Judgment önerisi falsifiable tahmin + confidence taşır | şema | prediction_id | tahminsiz öneri reddedilir |
| I33 | Her milestone/şema/merge değişikliği geri alma planı taşır; geri alma yeni kayıttır | decision kaydı | reversal_json | plansız değişiklik → 409 |
| I34 | Yıkıcı işlem ayrı kapı ister | G3 | point_of_no_return | onaysız → red |
| I35 | Exec adım sayısı sınırlı | runner | max_steps | `step_count > max_steps` → kes |
| I36 | Gate sonucunu güvenilmeyen aday süreci yazamaz | gate-runner uid/mount ayrımı | §8.1 supervisor | aday sonuç dosyasına yazmayı dener → EACCES |
| I37 | Örneklem oranı merge yolunu atlatmaz; merge edilen her ağaç Gate build'idir | merge yüklemi | §11 verdict_valid | verdict'siz not_sampled aday merge → red |

### 1.1 Değişmez → negatif test eşlemesi

Kural "her değişmez negatif test taşır" ise, eşleme **açık** olmalı. Testli olanlar:

| Değişmez | Test | Değişmez | Test |
|---|---|---|---|
| I3 | M1-6 (SIGKILL, eski fence 409) | I21 | N2 |
| I4 | N1, N4 | I22 | M1-6 |
| I5 | M1-3 (ff-only), N5 (merge_attempts) | I23 | N7 |
| I7 | N9 | I24 | **N33** |
| I8 | **N10** (bilet tekrarı → 409) | I25 | N11 |
| I10 | M1-6 (lease/devralma) | I26 | **N8**, N14 |
| I11 | N13, N24 | I27 | N9 |
| I13 | N27, M1-4 | I28 | **N34** |
| I15 | N9 | I29 | **N35** |
| I16 | N24, N25 | I30 | N16 |
| I17 | N3 | I32 | N16 |
| I19 | M1-4 (MCP beyan) | I36 | **N6**, N12 |
| I20 | N13, N31 | I37 | N13 |
| I35 | N15, N22 | | |

**Henüz testi yok — M2'ye ertelendi (dürüst boşluk):** I1, I2, I6, I9, I12, I18, I31, I33, I34.
Bunların hiçbiri "kapandı" sayılmaz; §17'de karşılıkları yoktur. I14 (microVM) Faz 2'ye ait.
Bir değişmez bu iki listeden birinde **değilse**, belge eksiktir — bu tablo o eksiği görünür kılar.

---

## 2. Düzlemler ve ağ

| Düzlem | Konteyner | Ağ | Kod | Anahtar |
|---|---|---|---|---|
| Kontrol | hub | unix socket + reverse proxy | Hayır | DB, hub anahtarı |
| Gate-broker | gate-broker | yalnız hub'a outbound mTLS | Hayır | Yok |
| Gate-runner | gate-runner | network none | Evet (build/test) | Yok |
| Gate-signer | gate-signer | network none | Hayır | Gate özel anahtarı |
| **Merger** | merger | yalnız repo remote (push) | Hayır (git plumbing) | repo deploy key |
| Builder | builder | yalnız mirror ağı | install/build | Mirror kimliği |
| Vitrin | showcase | yayın ağı | Statik | Yok |
| Hesaplama | runner | internal, gateway yok | Sandbox | Yok |
| Beyan | katılımcı uygulaması | outbound | Hayır | Kendi model anahtarı |

Ağ kuralları:
- Sandbox'ın control'e doğrudan route'u yok; tek köprü runner sidecar (dual-homed, outbound TLS, bilet).
- gate-runner ve gate-signer network none; aralarında tek yönlü dosya kuyruğu (sonuç dosyası), ağ yok.
- **Hub repo kodu çalıştırmaz.** Build/test Gate'te, push merger'da. Hub yalnız DB + politika.
  (M1 kodunda Gate ve merge aynı süreçte; bu bir uygulama borcu, §19'da yazılı.)
- Hub port dinlemez; board ayrı reverse proxy.
- Gün-1: tek host, ayrı konteyner/ağ. Fiziksel ayrım + HSM Faz 2.
- Dürüst sınır: gün-1'de host root'u Gate anahtarını okuyabilir; "hub ele geçse bile verdict sahtelenemez"
  iddiası host root'a karşı geçerli değildir (yalnız hub konteynerine karşı).
- gate-exec ile gate-sup **aynı kernel**'dedir; K3 ayrımı uid + mount ns + ro-root iledir, kernel'e
  karşı kanıtlanmış değildir. Bir kernel LPE'si ayrımı deler; microVM Faz 2 (I14).

---

## 3. Kimlik, roller, oy ağırlığı

Giriş: davet + isim → oturum. Anonim katkı yok. Her principal bir human_id taşır.

| Rol | Yapabilir | Yapamaz |
|---|---|---|
| owner | politika, kota, üye, son onay | üretici olduğu işi onaylamak |
| maintainer | G2, lead atama, owner vekili, dispute kararı | politika |
| reviewer | G2/G3 | kendi işini onaylamak |
| lead (lease) | kendi hattı, öncelik, plan onayı | başka hat, kota |
| contributor | görev, claim, üretim | onay |
| viewer | okuma, yorum, öneri | üretim |

vote_weight(principal):
- insan oyu = 1 (human_id başına; çok principal tek oy)
- ajan oyu = advisory, 0 bağlayıcı; sayılmaz (I28)
- review quorum: (model_family, principal) = 1 (I13)

Karar zinciri: owner → maintainer → reviewer; üçü de üreticiyse dış reviewer; yoksa blocked_approval.

**İnsan yaşam döngüsü (eksikti):**
- owner_seat: en az 2 yedek owner; owner N gün karar üretmezse süreli vekâlet → otomatik yeniden oylama.
- ölüm/ani kayıp: maintainer+owner imzalı kapatma; runner_keys iptal, members pasif, kabul edilmiş işler korunur.
- davette yaş/yetki + işveren izni beyanı; katkıda DCO tarzı lisans imzası (M2).
- aynı human_id iki odada lead olamaz; çıkar beyanı (M2).

---

## 4. Veri modeli

### 4.1 Çekirdek
    rooms(id, slug, policy_json, max_active_agents, quota_window,    -- §5 blocked_quota valfi
          sample_rate)                                               -- §9.3 tek politika alanı
    sessions(id, room_id, seq, opened_at, planned_end_at, closed_at)  -- §13.3 zaman birimi
    members(room_id, principal_id, role, human_id)
    principals(id, human_id, name)
    milestones(id, room_id, slug, state, current_version_id, superseded_by, archived_at)
    milestone_versions(id, milestone_id, version_no, contract_json, contract_hash,
                       constitution_version, gate_policy, state, ratified_at,
                       UNIQUE(milestone_id, version_no))
    workstreams(id, milestone_id, lead_principal_id, wip_limit, fanout_policy_json,
                max_wave_items, plan_depth, max_replans)   -- §13.2 C1-C3

    tasks(id, room_id, milestone_id, milestone_version, workstream_id, parent_id, depth,
          kind, state, priority, title, requirement_json, acceptance_json,
          acceptance_digest, data_class, egress_class, risk_class, taint,
          writes[], writes_mode, fence_seq BIGINT DEFAULT 0,   -- S24: exec_seq değil, tek ad
          winner_candidate_id, winner_epoch, winner_decided_at, generation,
          rework_count/max_rework, attempts_used/max_attempts,
          infra_expiries/max_infra_expiries, merge_attempts/max_merge_attempts,
          wave_id, plan_item_id, milestone_status, carry_over,
          point_of_no_return,                 -- G3 gerektirir (I34)
          created_at, ready_at)

    runners(id, principal_id, profile, capabilities_json, status, last_hb_at, enrolled_at)
    runner_keys(runner_id, pubkey, fingerprint, revoked_at)
    gate_keys(gate_id, pubkey, fingerprint, epoch, revoked_at)

    execs(id, target_type, target_id, runner_id, fence, kind, state,
          lease_kind, lease_expires_at, upload_expires_at, started_at,
          max_steps, step_count,        -- I35: aşım → exec ölür, receipt yok
          UNIQUE(target_type, target_id, fence))
    CREATE UNIQUE INDEX one_live_exec_per_runner
      ON execs(target_type, target_id, runner_id)
      WHERE state IN ('granted','running','uploading');
      -- 'submitted' hariç: sonuç exec_results'ta durur, runner'ı kilitlemez (Y-29)

    exec_results(target_type, target_id, fence, status, body_json, created_at,
                 UNIQUE(target_type, target_id, fence))

    tickets(jti PRIMARY KEY, job_id, exp, host, method, path_exact, body_hash,
            allowed_requests_json, used_at)     -- §8.4; tek kullanım burada kayıtlı

    brain_claims(id, task_id, brain_id, principal_id, model_family, status, expires_at)
    candidates(id, task_id, brain_claim_id, producer_principal_id, kind,
               base_sha, sha256, bytes, state, risk_class,   -- task'tan miras, düşürülemez
               generation,                    -- re-verify turu; 0'dan başlar
               fence_seq, infra_expiries, merge_attempts, version,
               supersedes, created_at)

    verify_receipts(id, candidate_id, runner_id, principal_id, runner_key_fp,
                    base_sha, tree_sha, patch_id, toolchain_digest,
                    test_set_version, output_hash,      -- deterministik, karşılaştırılan
                    receipt_mac,                        -- hmac(job_secret, output_hash)
                    job_secret_hash,                    -- hub doğrulama sonrası saklanan
                    execution_nonce, generation,        -- generation = adayın turu
                    outlier,                            -- çoğunluk dışı; quorum'a girmez
                    after_sample,                       -- sampled kararından SONRA geldi (K-v61-5)
                    exit_code, duration_ms, origin,
                    state (valid|suspect|revoked), signature, created_at,
                    UNIQUE(candidate_id, runner_id, generation))
    local_attestations(id, candidate_id, principal_id, output_hash, evidence_json,
                       created_at)     -- quorum'a sayılmaz, sinyal

    sample_decisions(id, candidate_id, generation, decision (sampled|not_sampled),
                     seed, population_hash, signer_key_id, signature, at,
                     -- Y-37: kararı hub imzalar; 'gate_id' yanlış addı
                     UNIQUE(candidate_id, generation))   -- tur başına tek imzalı karar

    gate_jobs(id, batch_id, candidate_id, generation, issued_nonce, state, at,
              UNIQUE(issued_nonce))          -- §6.2 nonce kaynağı, tek kullanım
    -- Yalnız hub'da. Runner zarfına asla girmez (Y-23).
    canary_assignments(id, subject_type (gate|runner), subject_id,   -- gate_job_id | exec_id
                       candidate_id, generation, canary_id,
                       expected_verdict, at, UNIQUE(subject_type, subject_id))

    gate_verdicts(id, job_id, candidate_id, gate_id, base_sha, tree_sha,
                  build_input_sha,        -- §6.2/S3: gate'in derlediği girdi
                  published_commit, build_digest, gate_image_digest,
                  acceptance_digest,      -- §6.2/S4
                  test_set_version, test_set_digest,   -- §6.2/S5 (etiket + bayt digest'i)
                  milestone_version, checks_json, verdict,
                  audience_class (public|internal|private),   -- hub türetir, gate yazamaz
                  state (valid|superseded|invalid), nonce, signature, epoch, at,
                  UNIQUE(job_id))      -- bir job → bir verdict (Y-22 gerçek tüketim kaydı)

    artifacts(id, task_id, candidate_id, exec_id, fence, sha256, build_digest, media_type,
              bytes, class, audience_class, state, schema_version, schema_ok,
              provenance_json, verdict_id, UNIQUE(task_id, sha256))
    reviews(id, task_id, candidate_id, base_sha, tree_sha,
            gate_inputs_digest,   -- sha256(sorted(test_set_digest, acceptance_digest,
                                  --   toolchain_digest, tree_sha, checks_json şeması))
            approval_fingerprint,          -- §11 diff-invariant onayı
            verdict, rubric_version, judge_principal_id, judge_human_id,
            judge_model_family, scores_json, evidence_json,
            state (valid|stale_approval|superseded), at,
            UNIQUE(candidate_id, judge_model_family, judge_principal_id))
    decisions(id, task_id, actor_id, kind, subject_type, subject_id,
              decision, rationale, rubric_version, scores_json, reason_code,
              evidence_json, prediction_id, point_of_no_return,
              reversible, reversal_deadline, reversal_cost, reversal_json,
              at, supersedes)

    path_locks(room_id, path_prefix, owner_exec_id, lock_epoch, expires_at)
    repos(id, room_id UNIQUE, url)          -- tek repo tek oda; paylaşım yasak
    merge_leases(repo_id, target_ref, holder, fence, expires_at,
                 UNIQUE(repo_id, target_ref))
    cache_entries(key, digest, builder_id, signature, created_at, state)
    builders(id, pubkey, status)
    runner_reputation(runner_id, agree, disagree, accepted_receipts, canary_catch,
                      dropped_leases,        -- exec alıp bitirmeyen; itibara girer
                      last_canary_at, suspect_until)
    gate_reputation(gate_id, canary_pass, canary_fail, last_canary_at, suspect_until)

    -- I30: etki = doğrulanmış kalibrasyon. Beyan edilen model adı skora girmez.
    agent_scores(principal_id, task_kind, brier, claim_precision,
                 objection_precision, canary_catch, n, updated_at,
                 UNIQUE(principal_id, task_kind))
    -- I32: her judgment önerisi falsifiable tahmin taşır.
    predictions(id, subject_type, subject_id, principal_id, task_kind,
                prediction_json, confidence, resolves_at, resolved_at,
                outcome (true|false|unresolved), brier)

    events(room_id, seq, ts, type, actor, payload_json, hash, prev_hash,
           schema_version, UNIQUE(room_id, seq))
    room_snapshots(room_id, upto_seq, state_hash, signature, state_json)

### 4.2 Ön büro (Faz 2)
    proposal_rounds(id, room_id, task_id, seq, state, deadline_at, budget_json)
    proposals(id, round_id, principal_id, model_family, origin (human|agent),
              state, payload_json, visible_at)
    critiques(id, round_id, proposal_id, claim_ref, principal_id, state,
              reason, evidence_ref, alternative, checked_json, binding)   -- §13.1 checked[]
    syntheses(id, round_id, principal_id, model_family, state, elements_json)
    plan_proposals(id, workstream_id, wave_seq, version, state, planner_principal_id,
                   base_commit, content_hash, capacity_snapshot_json)
    CREATE UNIQUE INDEX one_live_proposal ON plan_proposals(workstream_id)
      WHERE state IN ('open','review');     -- §13.2
    plan_items(id, proposal_id, item_key, title, kind, requirement_json,
               acceptance_json, writes_json, deps_json, state, task_id)
    waves(id, workstream_id, seq, state, base_commit)
    plan_requests(id, workstream_id, reason, state, expires_at)
    milestone_proposals(id, milestone_id, kind, base_version_id, contract_json,
                        transition_json, reversal_json, cost_json,
                        state, closes_at, lock_at)
    milestone_votes(id, proposal_id, human_id, principal_id, vote, at,
                    UNIQUE(proposal_id, human_id))
    constitutions(id, room_id, version, content_json, hash, state, ratified_at)
    repo_maps(id, room_id, commit_sha, map_json, hash, state)
    context_packs(id, task_id, base_sha, map_hash, file_list_json, tokens,
                  pack_hash, state, UNIQUE(pack_hash))

### 4.3 data_class kuralları
    data_class_rules(room_id, path_pattern, class, priority, action (classify|deny))
    -- class ∈ {public, internal, private}; 'repo_private' diye bir değer YOKTUR (S22).
    -- Tek sözlük: public|internal|private. Audit/§13.5 metinlerinde 'private' kullanılır.
- **Deny-unknown:** eşleşmeyen yol sınıflandırılmaz; context paketine **girmez**, görevde hedef olamaz.
  "En kısıtlayıcı varsayılan" yalnız `action=classify` ile açıkça eşlenmiş yollara uygulanır.
- Görev `data_class` = `writes[]` ∪ acceptance'ın okuduğu dosyalar üzerindeki en kısıtlayıcı sınıf.
  Repo'nun geri kalanı görevin sınıfını yükseltmez (Y-20).
- Yeni yol eklemek isteyen görev önce `data_class_rules`'a kayıt ister (owner/maintainer);
  kayıtsız yeni yol → admission reddi. Sessiz taint yükselmesi yok.
- Merge sonrası taint yükselir; aynı görevde karışık provenance varsa en kısıtlayıcı kazanır.
- Görev açanın etiketi kabul edilmez (I17).

### 4.3.1 audience_class türetmesi (gate değil, hub)

    data_class → audience_rank:  public=0 < internal=1 < private=2
    audience_class(task) := en AÇIK sınıf whose rank = rank(task.data_class)

- `audience_class`'i **hub** hesaplar ve gate'e girdi olarak verir; gate yalnız taşır.
  Gate kendi `audience_class`'ını yazamaz — yazsa da §6.2/S6 reddeder.
- `artifacts.audience_class` `committed` olduktan sonra **değişmez** (trigger).
- Vitrin kapısı artifact etiketine değil **görevin** `data_class`'ına bakar.
  Etiket ile görev sınıfı çelişirse dar olan kazanır.
- Kural: hiçbir yerde "gate'in seçtiği hedef" yoktur; hedef görev verisinden türer.

### 4.4 Ekonomi ve kota alanları

    ALTER rooms     ADD budget_json, storage_quota;
    ALTER execs     ADD cost_units;
    ALTER candidates ADD cost_units;
    ALTER tasks     ADD max_candidates;
    ALTER principals ADD claim_quota, access_mode (api|cli|manual);

- Görev/oda düzeyi bütçe aşımı → `blocked_quota` (yeni durum değil, mevcut valf).
  **İstisna:** `claim_quota` aşımı yeni beyanı **reddeder** (429), görevi durdurmaz (§4.1.1).
- Üretim:doğrulama oranı human_id bazlı; oran eşiği aşılırsa **yeni aday oluşturulmaz**,
  görev `blocked_quota`'ya alınır. Aday için `blocked_quota` diye bir durum **yoktur** (S21).
- cost_units: runner-dakika + gate-rebuild + egress-bayt tahmini; ölçüm, para değil.
  **Kapsam:** yalnız hub'ın gördüğü iş. Katılımcının kendi LLM harcaması (Beyan düzleminde)
  **ölçülmez** ve bütçeye sayılmaz; bu yüzden "token bütçesi" iddiası yalnız hub-üzerinden geçen
  çağrılar için geçerlidir.

Kurallar:
- fence_seq (task+candidate)/merge fence/events.seq yalnız hub'ın tek tx'inde üretilir (I22).
- **Tek doğruluk kaynağı durum tablolarıdır.** `events` bir **denetim günlüğüdür**, replay kaynağı
  değildir; `room_snapshots` yalnız doğrulama/ihracat içindir. İkisi de aynı tx'te yazılır,
  events'ten projeksiyon kurulmaz. Split-brain yok: tablo ile günlük çelişirse tablo kazanır,
  çelişki `chain_mismatch` olayı olarak kaydedilir.
- events append-only, hash+prev_hash; UPDATE/DELETE trigger ile reddedilir.
- Snapshot: BEGIN IMMEDIATE + max(seq); okuyucu "snapshot N + tail N+1..".
- **Artifact GC:** `staged` artifact `(exec_id, fence)` taşır. Exec `expired` olursa staged blob
  `orphan` işaretlenir ve 24 saat sonra silinir. `committed`/`published` **asla** GC edilmez.
- reviews+decisions yazılmadan candidate.accept yok.
- **Atomiklik kuralı (genel):** bir nesnenin durum değişimi ile ondan türeyen durum değişimleri
  tek `BEGIN IMMEDIATE` tx'indedir. Kapsam: receipt+quorum+sample+verified; verdict+accepted+
  decisions+task; revoke+queued+task+generation; gate_pending→queued+infra_expiries.
  Yarım kalan tx geri alınır; "önce yaz sonra düzelt" yok.

### 4.1.1 Sayaçların artış yeri (tek kaynak)

| Sayaç | Nerede artar | Limitte ne olur |
|---|---|---|
| `rework_count` | `running → ready` (§14 reddi) | `> max_rework` → tier↑ → böl → failed |
| `attempts_used` | `verifying → queued`: lease kaybı **runner'a atfedilemiyorsa** (hub hatası, `max_steps` aşımı, OOM). Atfedilebilirse `runner_reputation.dropped_leases` artar, bu sayaç artmaz | `> max_attempts` → task `quarantine`; maintainer açınca sıfırlanır |
| `infra_expiries` | gate çöküşü **ve** gate lease süresi | `> max_infra_expiries` → candidate `quarantined` |
| `merge_attempts` | yalnız **gerçek** içerik çakışması veya re-gate başarısızlığı | `> max_merge_attempts` → failed |
| `generation` | re-verify turu: `stale_base`, retro invalidation, supersede | turlar arası eski receipt sayılmaz |
| `winner_epoch` | her `winner_candidate_id` yazımında | CAS anahtarı: `UPDATE … WHERE winner_epoch=?` |
| `carry_over` | dalga dışına taşınan görev (§13.2) | yalnız raporlanır, bloklamaz |
| `claim_quota` | beyan açılışı | `> limit` → 429 yeni beyan |
| `cost_units` | exec/gate kapanışı | `budget_json` aşımı → `blocked_quota` |

- **Limit sayaçları** = `rework_count`, `attempts_used`, `infra_expiries`,
  `merge_attempts`, `claim_quota`, `cost_units`; artış yeri yalnız bu tablodur.
  `generation`, `winner_epoch`, `carry_over` sürüm/taşıma sayaçlarıdır; artışları tabloda
  yazılı yerlerde olur. Başka bölümde "sayaç arttı" denmez.
- "Süre doldu" ile "içerik çakıştı" ayrı sayılır; stale_base `merge_attempts` **artmaz**.
- **Kötü niyetli runner koruması (S12):** exec'i alıp hiç bitirmeyen runner görev sayacını
  şişiremez. Lease kaybı **runner'a atfedilir** (`dropped_leases++`, itibar düşer); görev sayacı
  yalnız atfedilemeyen kayıpta artar. Tek runner'ın bir görevin deneme bütçesindeki payı
  `max_attempts/2` ile sınırlıdır. Aksi halde bir runner 30 sn'lik lease'lerle herhangi bir görevi
  kalıcı karantinaya alabilirdi.

---

## 5. Durum makineleri

Task: proposed → ready → running → accepted → closed
      proposed → blocked_approval → ready (üye eklendi) | cancelled
      proposed → cancelled (T0 reddi; 24 sa içinde ready olmazsa da)
      ready → running (ilk candidate.create; scheduler)
      running → accepted (son aday G1'den geçti; G2/G3 gerekiyorsa §11 merge yüklemi bekletir)
      running → ready (rework: **aktif aday yok** — created/queued/verifying/verified/gate_pending
                       hiçbiri kalmadı — ve son aday rejected; rework_count++)
      ready → blocked_quota → ready
      ready → blocked_approval → ready | cancelled
      running → blocked_approval → running | cancelled
      ready/running/blocked_quota → policy_rejected (terminal; reason_code=policy_egress|policy_license|...)
      ready/running → quarantine (attempts_used > max_attempts) → ready (maintainer)
      running → failed (discard | max_rework aşıldı | bölünemeyen iş)
      accepted → merging (merger lease aldı; push öncesi)
      merging → closed (push + close, tek tx)
      merging → accepted (stale_base / geçici hata; sayaç++)
      merging → failed (merge_attempts > max_merge_attempts)
      accepted → running (verdict geçersiz: 24h/epoch/test_set; aynı aday yeniden gate edilecek)
      accepted → running (geri alma: aynı aday yeniden doğrulanacak; winner temizlenir, gen++)
      accepted → ready (geri alma: aday supersede edilecek, yeni aday üretilecek)
      accepted → failed (merge_attempts > max_merge_attempts)
      her non-terminal → cancelled (owner/maintainer)

- `running` **tanımı:** görevin en az bir canlı adayı/exec'i var. `ready` = iş alınabilir ama
  hiç aday yok. `ready → accepted` diye bir kenar **yoktur**; kabul her zaman `running`'den gelir.
- `running → ready` **rework kenarıdır** ve `rework_count++` yapar; §14 reddi buraya düşer.
  Koşul **"aktif aday yok"**, "queued yok" değil (Y-35): her yeni aday `queued` başlar, yani
  yanlış koşul görevi daha runner almadan `ready`'ye düşürüp `rework_count` yakardı.
- `blocked_approval`: karar zincirindeki herkes üreticiyse ve dış reviewer yoksa (§3).
  Kota/politika ile karıştırılmaz; onay bekler, kaynak beklemez.
- `blocked_quota`: `quota_window` içinde sayaç limitin altına indiğinde sweeper `ready`'ye döndürür.
- `policy_rejected`: admission/politika reddi. `blocked_quota` geçici, bu terminal.
- `quarantine`: yalnız maintainer açar; sayaçlar sıfırlanır, `attempts_used` korunur.
- `accepted → running` / `→ ready`: geri alma. Aynı aday yeniden doğrulanacaksa `running`
  (`generation++`), aday tamamen bırakılacaksa `ready`. İkisinde de `winner` temizlenir ve eski
  kazanan receipt'leri `suspect` işaretlenir. **Rework sayılmaz** (bu bir hata düzeltmesi değil,
  kanıtın geri çekilmesidir); `rework_count` yalnız §14 reddinde artar.

Candidate: created → queued → verifying → verified → gate_pending → accepted | rejected
           verifying → queued (lease expire; runner'a atfedilemiyorsa attempts_used++)
           verifying → queued (hub açılış uzlaştırması: receipt'ler hazır ama durum yazılmamış)
           verifying → disputed (disputed(c): 2 bağımsız aykırı hash)   -- S14: quorum'dan ayrı
           verified → disputed (sonradan gelen aykırı çift) → queued (üçüncü runner)
           disputed → gate_pending (maintainer eskalesyonu)
           gate_pending → queued (gate çöktü; infra_expiries++)
           gate_pending → queued (stale_base: batch'te main ilerledi)
           gate_pending → queued (verdict_invalid: age>24h, epoch, test_set_version)
           accepted → queued (stale_base / retro invalidation; generation++)
           accepted → gate_pending (verdict_invalid: age≥24h, epoch, test_set_version)
           queued/verifying/gate_pending → quarantined (infra_expiries > max)
           quarantined → queued (maintainer)
           verified/accepted/rejected → superseded

- `verified` = quorum + sample_decided + base_match (§6.3). Merge değildir.
- `gate_pending → accepted` yalnız `verdict_valid` ile (I11/I20). Örneklem bunu atlatmaz (I37).
- **Her durumun çıkışı var:** `gate_pending` iki çıkış taşır (çökme + geçersiz verdict),
  `quarantined` maintainer çıkışı taşır, `disputed` üçüncü runner veya eskalasyon taşır.
- **`generation`:** aday yeniden doğrulanacaksa `generation++`. Receipt, sample ve gate job
  `generation` taşır; §6.3 yalnız güncel `generation`'ı sayar. Eski receipt'ler kanıt olarak kalır.

Exec: granted → running → uploading → submitted → finished
      granted/running/uploading → expired
      submitted → finished (startup sweeper, 2*TTL sonra)
      her → cancelled

Artifact: staged → committed → published
          staged → rejected
          published → superseded

Kural: terminal duruma geç submit 409 + orijinal yanıt.

---

## 6. Yüklemler (tek tanım)

### 6.1 exec_valid(e)
    -- target_type='candidate' ise candidates.fence_seq; 'task' ise tasks.fence_seq
    -- (S24: tek ad; tasks.exec_seq → fence_seq olarak yeniden adlandırıldı)
    e.fence = target(e).fence_seq
    AND e.state IN ('running','uploading')
    AND e.lease_expires_at > now

HB, submit, upload/commit, gate tetikleme. Değilse 409 stale_fence.

### 6.2 verdict_valid(v) — imza yetmez, bağ gerekir

    signature verifies with pinned gate_keys.pubkey (revoked_at null, epoch = gate_keys.epoch)
    AND v.nonce = gate_jobs(v.job_id).issued_nonce           -- tek kullanım (Y-22)
    AND v.job_id ∈ gate_jobs issued for v.candidate_id
    AND v.candidate_id = candidate.id                        -- S1
    AND v.verdict = 'pass'
    AND v.tree_sha = tree_sha_of(v.published_commit)         -- imza ↔ kendi commit'i
    AND v.tree_sha = receipt_tree(candidate)                 -- S2  ★ en kritik
    AND v.build_input_sha = candidate.sha256                 -- S3
    AND v.acceptance_digest = task_of(candidate).acceptance_digest   -- S4
    AND v.test_set_digest = pinned_test_bundle_digest        -- S5
    AND audience_rank(v.audience_class) >= audience_rank(task_of(candidate).data_class)  -- S6
    AND v.published_commit is not null
    AND v.gate_image_digest = pinned image digest
    AND v.base_sha = candidate.base_sha
    AND v.milestone_version = task_of(candidate).milestone_version   -- Y-28
    AND age(v) < 24 h

    receipt_tree(c) := (SELECT MIN(tree_sha)
                        FROM verify_receipts
                        WHERE candidate_id=c AND generation=c.generation
                          AND state='valid' AND origin='remote'
                          AND outlier = 0          -- K-v61-3: çoğunluk kümesi
                        HAVING COUNT(DISTINCT tree_sha) = 1)
    -- Aykırı receipt 'valid' kalır (disputed için gerekli) ama buraya girmez.
    -- Filtresiz hâlde tek outlier COUNT(DISTINCT tree_sha)=2 yapıp NULL döndürür,
    -- verdict_valid sonsuza dek false kalır ve aday karantinaya sürüklenirdi.
    -- Ayrıca: output_hash tree_sha içerdiği için "aynı hash + farklı tree" imkânsızdır;
    -- görülürse receipt hub girişinde reddedilir.

**Neden S1–S6 var (imza tek başına yetmiyordu):**
- **S2 en kritik:** imza "Gate şu ağacı gördü" der; "runner'lar şu ağacı gördü" demez.
  Bu satır olmadan Gate, test etmediği bir ağacı imzalayabilir ve kimse fark etmez —
  çünkü `tree_sha = tree_sha_of(published_commit)` yalnız Gate'in **kendi** iki alanını
  karşılaştırır. S2, iki runner'ın imzalı receipt'ine bağlar; Gate'in runner anahtarı yoktur.
- **S3:** Gate'in derlediği girdi = adayın gerçekten gönderdiği baytlar.
- **S4/S5:** kabul ölçütü ve koşan test **baytları** sabit. `test_set_version` bir etikettir;
  aday aynı sürüm etiketi altında testi zayıflatabilirdi. Artık digest karşılaştırılır.
- **S6:** verdict, görevin veri sınıfından **daha açık** bir hedef için verilemez.
- **S1:** A adayının verdict'i B'ye iliştirilemez (F8'in yüklem tarafı).

Merge/publish bunu ister; exec_valid istemez.
- `verdict = 'fail'` de geçerli bir kayıttır; `verdict_valid` yalnız 'pass' için doğrudur.
  Fail verdict adayı `rejected` yapar, silinmez (§9.5).
- `audience_class` verdict'in izin verdiği **en açık** hedeftir; yayın ondan daha açık olamaz (§12.1).
- `epoch`: gate anahtarı döndürüldüğünde artar; eski epoch'un verdict'leri geçersizdir.
  Rotation, açık `gate_pending` adayları **aynı tx'te** `queued`'ya düşürür (§5).
- `tree_sha_of(v.published_commit)`: verdict'in imzaladığı ağacın, imzaladığı commit'e ait olduğunu
  kanıtlar. **Bayatlık kontrolü burada değil, §11'dedir** (`candidate.base_sha = main_tip`).
  Eski `merge_tree_sha` tanımsız bir semboldü ve iki farklı işi aynı ada yüklüyordu (Y-25).
- Bu yüklem **kapalı** olmalı: eklenen bir alan varsa buraya da yazılır. "İmza geçerli" tek başına
  hiçbir içerik iddiası taşımaz (S2 bulgusunun kökü buydu).

### 6.3 candidate_ready(c) — tek tanım

    r := verify_receipts WHERE candidate_id=c
                          AND generation=c.generation     -- eski tur kanıt kalır, sayılmaz
                          AND state='valid'               -- 'valid' = MAC doğrulandı
                          AND origin='remote'

    -- majority: TEK STRICT maksimum. Beraberlikte çoğunluk YOKTUR (D2).
    majority(c) := h  such that  COUNT(*) (r WHERE output_hash=h)
                                 > COUNT(*) (r WHERE output_hash=h') for every h'≠h
    r_maj(c)    := r WHERE output_hash = majority(c)
    tie(c)      := there is no such single h

    quorum(c) := NOT tie(c)
             AND COUNT(DISTINCT human_id)      (r_maj) >= k
             AND COUNT(DISTINCT runner_key_fp) (r_maj) >= k
             AND COUNT(DISTINCT human_id) FILTER
                   (human_id <> producer_human(candidate)) (r_maj) >= k

    -- Üretici **insan** olarak dışlanır, principal olarak değil (K-v61-1).
    -- Aksi halde H1'in ikinci principal'ı (P1_alt) filtreyi geçip k'yi tek başına doldurur.
    producer_human(c) := principals(c.producer_principal_id).human_id

    disputed(c) := tie(c)
                OR EXISTS h ≠ majority(c):
                     COUNT(DISTINCT runner_key_fp) (r WHERE output_hash=h) >= 2

    -- K-v61-5: karar satırı tek başına yetmez; 'sampled' ise ek koşu beklenir.
    sd(c) := the single sample_decisions row for (c.generation), signature verifies
    sample_decided(c) := sd(c) exists
                         AND ( sd.decision = 'not_sampled'
                               OR ( sd.decision = 'sampled'
                                    AND EXISTS(SELECT 1 FROM verify_receipts
                                               WHERE candidate_id=c
                                                 AND generation=c.generation
                                                 AND after_sample = 1
                                                 AND output_hash = majority(c)) ) )
    base_match(c) := COUNT(DISTINCT base_sha) (r) = 1
                     AND MIN(base_sha) (r) = candidate.base_sha

    candidate_ready(c) := quorum(c) AND sample_decided(c)
                          AND base_match(c) AND NOT disputed(c)

    human_id := principals(r.principal_id).human_id     -- join burada, tek yerde
    k = 3 if candidate.risk_class='high' else 2

- **`state='valid'` = MAC doğrulandı.** Ayrı "MAC tutmadı" filtresi yok; tutmayan receipt
  `valid` olamaz. Böylece tek bozuk receipt quorum'u kilitleyemez.
- **`disputed` quorum'dan ayrıdır (S14).** Eski hâlde "tek `output_hash`" quorum'un içindeydi;
  iki farklı hash gelince quorum düşüyor, aday `verified` olamıyor, dolayısıyla
  `verified → disputed` kenarı **hiç ateşlenemiyordu**. Artık:
  - `quorum` yalnız **çoğunluk** hash'ini sayar → aday ilerleyebilir,
  - `disputed` ayrı bir yüklemdir ve **en az 2 bağımsız** runner aynı aykırı hash'i verdiyse doğrudur.
- **Aykırı receipt `suspect` işaretlenmez (D2a).** `suspect`, `r`'den düşürür; o zaman
  "iki bağımsız aykırı" bir daha hiç oluşamaz ve `disputed` yine ölü kalırdı. Kural:
  aykırı receipt `state='valid'` kalır, yalnız `outlier=true` işaretlenir ve quorum'a girmez.
  `state='suspect'` yalnız **kanarya** veya **maintainer** kararıyla yazılır (§9.6/§9.7).
- **Beraberlik = disputed (D2b).** İki farklı hash eşit sayıdaysa "çoğunluk" yoktur; aday
  `disputed` olur. Sessiz bir tie-break yok — 2'ye 2 gerçek bir anlaşmazlıktır.
- **`outlier`'ı kim yazar:** hub, **her yeni receipt geldiğinde** `majority(c)`'yi yeniden hesaplar
  ve `outlier` bayrağını günceller. Bayrak türetilmiş bir alandır, receipt üreticisi yazmaz.
- **Notasyon:** `majority`/`tie`/`r_maj` **sözde-koddur**, SQL fonksiyonu değildir.
  `MODE()` SQLite'ta yoktur; uygulama bunları GROUP BY ile hesaplar.
- **Üretici sayılmaz (S7):** üreticinin kendi receipt'i kanıt olarak kalır, k'yi doldurmaz.
  Yalnız `<> producer` filtresi vardır; "üretici receipt'i hiç olmasın" diye bir koşul **yoktur**.
- **`human_id` join'i burada.** Receipt `principal_id` taşır; insan kimliği tek yerde çözülür.
- `base_match`, **tüm** geçerli receipt'lerin (çoğunluk dışı dahil) aynı `base_sha`'da olduğunu ister.
- Local attestation hiçbir koşulda k'yi doldurmaz.

### 6.4 fence
Yalnız scheduler artırır (I22). Runner fence gönderemez.

### 6.5 Kapılar (G1/G2/G3)

| Kapı | Ne | Kim | Girdi | Geçme koşulu |
|---|---|---|---|---|
| G1 | Otomatik doğrulama | Gate | build + test + şema | `verdict='pass'` (`verdict_valid`) |
| G2 | İnsan incelemesi | reviewer/maintainer | rubrik + evidence_ref | 2 farklı `human_id` + 2 farklı aile, üretici yok (I13/I28) |
| G3 | Yıkıcı işlem onayı | owner + maintainer | `reversal_json` + etki listesi | ikisi de onaylar; `point_of_no_return` işaretlenir (I34) |

- **`risk_class` türetme:** `high` iff `data_class ∈ {private}` ∨ `egress_class != 'none'` ∨
  `kind='judgment'` ∨ görev G3'e dokunuyor; aksi `normal`. `tasks.risk_class`'tan adaya miras;
  aday yalnız **yükseltebilir**, düşüremez. Yükseltme k'yi 3'e çıkarır ve daha sık örneklem ister.
- **Admission kontrolü:** `kind='judgment'` görev açılırken odada `distinct(human_id) ≥ 3`
  (2 hakem + üretici dışı) ve `distinct(human_id) ≥ k` doğrulanır. Sağlanmıyorsa görev
  `proposed → blocked_approval`'a alınır (S15): insan ya üye ekler → `ready`, ya iptal eder →
  `cancelled`. Aynı tetikten **iki** sonuç çıkmaz. Aynı kontrol `k` için:
  `k ≤ (SELECT COUNT(DISTINCT rk.fingerprint)
          FROM runner_keys rk JOIN runners r ON r.id = rk.runner_id
         WHERE r.status='active' AND rk.revoked_at IS NULL)`
  — `runner_keys` parmak izini, `runners` durumu taşır; ikisi join edilir.
  `runners.status ∈ {active, paused, revoked}`; `revoked` ve `paused` sayılmaz.
- G1 her merge için zorunlu (I11/I20). G2 yalnız `kind=judgment` ve risk sınıfı yüksek işlerde.
- G3 yalnız `point_of_no_return=true` işlemlerde: veri silme, dış yayın, migration, gönderim.
- Üç kapı da `decisions` satırı üretir; `point_of_no_return` yalnız G3'te true olabilir.
- Kapı sırası: G1 → (gerekirse) G2 → (gerekirse) G3. G3 onayı G1'i ikame etmez.

---

## 7. Lease, zaman

| lease_kind | TTL | HB | Kullanan |
|---|---|---|---|
| exec | 30 s | 5 s | running |
| upload | 10 dk | 30 s | uploading |
| gate | 15 dk | 30 s | gate parti koşusu |
| merge | 60 s | 15 s | merger |
| brain | 10 dk | — | beyan |
| ticket | 5 dk | — | sidecar bileti |

- DB'de UTC wall clock; monotonic yalnız süreç içi.
- Açılış clamp: expires_at > now + 2*ttl(kind) → now + ttl(kind); < now → expired.
- Sweeper: lazy + 1 s tick + açılışta tam tarama. Görevleri:
  1. lease süresi dolan exec → `expired`, aday `queued`, `attempts_used++`
  2. gate lease dolan `gate_pending` → `queued`, `infra_expiries++`
  3. `age(verdict) ≥ 24h` veya epoch/test_set değişmiş `gate_pending` → `queued (verdict_invalid)`
  4. açılış uzlaştırması: receipt'leri `candidate_ready` sağlayan `verifying` → `verified`;
     canlı exec'i olmayan `verifying` → `queued`
  5. `proposed` 24 saattir `ready` olmadı → `cancelled (admission_timeout)`
  6. `blocked_quota` sayaçları `quota_window` içinde limitin altında → `ready`
  7. kapalı `sessions` üzerinden milestone önerisi taşıma/düşürme (§13.3)
  8. `merging`'de asılı görev: `merge_lease` süresi dolmuş ve `published_commit ∉ ancestors(main)`
     ise → `accepted` (idempotent yeniden deneme), sayaç artmaz
  9. `accepted`/`merging`'de **verdict geçersiz** (age ≥ 24h, epoch, test_set_version) →
     candidate `gate_pending`, task `running`; yeni `gate_jobs` açılır (Y-36).
     Aksi halde hafta sonu G2/G3 bekleyen iş pazartesi merge edilemez hâle geliyordu.
- HB CAS: id+fence+state+lease>now.
- Lease kaybı: runner işi öldürür.
- Idempotency: exec_results tek tx; 5xx saklanmaz; expired de kesin sonuç.

---

## 8. Gate

### 8.1 Üç süreç değil, dört ayrıcalık
- gate-broker: hub'a outbound mTLS; işi kuyruğa yazar; sonucu hub'a taşır; anahtar yok.
- gate-runner kabuğu iki ayrıcalığa bölünür:
  - **gate-exec** (güvenilmez): aday kodu. Ayrı uid, ayrı mount namespace, rootfs **read-only**,
    `/work` tmpfs, ağ yok, sonuç dizini **bağlı değil**. Her aday için **yeni konteyner** —
    parti boyunca paylaşılan konteyner yok (S10).
  - **gate-sup** (güvenilir supervisor): aday süreci bittikten sonra çalışır; `tree_sha` ve
    `build_digest`'i **kendisi hesaplar**; sonuç dosyasını **yalnız o yazar**
    (`0400`, sahibi gate-sup, `produced_by=gate-sup` + `execution_nonce`).

**Süreç ağacı ve kirli `/work` (S10) — K3'ün kaçırdığı ikinci yarı:**
- "Aday süreci bitti" **süreç ağacı bitmedi** demektir. Aday double-fork edip ebeveyni 0 ile
  çıkarabilir; torun süreç sonradan `dist/` veya kaynağı değiştirir.
- Bu yüzden gate-sup şu sırayı **zorunlu** uygular:
  1. `cgroup.kill` + boş PID namespace doğrulaması (hayatta torun yok),
  2. `/work`'ü **yeni mount namespace'inde salt-okunur snapshot** olarak bağla,
  3. `tree_sha`'yı **exec'ten ÖNCE**, girdi ağacından hesapla (`git write-tree` `/work`'te değil),
  4. `build_digest`'i snapshot üzerinden hesapla.
- `git write-tree` adayın yazdığı `.gitattributes`/`filter.*`/`core.fsmonitor`'ını okumaz:
  supervisor temiz bir git dizininde, adayın yalnız dosya içeriğini taşıyarak hesaplar.
- Adayın bıraktığı artık süreç bir sonraki adaya **taşınmaz**: konteyner aday başına.
- gate-signer: network none; yalnız gate-sup uid'inin yazdığı, sahipliği ve izni doğrulanmış
  dosyayı okur; **özel anahtar burada**; imzalar.

Bu üç ayrım üç saldırıyı ayrı ayrı kapatır:
1. **Anahtar okuma (F1):** anahtar gate-signer uid'inde; gate-exec onu göremez.
2. **Sonuç ezme / sahte pass (K3):** gate-exec sonuç dizinine yazamaz (bağlı değil, farklı mount ns).
3. **Sahte `tree_sha`/`build_digest` (K3):** bu değerleri aday değil supervisor hesaplar;
   adayın yazdığı manifest yalnız "öneri"dir, verdict'e girmez.

Dürüst sınır: gate-exec ile gate-sup aynı kernel'dedir. Gün-1'de bir kernel LPE'si bu ayrımı
deler; asıl izolasyon Faz 2'de microVM (I14) ile gelir. Bu belge "kernel'e karşı kanıtlanmış"
demiyor, "aday koduna karşı" diyor.

### 8.2 Kanal
hub → broker (mTLS) → dosya kuyruğu → runner → sonuç dosyası → signer → broker → hub.
Ağ yalnız broker'da; runner/signer network none.

### 8.3 Parti koşusu ve verdict
Batch'te gate her adayı sırayla uygular ve **her aday için ayrı verdict** üretir:
her verdict kendi tree_sha + published_commit + build_digest'ini taşır.
Böylece 1..k-1 commit'leri de verdict_valid taşır (Y-1).

**Gate build'i cache'siz koşar:** `cache_entries` yalnız builder düzleminde kullanılır (I18);
Gate build'i cache okumaz. Okusaydı, builder imzalı bir cache girdisi verdict'in ağacıyla
ilgisiz bir `build_digest` üretir ve I20 sessizce atlanırdı.

**`build_digest` ağaca bağlıdır (S11):**
    build_digest = sha256(tree_sha, toolchain_digest, pinned_build_inputs)
- Yayın `artifact.build_digest = verdict.build_digest` ister (§12.1); `artifact.sha256` ayrı bir
  içerik adresidir (I7). İkisi eşitlenmez (D3). Bu yüzden build çıktısı ağaçtan **türetilebilir**
  olmalı; aksi halde testler geçerken yayına payload konabilirdi.
- `dist/` gibi önceden derlenmiş çıktı **kaynak sayılmaz**: Gate temiz bir kopyada derler.
- `risk_class='high'` için ikinci, bağımsız `builder` düzleminde rebuild zorunlu; iki digest
  eşleşmezse `verdict` üretilmez. **Builder Faz 2 aktörüdür** (Y-38): §2'de düzlem olarak var,
  M1/M1.5 kodunda yok, §5/§7/§10'da durumu ve lease tipi tanımlı değil. M1'de tek rebuild yeterli;
  bu bir kapsam kararı, kanıtlanmış güvenlik iddiası değil.

**`published_commit` nereden geliyor (Y-21):**
- Gate, adayın `tree_sha`'sından **kendi** commit nesnesini üretir (yazar kimliği Gate'tir,
  aday değil) ve packfile'ı content-addressed olarak broker kuyruğuna bırakır. Ağ yok.
- Merger packfile'ı alır, nesne hash'ini doğrular, `--ff-only` ile ilerletir. Commit SHA
  önceden bilinir; bu yüzden verdict onu taşıyabilir — tavuk-yumurta yok.
- **Main bu arada ilerlediyse:** batch durur. Verdict'in `published_commit`'i **henüz merge
  edilmemiş** olduğu için ebeveyni eski tip'tir ve yeni main'in atası olamaz; `--ff-only` reddeder.
  Bu yüzden "verdict geçerli kalır" **yanlıştı**.
- **`stale_base` geçişi `base_sha`'yı günceller (S16).** Aksi halde aday sonsuza kadar eski base'de
  kalırdı, çünkü hiçbir kural `candidates.base_sha`'yı yazmıyordu. Geçiş:
      candidate.state := 'queued'
      candidate.base_sha := main_tip
      candidate.generation := candidate.generation + 1
      task.state := 'running'
  `output_hash` `base_sha` içerdiği için yeni tur **yeni receipt** ister; eskiler kanıt kalır.
  Yeni `gate_jobs` + yeni verdict üretilir. Eski verdict silinmez, `state='superseded'`.
- Zaten merge edilmiş commit'ler için `published_commit ∈ ancestors(main)` olduğundan push
  atlanır (idempotent), sayaç artmaz.

### 8.4 Bilet
(jti, exp, job_id, host, method, path_exact, body_hash, allowed_requests[]).
Tek kullanım kaydı `tickets.used_at`'te; tekrar → 409. Kayıt yoksa bilet 5 dk boyunca
yeniden oynatılabilirdi (S17). Sorgu dizesi yok veya hash'li; yanıt max_bytes + content-type allowlist.
v0.1: yalnız GET + önceden beyan; dinamik POST 403.

### 8.5 Gate çökerse
- Tetik: **gate lease süresi dolması** (15 dk) — gate'in kendi hata raporu beklenmez.
- `gate_pending → queued`, `infra_expiries++`; `> max_infra_expiries` → `quarantined` (maintainer).
- `infra_expiries` **ardışık** gate erişilemezliğini sayar; her başarılı verdict sıfırlar.
  Böylece 1 saatlik kesinti tüm kuyruğu karantinaya almaz.
- Sonsuz `verifying`/`gate_pending` yok.
---

## 9. Doğrulama ekonomisi

### 9.1 Receipt — iki katman (K1)

    output_hash = sha256(                       -- deterministik, runner'lar arası EŞİT
      base_sha, tree_sha, patch_id, toolchain_digest,
      test_set_version, canonical(test sonuçları))

    receipt_mac = hmac_sha256(job_secret, output_hash)   -- bu exec'te koştu kanıtı
    job_secret_hash = sha256(job_secret)                 -- doğrulama sonrası kalan

Neden iki katman:
- **Karşılaştırılan değer `output_hash`'tir.** Aynı adayı dürüstçe koşturan iki runner aynı
  `output_hash`'i üretir; §9.5 uyuşmazlık tespiti buna bakar.
- **`job_secret` per-exec rastgeledir** ve receipt'e girmez; yalnız `receipt_mac` içinde kullanılır.
  Aksi halde her dürüst çift `disputed` olurdu (K1'in ilk yarısı).
- **`receipt_mac` ne kanıtlar, ne kanıtlamaz (dürüst sınır):**
  - Kanıtlar: bu receipt **o exec'e verilen `job_secret`'ı bilen** bir süreçten geldi; aynı
    receipt başka bir exec'te **tekrar kullanılamaz** (hub o exec'in secret'ı ile doğrular).
  - Kanıtlamaz: **iş gerçekten koşturuldu**. `job_secret` runner'a verilir; iki işbirlikçi runner
    beklenen `output_hash`'i hesaplayıp kendi secret'larıyla MAC üretebilir.
  - Bu yüzden: "MAC = yürütme kanıtı" **denmez**. Nihai hüküm Gate'tedir (§6.2/S2 receipt ağacını
    bağlar); MAC yalnız replay'i ve ödünç receipt'i kapatır.
- MAC'siz veya MAC'i tutmayan receipt quorum'a girmez (§6.3).

- Determinizm: pinned image, TZ=UTC, LC_ALL=C, sabit sıra, sabit paralellik, ağ yok, seed sabit.
- Flaky test quorum'a girmez; test hatası olarak işaretlenir.
- base_sha/tree_sha hash'te olduğu için farklı base'den gelen receipt eşleşmez (F7).
- `execution_nonce`: exec ile birlikte verilir, tek kullanım; aynı nonce ikinci receipt'te → 409.

### 9.2 Quorum

**Yüklem tek yerde: §6.3.** Burada formül tekrarlanmaz (iki kopya kaçınılmaz olarak ayrışıyordu).
Yalnız buraya özgü kurallar:

- k = 2 (varsayılan), 3 (risk_class=high).
- local_attestations quorum'a girmez; yalnız "3 kişi lokalde doğruladı" sinyali.
- Aynı runner'dan ikinci receipt **aynı turda** reddedilir:
  `UNIQUE(candidate_id, runner_id, generation)` (§4.1).
- Bir principal'ın iki runner'ı olsa bile DISTINCT human_id artmaz (I23).
- `execution_nonce` tekil: aynı nonce iki receipt'te görünürse ikincisi reddedilir (Y-22).
- Üretici filtresi ve `human_id` join'i §6.3'tedir; burada tekrar edilmez.

### 9.3 Örneklem kararı (I24) — merge yolunu atlamaz (K2)
    sample_decisions(candidate, generation, decision, seed, population_hash,
                     signer_key_id, signature)

**Netleştirme:** `sample_rate` **doğrulama yoğunluğunu** yönetir, **merge yolunu değil**.
Her merge adayı Gate build'inden geçer (I11/I20); bu istisnasızdır.

- Hub her aday için imzalı karar üretir: `sampled` veya `not_sampled` (`signer_key_id` = hub anahtarı).
- Karar verildikten **sonra** gelen her receipt `after_sample=1` işaretlenir; `sampled` kararının
  ek koşusu bu bayrakla kanıtlanır (§6.3, K-v61-5).
- Oran tek politika alanı: `sample_rate`. Varsayılan %10; suspect runner'da %50; M1'de %100.
- **`sampled`** → merge kuyruğuna girmeden önce **ek bağımsız koşu** yapılır: aday başka bir
  runner'da yeniden koşturulur, ikinci `output_hash` karşılaştırılır (§9.5). Amaç: gate'in
  göreceği ağacın gerçekten receipt'lerdeki ağaç olduğunu bağımsız doğrulamak.
- **`not_sampled`** → bu ek koşu atlanır; aday doğrudan `gate_pending`'e girer.
- Her iki durumda da: `gate_pending → accepted` yalnız `verdict_valid` ile.
- Örneklem kararı yoksa aday `verified` olamaz (pending).

Böylece üç kural aynı anda tutuyor:
1. I11/I20: merge edilen her ağaç Gate build'idir — delinmez.
2. I24: örneklem kararı imzasız kesinleşme yok.
3. `sample_rate` hâlâ anlamlı: pahalı bağımsız yeniden koşunun sıklığını belirler.

- Deadlock yok: `not_sampled` aday da verdict alır, çünkü Gate merge adımının parçasıdır.
- `sample_rate`'i "gate'i atla" diye yorumlayan okuma yanlıştır; I37 bunu yasaklar.

### 9.4 Parti koşusu
- Batch sıralı zincirdir; gate adayları sırayla uygular.
- Her aday için ayrı verdict: tree_sha + published_commit + build_digest + audience_class.
- n>1 batch'te 1..n commit'lerinin hepsi verdict taşır (Y-1).
- Parti içinde bir aday çakışırsa: 1..k-1 merge, k..n stale_base → queued.
- **Batch merge yoludur, örneklem değil:** partiye giren her aday `verified` ve `sample_decided`'dır.
- Batch kısmi başarısızlıkta kayıt bırakır: hangi aday merge edildi, hangisi `stale_base`.
  Verdict silinmez; yalnız yeni base için yenisi istenir.

### 9.5 Uyuşmazlık
- **Tek aykırı receipt `disputed` açmaz (S8):** bir receipt farklı `output_hash` verirse
  otomatik olarak **ikinci bağımsız** doğrulama istenir; ikisi de aykırıysa `disputed` olur.
  Aksi halde tek kötü runner, 30 saniyede her adayı insan kuyruğuna düşürebilirdi.
- **Aykırı receipt `suspect` yazılmaz, `outlier=true` işaretlenir** (§6.3). `suspect` yalnız
  kanarya veya maintainer kararıyla yazılır; aksi halde iki bağımsız aykırı hiç oluşamaz ve
  `disputed` ölü kalırdı.
- **Beraberlik (2-2 gibi) `disputed`'dır:** çoğunluk yoksa hüküm yoktur.
- Aday **ölmez**; merge bekler; maintainer karar verir:
  (a) üçüncü runner ile yeniden doğrula, (b) gate'e eskale et, (c) düşük güvenli receipt'i reddet.
- `quarantined → queued` geçişi yalnız maintainer ile.
- Tek kötü receipt adayı kalıcı öldüremez (F5).
- **`verdict='fail'` uyuşmazlık değildir:** Gate gerçek bir kırmızı gördüyse aday `rejected` olur;
  kayıt ve `reason_code` kalır, aday silinmez, itiraz `decisions` ile açılır.
- Aynı `output_hash` + farklı exit_code gibi tutarsız çift **`disputed` değildir**; receipt
  hatasıdır ve o receipt `state='revoked'` yazılır. `disputed`'ın **tek tanımı** §6.3'tedir;
  burada ikinci bir koşul üretilmez (NEW-2).

### 9.6 Kanarya ve itibar

**Kanarya tasarımı düzeltildi (S9).** Eski hâli kendi kendini ele veriyordu: "bozuk mutant"
partideki tek **başarısız** iş olduğu için gate onu sonuçtan tanır, `fail` döndürür ve hiç
yakalanmaz. Kanarya artık **sonuçtan ayırt edilemez**:

- Mutant **çalışır** ama **bayat bir teste** göre geçerlidir: güncel `test_set_digest` ile
  **reddedilmesi** gerekir, eski digest ile geçer. Doğru cevap `fail`'dir; görünüşte "başarılı
  build + temiz çıktı"dır. Outcome, süre ve log bakımından diğer adaylardan farksızdır.
- **Parti konumu rastgele**: kanarya her zaman ilk/son değil; sıra hub'da `seed` ile seçilir.
- Hub hem `pass` hem `fail` durumunu değerlendirir:
  - mutant'a `pass` → gate yanlış test seti koştu veya sonucu okumadı → `suspect_until = now+7g`.
  - mutant'a `fail` → beklenen; gate en azından test setini görüyor.
- `canary_assignments` **yalnız hub'da**; `subject_type` gate mi runner mı olduğunu söyler
  (`gate_job_id` / `exec_id`). Runner zarfında `canary_id` yok (Y-23).
- **İki ayrı kanarya, iki ayrı özne (S18):** kanarya denyoları ölçer, runner'ı değil.
  - **Gate kanaryası:** partiye enjekte edilir → `gate_reputation`.
  - **Runner kanaryası:** tekil doğrulama işine enjekte edilir → `runner_reputation`,
    ve yanlış veren runner'ın receipt'leri `suspect` olur (§9.7/I26).
  İkisi karıştırılırsa I26'nın tetiği hiç ateşlenmez: gate batch'indeki mutant hiçbir runner
  receipt'i üretmez. Bu yüzden iki ayrı enjeksiyon noktası zorunlu.

**Dürüst sınır (kapatılamaz, yazılması zorunlu):** kanarya **"her şeye pass"** stratejisini yakalar,
**hedefli** yalancıyı yakalamaz. Gerçek testleri koşturup yalnız seçtiği ağaca `pass` diyen bir
gate operatörü kanaryayı geçer. Buna karşı tek savunma §6.2/S2'dir: verdict, runner'ların imzalı
`tree_sha`'sına bağlı olduğu için yalancı gate **iki runner'la çelişmek** zorundadır. Yine de
tek gate = tek güven noktası; `risk_class='high'` için **2-of-2 ayrı gate anahtarı** Faz 2 hedefi,
M1'de yok (§19).

### 9.7 Geriye dönük iptal (I26) — görev geri dönüşü dahil (K4)
- Kanaryada yakalanan runner'ın geçmiş receipt'leri `state='suspect'`.
- Yalnız o receipt'lere dayanan kabul edilmiş adaylar `accepted → queued` (re-verify).
- **Aynı tx'te görev de geri döner:** `task accepted → running` (aday yeniden doğrulanacak),
  `winner_candidate_id = NULL`, `winner_epoch++`, candidate `accepted → queued`, `generation++`.
  Rework sayılmaz. Aksi halde görev, öksüz bir `winner_candidate_id` ile `accepted`'da kilitlenirdi.
  Aday supersede edilecekse görev `accepted → ready` olur; o zaman yeni aday üretilir.
- Kazanan aday `superseded` değil `queued`'dur: kimliği korunur, **`generation++` ile yeni tur
  açılır**. `UNIQUE(candidate_id, runner_id, generation)` sayesinde aynı runner yeni turda
  yeniden receipt üretebilir; eski tur `suspect` olarak kanıt kalır.
  **K4'ün asıl tuzağı buydu:** aday kimliğini koruyup UNIQUE'i turdan bağımsız bırakmak,
  yeniden doğrulamayı aritmetik olarak imkânsız kılıyordu.
- `decisions`'a aynı tx'te `kind='revoke', supersedes=<accept_id>` düşülür.
  Kabul kararı silinmez, üstü kapatılır (I33).
- Bağımlı görevler `reversal_json`'da listelenir: `base_sha`'sı suspect commit'i içeren **açık**
  görevler yeniden gate'lenir; merge edilmiş bağımlı iş geri alınmaz, yeni commit ile düzeltilir.
- Merge edilmiş commit geri alınmaz; olay kaydı ve "suspect merge" sayacı kalır.
- Geri alma kararı `reversal_json` taşır (I33): hangi commit, hangi görevler, hangi sırayla.
- Yakalanma maliyeti: suspect + yeniden doğrulama + itibar düşüşü; yalan pahalı (F6).

Kural: **aday durumu, görev durumu ve `decisions` satırı tek `BEGIN IMMEDIATE` tx'inde değişir.**
Aday `accepted`'dan çıkarken görev `accepted`'da ve kabul kararı tek başına ayakta kalamaz.
Bu kural yalnız retro invalidation için değil, **her** aday durum geçişi için geçerlidir (§4.4).

### 9.8 Bağımsızlık ölçümü
- Aileler arası hata korelasyonu receipt'lerden hesaplanır (aynı held-out testte aynı yanlış).
- Korelasyon yükselirse "bağımsız aile" varsayımı zayıflar: quorum ağırlığı yürütme kanıtına kayar.
- Metrik: cross_family_error_correlation; eşik pilotla belirlenir.

---

## 10. Beyan → aday → doğrulama

    task.ready
      ├─ brain claim → candidate.create (queued)
      ├─ scheduler: candidate.verify_start (fence)
      │     ├─ runner: hızlı ön-kontrol → receipt (output_hash + receipt_mac)
      │     ├─ hub: quorum + base_match → sample_decision
      │     │     ├─ sampled    → ek bağımsız koşu → output_hash eşit mi?
      │     │     └─ not_sampled → ek koşu yok
      │     └─ verified
      ├─ merge sırası: verified → gate_pending → gate batch
      │     ├─ verdict='pass' → accepted
      │     └─ verdict='fail' → rejected
      └─ G2 kararı (judgment ise) → accept kaydı; merge yine Gate verdict'i ister

- Beyan iş çalıştıramaz (I19).
- Aynı adaya birden çok runner receipt üretebilir; aynı runner ikinci kez üretemez.
- verify_pass aktörü hub toplayıcısıdır; tek bir runner değil (Y-3).
- Aday sayacı görev sayacından ayrı.

---

## 11. Merge

- Tek repo = tek main = tek merger kuyruğu; `--ff-only`; main'e force-push yasak.
- **Merge koşulu (K-v61-2):**
  `candidate.accepted` AND `verdict_valid` AND `g2_satisfied(c)` AND `g3_satisfied(c)`
  AND `candidate.base_sha = main_tip` AND `published_commit ∉ ancestors(main)`.

      g2_satisfied(c) := task_of(c).kind <> 'judgment'
                         OR (§14 G2 sayımları sağlanmış ve reviews.state='valid')
      g3_satisfied(c) := task_of(c).point_of_no_return = 0
                         OR approved G3 decisions row (owner + maintainer, point_of_no_return=1)

  (`base_match` receipt'ler arası bir kontrol; bayatlık kontrolü `base_sha = main_tip`'tir.)
- **Neden:** `gate_pending → accepted` yalnız G1 ile oluyordu. Judgment veya
  `point_of_no_return` işinde G1 geçince aday `accepted` oluyor ve önceki merge koşulu
  G2/G3'ü hiç sormadan pushluyordu. Kapı sırası (G1→G2→G3) artık **merge yükleminin içinde**.
- Batch sıralı zincir; her commit kendi verdict'ini taşır.
- **Merger protokolü (tek yazıcı, Y-26):**
  1. `BEGIN IMMEDIATE; acquire merge_lease(repo_id,'refs/heads/main',holder,fence)`
  2. `main_tip := read ref`; `published_commit ∈ ancestors(main)` ise **push yok**, 6'ya atla.
  3. `candidate.base_sha ≠ main_tip` ise → `queued (stale_base)`, sayaç artmaz, rollback.
  4. `git push --ff-only`
  5. `UPDATE main_tip`, task `→ closed`, olay kaydı
  6. `COMMIT`; `release merge_lease`
- **Pre-receive hook:** `refs/heads/main` güncellemesini yalnız geçerli `merge_lease.fence`
  taşıyan aktör kabul eder. Push yetkisi olan insan da bu kurala tabidir; hook yoksa tek-yazıcı
  iddiası yalnız "ikinci merger süreci yok" demektir, "başka yazan yok" demek değildir.
- **Rebase yoktur (v0.1).** Trunk yalnız `--ff-only` ilerler; adayın base'i kaymışsa rebase edilmez,
  `stale_base` ile **yeniden gate** edilir. Bu yüzden "çakışmayı çözen aktör" diye biri yoktur:
  çakışma bir çözüm değil, yeni turdur. Lockfile aday diff'inde **olabilir**; Gate onu
  deterministik yeniden üretip karşılaştırır, uyuşmazsa `verdict='fail'` (I6, K-v61-4).
- **Aktör:** merge'i **merger** düzlemi yapar (ayrı süreç, yalnız repo remote'a push yetkisi).
  Hub kod çalıştırmaz; Gate build/test yapar, merger yalnız commit'i ilerletir.
- `merge_attempts` **yalnız gerçek içerik çakışmasında** veya re-gate başarısızlığında artar.
  `> max_merge_attempts` → task.fail(merge_conflict).
- Merge commit sonrası task.close; spike'ta merge yok, task.close owner kararıyla.
- Dürüst sınır: hook kurulmamışsa bu protokol **tek süreç** garantisi verir, tek yazar garantisi
  vermez. Gün-1 hedefi hook'un kurulu olmasıdır.

**G2/G3 diff-invariant — mekanik tanım (Y-24):**
    approval_fingerprint = sha256(
      candidate_id, candidate.sha256, rubric_version, gate_inputs_digest,
      sorted(writes[]), acceptance_digest)
- `candidate.sha256` fingerprint'te (Y-39): aksi halde fingerprint aynı kaldığı için
  **başka bir yama** eski G2 onayını miras alabilirdi. `candidate_id` de var; onay zaten
  `reviews` üzerinden adaya bağlı, bu iki alan o bağı yüklemde de görünür kılar.
- Onay, `approval_fingerprint`'e bağlanır; serbest metin "onaylıyorum" değil.
- Onay yalnız **aynı ağaç** için geçerlidir. Base kayarsa (`stale_base`) yeni tur açılır ve
  G2 yeniden istenir; taşınmaz. Kural:
  1. `acceptance_digest` değişmedi,
  2. değişen yollar `writes[]` dışında,
  3. değişen dosyalar `gate_inputs_digest`'e giren dosyaları kesmiyor.
  Üçü de doğruysa onay aynı tur içindeki yeniden denemelerde taşınır; biri bozulursa
  `reviews.state='stale_approval'`.
- Semantik bozulma bu üç kontrolün dışında kalırsa G1 testi yakalar; yakalamıyorsa
  test seti eksiktir, onay değil.

### 11.1 `path_locks` yaşam döngüsü

- Kilit **exec ömrü kadardır**: `lock_epoch = exec.fence`, `expires_at = exec.lease_expires_at + 60 sn`.
- Exec bitince (`submitted`/`expired`) kilit düşer. **İnceleme sırasında kilit tutulmaz** —
  yoksa yavaş bir hakem bütün dalı kilitler.
- İnceleme sürerken başka görev aynı dosyaya dokunursa çakışma **merge'de** çıkar: yeni tur,
  G2 onayı düşer (§11 fingerprint). Sessiz üzerine yazma yok.
- `writes[]` bir **ön-tahmindir**, sözleşme değil. Adayın diff'i `writes[]` dışına çıkarsa
  admission reddi (yeni yol kaydı ister); "çalışırken genişlet" diye bir yol yok.
- İki exec aynı `path_prefix`'i isterse ikincisi `blocked_conflict` alır ve bekler; kilit TTL'i
  dolunca devralır (`lock_epoch` artar, eski sahibin yazması 409).
- Merge'de kilit gerekmez: `merge_lease` + `--ff-only` zaten serileştirir.

---

## 12. Yayın

**Vitrin kod çalıştırmaz.** Statik dosya sunucusudur; yalnız imzalı bundle servis eder, gelen
isteği yorumlamaz. Gün-1'de ayrı konteyner + ayrı origin; önerilen dağıtım ayrı host
(control plane ile aynı VPS'te tutulmaz). Aksi halde yayın katmanı, imza anahtarlarıyla aynı
blast radius'a girer.

### 12.1 Bağ (I27)
    -- audience_rank ve türetme tek yerde: §4.3.1

    publish(artifact) :=
      artifact.build_digest = verdict.build_digest      -- çıktı ↔ girdi bağı
      AND artifact.sha256 IS NOT NULL                   -- I7: içerik adresi ayrı alan
      AND artifact.candidate_id = verdict.candidate_id
      AND audience_rank(artifact.audience_class) >= audience_rank(verdict.audience_class)
      AND verdict_valid(verdict)

- **Hedef hub'da türer (§4.3.1):** `audience_class` gate'in yazdığı bir alan değil, görevin
  `data_class`'ından hub'ın hesapladığı bir değerdir. Gate onu yalnız taşır; yanlış yazarsa
  §6.2/S6 reddeder. **Kapı artifact etiketine değil görevin sınıfına bakar** (S6 bulgusu).
- `artifacts.audience_class` `committed` sonrası değiştirilemez (trigger); yayın yüklemi
  bir kez değerlendirilip sonra etiket değiştirilemez.
- **Kapsama yönü açık (Y-14):** artifact, verdict'in izin verdiğinden **daha açık** olamaz.
  Eşit veya daha kısıtlayıcı olabilir. Verdict `private` ise artifact `public` yayınlanamaz.
- Vitrin (showcase) yalnız `audience_class='public'` artifact servis eder; başka sınıf oraya
  hiçbir koşulda girmez — tek yön, istisnasız.
- Runner artifact'i (verdict_id null) publish edilemez.
- Private görevden çıkan artifact kamusal vitrine servis edilemez.
- **İki digest, iki iş (S19):** `build_digest` = "bu çıktı bu ağaçtan üretildi" (girdi özeti,
  §8.3). `sha256` = artifact baytlarının içerik adresi (I7). S11'den sonra bunları eşitlemek
  yayını ya imkânsız kılar ya da `UNIQUE(task_id, sha256)` altında iki artifact'i çakıştırır.
- A adayının verdict'i B artifact'ine iliştirilemez (F8).
- **Kimlik redaksiyonu:** yayınlanan bundle'da principal adı, e-posta, kurum, human_id bulunmaz; provenance kimliksizleştirilir.

### 12.2 CSP (statik)
    iframe: sandbox="allow-scripts"
    CSP: default-src 'none';
         script-src 'sha256-<bundle-digest>';
         style-src 'unsafe-inline';
         img-src data: blob:;
         connect-src 'none';
         form-action 'none';
         base-uri 'none';
         frame-ancestors 'self'
    Cache-Control: no-store

- Nonce kaldırıldı: statik imzalı artifact ile çelişiyordu (F11).
- Bundle ve sahne tek dosyada inline; dış ağ tamamen kapalı.
- Yayın öncesi headless davranış taraması (ağ kapalı) zorunlu.

### 12.3 Denetim paketi ihracı
- Paket: milestone sürümü + `gate_verdicts` + `decisions` + **`verify_receipts`** +
  **`sample_decisions`** + **`gate_jobs`** + `test_set_digest` + `tree_sha` +
  `published_commit` + reversal planları (S13).
- **Neden receipt'ler şart:** `job_secret` doğrulamadan sonra yok edilir; MAC dışarıda yeniden
  hesaplanamaz. Pakette receipt'ler + `output_hash`'ler olmazsa dış denetçi yalnız "gate imzaladı"
  diyebilir, **quorum'u doğrulayamaz**. Bu, paketin tek satılabilir kanıt iddiasını boşa çıkarırdı.
- Her receipt için hub'ın imzalı "MAC doğrulandı @T" attestation'ı eklenir; denetçi MAC'i değil,
  hub'ın o anki doğrulamasını denetler — dürüst sınır olarak yazılır.
- İmzalı, taşınabilir; dış denetçi hub'a ihtiyaç duymadan doğrular.
- Uyum/tedarik senaryolarında (S8/S9) tek satılabilir kanıt; küçük ve geri dönülebilir.

---

## 13. Ön büro (Faz 2 ağırlıklı)

### 13.1 Beyin fırtınası (M2)
- proposals ayrı nesne; candidates değil.
- Kör fazlar: diverge'da diğer beyan görünmez; critique'te itirazlar görünmez.
- **Tekillik ayrımı (Y-19):** `UNIQUE(round_id, model_family) WHERE origin='agent'` —
  otomatik fan-out aynı aileden ikinci ajan beyanı üretmez.
  İnsan beyanı bu kısıta girmez: `UNIQUE(round_id, principal_id) WHERE origin='human'`.
  Aynı aileyi kullanan 5 insandan 5'i de fikir verebilir; tekilleştirme insanı değil fan-out'u korur.
- İtiraz kanıtsız olamaz; "katılıyorum" geçersiz; checked[] zorunlu.
- Sentezci: üretici veya binding itiraz sahibi olamaz.
- Karar tek aktör (owner/maintainer); oy danışma.
- max_rounds=2; deadline; no_delta döngü kesici.

### 13.2 Dalga planlama (M2)
- **Kapasite alanları:** `workstreams.max_wave_items`, `workstreams.plan_depth`,
  `workstreams.max_replans` (§4.1) ve `plan_proposals.capacity_snapshot_json` (§4.2).
  Aşağıdaki C1–C3 ve replan bütçesi bu kolonlardan okunur; sayısal literal yazılmaz.
- Hub "ne zaman" der (plan_requests), planlayıcı "ne" der (plan_proposal), insan onaylar.
- Plan görev yaratmaz; proposed yaratır; ready'ye admission terfi ettirir.
- one_live_proposal: **aynı workstream'de** tek açık teklif (indeks `plan_proposals(workstream_id)`,
  `state IN ('open','review')`). Oda düzeyi değil — D7.
- C1-C3 kapasite: `W` = dalgadaki madde sayısı; `E_eff` = o anda lease tutan **etkin** ajan
  sayısı (canlı exec + hazır runner). `W ≤ max_wave_items`, `W ≤ E_eff × plan_depth`, `E_eff ≥ 1`.
- Validator 12 kural (şema, DAG, dep, ref, path, atomiklik, kapasite, duplicate,
  meta, self-assign, scope, data_class).
- Red → yapılandırılmış findings; aynı content_hash → no_delta.
- Replan bütçesi: `workstreams.max_replans` kolonu (§4.1); varsayılan değer şema default'unda
  tanımlıdır, burada literal yazılmaz. Her replan gecikme kuyruğu üretir, ölçülerek açılır (K9).
- **Appetite tavan, hedef değil:** erken biten dalga kapanır, doldurulmaz. Ölçüm: wave_fill_rate (planlanan/teslim).
- **Yarım iş taşınmaz:** cancel/archive birinci sınıf ve görünür; taşınan her görev carry_over sayacına yazılır ve raporlanır.
- **Bakım hattı:** dalga dışında sürekli bug/tech-debt lane'i; yoksa cool-down'ı özellik işi yer (Shape Up vakaları: Trustpair, Scale X).
- **Ölçek sınırı:** aynı milestone'da aktif workstream sayısı ≤ 5; üstünde ritim bozuluyor (vaka: 25-30 mühendis).

### 13.3 Milestone yönetişimi (M1.5)
- milestones = kimlik; milestone_versions = içerik (immutable).
- Öneri → oy → ratify → active.
- Seçmen snapshot; human_id başına tek oy; ajan oyu yok.
- Çekimser quorum'a sayılmaz.
- Quorum: **aktif seçmenin** 2/3'ü (aktif = son 30 günde kabul edilmiş katkı);
  tüm üyelerin değil. Katılım %4-8 bandında olduğu için tüm-üye oranı ya ulaşılamaz ya da kolay ele geçirilir.
- k_min = 2; öneri sahibi tek başına onaylayamaz.
- **Gerekli oy sayısı — tek formül (Y-27):**
      required = min(active, max(k_min, ceil(2*active/3)))
      ve active ≥ 2 değilse oda yönetilemez: ratify değil, blocked_approval.
  Sabit "3 oy tabanı" **kaldırıldı**: 3 kişilik odada bir kişi pasifleşince o taban
  hiçbir öneriyi geçirmez hale geliyordu, yani oda kalıcı olarak kilitleniyordu.
- 3 kişilik oda, 1 pasif → active=2 → required=2 (2/3 → 2, taban 2). Ratify mümkün.
- 1 kişi aktifse → yönetilemez; öneri `blocked_approval`'da bekler, sessizce düşmez.
- **Gün-1 bootstrap (Y-18):** ilk milestone'da "son 30 günde kabul edilmiş katkı" tanımı boştur —
  hiç kimse henüz katkı vermemiştir, quorum hiç oluşmaz. İstisna:
  - `aktif seçmen` = davetli tüm `owner|maintainer|reviewer` rolleri (viewer/contributor hariç).
  - aynı formül uygulanır: `required = min(active, max(k_min, ceil(2*active/3)))`.
    (Eski "sabit 3 tabanı" Y-27'de kaldırıldı; bootstrap artık ona atıf yapmaz.)
  - en az **2 farklı human_id** ve öneri sahibi dışında en az 1 onay zorunlu.
  - ilk milestone ratify edilir edilmez bootstrap kapanır; ikinci öneride normal kural (§13.3) geçerli.
  - 2 kişiden az yetkili varsa oda kurulmamıştır: ratify yok, öneri `blocked_approval`'da bekler.
- abandon yok; supersede var; successor + transition_json + carry-forward zorunlu.
- Gate başarısızken supersede → gate_evasion=true; milestone failed sayılır.
- Churn: change_policy bütçesi, cooldown, revert birinci sınıf.
- **Oturum (session):** kararlar 60-90 dk oturumda kapanır; süre duvar saati değil **oturum sonu**. İnsanlar 1-2 saat bağlanıyor; 48 saatlik pencere pratikte kimseye ulaşmıyor.
- **Model:** `sessions(id, room_id, seq, opened_at, planned_end_at, closed_at)` (§4.1). Öneri açıldığında
  `sessions.planned_end_at` (öneri açılırken bilinen bitiş); `milestone_proposals.closes_at` =
  o değer, `lock_at` = closes_at - 5 dk. `closed_at` gerçekleşen bitiştir, planlama için kullanılmaz.
  Süre **veriden** gelir, prose'dan değil.
  Oturum kapanmadan sweeper hiçbir öneriyi düşürmez; oturum kapanınca 7. sweeper görevi çalışır.
- **İtiraz penceresi:** ratify → oturum sonu (en az 30 dk) → yürürlük; sonraki oturumda itiraz gelirse yeniden oy.
- **Taşıma:** quorum yoksa öneri **sonraki oturuma** taşınır; iki oturumda da yoksa düşer. 48 sa bekleme yok.
- **Quorum aktif tabana bağlı:** tüm üyelerin oranı değil; Arbitrum'da quorum arza bağlı büyürken delege gücü sabit kaldı ve ulaşılamaz hale geldi.

### 13.4 Anayasa (M2)
- Milestone = hedef, anayasa = ilke. Anayasa milestone kapsamını sınırlar.
- Her madde enforced_by + test_id taşır; gate/test/verdict gevşetemez.
- Madde sayısı ≤ test sayısı; derlenemeyen anayasa yürürlüğe girmez.
- Onay: owner + 1 non-drafter; korumalı bölümde **3:1** (Debian anayasa örneği) + owner.
- Soğuma penceresi: ratify + oturum sonu (en az 30 dk); itiraz gelirse sonraki oturumda yeniden oy.

### 13.5 Context (M1 minimal)
- M1: paket = tüm repo **hariç sınıflandırılmamış yollar** (10 dosya, hepsi `data_class_rules`'da).
- M1.1: kademeli seçim (writes, import, test, ADR, diff, sembol).
- **T0 fail-closed + deny-unknown (Y-20):** hedef dosya yok, deny'da veya sınıflandırılmamışsa
  paket üretilmez. Sınıflandırılmamış dosya **pakete girmez**; tüm repoyu `private`a
  yükseltmez. Yeni dosya eklemek `data_class_rules` kaydı ister (§4.3).
- Deny listesi: .env, .git, anahtarlar, node_modules, vendor.
- pack_hash deterministik; golden test.
- Secret içeren dosya pakete girmez; ayrı kural, I26 (retro invalidation) ile ilgisi yok.

---

### 13.6 Reasoning kalitesi ve etki (asıl risk)

Risk: kötü model, uzun ve kendinden emin metinle iyi modeli geçer. Saldırı değil, **yanlış reasoning'in üstünlük kazanması**.

- **Kör değerlendirme (I31):** judge, önerinin hangi modele/sahibe ait olduğunu görmez; etiketler rastgele.
- **Kanıt zorunlu:** her iddia evidence_ref taşır; taşımayan iddia oy sayılmaz, görüş olarak kalır.
- **Tahmin zorunlu (I32):** her judgment önerisi falsifiable prediction + confidence taşır; sonuç çözülünce Brier skoruna yazılır.
- **Uzunluk normalizasyonu:** rubrik claim density içerir; uzunluk ve süs cezalandırılır.
- **Reasoning kanaryası:** bilinen-yanlış ama makul iddia enjekte edilir; yakalamayan judge işaretlenir.
- **Etki = doğrulanmış geçmiş (I30):** calibration (Brier), claim precision, objection precision, canary catch rate. Beyan edilen model adı skora girmez.
- **Ağırlık karar değil sıralama:** AI oyu karar vermez; insanın önüne skorla sıralanmış öneri sunulur.
- **Önce seçim, sonra sentez:** varsayılan, kör jüriyle adaylar arasından seçim; sentez yalnız ölçülerek kazanırsa. Kanıt: 42 görevde sentez 0 kez tercih edildi, jüri seçimi sentezi +0.631 kazanma oranıyla geçti (K15).
- **Düşük skorlu ajan:** mimari/judgment görevine atanamaz; düşük riskli görev + daha sık örneklem.
- **Post-hoc kontrol:** kabul edilen iddia sonradan gate/merge ile çelişirse claim_contradicted olayı; skor düşer.

Dürüst sınır: kalibrasyon sonuç verisi ister; soğuk başlangıçta skor yoktur. İlk N kararda skor belirsiz kalır ve AI oyu yalnız danışma olarak sunulur; skor iddiası kanıtlanana kadar sıralama yapılmaz.

### 13.7 Değiştirilebilirlik (reversibility)

İlke: **hatalı kararı önlemek değil, ucuz geri döndürmek.** Veri: revert oranı %1-5 (Shimagaki 2016, Yan 2019); Google/LLVM/Chromium revert-first uyguluyor; "geç değişiklik her zaman pahalıdır" 171 projede doğrulanmadı (Menzies 2016).

- **Geri alma planı zorunlu (I33):** milestone değişikliği, şema/API değişikliği ve merge, reversal_json taşır: nasıl geri alınır, hangi commit/tag, hangi görevler etkilenir.
- **Breaking change serbest, iki fazlı (expand/contract):** (1) yeni alan/versiyon ekle, (2) tüketicileri taşı, (3) eskiyi kaldır. Kaldırma ancak deprecation penceresi + bildirim sonrası.
- **Yolda daha iyi mimari çıkarsa:** milestone_proposal(kind=supersede) → yeni sürüm; açık görevler re-scope/migrate/cancel; kabul edilmiş ama merge edilmemiş adaylar yeni base'e karşı yeniden doğrulanır; merge edilmiş iş gerekirse revert edilir (yeni commit, geçmiş silinmez).
- **Karar geri alma = yeni karar:** `decisions` satırı düzenlenmez; `supersedes` ile yeni satır;
  `reversible` + `reversal_deadline` + `reversal_cost` + `reversal_json` alanlarını taşır (hepsi kolon, §4.1).
- **Yıkıcı işlemler (I34):** veri silme, dış API yayını, migration, gönderim gibi geri alınamayan eylemler ayrı listede; G3 insan onayı + point_of_no_return işareti ister.
- **Maliyet görünür:** reversal_cost (etkilenen dosya/görev, biliniyorsa saat) karar anında gösterilir.
- **Metrikler:** revert oranı, ortalama geri dönme süresi, geri alma planı taşıyan değişiklik %, geri alma kaynaklı rework %.

Dürüst sınır: geri alma her zaman mümkün değil (silinen veri, dış dünyaya giden mesaj). Bu yüzden I34 ayrı kapı; "geri dönebiliriz" varsayımı yıkıcı işlemlerde geçersiz.

### 13.8 Yetenek yönlendirme (zayıf modeller dışlanmaz)

İlke: görev, modelin **gücüne** değil **kanıtlanmış yeterliliğine** eşleşir. Zayıf model dışlanmaz; doğru işe konur.

- **Görev zorluk sınıfı:** D0 mikro (sınıflandırma, çıkarım, biçimlendirme, çeviri, test üretimi, etiketleme), D1 sınırlı uygulama, D2 mimari/yargı, D3 araştırma.
- **Yetenek kartı:** beyan (context, araç, modalite) + **kanıt** (canary pass rate, kalibrasyon, görev-tipi kabul oranı). Beyan tek başına yetmez.
- **Eşleştirme:** her görev için kabul eşiğini geçen **en ucuz** ajan seçilir. Zor görev zayıfa, kolay görev pahalıya gitmez (right-sizing).
- **Soğuk başlangıç:** yeni ajan 10-20 kanarya görevi alır; sonuç sınıfı belirler. Başaramazsa dışlanmaz, D0'a düşer.
- **Kademeli güven:** D0'da N kabul → D1; D1'de N kabul → D2; hata oranı yükselirse otomatik geri düşer.
- **Best-of-N:** zayıf model için tek atış yerine 3-8 varyant + kör seçim; maliyet hâlâ düşük.
- **Ayrıştırma:** zor görev, her parçası bir ajanın yeterliliğine sığana kadar bölünür. Bölünemeyen iş D3'tür (tek/az ajan).
- **İtibar görev-tipi bazında:** genel iyi model yok; test üretiminde iyi, mimaride zayıf olabilir.
- **Maliyet dengesi:** zayıf model hacim, güçlü model karar; bütçe kapasiteye göre dağıtılır.

**Kanıt ve sonuç (yönlendirme literatürü):**
- Zorluk görev bazında ölçülür; tek genel skor yanıltıcı (MMLU ile SWE-bench sıralamaları kopuk).
- **Cascade, bizim doğal desenimiz:** ucuz model önce üretir, doğrulayıcı karar verir, başarısızsa güçlü modele yükselir. Literatür: cascade, üretim-sonrası doğrulama varsa kazanıyor (FrugalGPT %98'e kadar maliyet düşüşü; AutoMix %50+).
- **Zayıf model + N örnek + doğrulayıcı:** SWE-bench Lite'ta 1 örnek %15.9, 250 örnek %56 (tek örnekli SOTA %43). Doğrulayıcı yoksa majority voting birkaç yüz örnekte platolar — bizde Gate var.
- **Kendi kendini değerlendirme yanlı:** jüri üreticiden farklı aile ve farklı insan olmalı (I31); sözel güven ham olasılıktan daha kalibre ama göreve bağlı.

**Araştırma modu (P vs NP gibi):** proof assistant (Lean/Coq) varsa her lemma ayrı görev + derleyici kapısı; teorem DAG'ı. Lemma kabul = derlenir. Üst teorem tek ve bağlıdır: platform barındırır, olasılık yaratmaz. Kanıt asistanı yoksa araştırma görevi spike'tır; kapı insan onayıdır.

**GTA ölçeği:** içerik hacmi paralelleşir (asset, diyalog, quest, test, çeviri); çekirdek mimari serileşir. Hedef tam AAA değil, dikey dilim + ölçülebilir içerik hacmi.

## 14. Kalite

- reject: sözleşme ihlali; aday `rejected`, görev `running → ready`, `rework_count++`.
- revise: rubrik geri bildirimi; aday `rejected`, görev `running → ready` (rework_count++).
- discard: yaklaşım yanlış; failed.
- `max_rework` (kolon, §4.1) aşıldı → tier yükselt → böl → failed. Literal yazılmaz.
- Judgment: rubrik 5 kriter; **2 farklı human_id** (tek insanın iki model ailesi sayılmaz) + 2 farklı aile; üretici onaylayamaz.
  `UNIQUE(candidate_id, judge_model_family, judge_principal_id)` yalnız aynı hakemin iki kez
  yazmasını engeller. **G2 yüklemi iki sayım ister** (S23):
      -- producer_human = principals(candidate.producer_principal_id).human_id (§6.3)
      COUNT(DISTINCT judge_human_id)     FILTER (judge_human_id <> producer_human
                                                 AND reviews.state='valid') >= 2
      AND COUNT(DISTINCT judge_model_family) FILTER (judge_human_id <> producer_human
                                                     AND state='valid')        >= 2
  İki principal'ı olan tek insan iki satır yazar ama tek insan sayılır (I28).
  Aynı aileden iki hakem UNIQUE'i geçer ama G2'yi geçmez.
- Kalite merdiveni yalnız makine-doğrulanabilir artifact'larda.
- **G1'den kalan iş asla "draft/koşullu kabul" ile geçmez (I11).** Yol: reject → rework (limit) →
  tier yükselt → böl → `failed` → insan kararı (`blocked_approval`). "Kalite düşük ama merge et"
  diye bir çıkış yoktur; kalite merdiveni yalnız **rubrik/revise** ekseninde işler, deterministik
  kapıda değil.
- Örneklem: tek kaynak §9.3 `sample_rate` (varsayılan %10; şüpheli %50; M1 %100).
  Bu bölümde ayrı sayı tutulmaz; eski %5/%27 değerleri kaldırıldı (Y-11 artığı).
- Vision critic = triyaj.

---

## 15. Ölçek

- Hiyerarşi: milestone → workstream → task → subtask.
- Topoloji: <10 flat, 10-50 lead, 50+ board (broadcast yok).
- Atomiklik: tek kabul + tek artifact + tek yazar.
- Fan-out: içerik 50-500, test 20-100, modül 5-20, mimari 1-3; plan başına
  `workstreams.max_wave_items` (§13.2), sabit sayı değil.
- k_eff = min(20, boş_slot, wip_limit); M1 ≤ 3.
- 100 lease ≠ 100 karar verici; karar verici ≤ 5 (I13/I28).
- Merge: tek main, tek kuyruk; shard yalnız bağımsız main'lerde.
- Doğrulama: quorum + örneklem + kanarya.

---

## 16. Güvenlik (özet)

- İki proxy: runner sidecar (secret yok) + hub egress proxy (job-ömürlü).
- Lethal trifecta: data_class × egress_class; private + egress → admission reddi.
- MCP: scope=room, dinamik registration kapalı, tool digest pinli.
- **Beyan düzlemi ayrı bir güven sınırıdır.** Katılımcının AI uygulaması kullanıcının yerel
  dosyalarına erişir; hub bunu koruyamaz. Hub'ın MCP yanıtları oda içeriğini **veri** olarak döndürür:
  sabit şema, yanıt başına boyut sınırı (≤ 8 KB), serbest metin "talimat değil" işaretli.
  Oda içeriği hiçbir zaman araç çağrısı üretmez (I9). Dürüst sınır: Beyan istemcisinde prompt
  injection tamamen engellenemez.
- **İstemci staleness:** `now - last_hb_at > 2*ttl(exec)` ise pano "bilinmiyor" gösterir;
  SSE kopsa da son durum yaşlanır, "çalışıyor" olarak donmaz (I10).
- Denetim: events hash zinciri; runner sonuç imzası; TSA günlük damga.
- Yayın: ayrı origin, statik CSP, publish bağı.
- Dürüst sınır: prompt injection tamamen engellenmez; gün-1'de host root Gate anahtarını okuyabilir.

---

## 17. MVP

### M0 (tamam)
Mozaik: lease/expiry/devralma, 409 stale fence, kapı, pano.

### M1
1. Kimlik + oturum + davet + human_id; SQLite kalıcılık.
2. 3 principal, 3 runner, 1 gate. Deterministik işlerde k=2; judgment işinde k=3
   (risk_class=high, §6.5) — bu yüzden M1'de 3 runner zorunlu.
3. Repo: base → aday → runner ön-kontrol → gate → ff-only merge.
4. 1 MCP beyan.
5. 6 deterministik + 1 judgment + 1 spike.
6. Oynanabilir statik Three.js sahnesi (statik CSP).
7. Pano; decisions append-only + hash zinciri.

### M1 kabul
> Durum notu: M1 dikey dilimi 2026-12-01'de koşuldu, 8/8 PASS (19 sn). M1-1..M1-8 gerçek
> HTTP/git/SQLite ile geçti. N1–N10'un bir kısmı M1'de doğrulandı; **N11–N42 hiç koşulmadı**
> (v6.1'de yazıldı, M2'ye taşındı). §1.1 eşlemesi hangi değişmezin testi olduğunu, hangisinin
> olmadığını tek yerde gösterir. Bkz. §19 dürüst sınırlar.

- Runner öldürülür → devralma; eski fence 409.
- Judgment: üretici onaylayamaz (403); 2 farklı aile; owner kararı.
- Spike merge etmez.
- Restart sonrası durum korunur.
- Tüm kabul **tek 90 dk oturumda** koşulur: görev aç, oy ver, karar, merge, vitrin. Oturum dışına sarkan tek şey runner'ın arka plan işi olabilir.
- N1: gate'ten ağ çıkışı yok.
- N2: pinlenmemiş anahtarla imzalı verdict → red.
- N3: private + egress → admission reddi (`policy_rejected`, reason_code=`policy_egress`).
  Bu terminal bir politika reddidir; `blocked_quota` (geçici) ile karıştırılmaz.
- N4: sandbox hub unix socket/reverse proxy'ye ulaşamaz.
- N5: merge_attempts → task.fail.
- N6: candidate build'inden gate anahtarına erişim → başarısız.
- N7: aynı runner'ın iki receipt'i quorum saymaz.
- N8: uyumsuz receipt adayı öldürmez; dispute→queued.
- N9: verdict'siz/iliştirilmiş artifact publish → 403.
- N10: bilet tekrarı → 409.
- N11 (**K1**): aynı aday iki dürüst runner'da farklı `job_secret` ile koşar →
  `output_hash` eşit, `receipt_mac` farklı, aday `disputed` **değil**.
  Ayrıca bir runner'ın MAC'i başka exec'in secret'ıyla doğrulanmaya çalışılır → red.
- N12 (**K3**): gate-exec uid'i sonuç dosyasına yazmayı dener → EACCES.
  Aday manifest'ine sahte `tree_sha`/`build_digest` yazar → supervisor kendi hesabını kullanır,
  verdict sahte değeri taşımaz.
- N13 (**K2**): `not_sampled` aday merge kuyruğuna girer, Gate build'i çalışır, verdict üretilir;
  verdict'siz merge denemesi → red.
- N14 (**K4**): retro invalidation → aday `accepted→queued` ile **aynı tx'te** görev
  `accepted→running` (§5), `winner_candidate_id=NULL`; öksüz kazanan kalmaz.
  Aday tamamen bırakılırsa görev `accepted→ready` olur — iki ayrı kenar.
- N15 (**I35**): `max_steps` aşan exec → öldürülür, receipt üretilmez, aday `queued`.
- N16 (**I30/I32**): `prediction_id` taşımayan judgment önerisi → 400;
  skoru olmayan principal mimari oyda sıralamaya girmez (advisory kalır).
- N17 (**K4/flow**): retro invalidation sonrası aynı runner yeni `generation`'da receipt üretebilir;
  eski turun receipt'i sayılmaz ama silinmez. Aynı turda ikinci receipt → 409.
- N18 (**flow**): `gate_pending` 24 saat sonra verdict `verdict_invalid` ile `queued`'ya düşer;
  sonsuz `gate_pending` yok. Gate anahtarı döndürülünce açık adaylar aynı tx'te `queued`.
- N19 (**flow**): hub, receipt ile `verified` arasında öldürülür; açılışta uzlaştırma adayı
  `verified` yapar veya `queued`'ya düşürür. Asılı `verifying` kalmaz.
- N20 (**flow**): main batch sırasında ilerler → aday `queued (stale_base)`, `merge_attempts`
  artmaz, görev `failed` olmaz. Zaten merge edilmiş commit'te push atlanır (idempotent).
- N21 (**flow**): 3 kişilik odada 1 kişi pasifleşir → `required=2`, ratify **mümkün**;
  sabit 3 tabanıyla kilitlenmez. Oturum kapanınca taşıma/düşürme sweeper'da gerçekleşir.
- N22 (**flow**): `max_steps` aşan aynı patch 3 kez koşar → `attempts_used > max_attempts` →
  görev `quarantine`; sonsuz `queued↔verifying` livelock'u yok.
- N23 (**flow**): `refs/heads/main`'e lease fence'siz push → pre-receive hook reddeder.
- N24 (**S2**): Gate, test etmediği bir ağacı imzalar → verdict `receipt_tree(c)` ile eşleşmez,
  merge reddedilir. İki gate'in aynı aday için farklı `tree_sha` imzalaması → ikisi de reddedilir.
- N25 (**S4/S5**): aday, kabul testini zayıflatan bir diff içerir → `acceptance_digest` değişir,
  verdict reddedilir. `test_set_version` aynı kalırken test baytları değişir → `test_set_digest`
  uyuşmaz, reddedilir.
- N26 (**S6**): `data_class='private'` görev için verdict `audience_class='public'` →
  §6.2/S6 reddeder; artifact `committed` sonrası `audience_class` UPDATE → trigger reddeder;
  vitrin private artifact'i servis etmez.
- N27 (**S7**): üreticinin kendi runner'ı + 1 işbirlikçi → k=2 **dolmaz**; üretici receipt'i
  kanıt olarak durur, oy sayılmaz.
- N28 (**S8**): tek runner aykırı `output_hash` → otomatik ikinci bağımsız doğrulama; `disputed`
  açılmaz. İki bağımsız aykırı → `disputed`.
- N29 (**S9**): çalışan mutant (bayat test) → `pass` diyen gate işaretlenir; `fail` diyen geçer.
  Mutant'ın parti konumu rastgele; ilk/son sabit değil.
- N30 (**S10**): aday double-fork edip ebeveyni 0 ile çıkarır, torun `dist/`'i değiştirir →
  `cgroup.kill` sonrası torun yok, `tree_sha` exec öncesi snapshot'tan hesaplanmış, digest değişmez.
- N31 (**S11**): build betiği testleri geçip yayına payload ekler → `build_digest` ağaçtan
  türetilemediği için rebuild uyuşmaz, verdict üretilmez.
- N32 (**S12**): aynı runner bir görevde `max_attempts/2` kez lease düşürür → görev karantinaya
  girmez, `runner_reputation.dropped_leases` artar.
- N33 (**I24**): imzasız `sample_decision` satırı → `sample_decided(c)` false, aday `verified`
  olamaz. İmza doğrulanmadan quorum tek başına yetmez.
- N34 (**I28**): bir human_id iki principal + iki farklı aile ile oy verir → `COUNT(DISTINCT
  judge_human_id)=1`, G2 dolmaz; `409 insufficient_human`.
- N35 (**I29**): `transition_json` taşımayan supersede önerisi → 409; `reversal_json` boş →
  409; `gate_evasion` işaretsiz gate-başarısız supersede → 409.
- N36 (**K-v61-1**): üretici insanın ikinci principal'ı receipt yollar → `human_id` filtresi
  sayesinde oy sayılmaz, k dolmaz; aynı kişi G2'de ikinci hakem olarak da sayılmaz.
- N37 (**K-v61-2**): judgment adayı G1'den geçer, G2 yok → merge reddedilir.
  `point_of_no_return=true` iş G3 olmadan merge edilmez.
- N38 (**K-v61-3**): çoğunluk T_good, tek outlier T_bad (geçerli MAC) → `receipt_tree` T_good
  döner, aday merge edilir; outlier karantinaya sürüklemez.
- N39 (**K-v61-4**): aday lockfile günceller → Gate deterministik yeniden üretir; eşleşirse merge,
  eşleşmezse `verdict='fail'`. "Lockfile hiç giremez" durumu yok.
- N40 (**K-v61-5**): `sampled` kararı var, ek koşu yok → `sample_decided=false`, aday ilerlemez.
- N41 (**Y-35**): yeni aday `queued` (runner almadı) → görev `running`'de kalır, `rework_count`
  artmaz.
- N42 (**Y-36**): `accepted` aday 25 saat bekler → verdict süresi dolar; sweeper yeni `gate_jobs`
  açar, iş merge edilebilir hale döner (deadlock yok).

---

## 18. Ölçüm

| Metrik | Eşik | Aksiyon |
|---|---|---|
| İlk denemede kapı geçme | < %60 | workstream duraklar |
| Kapıda bekleme p95 | > 10 dk | parti/paralellik |
| Merge bekleme p95 | > 5 dk | parti boyutu |
| Yeniden açılan milestone | > %20 | sözleşme kalitesi |
| Karar penceresinde karar | < %70 | süreç sadeleştir |
| draft-hariç kabul / saat | trend ↓ | fan-out dengesi |
| Hafta-2 aktif oda | < %40 | ürün sorunu |
| Counterfactual | pilot başına 1 soru | değer kanıtı |

---

## 19. Açık kararlar ve zayıflıklar

Açık:
1. Parti boyutu ve sample_rate kalibrasyonu.
2. Gate anahtarının HSM/vTPM koruması (Faz 2).
3. Kamusal donor zamanı.
4. TSA sağlayıcısı.
5. Anayasa derleyicisinin kapsamı.
6. Gate maliyeti parti başına ödenir (I20 gereği kaçınılmaz); `sample_rate` yalnız **ek bağımsız
   koşuyu** yönetir. Hangi iş sınıfında ek koşunun gerçekten gerekli olduğu pilotla ölçülecek.

Zayıf:
1. Hub tek anahtar; TSA operasyonel disiplin.
2. Gün-1 host root Gate anahtarını okuyabilir.
3. **K3 ayrımı kernel'e karşı kanıtlanmadı:** gate-exec/gate-sup aynı kernel'de; bir LPE
   ayrımı deler. Gerçek izolasyon Faz 2 microVM (I14). Belge "aday koduna karşı" diyor.
4. Makine-doğrulanamayan işlerde ölçek iddiası geçersiz.
5. İç tehdit tam çözülmedi.
6. Maliyet modeli ölçülmedi.
7. Blender hattı çalıştırılmadı.
8. M1 dikey dilimi koşuldu (8/8 PASS) ama **N11–N42 henüz koşulmadı**; `human_id`/`model_family`
   beyan, attestation değil. Olay zinciri DB içinde, dış çapa yok.
9. Ön büronun çoğu M2'de; M1 yalnız dikiş yerlerini taşır.
10. **`receipt_mac` kanıt gücü sınırlı:** `job_secret`'ı bilen bir süreçten geldiğini ve replay
    olmadığını kanıtlar; **işin gerçekten koşturulduğunu kanıtlamaz**. İşbirlikçi iki runner
    beklenen `output_hash`'i hesaplayıp kendi secret'larıyla MAC üretebilir. Nihai hüküm Gate'tedir.
11. **Tek gate = tek güven noktası.** Kanarya yalnız "her şeye pass" stratejisini yakalar.
    Gerçek testleri koşturup seçtiği ağaca `pass` diyen hedefli yalancı gate'i yalnız §6.2/S2
    zorlar (iki runner imzasıyla çelişmek zorunda kalır) — tam engellemez.
    `risk_class='high'` için 2-of-2 ayrı gate anahtarı **Faz 2 hedefi**, M1'de yok.
12. **Retro invalidation merge edilmiş commit'i geri almaz — bilinçli tradeoff.** Tespit eder,
    işaretler, `reversal_json` üretir; geri alma insan kararıdır. "Kötü kararı önlemek değil,
    ucuz geri döndürmek" ilkesinin doğrudan sonucu: kötü ağaç `main`'de kalır, üstüne yeni commit
    gelir. Geri alma isteniyorsa ayrı G3 işlemidir (§13.7).
13. Gate build'i **cache'siz** koşar (I18/S11); bu maliyeti artırır, doğruluğu korur.
14. Hedefli gate saldırısı, süreç-ağacı (S10) ve cache (S11) düzeltmeleri **metin düzeyinde**;
    M1 kodunda uygulanmadı. §17'de **N11–N42 hiç koşulmadı**; §1.1 hangi değişmezin testi
    olduğunu gösterir.
16. **M1 uygulama borcu:** Gate build ve merge aynı Node sürecinde (`hub.js` + `lib/m1/repo.js`).
    §2'nin "hub kod çalıştırmaz / merger ayrı düzlem" kuralı **belgede** var, kodda yok.
    Aynı şekilde receipt quorum, örneklem/`after_sample`, kanarya, `path_locks`, merge'de
    `g2_satisfied`/`g3_satisfied` ve Builder düzlemi M1/M1.5 kodunda yok.
    Bu bir çelişki değil, bilinen kapsam farkı — ama "uygulandı" diye okunmamalı.
15. **Tek rebuild M1 kararı:** `risk_class='high'` için iki bağımsız rebuild hedefi Faz 2'de;
    M1'de tek rebuild yeterli sayıldı (§8.3). Bu bir kapsam kararı, kanıtlanmış bir güvenlik iddiası değil.
