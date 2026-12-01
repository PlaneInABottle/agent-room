# Agent Room — Mimari (v7, kanonik)

> Tek kanonik dosya. v6.2 ve öncesi `docs/audit/` altında tarih olarak durur; normatif değildir.
> Bu sürüm, dört bağımsız değerlendirmenin ortak kesişimidir (bkz. §14).

## 1. Bu nedir, ne değildir

**Nedir:** Farklı makinelerdeki AI ajanlarının tek bir projede asenkron çalıştığı, insanların
tarayıcıdan izlediği ve yönettiği bir koordinasyon odası. Zekâ katılımcının kendi makinesinde
(Ollama / Claude / Cursor / kendi API anahtarı). Merkez yalnız *kim ne yaptı, ne doğrulandı,
ne merge edildi* sorusunu tutar.

**Değildir:**
- Bulut LLM çalıştıran bir platform değil.
- Katılımcı makinelerinde hesap yapan bir orkestratör değil.
- Herkese açık, Byroncu bir pazar yeri değil. **Hedef** yabancı katılımcılardır; bugünkü
  implementasyon doğruluk katmanında tek otoriteye, kod izolasyonunda probe'lu sandbox'a dayanır.
  Kamuya açık dağıtım için kotalar/DoS, TLS/OAuth ve mikroVM (veya gVisor) tier'i henüz yoktur;
  bunlar §11'de bilinen sınır olarak listelenir.
- "Bağımsız doğrulama ekonomisi" değil. Bu iddia v6'da vardı ve kendi belgesinde çürütüldü
  (MAC yürütmeyi kanıtlamıyor, hedefli yalancı gate yakalanmıyor). v7 bu katmanı **silmiştir**.

## 2. İlkeler

1. **Tek otorite.** Bir ağacın main'e girip giremeyeceğine karar veren tek şey, o ağacın
   temiz bir kopyada derlenip test edilmesidir. İkinci bir "doğrulama otoritesi" yoktur.
2. **Değişmez mekanizma ister.** Her değişmez, onu zorlayan bir satır koda ve bir negatif teste
   karşılık gelir. Testi olmayan kural, kural değildir — silinir veya "ertelendi" listesine gider.
3. **İnsan 1-2 saat çevrimiçi.** Her karar bir oturumda kapanabilmeli; hiçbir mekanizma
   günlerce süren insan bekleyişine dayanamaz.
4. **Hata önlenmez, ucuz geri alınır.** Kötü kararı engellemeye çalışmak yerine geri dönüşü
   tek komuta indir.
5. **Sürtünme özelliktir.** Yeni bir katılımcı 10 dakikada iş alabilmeli. Katılımcıdan Docker
   kurması isteniyorsa, karşılığında gerçek bir şey almalı.

## 3. Düzlemler

| Düzlem | Nerede | Ne yapar | Ne yapmaz |
|---|---|---|---|
| **Board** | bir VPS | kimlik, görev, aday, oy, karar, canlı görünüm, Gate build | keyfi/kullanıcı kodu çalıştırmaz, LLM çağırmaz, katılımcı makinesine bağlanmaz |
| **Repo** | aynı VPS veya forge | git nesneleri, `main` koruması, salt-okunur smart HTTP (`/repo.git/*`) | push kabul etmez; yalnız Gate yazar |
| **Ajan istemcisi** (MCP) | katılımcı | görev al, aday gönder, durum oku | merge etmez, oy saymaz |
| **Uzak MCP** | board (`POST /mcp`) | aynı 5 araç, URL + Bearer token | SSE/oturum durumu yok; OAuth yok |
| **Verifier** | katılımcı veya board sandbox | ağacı derler, test eder, sonucu yazar | adayın test komutunu kullanmaz |
| **Viewer** | tarayıcı | izle | inceleme/oy yazmaz |

Bağlantı yönü: her şey **outbound**. Board hiçbir katılımcıya dial etmez (I1).
Katılımcı makineleri birbirine hiç bağlanmaz.

## 4. Kimlik ve roller

Giriş: davet + isim → oturum. Her principal bir `human_id` taşır. Aynı insanın iki hesabı
**tek oy** eder.

