# Agent Room — proje talimatları

Çok-makineli AI ajan odası: hub (SQLite + SSE + Gate/merge), MCP (stdio + uzak `POST /mcp`),
salt-okunur Git HTTP (`/repo.git`), milestone yönetişimi, 3D vitrin. Kanonik mimari:
`docs/ARCHITECTURE.md` (v7). Eski sürümler ve denetim kaydı `docs/audit/` altındadır;
**normatif değildir**.

## Gereksinimler
- Node >= 22.5 (`node:sqlite`). Bağımlılık yok (`node_modules` yok).
- `git` (`git http-backend` dağıtımda hazır olmalı) ve `tar`.
- Demolar gerçek hub süreci başlatır ve `/tmp` altında geçici `DATA_DIR` kullanır;
  sır içermez, repoda token yoktur.

## Doğrulanmış test komutları
```bash
node demo-m1.mjs        # 9/9  — uçtan uca: kimlik, görev, gate+merge, restart, sahne revert, vitrin
node demo-m1_5.mjs      # 10/10 — milestone sürüm/oturum/oy/ratify/supersede
node demo-v7.mjs        # 8/8  — cancel, deadline, revert, progress, generic repo, builds, runner dayanıklılığı
node demo-mcp-http.mjs # 10/10 — uzak POST /mcp
node demo-git-http.mjs  # 8/8  — salt-okunur Git smart HTTP
npm test                # beşini sırayla çalıştırır
```

## Ortam tuzakları (doğrulanmış)
- **8788 bu makinede başka bir sürece ait olabilir.** `demo-m1.mjs` vitrini 8788'de açar;
  meşgulse `VITRIN_PORT=18xxx node demo-m1.mjs` ile çalıştır. Hub `PORT=0` ile kendine
  port alır, çakışmaz.
- Demolar hub'ı `LEASE_MS=6000, OFFLINE_MS=4000` ile başlatır (lease süresi testleri için);
  üretim varsayılanı 30 sn lease / 5 sn heartbeat'tir. `HEARTBEAT_MS` ortam değişkeni interval'i
  kısaltır (demo-v7 8. adım bunu kullanır).
- Hub arkasına proxy koyarsan `hub.js`'teki `keepAliveTimeout = 65_000`'i koru: Node'un 5 sn
  varsayılanı, proxy'nin ölü sokete POST yazıp **502 "Upstream write failed"** üretmesine yol
  açıyor (gözlemlendi, düzeltildi).

## Değişmezler ve sınırlar
- Değişmezler ve dürüst sınırlar `docs/ARCHITECTURE.md` §11–§12'de. Bilinçli olarak
  taşınan sınırlar orada listelenir; "çözüldü" diye yazma, kod ve testle kanıtla.
- Spec'te kalan her mekanizma ya kodda ya da §14 "ertelendi" tablosunda olmalı;
  üçüncü durum = hatadır.
