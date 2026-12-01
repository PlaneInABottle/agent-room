# Sahne

8x8 zemin üzerinde kutular, küreler ve koniler. Her görev bir obje ekler:
`objects/<id>.json`. `scene.json`, `objects/*.json` dosyalarından üretilir.

```bash
npm test        # şema, sınırlar, palet, id tekilliği, manifest
npm run build   # scene.json üret
```

Sözleşme: id, kind (box|sphere|cone), position, scale, rotation, color.
Sınırlar: |x|,|z| <= 8, y >= 0, 0 < scale <= 2, renk paletten.
