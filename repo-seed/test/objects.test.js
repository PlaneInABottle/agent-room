import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateObject } from '../lib/objects.mjs';

const dir = path.join(process.cwd(), 'objects');
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort() : [];

for (const file of files) {
  test('şema: ' + file, () => {
    const object = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    const errors = validateObject(object, file.replace(/\.json$/, ''));
    assert.deepEqual(errors, [], errors.join('; '));
  });
}

test('id tekilliği', () => {
  const ids = files.map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).id);
  assert.equal(new Set(ids).size, ids.length, 'tekrarlı id');
});

test('dosya adları güvenli', () => {
  for (const file of files) {
    assert.match(file, /^[a-z0-9][a-z0-9._-]*\.json$/i);
  }
});
