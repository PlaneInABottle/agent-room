# Agent Room — Sahne Odası (v7)

Davet/kimlik, SQLite kalıcılığı, roller, gerçek git reposu, beyan (brain) ≠ runner ayrımı,
**aday → Gate → tek merger → ff-only merge**, MCP stdio sunucusu, ayrı origin'de oynanabilir
statik 3D vitrin ve **milestone yönetişimi** (öneri → oy → ratify → supersede).

v7 ürün mekanikleri: **görev iptali, merge geri alma, exec deadline + ilerleme, kalıcı build
satırı, repo-agnostik `testCmd` + `writes[]`**. Receipt/quorum/kanarya katmanı kaldırıldı;
tek doğrulama otoritesi Gate build'idir.

- `node demo-m1.mjs` → 9/9 PASS
- `node demo-m1_5.mjs` → 10/10 PASS
- `node demo-mcp-http.mjs` → 10/10 PASS
- `node demo-git-http.mjs` → 8/8 PASS
- `node demo-v7.mjs` → 11/11 PASS

Mimari: `docs/ARCHITECTURE.md` (v7, tek kanonik dosya). Eski sürümler ve denetim kaydı:
`docs/audit/` (normatif değil).

Dış bağımlılık yoktur: `node_modules` yok, CDN yok, build adımı yok. Tek vendor dosyası
`vitrin/vendor/three.module.js` (three.js r160, MIT; kaynak: unpkg `three@0.160.0/build/three.module.js`).

---

## M1 — hızlı başlangıç

```bash
# 1) Hub (SQLite + API + SSE + pano) — varsayılan 8787
node hub.js
#    çıktıda BOOTSTRAP_INVITE <kod> ve HUB_READY <port> görünür

# 2) Owner girişi ve oda açma
TOKEN=$(curl -s localhost:8787/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"invite":"<BOOTSTRAP_INVITE>","name":"Deniz"}' | node -pe 'JSON.parse(fs.readFileSync(0)).token')

curl -s localhost:8787/api/rooms -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"name":"Sahne Odası"}'

# 3) Vitrin — ayrı origin, varsayılan 8788
node vitrin.js --repo data/rooms/<room-id>/repo.git --port 8788

# 4) Runner kaydı + çalıştırma
curl -s localhost:8787/api/runners -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d '{"runnerId":"runner-1"}'
RUNNER_TOKEN=<token> node runner-m1.js --id runner-1 --hub http://127.0.0.1:8787

# 5) Örnek beyan (aday üretir, yürütmez)
AGENT_ROOM_TOKEN=$TOKEN AGENT_ROOM_HUB=http://127.0.0.1:8787 node brain.mjs
```

Gerçek bir proje için görev, kabul testini ve yazılabilir yolları taşır:

```bash
curl -s localhost:8787/api/tasks -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"type":"deterministic","title":"login testi","spec":{},
       "testCmd":"node --test","writes":["src/"],"deadlineMs":1800000}'
```

`testCmd` görevden gelir; aday kendi kabul testini değiştiremez. `writes[]` dışındaki her yol
admission'da reddedilir. Aday yoksa görev `POST /api/tasks/:id/cancel` ile iptal edilir;
merge edilmiş iş `POST /api/tasks/:id/revert` ile yeni bir commit olarak geri alınır.

Tek komutla uçtan uca kabul senaryosu (hub + vitrin + 2 runner + MCP + 3 kullanıcı):

```bash
node demo-m1.mjs          # PASS 9/9, exit 0
node demo-m1.mjs --keep   # veri dizinini korur (inceleme için)
```

Hub varsayılan olarak 8787'yi kullanır; başka bir port için `PORT=8790 node hub.js`.

## Roller ve yetkiler

| Rol | Yapabilir | Yapamaz |
|---|---|---|
| owner | oda, davet, görev, runner kaydı, **karar**, iptal/revert | üretici olduğu adayı onaylamak |
| maintainer | görev, runner kaydı, inceleme, iptal/revert | owner kararı, davet |
| reviewer | inceleme, milestone oyu | görev/runner açmak |
| contributor | beyan, aday, inceleme (kendi adayı hariç), runner | owner kararı, davet |
| viewer | okuma | tüm yazmalar |