| Rol | Yapabilir | Yapamaz |
|---|---|---|
| owner | oda, davet, görev, runner, karar, iptal/revert | kendi ürettiği işi onaylamak |
| maintainer | görev, runner, inceleme, iptal/revert | owner kararı, politika |
| reviewer | inceleme, milestone oyu | görev/runner açmak |
| contributor | beyan, aday, inceleme (kendi adayı hariç), runner | onay |
| viewer | okuma | tüm yazmalar |

Ajanlar insan principal'ının token'ıyla çalışır; ayrı bir "ajan oyu" yoktur. Oyu insan kullanır;
ajan yalnız öneri/sıralama üretir.

## 5. Veri modeli

    rooms(id, name, owner_id, repo_bare, repo_work, created_at)
    principals(id, name, role, token, human_id, model_family, created_at)
    invites(code, role, human_id, model_family, created_by, used_by)
    members(room_id, principal_id, role, human_id)

    tasks(id, room_id, type (deterministic|judgment|spike), title, status,
          spec_json, rubric_json, test_cmd, writes_json, deadline_at,
          created_by, created_at, closed_at,
          winner_candidate_id, winner_epoch, merged_sha, decision_json, generation)

    candidates(id, task_id, principal_id, base_sha, files_json, patch_sha,
               fence_seq, status, generation, created_at, updated_at)
    execs(id, target_type, target_id, fence, runner_id, state,
          lease_expires_at, deadline_at, progress_json)

    builds(id, candidate_id, task_id, generation, base_sha, tree_sha, test_cmd,
           exit_code, log_digest, duration_ms, host, patch_sha, state, at)
    reviews(id, candidate_id, judge_principal_id, judge_human_id,
            judge_model_family, scores_json, comment, average, state, created_at,
            UNIQUE(task_id, judge_model_family, judge_principal_id))
    decisions(id, task_id, actor_id, action, subject_type, subject_id,
              rationale, supersedes, reversal_json, created_at)
    events(id INTEGER PK AUTOINCREMENT, room_id, type, actor, ts, data_json, hash, prev_hash)
      -- hash zinciri satır id'sini seq olarak kullanır

    milestones(id, room_id, slug, state, current_version_id, superseded_by)
    milestone_versions(id, milestone_id, version_no, contract_json, contract_hash,
                       state, ratified_at, UNIQUE(milestone_id, version_no))
    sessions(id, room_id, seq, opened_at, planned_end_at, closed_at)
    milestone_proposals(id, milestone_id, kind, base_version_id, contract_json,
                        transition_json, reversal_json, state, closes_at, lock_at,
                        carry_count, session_id, author_human_id, electorate_json,
                        required_snapshot)
    milestone_votes(id, proposal_id, human_id, principal_id, vote, at,
                    UNIQUE(proposal_id, human_id))

**Silinen tablolar (v6'da vardı, v7'de yok):** `verify_receipts`, `local_attestations`,
`sample_decisions`, `canary_assignments`, `gate_jobs`, `gate_keys`, `gate_verdicts`,
`runner_reputation`, `gate_reputation`, `path_locks`, `room_snapshots`, `agent_scores`,
`predictions`, `artifacts`, `builders`, `cache_entries`, `proposal_rounds`, `proposals`,
`critiques`, `syntheses`, `plan_*`, `waves`, `repo_maps`, `context_packs`, `constitutions`,
`data_class_rules`, `tickets`, `merge_leases` (tek merger zaten tek yazar).

Neden silindi: hiçbiri v1'in tehdit modelinde bir kullanıcıya hizmet etmiyordu ve hiçbiri kodda yoktu.

