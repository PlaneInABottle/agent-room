#!/usr/bin/env node
// objects/*.json -> scene.json. Yalnız Gate/merger çalıştırır.
import fs from 'node:fs';
import path from 'node:path';
import { readObjects, validateObjects } from '../lib/objects.mjs';

const objects = readObjects(path.join(process.cwd(), 'objects'))
  .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const errors = validateObjects(objects);
if (errors.length) {
  console.error('şema hatası:');
  for (const error of errors) console.error('- ' + error);
  process.exit(1);
}
const manifest = { version: 1, objects };
fs.writeFileSync(path.join(process.cwd(), 'scene.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('scene.json: ' + objects.length + ' obje');