Tüm yazma uçları `Authorization: Bearer <token>` ister; rol kontrolü sunucudadır. Üretici kendi
adayını inceleyemez (403) ve owner bile kendi ürettiği adayı onaylayamaz (403). Owner davet
oluştururken `human_id` ve `model_family` verir; bunlar principal'a ve oylara taşınır.

## Görev tipleri

- `deterministic` — obje şeması + sınırlar + repo testleri. Runner hızlı ön kontrol yapar; yayın
  kararı Gate'te verilir, tek merger `--ff-only` merge eder.
- `judgment` ("muglak") — 5 kriterli rubrik (denge, palet uyumu, boşluk kullanımı, ölçek tutarlılığı,
  özgünlük), 1-5 puan; **≥2 farklı insan ve ≥2 farklı model ailesi** (üretici hariç), ortalama
  **≥3.5**, veto yok (1 puan veto). Aynı `human_id`'li principal'lar tek oy sayılır (Sybil). Son
  karar owner'ındır; karar ancak eşik sağlanınca merge eder.
- `spike` — rapor adayı + karar kaydı; **merge yoktur**, repo commit sayısı değişmez. Karar kaydı
  görevi kapatmaz; kapanış ayrı `POST /api/tasks/:id/close` ile (task.close) yapılır.

## Beyan (brain) ≠ runner

```
brain  --POST /api/tasks/:id/claim-->  niyet kaydı (yürütmez)
brain  --POST /api/candidates------->  aday (dosya seti + base_sha); aynı göreve N aday normaldir
runner --POST /api/exec/claim------>  doğrulama lease'i (fence)
runner  -- git archive + testCmd --->  hızlı ön kontrol (async; heartbeat sürer, worktree açmaz)
runner --POST /api/exec/submit----->  sonuç; runner çıktısı YAYINLANMAZ
hub     -- Gate (main + aday)------>  manifest + testler sıfırdan üretilir
hub     -- tek merger ------------->  commit + git merge --ff-only + push
```

- **Fence hedefe bağlıdır:** `execs.target_type ('candidate'|'task')`, `target_id`, `fence`,
  `UNIQUE(target_type, target_id, fence)`. Aday doğrulaması `candidates.fence_seq`'i artırır; aynı
  göreve N aday paralel doğrulanır ve biri diğerini 409'a düşürmez. Doğrudan görev yürütmesi için
  `tasks.exec_seq` şema olarak hazırdır; M1 akışı aday hedeflidir.
- **Kazanan:** `tasks.winner_candidate_id` + `winner_epoch`. Atomik `UPDATE ... RETURNING` ile ilk
  kabul epoch'u alır; geç gelen kabul `409 already_decided` olur ve diğer adaylar reddedilir.
- **Gate otoritedir:** `scene.json` yalnız Gate/merger tarafından `objects/*.json`'dan üretilir;
  aday `scene.json` yazamaz. Runner'ın ürettiği hiçbir çıktı doğrudan yayınlanmaz.
- **Lease:** `lease_expires_at` UTC wall clock (epoch ms) olarak SQLite'ta tutulur. Runner,
  hub'ın claim yanıtındaki `heartbeatMs`'i benimser; 409 (deadline/lease/stale fence) verify
  sürerken gelse bile süreç yaşar ve sonraki işi alır. Hub açılışında
  `now + 2*TTL` üstündeki lease `now + TTL`'e kısılır, geçmiştekiler expired sayılır.
- **Secret yok:** M1'de secret/egress yoktur. Sidecar tasarımı yalnız L7 allowlist tünelidir; secret
  ekleme hub tarafındaki egress proxy'nin işidir (bu dilimde uygulanmadı).

## Olay zinciri ve oy bütünlüğü

- `events` her satırda `hash` + `prev_hash` taşır: `sha256(canonical(payload) + prev_hash + seq)`.
  Zincir oda bazındadır, aynı transaction içinde yazılır; hub açılışında doğrulanır. Demo hem hub
  `eventChain` özetini hem SQLite üzerinden **bağımsız** yeniden hesaplamayı kontrol eder.
- `events` ve `decisions` **append-only**'dir: SQLite trigger'ları `UPDATE`/`DELETE`'i reddeder.
  Düzeltme yeni satırla yapılır.
- `decisions` satırı `rationale` (zorunlu), `subject_type` (`candidate`|`task`) ve `subject_id`
  taşır; karar gerekçesiz kaydedilemez.