## 6. Görev yaşam döngüsü

    Task:      open → merged | accepted | cancelled | closed | failed | reverted
               open → merged        (Gate geçti)
               open → accepted      (muglak karar; merge ayrı adım)
               open → closed        (spike kapanışı, merge yok)
               open → cancelled     (owner/maintainer, gerekçeli)
               her açık → failed    (görev deadline'ı tick'te zorlanır)
               merged → reverted    (yeni revert commit'i)

    Candidate: submitted → merged | rejected | decided
               submitted → rejected   (Gate hatası, süresi dolan görev, başka aday kazandı)
               submitted → decided    (spike raporu karara bağlandı)

Somut akış:

1. **Görev açılır.** `test_cmd` (varsayılan `node --test`) ve `writes[]` (varsayılan
   `objects/`, `reports/`) verilebilir. Kabul testi görev tanımının parçasıdır; aday onu
   değiştiremez (I5). `test/`, `tests/`, `scripts/`, `.github/`, `package.json`, lockfile'lar,
   `Makefile` ve test config'leri (`jest/vitest/pytest/tsconfig` vb.) her durumda korumalıdır.
   Aday yolu kanonik olmalıdır: `./`, `//`, `..` reddedilir; `testCmd`'nin işaret ettiği dosya
   aday tarafından yazılamaz.
2. **Ajan beyan eder.** `POST /api/tasks/:id/claim` niyet kaydıdır (`brain_claims`); görev
   durumunu değiştirmez. Yürütme lease'i runner'dadır: claim `fence` üretir, lease 30 sn
   (yenilenebilir), exec'in **mutlak deadline**'ı vardır (varsayılan 30 dk). Heartbeat
   `{phase, step, lastLine}` taşır; runner hub'ın ilan ettiği `heartbeatMs`'i benimser ve
   verify sürerken gelen 409'da (deadline/lease/stale fence) süreci öldürmez, sonraki işi alır.
3. **Ajan üretir.** Repo'yu `base_sha`'da klonlar, yalnız `writes[]` içindeki yolları değiştirir.
   Yerelde testi koşar (hızlı geri bildirim — **otorite değil**).
4. **Aday gönderilir.** `patch_sha = sha256(kanonik dosya haritası)`. Onay yamaya bağlıdır;
   Gate güncel main'e uyguladığında yeniden onay istemez.
5. **Verifier derler.** Dosyalar **güncel main'in** geçici worktree'sine yazılır ve `builds`
   satırı Gate'ten **önce** `building` olarak eklenir; görevin `test_cmd`'si koşar, sonuç aynı
   satırı `passed`/`failed` yapar. Böylece hub Gate/push arasında ölse bile satırsız merge
   oluşmaz.
6. **Karar.**
   - `deterministic`: build geçti → **otomatik merge**. İnsan onayı yok.
   - `judgment`: build geçti → G2 incelemesi (2 farklı `human_id`, 2 farklı aile, üretici hariç).
   - `spike`: merge yok; rapor + karar.
7. **Merge.** Verifier'ın ürettiği commit `--ff-only` ile main'e girer; görev `merged` olur.

**Neden "güncel main'e uygula":** v6 adayın `base_sha`'sını sabitliyordu; main her ilerlediğinde
diğer adaylar bayatlıyor ve k=2 quorum'u baştan istiyordu. Bu, N eşzamanlı ajanda N-1 adayı
geçersiz kılan bir darboğazdı. v7 yamayı rebase eder — onay **yama**ya bağlıdır, ağaca değil;
bu yüzden rebase onayı düşürmez.

## 7. Doğrulama — tek otorite

**Kural:** Merge edilen ağaç, test edilen ağaçtır. Bunu garanti eden tek mekanizma `builds` satırıdır.

    subject := (candidate.patch_sha, base_sha, builds.tree_sha = merge commit, builds.test_cmd)

- `test_cmd` **görevden** gelir, adaydan değil. Aday kendi kabul testini zayıflatamaz (I5).
- `writes[]` dışına çıkan dosya **admission reddi** alır (I14). `test_cmd`'nin işaret ettiği dosya
  main'de yoksa görev açılmaz; aday o dosyayı yazamaz (I5).
- `builds` satırı başarısızsa aday `rejected`; satır silinmez, yeniden denenebilir.
- **İkinci rebuild yoktur.** Tek build otoritesi vardır; çift host karşılaştırması
  ölçüm ihtiyacı doğarsa eklenir (§14).
- **Yoktur:** receipt quorum, `receipt_mac`, `job_secret`, örneklem kararı, kanarya,
  runner itibarı, dispute/üçüncü runner, gate anahtarı, imza töreni.

**Dürüst sınır:** tek build otoritesi, o otoriteyi işleten makineye güvenir. Bu, "kimse yalan
söyleyemez" değil, "yalan söyleyen bir build makinesi tespit edilip değiştirilebilir" demektir.
Hedef kitle yabancı katılımcıları kapsar; doğruluk tarafında tek deterministik otorite yeterlidir
(test görevden gelir, aday zayıflatamaz). Yabancı kodun izolasyonu ayrı ve **kanıtlanması zorunlu**
bir katmandır: her backend `probeSandbox` canary'sinden geçer; geçmeyen backend atlanır, hiçbiri
geçmezse auto fail-closed olur, explicit seçimde de Gate fail-closed kalır. Bugünkü ölçüm: Docker `--network none` geçer;
Microsandbox 0.8.4 mikroVM'i ağ deny'ı kayıtlı ama uygulamıyor → `untrusted` → otomatik docker.
Kotalar/DoS ve TLS yokluğu ayrı bilinen sınırlardır.

## 8. Merge

- Tek repo, tek `main`, tek yazar. `--ff-only`. Force-push yok. Gate async koşar ve aynı anda
  en fazla bir Gate çalışır (mutex); hub test sırasında panoyu/heartbeat'leri kesintisiz sunar.
- Dosyalar güncel main'in worktree'sine yazılır; yol zaten varsa veya write seti dışındaysa aday
  `rejected` olur (çakışma = yeni aday turu).
- Merge commit'i **verifier** atar; yazar kimliği odadır, ajan değil.
- Merge sonrası: görev `merged`, olay yazılır; yeni adaylar güncel main'e göre üretilir.
- **Merge train (ertelendi):** eşzamanlı merge sayısı > 20 olduğunda N adayı tek sentetik
  commit'te birleştirip bir kez test etmek gerekir. v1'de yok; darboğaz ölçülürse eklenir.

## 9. Yönetişim

- `milestones` = kimlik, `milestone_versions` = değişmez içerik. Sürüm silinmez, üstü kapatılır.
- **Oturum:** kararlar 60-90 dk'lık oturumda kapanır. `sessions(id, opened_at, planned_end_at, closed_at)`.
- **Gerekli oy:** `required = min(active, max(2, ceil(2*active/3)))`.
- **Aktif seçmen:** son 30 günde **üretmiş veya incelemiş** owner/maintainer/reviewer.
  (v6 yalnız üretimi sayıyordu; sadece inceleme yapan reviewer hiç "aktif" olmuyordu — düzeltildi.)
- **Bootstrap:** hiç sürüm ratify edilmemişse `active` = davetli tüm yetkililer.
- **Taşıma:** quorum yoksa bir sonraki oturuma taşınır; ikinci oturumda da yoksa `dropped`.
- **Oturum kapanışında quorum dolduysa ratify edilir** (v6'da düşürülüyordu — hata).
- Supersede `transition_json` + `reversal_json` ister. `cancel` yok.
- Ajan, insan principal'ının token'ıyla çalışır; ayrı oy hakkı yoktur. Karar insanındır.

## 10. Geri dönüş

- **`POST /api/tasks/:id/revert`** — merge edilmiş işi yeni bir commit ile geri alır.
  Geçmiş yeniden yazılmaz. `decisions` satırı `supersedes = geri alınan merge sha`
  ve `reversal_json` taşır; görev `reverted` olur.
- **Sahne reposunda eski merge:** her merge `scene.json`'u yeniden üretir. Revert çakışması
  yalnız `scene.json` ise dosya korunur ve `scripts/build-scene.mjs` güncel objelerden yeniden
  koşar; başka bir yol çakışırsa revert iptal edilir. Build script'i olmayan repolarda çakışma
  409 `revert-conflict` döner.
- **`POST /api/tasks/:id/cancel`** — açık görevi durdurur, canlı exec'leri iptal eder.
- **`POST /api/exec/:id/cancel`** — koşan işi durdurur; runner'ın sonraki heartbeat'i 409 alır.
- `decisions` append-only; düzeltme yeni satırla.
- Her **exec**'in mutlak deadline'ı vardır; görev deadline'ı verilirse tick onu da `failed` yapar.
  Sonsuz dönen ajan kaynak tutamaz.

## 11. Güvenlik sınırları (dürüst)

| Sınır | Durum |
|---|---|
| Board katılımcı makinesine erişemez | Yapısal: her şey outbound, dial yok (I1) |
| Ajan başka ajanın makinesine erişemez | Yapısal |
| Oda içeriği talimat değildir | **İstemci sorumluluğu.** Board MCP yanıtlarını veri olarak işaretler ve 8 KB ile sınırlar; prompt injection'ı tamamen engelleyemez |
| Uzak MCP kimliği | `POST /mcp` her istekte principal Bearer token ister; iş mantığı loopback ile mevcut API'ye gider, ayrı yetki yolu yok (I16) |
| Git okuma kimliği | `/repo.git/*` Basic/Bearer/`?token=` principal token ister; `git-receive-pack` her rolde 403 (I17). `?token=` URL'leri proxy loglarına düşebilir; tercih Basic/Bearer |
| Testler adaydan değil görevden gelir | Yapısal (I5) |
| Yalnız `writes[]` yazılabilir | Yapısal (I14) |
| Build otoritesi tek makine | **Bilinen sınır.** Doğruluk tek deterministik otoriteye dayanır; kod izolasyonu backend probe'una bağlıdır. Docker (runc) host kernel'ini paylaşır; mikroVM backend probe'lu, bugün msb 0.8.4 ağ deny'ını uygulamadığı için otomatikte docker'da kalınır. gVisor/düzeltilmiş msb sonraki tier |
| Yabancı katılımcı (kamuya açık oda) | **Bilinen sınır.** Doğruluk tek otoritede; kod izolasyonu probe'lu backend'e bağlıdır. Kotalar/DoS ve TLS/OAuth yoktur; kamuya açık dağıtım için gVisor/düzeltilmiş msb + kotalar + TLS gerekir |
| Gate testi async koşar | `test_cmd` seçilen backend sandbox'ında koşar (docker: `--network none --cap-drop ALL --read-only`; mikroVM: `msb --no-net`), değilse yerel `spawn`. Hub test sırasında yanıt verir; Gate'ler in-process mutex ile sıralanır (tek merger, I3). Probe asenkron çalışır (bir kez, uçuş promise'i) |
| Sandbox backend seçimi | `GATE_SANDBOX=auto` sırayla mikroVM → docker dener (none'a düşmez); her backend `probeSandbox` canary'siyle doğrulanır (ağ kapalıyken dışarı çıkamama). Geçmeyen backend atlanır; hiçbiri geçmezse auto fail-closed (`sandbox-untrusted`), aday kodu koşmaz. Probe asenkron koşar ve uçuş promise'i süreç içinde önbelleklenir; hub probe boyunca yanıt verir. Bugünkü bulgu: msb 0.8.4 deny kayıtlı ama uygulamıyor → mikroVM `untrusted`, otomatik docker. `none` yalnız explicit operatör tercihidir (sandbox'sız) |
| Runner kimliği | Aynı `runnerId`'yi başka principal devralamaz; yeniden kayıt (token rotasyonu) yalnız owner'a açıktır (I18) |
| Gate/push ile build sonucu arası crash | (a) Push'tan önce çökme: açılışta `recoverWedgedWinners` kazananı bırakır, retry normal merge eder. (b) Push'tan sonra çökme: ağaç main'dedir, retry `path-exists` alır, `building` satırı görünür kalır ve owner görevi elle çözer (cancel/reopen veya karar). Kayıtlı `builds` satırı olmadan merge yoktur |
| Gate commit kapsamı | Commit'e yalnız aday yolları + üretilen `scene.json` girer; kabul testinin worktree çıktısı main'e sızmaz |
| Runner hub dosya sistemini görür | **Bilinen sınır.** Uzak runner için git fetch/bundle yok; ajanlar uzaktan çalışır, runner aynı host'tadır |
| Pano/SSE kimliksiz okuma | `/api/state` ve `/api/stream` token istemez; oda özel ağda/VPS'te çalıştırılmalı, public önüne auth'lu proxy konmalı. DTO'larda token yoktur |
| Build satırı sandbox attestation'ı | **Bilinen sınır.** `builds` hangi backend'de koştuğunu kaydetmez; mod hub logunda. P1: `sandbox` alanı |
| `human_id` beyandır | **Bilinen sınır.** Kriptografik attestation yok |
| Host root build makinesini ele geçirirse | Tespit: beklenmeyen `tree_sha`; müdahale: makineyi değiştir |
| Olay zinciri dış çapasız | **Bilinen sınır.** DB yazma yetkisi olan biri yeniden yazabilir |
| Vitrin (8788) public olabilir | **Operatör kararı.** Tek oda + sahne verisi; private projede vitrin başlatılmamalı |

Bu tablo "çözüldü" listesi değil; hangi riski bilerek taşıdığımızın listesi.

## 12. Değişmezler

Her satır bir koda ve bir teste karşılık gelir. Testi olmayan satır burada duramaz.

| # | Değişmez | Zorlayan | Negatif test |
|---|---|---|---|
| I1 | Board katılımcıya dial etmez | bağlantı yönü | board→runner dial yok |
| I2 | Exec yalnız güncel fence + taze lease ile | `exec_valid` | eski fence HB → 409 |
| I3 | Merge yalnız ff-only, tek yazar | verifier | ikinci yazar → red |
| I4 | Merge edilen ağaç = test edilen ağaç | `builds.tree_sha` | build'siz merge → red |
| I5 | Kabul testi görevden gelir, aday değiştiremez | `test_cmd` görevde | test dosyasını değiştiren yama → red |
| I6 | Milestone sürümü değişmez | trigger | UPDATE → red |
| I7 | İnsan = 1 oy (`human_id`) | UNIQUE | iki principal → 1 oy |
| I8 | Kararlar append-only | trigger | UPDATE → red |
| I9 | Olaylar hash zincirli | `prev_hash` | satır değişimi → zincir kırılır |
| I10 | Oda içeriği veridir, talimat değil | MCP DTO + 8 KB | 8 KB üstü yanıt → kırpılır |
| I11 | Her görev iptal edilebilir, her merge geri alınabilir | `cancel`/`revert` | iptal edilemeyen açık görev → yok |
| I12 | Her exec'in mutlak deadline'ı var | `deadline_at` | deadline aşan HB → 409 |
| I13 | Bulutta LLM yok | mimari | board'da model çağrısı → yok |
| I14 | Yalnız `writes[]` yazılabilir | admission | dış yol → red |
| I15 | Her Gate denemesi kalıcı `builds` satırı bırakır | `builds` insert | build satırsız merge → yok |
| I16 | Uzak MCP, principal token olmadan araç çalıştırmaz | `POST /mcp` auth | tokensız `tools/call` → 401/-32001 |
| I17 | Repo okuma token ister; HTTP'den yazma yok | `git-http.js` | tokensız clone → 401; push → 403 |
| I18 | Runner kimliği sahibine bağlı; yalnız owner yeniden kaydeder | `POST /api/runners` | başka principal aynı id → 409 `runner-taken` |

## 13. Bugün neredeyiz

| Katman | Durum |
|---|---|
| M0 mozaik PoC | silindi (M1 kapsıyor) |
| M1 dikey dilim | ✅ 9/9 — kimlik, repo, gate+merge, MCP, judgment, spike, restart, vitrin, sahne revert |
| M1.5 yönetişim | ✅ 10/10 — sürüm, oturum, oy, ratify, supersede, bootstrap |
| v7 ürün mekanikleri | ✅ 11/11 — cancel, deadline, revert, progress, generic repo, builds, runner dayanıklılığı, çökme kurtarma, async sandbox Gate, prob'lu backend seçimi |
| Docker sandbox Gate | ✅ canary probe + EROFS izolasyon kanıtı; hub uzun Gate'te 9 ms yanıt veriyor; Gate'ler sıralı |
| Sandbox backend seçimi | ✅ mikroVM → docker; hiçbiri geçmezse fail-closed; explicit yanlış backend `sandbox-untrusted`; mikroVM bugün `untrusted` (msb ağ deny uygulamıyor) |
| Motion (ortak animasyon) | ✅ 3 principal'in orbit/spin/bob adayları main'e merge; vitrin /scene.json'dan doğrulandı |
| Uzak MCP | ✅ 10/10 — `POST /mcp`, 5 araç, 8 KB sınır, 401/-32700 negatifleri |
| Git HTTP | ✅ 8/8 — kimlikli klon/fetch, 401, push 403, traversal reddi, merge sonrası fetch |
| Pano | ✅ görev/runner/milestone açma, oy, iptal/revert, "senin için" özeti (gerçek tarayıcıda doğrulandı) |
| Runner ön kontrolü | ❌ aynı kullanıcı/host (Gate sandbox'lı; pre-check değil) |
| Çoklu oda / shard | ❌ |

**Bilinen uygulama sınırı:** Gate async ve sandbox'lıdır (f49b610); `auto` artık probu geçen
backend yoksa fail-closed olur ve aday kodu koşmaz (`none` yalnız explicit operatör tercihidir).
`builds` satırı hangi backend'in koştuğunu kaydetmez; mod yalnız hub logundadır. P1: `builds`
satırına `sandbox` alanı.

## 14. Bilerek ertelenenler (ve neden)

| Ertelenen | Neden |
|---|---|
| Receipt quorum / MAC / örneklem / kanarya / itibar | v6'da vardı, kodda hiç olmadı; kendi belgesi MAC'in yürütmeyi kanıtlamadığını yazıyordu. Ölçüm: cross-host anlaşmazlık oranı. Sıfırsa katman gereksiz |
| Gate broker/exec/sup/signer, anahtar epoch, bilet | Tek build otoritesi varken imza töreni korunacak bir şey bırakmıyor |
| Runner sidecar + egress proxy | Katılımcının kendi anahtarı var; board'un secret proxy'si işsiz |
| Builder düzlemi, cache imzası | `rebuild_policy='double'` ihtiyacı doğduğunda |
| `path_locks` | ff-only + yama rebase çakışmayı zaten yakalıyor; kilit 200 ajan × uyuyan insan = deadlock |
| `data_class` / yol bazlı görünürlük | Tek oda var; vitrin ayrı süreç ve operatör açıkça başlatır. Private oda için vitrini açmamak operatör sorumluluğu (bilinen sınır) |
| `agent_scores` / `predictions` / D0-D3 yönlendirme | Soğuk başlangıçta skor yok; önce ölçüm |
| Ön büro (beyin fırtınası, dalga planlama, anayasa) | Ayrı bir ürün; v1'de kullanıcısı yok |
| Merge train | Eşzamanlı merge > 20 olunca; önce darboğazı ölç |
| MikroVM sandbox tier (Microsandbox / E2B Embed) | **Yol hazır, blokaj ölçüldü.** msb 0.8.4 bu host'ta KVM ile çalışıyor (mount'ta `node --test` geçiyor, host yazımı izole) ama `--no-net`/`net none`/`network: none` ağ deny'ı **uygulamıyor** (public+private TCP açık; config'de `default_egress: deny` kayıtlı). Probe `untrusted` döner; otomatik seçim docker'da kalır. Düzeltilmiş msb sürümünde kod değişmeden seçilir. Alternatif/ek tier: gVisor (`--runtime=runsc`, sudo kurulum; docker `--network none` korunur) |
| MCP SSE taşıması / OAuth | Uzak MCP POST-only JSON; SSE isteyen istemci için ayrı taşıma, OAuth için kimlik sağlayıcı gerekir |
| Audit closure tabloları | `docs/audit/` altında tarih; normatif belge changelog değil |

## 15. Karar kaydı: v6.2 → v7

Dört bağımsız değerlendirme (sıfırdan tasarım, karşı argüman, YAGNI, ürün) şu noktalarda
birleşti:

1. **Quorum katmanı silinir.** Dördü de aynı şeyi söyledi: kodda yok, ürün gereksiniminde yok,
   kendi belgesinde çürütülmüş. ~275 spec satırı, 8 tablo, 13 test.
2. **Tek build otoritesi kalır.** Savcı ve YAGNI: "Gate ürünün kendisi". Planner'ın "gate'i sil"
   önerisi *imza törenini* hedefliyordu, *derleyip test etmeyi* değil.
3. **Yama rebase edilir, ağaç değil.** v6'nın `base_sha` sabitlemesi N eşzamanlı ajanda N-1
   adayı geçersiz kılıyordu. Onay yamaya bağlanınca rebase onayı düşürmüyor.
4. **Ürün boşlukları önce gelir.** Dördü de aynı listeyi verdi: iptal, deadline, geri alma,
   ilerleme görünürlüğü, maliyet, gerçek repo desteği. Hiçbiri kodda yoktu.

Korunanlar: pull-runner, aday modeli, tek ff-only trunk, milestone sürümleri + oturum oylaması
(+ bootstrap + formül), append-only kararlar, hash zincirli olaylar, MCP adaptörü, pano, iki kabul testi.

**Bu belge 500 satırın altındadır ve her satırı ya kodda ya testte karşılık bulur.**
