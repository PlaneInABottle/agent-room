import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readObjects, validateObjects } from '../lib/objects.mjs';

test('scene.json objects ile uyumlu', () => {
  const objects = readObjects(path.join(process.cwd(), 'objects'))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  assert.deepEqual(validateObjects(objects), []);
  const manifest = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'scene.json'), 'utf8'));
  assert.equal(manifest.version, 1);
  assert.deepEqual(manifest.objects, objects);
});