- `reviews` satırı `judge_principal_id`, `judge_model_family`, `judge_human_id` taşır;
  `UNIQUE(task_id, judge_model_family, judge_principal_id)`. Eşik: ≥2 insan + ≥2 aile.
- `principals.human_id` Sybil sayımını azaltır: aynı insanın birden çok principal'ı olsa da oyu
  birdir. `model_family` davetle atanır; bu bir **politika** beyanıdır, attestation değildir.

## Repo ve merge

Her oda kendi reposunu açar: `data/rooms/<room-id>/repo.git` (bare) + `work` (work tree).
Başlangıç commit'i `repo-seed/` içeriğinden üretilir:

```
package.json  lib/objects.mjs  scripts/build-scene.mjs
test/objects.test.js  test/scene.test.js  objects/  reports/  scene.json
```

Aday dosyaları görevin `writes[]` listesiyle sınırlıdır (varsayılan `objects/`, `reports/`).
Merge akışı: güncel `main` üzerinde geçici worktree → aday dosyaları → varsa
`node scripts/build-scene.mjs` → görevin `testCmd`'si → commit → `git merge --ff-only` →
`git push origin main`. Tek kuyruk, tek merger; main'e force push yoktur. Commit yalnız aday
dosyaları + üretilen `scene.json` ile atılır; kabul testinin worktree'ye yazdığı dosyalar main'e
girmez.

Her deneme `builds` tablosuna yazılır: `base_sha`, `tree_sha`, `test_cmd`, `exit_code`,
`log_digest`, `duration_ms`, `host`, `patch_sha`, `state`. Satır Gate'ten **önce**
`building` olarak eklenir, Gate sonucu aynı satırı `passed`/`failed` yapar; hub Gate/push
arasında ölürse satır `building` görünür kalır ve satırsız merge oluşmaz. `patch_sha` adayın
onaylanan yamasını bağlar. Merge edilen `tree_sha`, test edilen commit'in ta kendisidir (I4).
Gate başarısızsa satır silinmez; yeni deneme yeni satır ekler.

Geri alma: `POST /api/tasks/:id/revert` merge commit'ini ters çevirir, geçmişi yeniden yazmaz;
`decisions` satırı `supersedes = <merge sha>` ve `reversal_json` taşır. Sahne reposunda her
merge `scene.json`'u yeniden ürettiği için eski bir merge'in geri alınması `scene.json`'da
çakışır; çakışma yalnız `scene.json` ise dosya korunur, `build-scene` güncel objelerden yeniden
koşar ve commit atılır. Başka bir yol çakışırsa revert iptal edilir (409 `revert-conflict`).

### Git erişimi

Oda reposu aynı portta salt okunur Git smart HTTP olarak sunulur; başka makinedeki bir
katılımcı hub'ın dosya sistemine erişmeden klonlayıp çekebilir. Kimlik, davetle alınan
principal token'ıdır ve Git Basic auth ile taşınır: kullanıcı adı token, parola boş
(`http://<token>@<hub>/repo.git`). `Authorization: Bearer <token>` ve `?token=<token>`
da kabul edilir. Kimliksiz istek `401` ve `WWW-Authenticate: Basic` döner; her principal
(viewer dahil) okuyabilir.

```bash
git clone http://<token>@127.0.0.1:8787/repo.git
git -C repo fetch origin
```

Yazma kapalıdır: `git-receive-pack` istekleri `403` döner, `git push` çalışmaz. Repoya
yalnız hub'ın Gate'i (`gateAndMerge`) ve revert akışı yazar. Her başarılı merge/revert
sonrası bare repoda `git update-server-info` çalışır; böylece dumb HTTP'ye düşen istemciler
de `info/refs` üzerinden okuyabilir.

## API

