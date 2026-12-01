#!/usr/bin/env node
// objects/*.json -> scene.json. Yalnız Gate/merger çalıştırır.
import fs from 'node:fs';
import path from 'node:path';
import { readObjects, validateObjects } from '../lib/objects.mjs';

// Alan sırası sabit: aynı objeler farklı adaylardan farklı anahtar sırasıyla
// gelse bile scene.json bayt-eş üretilir (ff-merge ve revert determinizmi).
function orderedMotion(motion) {
  const out = { kind: motion.kind };
  if (motion.axis !== undefined) out.axis = motion.axis;
  if (motion.radius !== undefined) out.radius = motion.radius;
  if (motion.amplitude !== undefined) out.amplitude = motion.amplitude;
  if (motion.speed !== undefined) out.speed = motion.speed;
  for (const key of Object.keys(motion)) {
    if (!(key in out)) out[key] = motion[key];
  }
  return out;
}

function orderedObject(object) {
  const out = {
    id: object.id,
    kind: object.kind,
    position: object.position,
    scale: object.scale,
    rotation: object.rotation,
    color: object.color,
  };
  if (object.motion !== undefined) out.motion = orderedMotion(object.motion);
  for (const key of Object.keys(object)) {
    if (!(key in out)) out[key] = object[key];
  }
  return out;
}

const objects = readObjects(path.join(process.cwd(), 'objects'))
  .sort((a, b) => String(a.id).localeCompare(String(b.id)));
const errors = validateObjects(objects);
if (errors.length) {
  console.error('şema hatası:');
  for (const error of errors) console.error('- ' + error);
  process.exit(1);
}
const manifest = { version: 1, objects: objects.map(orderedObject) };
fs.writeFileSync(path.join(process.cwd(), 'scene.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('scene.json: ' + objects.length + ' obje');
