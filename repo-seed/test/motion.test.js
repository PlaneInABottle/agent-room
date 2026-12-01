import test from 'node:test';
import assert from 'node:assert/strict';
import { validateObject } from '../lib/objects.mjs';

const base = {
  id: 'motion-obje',
  kind: 'box',
  position: [0, 0.5, 0],
  scale: [1, 1, 1],
  rotation: [0, 0, 0],
  color: '#e63946',
};

function errorsFor(motion) {
  return validateObject({ ...base, motion });
}

test('motion yoksa obje geçerli (geriye dönük)', () => {
  assert.deepEqual(validateObject(base), []);
});

test('motion: orbit geçerli', () => {
  assert.deepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: 0.8 }), []);
  assert.deepEqual(errorsFor({ kind: 'orbit', radius: 1, speed: -10, axis: 'x' }), []);
  assert.deepEqual(errorsFor({ kind: 'orbit', radius: 20, speed: 10, axis: 'z' }), []);
});

test('motion: spin geçerli', () => {
  assert.deepEqual(errorsFor({ kind: 'spin', speed: 1.5 }), []);
  assert.deepEqual(errorsFor({ kind: 'spin', speed: -0.5, axis: 'x' }), []);
});

test('motion: bob geçerli', () => {
  assert.deepEqual(errorsFor({ kind: 'bob', amplitude: 0.8, speed: 2 }), []);
  assert.deepEqual(errorsFor({ kind: 'bob', amplitude: 0.1, speed: -10 }), []);
  assert.deepEqual(errorsFor({ kind: 'bob', amplitude: 5, speed: 10 }), []);
});

test('motion: bilinmeyen tür reddedilir', () => {
  assert.notDeepEqual(errorsFor({ kind: 'zipla', speed: 1 }), []);
  assert.notDeepEqual(errorsFor({}), []);
});

test('motion: nesne değilse reddedilir', () => {
  assert.notDeepEqual(errorsFor(null), []);
  assert.notDeepEqual(errorsFor('orbit'), []);
  assert.notDeepEqual(errorsFor([]), []);
});

test('motion: zorunlu alan eksikse reddedilir', () => {
  assert.notDeepEqual(errorsFor({ kind: 'orbit', speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'spin' }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', speed: 1 }), []);
});

test('motion: sonlu olmayan sayı reddedilir', () => {
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: Infinity }), []);
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: NaN, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'spin', speed: -Infinity }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', amplitude: NaN, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', amplitude: 1, speed: Infinity }), []);
});

test('motion: aralık dışı değer reddedilir', () => {
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 0.5, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 21, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: 11 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: -11 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'spin', speed: 10.5 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', amplitude: 0.05, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', amplitude: 5.5, speed: 1 }), []);
  assert.notDeepEqual(errorsFor({ kind: 'bob', amplitude: 1, speed: 12 }), []);
});

test('motion: geçersiz eksen reddedilir', () => {
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: 1, axis: 'w' }), []);
  assert.notDeepEqual(errorsFor({ kind: 'spin', speed: 1, axis: 'q' }), []);
  assert.notDeepEqual(errorsFor({ kind: 'orbit', radius: 3, speed: 1, axis: 2 }), []);
});