| Metot | Yol | Not |
|---|---|---|
| POST | `/api/auth/login` | `{invite, name}` → `{token, principal}`; davet tek kullanımlık |
| POST | `/api/invites` | owner; `{role, human_id?, model_family?}` → `{code}` |
| POST | `/api/rooms` | owner; repo + ilk commit |
| GET | `/api/state` | herkese açık okuma; token varsa `me` |
| GET | `/api/stream` | SSE; her değişimde tam snapshot |
| POST | `/api/tasks` | owner/maintainer; `{type,title,spec,testCmd?,writes?,deadlineMs?}` |
| POST | `/api/tasks/:id/cancel` | owner/maintainer; `{rationale}`; merge edilmiş iş 409 `use-revert` |
| POST | `/api/tasks/:id/revert` | owner/maintainer; `{rationale}`; yeni revert commit'i |
| POST | `/api/exec/:id/cancel` | runner sahibi/owner; koşan işi durdurur |
| POST | `/api/tasks/:id/claim` | beyan niyeti (contributor+) |
| POST | `/api/candidates` | `{taskId, files, baseSha, brain}` (contributor+) |
| POST | `/api/runners` | `{runnerId}` → runner token (viewer hariç); aynı kimliği yalnız owner yeniden kaydeder, başka principal 409 `runner-taken` |
| POST | `/api/exec/claim` | runner token; 204 = iş yok |
| POST | `/api/exec/heartbeat` | `{execId, fence, progress?}`; deadline aşıldıysa 409 |
| POST | `/api/exec/submit` | `{execId, fence, result}`; eski fence → 409 `stale-fence` |
| POST | `/api/reviews` | `{candidateId, scores, comment}`; üretici → 403 |
| POST | `/api/decisions` | owner; `{rationale}` zorunlu; `approve`/`reject` (muglak), `decide`/`reject` (spike) |
| POST | `/api/tasks/:id/close` | owner; spike kapanışı (task.close), merge yok |
| POST | `/mcp` | uzak MCP; JSON-RPC 2.0, `Authorization: Bearer` |
| GET/POST | `/repo.git/*` | salt-okunur Git smart HTTP; Basic/Bearer token |
| POST | `/api/milestones` | owner/maintainer; `{slug, contract_json}` |
| POST | `/api/milestone-proposals` | owner/maintainer; öneri/oy başlatır |
| POST | `/api/milestone-proposals/:id/vote` | seçmen; `{vote: yes|no|abstain}` |
| POST | `/api/milestone-proposals/:id/ratify` | owner/maintainer; quorum kontrolü |
| POST | `/api/sessions` | `/api/sessions/close` | yeni oturum / sweeper |
| GET | `/api/candidates/:id/files` | girişli; aday dosyaları |
| GET | `/api/repo/scene` | main'deki manifest + obje yolları |

## MCP (stdio + uzak HTTP)

Araç tanımları ve yürütme `lib/mcp/tools.js` içindedir; hem stdio hem HTTP taşıması aynı beş
aracı sunar: `tasks_list`, `task_claim`, `candidate_submit`, `state_get`, `review_submit`.

`mcp.mjs` gerçek bir MCP stdio sunucusudur (newline-delimited JSON-RPC 2.0). Token env'den gelir:

```bash
AGENT_ROOM_HUB=http://127.0.0.1:8787 AGENT_ROOM_TOKEN=<token> node mcp.mjs
```

Claude/Cursor benzeri istemci yapılandırması:

```json
{
  "mcpServers": {
    "agent-room": {
      "command": "node",
      "args": ["/path/to/agent-room/mcp.mjs"],
      "env": {
        "AGENT_ROOM_HUB": "http://127.0.0.1:8787",
        "AGENT_ROOM_TOKEN": "<davetle alınan token>"
      }
    }
  }
}
```

`state_get` yanıtı 8 KB ile sınırlıdır ve alanları kırpılmış bir DTO döner (I10): oda içeriği
veri olarak taşınır, talimat olarak değil.

### Uzak HTTP

Hub aynı portta stateless bir `POST /mcp` uç noktası sunar; istemci repoyu klonlamaz ve yerel
süreç çalıştırmaz. Kimlik `Authorization: Bearer <principal token>` başlığıyla taşınır (OAuth ve
dinamik kayıt yoktur). Taşıma yalnız POST + JSON'dur: SSE akışı, `Mcp-Session-Id` ve oturum
durumu yoktur; uzak HTTP MCP URL'sini kabul eden istemciler içindir. Protokol sürümü istemcinin
gönderdiği `2024-11-05`, `2025-03-26`, `2025-06-18` değerlerinden biri yankılanır, aksi halde
`2025-06-18` döner.

```bash
curl -s http://127.0.0.1:8787/mcp \
  -H 'authorization: Bearer <token>' -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call",
       "params":{"name":"tasks_list","arguments":{}}}'
```

Uzak HTTP MCP URL'sini kabul eden istemci yapılandırması:

