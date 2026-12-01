# Agent Room — proje talimatları

Çok-makineli AI ajan odası: hub (SQLite + SSE + Gate/merge), MCP (stdio + uzak `POST /mcp`),
salt-okunur Git HTTP (`/repo.git`), milestone yönetişimi, 3D vitrin. Kanonik mimari:
`docs/ARCHITECTURE.md` (v7). Eski sürümler ve denetim kaydı `docs/audit/` altındadır;
**normatif değildir**.

## Gereksinimler
- Node >= 22.5 (`node:sqlite`). Bağımlılık yok (`node_modules` yok).
- `git` (`git http-backend` dağıtımda hazır olmalı) ve `tar`.
- Docker (Daemon + `node:22-alpine`) veya Microsandbox (`msb`): Gate kabul testini sandbox'ta koşar.
  `GATE_SANDBOX=auto|microvm|docker|none`: her backend aday kodu koşmadan önce canary probe'undan
  geçer; geçmeyen backend fail-closed (`sandbox-untrusted`), auto sırayla mikroVM → docker dener,
  hiçbiri geçmezse fail-closed olur (none'a düşmez). `GATE_SANDBOX=none` yalnız explicit, sandbox'sız
  operatör tercihidir.
- Demolar gerçek hub süreci başlatır ve `/tmp` altında geçici `DATA_DIR` kullanır;
  sır içermez, repoda token yoktur.

## Doğrulanmış test komutları
```bash
node demo-m1.mjs        # 9/9  — uçtan uca: kimlik, görev, gate+merge, restart, sahne revert, vitrin
node demo-m1_5.mjs      # 10/10 — milestone sürüm/oturum/oy/ratify/supersede
node demo-v7.mjs        # 11/11 — cancel, deadline, revert, progress, generic repo, builds, runner dayanıklılığı, çökme kurtarma, async sandbox Gate, prob'lu backend seçimi
node demo-mcp-http.mjs # 10/10 — uzak POST /mcp
node demo-git-http.mjs  # 8/8  — salt-okunur Git smart HTTP
npm test                # beşini sırayla çalıştırır
```

## Ortam tuzakları (doğrulanmış)
- **`demo-v7` step 8 flake'i:** ana hub `MAX_EXEC_MS=1200` ile başlar (deadline testleri için);
  ağır paralel yük (başka demo, mikroVM probe'u, e2e) altında "runner devam işi" submit'i
  409 `deadline` alabilir. Suite'i tek başına koş; bu ürün regresyonu değil, test artefaktıdır.
- **8788 bazı makinelerde başka bir sürece ait olabilir.** `demo-m1.mjs` vitrini 8788'de açar;
  meşgulse `VITRIN_PORT=18xxx node demo-m1.mjs` ile çalıştır. Hub `PORT=0` ile kendine
  port alır, çakışmaz.
- `demo-m1.mjs` hub'ı `LEASE_MS=6000, OFFLINE_MS=4000` ile başlatır (lease süresi testleri için);
  diğer demolar üretim varsayılanlarını kullanır (`demo-v7.mjs` yalnız `MAX_EXEC_MS`/`HEARTBEAT_MS`
  kısaltır; 9. adımda aynı `DATA_DIR` ile `LEASE_MS=1000` üzerinden yeniden başlatır). Üretim
  varsayılanı 30 sn lease / 5 sn heartbeat'tir.
- **Microsandbox 0.8.4 kurulu (~/.local/bin/msb) ama ağ deny'ı çalışmıyor:** `--no-net`
  config'de `default_egress: deny` yazsa da public/private TCP açık (ölçüldü). Gate mikroVM backend'ini
  probe'u geçmeden kullanmaz; auto docker'a iner, explicit microvm fail-closed. `msb ls` çıktısı
  stderr'e yazılır; temizlik `msb rm -f <ad>`.
- `/dev/kvm` erişimi ACL ile verilebilir (`user:<you>:rw-`); erişim varsa usermod gerekmez. qemu KVM smoke:
  `timeout 3 qemu-system-x86_64 -accel kvm -machine none -S -display none` → hata yok.
- **`pkill -f <desen>` kendi shell'ini de eşleştirir** (komut satırında desen geçtiği için) ve
  cleanup'ı yarıda keser; `pkill -f 'anim-room[.]mjs'` gibi `[.]` sınıfı kullan veya PID ile öldür.
- Proxy (veya gömülü tarayıcı) arkasındaki **bu repodaki her Node sunucusu** — `hub.js` VE
  `vitrin.js` — `keepAliveTimeout = 65_000` ister: Node'un 5 sn varsayılanıyla proxy ölü sokete
  istek yazıp **502 "Upstream write failed"** veya havuzda asılı istek üretiyor (ikisi de
  gözlemlendi; her iki sunucuda düzeltildi). Yeni bir sunucu eklersen aynı satırı ekle.
- **Desktop gömülü tarayıcı penceresi bu makinede WebGL bağlamı açamadı** (ANGLE/Mesa/Vulkan;
  taze sekmede de "A WebGL context could not be created") — ama bu yüzey-bazlı bir gerçek:
  `agent-browser` headless Chromium aynı sayfada WebGL açtı (SwiftShader). Piksel kanıtı
  headless Chromium'da `--use-gl=angle --use-angle=swiftshader` ile alınır. WebGL'siz fallback
  hata yolunu test etmek için
  `--disable-webgl --disable-webgl2 --disable-3d-apis --disable-software-rasterizer` kullanılır.
- **Görsel yüzey kabulü kod testiyle verilmez.** Demolar vitrin verisini Node `fetch` ile
  doğrular — bu veri kanıtıdır, piksel kanıtı değildir. Render/animasyon iddiası gerçek
  tarayıcı karesiyle (kare hash-diff) doğrulanmadan "tamam" denmez.
- **Sayfa donuyorsa önce tarayıcının ağ günlüğü ve konsolu okunur**, sunucu hipotezinden önce.
  (Bu oturumda yanlış sunucu teşhisleri iki oda yeniden kuruluşuna mal oldu; ağ günlüğü ilk
  bakışta `scene.json 200/121ms`, konsol ise WebGL çökmesini gösterdi.)
- API notu: `POST /api/rooms` yanıtında gerçek repo yolları **üst-düzey** `repo.bare/repo.work`'tedir;
  `room.repo` yalnız `{mainSha, commitCount}` — `room.repo.bare` `undefined` olur ve vitrin
  `--repo undefined` ile sessizce boş sahne servis eder (iki kez yakalandı).

## Değişmezler ve sınırlar
- Değişmezler ve dürüst sınırlar `docs/ARCHITECTURE.md` §11–§12'de. Bilinçli olarak
  taşınan sınırlar orada listelenir; "çözüldü" diye yazma, kod ve testle kanıtla.
- Spec'te kalan her mekanizma ya kodda ya da §14 "ertelendi" tablosunda olmalı;
  üçüncü durum = hatadır.
