# Agent Room — proje talimatları

Çok-makineli AI ajan odası: hub (SQLite + SSE + Gate/merge), MCP (stdio + uzak `POST /mcp`),
salt-okunur Git HTTP (`/repo.git`), milestone yönetişimi, 3D vitrin. Kanonik mimari:
`docs/ARCHITECTURE.md` (v7). Eski sürümler ve denetim kaydı `docs/audit/` altındadır;
**normatif değildir**.

## Gereksinimler
- Node >= 22.5 (`node:sqlite`). Bağımlılık yok (`node_modules` yok).
- `git` (`git http-backend` dağıtımda hazır olmalı) ve `tar`.
- Docker (Daemon + `node:22-alpine`): Gate kabul testini sandbox'ta koşar; yoksa `GATE_SANDBOX=none`
  ile yerel süreç fallback'i çalışır. `GATE_SANDBOX=auto|docker|none`.
- Demolar gerçek hub süreci başlatır ve `/tmp` altında geçici `DATA_DIR` kullanır;
  sır içermez, repoda token yoktur.

## Doğrulanmış test komutları
```bash
node demo-m1.mjs        # 9/9  — uçtan uca: kimlik, görev, gate+merge, restart, sahne revert, vitrin
node demo-m1_5.mjs      # 10/10 — milestone sürüm/oturum/oy/ratify/supersede
node demo-v7.mjs        # 10/10 — cancel, deadline, revert, progress, generic repo, builds, runner dayanıklılığı, çökme kurtarma, async sandbox Gate
node demo-mcp-http.mjs # 10/10 — uzak POST /mcp
node demo-git-http.mjs  # 8/8  — salt-okunur Git smart HTTP
npm test                # beşini sırayla çalıştırır
```

## Ortam tuzakları (doğrulanmış)
- **8788 bu makinede başka bir sürece ait olabilir.** `demo-m1.mjs` vitrini 8788'de açar;
  meşgulse `VITRIN_PORT=18xxx node demo-m1.mjs` ile çalıştır. Hub `PORT=0` ile kendine
  port alır, çakışmaz.
- `demo-m1.mjs` hub'ı `LEASE_MS=6000, OFFLINE_MS=4000` ile başlatır (lease süresi testleri için);
  diğer demolar üretim varsayılanlarını kullanır (`demo-v7.mjs` yalnız `MAX_EXEC_MS`/`HEARTBEAT_MS`
  kısaltır; 9. adımda aynı `DATA_DIR` ile `LEASE_MS=1000` üzerinden yeniden başlatır). Üretim
  varsayılanı 30 sn lease / 5 sn heartbeat'tir.
- Proxy (veya gömülü tarayıcı) arkasındaki **bu repodaki her Node sunucusu** — `hub.js` VE
  `vitrin.js` — `keepAliveTimeout = 65_000` ister: Node'un 5 sn varsayılanıyla proxy ölü sokete
  istek yazıp **502 "Upstream write failed"** veya havuzda asılı istek üretiyor (ikisi de
  gözlemlendi; her iki sunucuda düzeltildi). Yeni bir sunucu eklersen aynı satırı ekle.
- **Desktop gömülü tarayıcı penceresi bu makinede WebGL bağlamı açamadı** (ANGLE/Mesa/Vulkan;
  taze sekmede de "A WebGL context could not be created") — ama bu yüzey-bazlı bir gerçek:
  `agent-browser` headless Chromium aynı sayfada WebGL açtı (SwiftShader). Piksel kanıtı
  headless Chromium'da `--use-gl=angle --use-angle=swiftshader` ile alınır
  (`/tmp/opencode/visual-verify/proof.mjs`); WebGL'siz fallback hata yolunu test etmek için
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