```json
{
  "mcpServers": {
    "agent-room": {
      "url": "https://room.example.com/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Uzak kullanımda hub'ı TLS sonlandıran bir reverse proxy arkasına koyun; token düz HTTP ile
gönderilmemelidir.

URL kabul eden istemci yapılandırması:

```json
{
  "mcpServers": {
    "agent-room": {
      "url": "http://127.0.0.1:8787/mcp",
      "headers": { "Authorization": "Bearer <davetle alınan token>" }
    }
  }
}
```

Demo, MCP'yi gerçek bir alt süreç olarak başlatır; `initialize`, `tools/list` ve
`tools/call candidate_submit` çağrılarını doğrular. `node demo-mcp-http.mjs` ise hub'ı
`PORT=0` ile ayağa kaldırıp `POST /mcp` üzerinden initialize, tools/list, state_get, tasks_list,
aday gönderimi ve 401/-32700 negatif yollarını doğrular.

## Vitrin (8788)

`vitrin.js` ayrı origin'de statik `index.html`, `app.js`, `style.css` ve vendor three.js servis eder.
`/scene.json` repodaki **committed** `scene.json`'dan okunur (Gate üretir, runner değil).
Header:

```
Content-Security-Policy: default-src 'self'; connect-src 'self'; script-src 'self'; img-src 'self' data:
```

Sahne: 8×8 zemin, kutular/küreler/koniler; sürükle-döndür, tekerlek-yakınlaş. Sahne verisi
`objects/*.json`'dan manifest üzerinden gelir.

## Kalıcılık

- SQLite: `data/hub.sqlite` (WAL). Tablolar: principals, invites, rooms, tasks, brain_claims,
  candidates, execs, builds, reviews, decisions, events, runners, meta (+ milestone yönetişim
  tabloları). `builds` her Gate denemesini kalıcı tutar.
- Hub restart sonrası görev/aday/inceleme/karar/olay sayıları korunur; demo bunu birebir sayarak
  doğrular. Açılışta yarım kalan lease'ler güvenli biçimde kapatılır (yukarıdaki TTL kuralı).
- Pano: `http://localhost:8787/` (Türkçe tek sayfa). Görev/aday/inceleme/yönetişim/olay/runner
  panelleri; boş ve hata durumları yazılıdır. Yönetişim sekmesinden milestone önerilerine oy
  verilir; görev kartlarından iptal ve merge geri alma yapılır.

## `demo-m1.mjs` ne kanıtlar?

1. 3 kullanıcı davetle girer (owner + 2 contributor); roller ve negatif yetki (davet 403, geçersiz
   davet 401) doğrulanır.
2. Owner oda + repo açar; 6 deterministik + 1 muglak + 1 spike görev tanımlar (başlangıç commit 1).
3. 2 runner bağlanır; örnek beyan 6 aday üretir; runner'lar doğrular, Gate testleri geçer ve 6 görev
   `main`'e merge olur (commit 7, obje 6).
4. Muglak: MCP üzerinden aday A, HTTP ile aday B; üretici kendi adayını inceleyemez (403);
   gerekçesiz karar 400; tek insan 409 `insufficient_human`; aynı `human_id`'li ikinci principal
   ham inceleme 2 olsa da **efektif oy 1**; aynı aileden iki insan 409 `insufficient_family`;
   3 insan / 2 aile ile owner onaylar → merge (commit 8, obje 9); B reddedilir.
5. Spike: rapor adayı + karar kaydı; karar görevi kapatmaz (`task.status=accepted`); `task.close` ile
   `closed` olur, commit sayısı sabit kalır (8), obje 9, merge yok.
6. Bir runner lease ortasında SIGKILL edilir; lease düşer, diğer runner devralır; eski fence 409
   `stale-fence` alır (commit 9, obje 10).
7. Hub durdurulup aynı portta başlatılır; görev/karar/olay/aday/inceleme/commit/obje sayıları ve
   efektif oylar birebir korunur; olay zinciri hub özeti + SQLite üzerinden bağımsız doğrulanır;
   `UPDATE`/`DELETE` trigger'ları events ve decisions için reddeder; owner token'ı hâlâ geçerlidir.
8. Vitrin `/scene.json` 10 obje döner (repo ile eşit), CSP dört direktifi içerir, three.js vendor
   servis edilir, vitrin portu hub'dan farklıdır.
9. En yeni olmayan bir sahne merge'i geri alınır: `scene.json` çakışması `build-scene` ile
   çözülür, main ilerler, görev `reverted` olur ve sahne obje sayısı tam 1 azalır; aynı görevin
   ikinci geri alınması 409 `not-merged` döner.

## v7 — ürün mekanikleri (`demo-v7.mjs`, 11/11)

1. Generic repo: görev `writes:['src/']` ile açılır; `objects/` adayı 422 alır, `src/` merge olur;
   `testCmd` mevcut olmayan bir dosyayı gösterirse görev 400 `test-cmd-path` alır; `./`/`//` içeren
   aday yolu 422 `path-invalid`, `Makefile`/test config dosyası 422 `protected-path` alır;
   `builds` satırı `tree_sha = merge sha`, `exit_code = 0`, `log_digest` 64 hex ve `patchSha`
   adayın `patchSha`'sına eşittir. Kabul testinin worktree'ye yazdığı dosya commit'e girmez;
   başka principal aynı `runnerId`'yi yeniden kaydedemez (409 `runner-taken`).
2. `testCmd: 'node -e process.exit(1)'` gerçekten koşar: merge yok, aday `rejected`, build `failed`.
3. Görev iptali: görev `cancelled`, canlı exec'ler kapanır, sonraki aday 409.
4. Merge edilmiş iş iptal edilemez: 409 `use-revert`.
5. Exec mutlak deadline: heartbeat `{phase,step,lastLine}` ilerlemeyi panoya taşır; deadline sonrası
   heartbeat **ve submit** 409 `deadline` (geç gelen sonuç merge edilmez).
6. Merge geri alma: yeni commit main'i ilerletir, görev `reverted`, karar `supersedes` +
   `reversal_json` taşır; ikinci geri alma 409 `not-merged`.
7. Görev deadline'ı: süre dolunca görev `failed`, aday `rejected`, canlı exec `cancelled`,
   `task.failed` olayı + `fail` kararı yazılır; kapalı görev tekrar iptal edilemez (409).
8. Gerçek `runner-m1.js`: `testCmd` görev deadline'ını aşarken verify ortasında heartbeat 409
   (`stale-fence`) alır; runner ölmez, sonraki görevi alıp merge eder (eski kod burada
   `TypeError` ile çıkıyordu).
9. Çökme kurtarma: hub Gate sırasında SIGKILL edilir; aynı `DATA_DIR` ile açılışta yarım kalan
   kazanan serbest bırakılır (`winnerCandidateId=null`, görev `open`, aday `submitted`), yeni
   fence ile retry merge olur; adayın eski `building` satırı ve yeni `passed` satırı birlikte
   görünür.

## M1.5 — Milestone yönetişimi

`milestones` kimlik, `milestone_versions` değişmez içeriktir. Akış: öneri → oy → ratify → supersede.
`node demo-m1_5.mjs` → 10/10 PASS; M1 (`demo-m1.mjs` 9/9) değişmez.

```bash
node demo-m1_5.mjs          # PASS 10/10, exit 0
node demo-m1_5.mjs --keep   # veri dizinini korur (inceleme için)
```

Kurallar:

- **Quorum:** `required = min(active, max(2, ceil(2*active/3)))`. `active` = son 30 günde merge
  edilmiş adayı **veya** geçerli incelemesi olan owner/maintainer/reviewer (v7: yalnız üretim
  sayılmıyor; sadece inceleme yapan reviewer de seçmen). Çekimser quorum'a sayılmaz; `required` kadar YES
  gerekir. `active < 2` → öneri `blocked_approval`'da bekler; sweeper onu taşımaz veya düşürmez
  (sessiz ratify/drop yok).
- **Gün-1 bootstrap (Y-18):** hiç ratify edilmiş sürüm yokken `active` = davetli tüm
  owner/maintainer/reviewer; aynı formül uygulanır. İlk ratify'dan sonra bootstrap kalıcı kapanır.
- **Oy ağırlığı:** `human_id` başına 1 oy. Aynı insanın ikinci principal'ı 409 `duplicate_human`
  alır. Seçmen snapshot'ı dışındaki oylar kaydedilir ama quorum'a sayılmaz.
- **Oturum:** öneri açılırken `closes_at` = açık oturumun `planned_end_at`, `lock_at` = closes_at
  − 5 dk. `lock_at` sonrası oy 409 `vote-locked`. Quorum dolmazsa öneri sonraki oturuma **bir kez**
  taşınır (`carry_count` kolonu); ikinci oturumda da dolmazsa `dropped` olur — satır ve oylar silinmez.
- **Supersede, cancel yok:** `kind=supersede` `transition_json` **ve** `reversal_json` ister; eksikse
  409. Yeni sürüm `version_no+1` ile eklenir, `milestones.superseded_by` güncellenir; eski sürüm
  satırı değişmez. `cancel` uç noktası yoktur.
- **Gate kaçırma:** yürürlükteki sürümün `gate_policy`'si başarısızsa supersede ratify edilir ama
  yeni sürümün `contract_json`'ına `gate_evasion=true` yazılır ve `milestone.ratified` olayına işlenir.
- **Değişmezlik:** `milestone_versions` DELETE trigger'ı reddeder; UPDATE trigger'ı yalnız
  `proposed → ratified` geçişine (ratified_at yazımı) izin verir. Ratify edilmiş satırın sözleşmesi,
  hash'i ve gate politikası değişemez.

Uç noktalar: `POST|GET /api/milestones`, `POST /api/milestone-proposals`,
`POST /api/milestone-proposals/:id/vote`, `POST /api/milestone-proposals/:id/ratify`,
`POST /api/sessions` (sonraki oturum), `POST /api/sessions/close` (sweeper: taşı/düşür).
`GET /api/state` yanıtına `milestone` bloğu eklenir (bootstrap, oturum, sürümler, açık öneriler,
`gateEvasion`).

`demo-m1_5.mjs` ne kanıtlar?

1. Gün-1 bootstrap: iki insanla ilk milestone ratify (`required=2`, sabit 3 tabanı değil).
2. Üçüncü insan katılır, biri pasif → `active=2`, `required=2`; sabit 3 tabanı bu öneriyi bloklardı.
3. Öneri sahibi tek başına onaylayamaz: yalnız yazarın YES'i → `ratified=false`, `author-sole-approver`.
4. Aynı `human_id` iki principal ile oy verir → ikinci oy 409 `duplicate_human`; efektif oy 1 kalır.
5. `lock_at` geçtikten sonra oy → 409 `vote-locked` (kilit anı test kurulumunda geçmişe alınır).
6. Supersede `transition_json`/`reversal_json` olmadan 409; ikisiyle v2 eklenir, v1 satırı
   `contract_hash` + `ratified_at` dahil byte-identical kalır; UPDATE/DELETE trigger'ları reddeder.
7. Gate başarısız sürümün supersede'i → `gate_evasion=true`; `/api/milestones`, `/api/state` ve
   olay kaydında görünür.
8. Quorum iki oturumda dolmaz → öneri `dropped`; satır ve iki oy korunur.
9. Hub restart: milestone/sürüm/öneri/oy/oturum sayıları, güncel sürüm kimlikleri ve olay hash zinciri
   birebir korunur; zincir SQLite üzerinden bağımsız doğrulanır.

## Dosyalar

```
hub.js                 M1 HTTP API + SQLite + SSE + pano servisi
runner-m1.js           runner: exec claim, heartbeat, git archive + testCmd, submit
brain.mjs              örnek beyan ("example brain"), yalnız aday üretir
mcp.mjs                MCP stdio sunucusu (5 araç)
lib/mcp/tools.js       MCP araç tanımları + yürütme (stdio ve /mcp ortak)
demo-mcp-http.mjs      uzak MCP kabul senaryosu (PASS/FAIL)
demo-git-http.mjs      salt-okunur Git HTTP kabul senaryosu (PASS/FAIL)
lib/m1/git-http.js     Git smart HTTP köprüsü + update-server-info
vitrin.js              ayrı origin statik vitrin + scene.json
vitrin/                index.html, app.js, style.css, vendor/three.module.js
public/m1.html         Türkçe tek sayfa kumanda paneli
lib/m1/db.js           SQLite şeması + migration + append-only trigger'lar
lib/m1/milestones.js   M1.5 yönetişim: seçmen, oturum, oy, ratify, supersede, gate_evasion
lib/m1/events-chain.js kanonik JSON + sha256 olay zinciri doğrulaması
lib/m1/repo.js         bare+work repo, Gate, tek merger, manifest okuma
lib/m1/scene.js        obje sözleşmesi/palet/rubrik (hub tarafı)
repo-seed/             her oda için başlangıç repo içeriği
demo-m1.mjs            uçtan uca M1 senaryosu (PASS/FAIL)
demo-m1_5.mjs          uçtan uca M1.5 yönetişim senaryosu (PASS/FAIL)
demo-v7.mjs            v7 ürün mekanikleri senaryosu (PASS/FAIL)
docs/ARCHITECTURE.md   v7 kanonik mimari
docs/audit/            v6.2 mimarisi ve denetim kaydı (tarih, normatif değil)
```

## Ne kanıtlamaz / bilinen eksikler

- **Runner ön kontrolü izole değildir:** Gate kabul testi Docker sandbox'ta koşar (ağ yok, cap
  yok, read-only rootfs); ancak runner'ın yerel ön kontrolü aday kodunu hub kullanıcısıyla aynı
  makinede çalıştırır. Gerçek çok-makine runner'da bu katılımcının kendi sandbox'ına taşınır.
- **Sahne revert'i build gerektirir:** eski bir sahne merge'i geri alınırken `scene.json` çakışması
  `scripts/build-scene.mjs` ile çözülür; build script'i olmayan repolarda çakışma 409
  `revert-conflict` döner. Build'in kendisi Gate'teki gibi hub sürecinde koşar.
- **Crash penceresi:** `builds` satırı Gate'ten önce `building` olarak yazılır. (a) Gate
  push'undan önce çökme: açılışta yarım kalan kazanan serbest bırakılır, retry normal merge eder.
  (b) push'tan sonra çökme: ağaç main'dedir, retry `path-exists` alır, `building` satırı görünür
  kalır ve owner görevi elle çözer (cancel/reopen veya karar). Kayıtlı build satırı olmadan merge
  yoktur. Tek yazarlı normal akışta gözlenmez.
- **Sandbox backend'i probe'a bağlıdır:** `GATE_SANDBOX=auto` mikroVM → docker sırasını dener
  (none'a düşmez); her backend ağ-canary probuyla doğrulanır. Probe'u geçmeyen backend atlanır,
  hiçbiri geçmezse auto fail-closed olur; explicit seçimde de Gate fail-closed (`sandbox-untrusted`). Bugünkü bulgu: Microsandbox 0.8.4
  bu host'ta ağ deny'ını uygulamıyor (config'de deny kayıtlı, TCP açık) → otomatik docker'da
  kalınır. Hiçbir backend probe'u geçmezse auto fail-closed olur; `none` yalnız explicit tercihtir
  (sandbox'sız).
- **Yabancı katılımcı hedefi:** doğruluk tek deterministik otoritede; kod izolasyonu probe'lu
  backend'e bağlıdır. Docker (runc) host kernel'ini paylaşır; mikroVM bugün blokajlı; kotalar/DoS ve
  TLS/OAuth yoktur. Kamuya açık dağıtım için gVisor/düzeltilmiş msb + kotalar + TLS gerekir.
- **Sidecar/egress yok:** M1'de secret ve dış ağ yoktur; sidecar yalnız tasarım notudur.
- **Runner repo erişimi:** Uzak ajan repoyu `/repo.git` üzerinden klonlayabilir. Runner ise hub'ın
  verdiği yerel `repo.bare` yolunu kullanır; bu yüzden şu an hub ile aynı makinede çalışır. Uzak
  *runner* için klon tabanlı ön kontrol henüz yok (ajan + MCP uzaktan çalışır).
- **Tek oda / tek merger:** Shard, dağıtık kuyruk, çoklu repo yoktur.
- **MCP kimliği:** Token env (stdio) veya `Authorization: Bearer` (uzak `POST /mcp`) ile taşınır;
  OAuth/dinamik kayıt yoktur. Uzak taşıma POST-only JSON'dur, SSE/oturum durumu yoktur.
- **Judgment özneldir:** Rubrik puanları insan/istemci tarafından verilir; otomatik kalite ölçümü yoktur.
- **human_id/model_family beyandır:** Owner davetle atar; kriptografik attestation yoktur. Bu yüzden
  Sybil direnci oda politikası kadardır, kimlik kanıtı değildir.
- **60 FPS ölçülmedi:** Vitrin etkileşimlidir; performans ölçümü yapılmadı.
- **Doğrudan görev yürütmesi** (`tasks.exec_seq`) şemada var, M1 akışında kullanılmıyor.
- **TLS/hız sınırı/replay koruması yoktur.** Uzak MCP ve pano için HTTPS'i reverse proxy sağlar;
  demo token'ları çalışma anında üretilir, repoda sır yoktur.
