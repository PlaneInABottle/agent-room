// Sahne obje sözleşmesi: şema, sınırlar ve palet.
import fs from 'node:fs';
import path from 'node:path';

export const PALETTE = [
  '#e63946', '#f4a261', '#e9c46a', '#2a9d8f',
  '#457b9d', '#6d597a', '#b56576', '#84a98c',
];

export const KINDS = ['box', 'sphere', 'cone'];

const HEX = /^#[0-9a-f]{6}$/i;
const ID = /^[a-z0-9][a-z0-9._-]{0,39}$/i;

function isVec3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(n));
}

const MOTION_AXES = ['x', 'y', 'z'];

function isNumberBetween(value, min, max) {
  return Number.isFinite(value) && value >= min && value <= max;
}

// Hareket sözleşmesi: motion yoksa obje statiktir; varsa tam olarak bir tür.
export function validateMotion(motion) {
  if (motion === undefined) return [];
  if (!motion || typeof motion !== 'object' || Array.isArray(motion)) return ['motion bir nesne olmalı'];
  const errors = [];
  const axis = motion.axis === undefined ? 'y' : motion.axis;
  if (motion.kind === 'orbit') {
    if (!isNumberBetween(motion.radius, 1, 20)) errors.push('motion.radius 1-20 arası olmalı');
    if (!isNumberBetween(motion.speed, -10, 10)) errors.push('motion.speed -10..10 arası olmalı');
    if (!MOTION_AXES.includes(axis)) errors.push('motion.axis x|y|z olmalı');
  } else if (motion.kind === 'spin') {
    if (!isNumberBetween(motion.speed, -10, 10)) errors.push('motion.speed -10..10 arası olmalı');
    if (!MOTION_AXES.includes(axis)) errors.push('motion.axis x|y|z olmalı');
  } else if (motion.kind === 'bob') {
    if (!isNumberBetween(motion.amplitude, 0.1, 5)) errors.push('motion.amplitude 0.1-5 arası olmalı');
    if (!isNumberBetween(motion.speed, -10, 10)) errors.push('motion.speed -10..10 arası olmalı');
  } else {
    errors.push('motion.kind orbit|spin|bob olmalı');
  }
  return errors;
}

export function validateObject(object, expectedId = null) {
  const errors = [];
  if (!object || typeof object !== 'object' || Array.isArray(object)) return ['obje bir nesne değil'];
  if (typeof object.id !== 'string' || !ID.test(object.id)) errors.push('id 1-40 karakter [a-z0-9._-] olmalı');
  if (expectedId && object.id !== expectedId) errors.push('id dosya adıyla uyuşmuyor');
  if (!KINDS.includes(object.kind)) errors.push('kind box|sphere|cone olmalı');
  if (!isVec3(object.position)) {
    errors.push('position üç sonlu sayı olmalı');
  } else {
    const [x, y, z] = object.position;
    if (Math.abs(x) > 8 || Math.abs(z) > 8) errors.push('position |x|,|z| <= 8 olmalı');
    if (y < 0) errors.push('position y >= 0 olmalı');
  }
  if (!isVec3(object.scale)) {
    errors.push('scale üç sonlu sayı olmalı');
  } else if (object.scale.some((n) => n <= 0 || n > 2)) {
    errors.push('scale 0 < n <= 2 olmalı');
  }
  if (!isVec3(object.rotation)) errors.push('rotation üç sonlu sayı olmalı');
  if (typeof object.color !== 'string' || !HEX.test(object.color)) {
    errors.push('color #rrggbb olmalı');
  } else if (!PALETTE.includes(object.color.toLowerCase())) {
    errors.push('color palet dışında');
  }
  errors.push(...validateMotion(object.motion));
  return errors;
}

export function readObjects(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
}

export function validateObjects(objects) {
  const errors = [];
  const seen = new Set();
  for (const object of objects) {
    for (const error of validateObject(object)) errors.push(String(object && object.id) + ': ' + error);
    if (object && typeof object.id === 'string') {
      if (seen.has(object.id)) errors.push(object.id + ': id tekrarlı');
      seen.add(object.id);
    }
  }
  return errors;
}
