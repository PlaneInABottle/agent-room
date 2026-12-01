import * as THREE from './vendor/three.module.js';

const canvas = document.getElementById('scene');
const statusEl = document.getElementById('status');
const countEl = document.getElementById('count');
const legendEl = document.getElementById('legend');

const scene = new THREE.Scene();
scene.background = new THREE.Color('#0a0d12');
scene.fog = new THREE.Fog('#0a0d12', 18, 42);

let renderer = null;
let renderError = '';
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
} catch {
  renderError = 'WebGL bağlamı açılamadı — veri yüklendi, render yok';
}

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 200);

const target = new THREE.Vector3(0, 1, 0);
const orbit = { radius: 13, theta: 0.8, phi: 1.05 };
function placeCamera() {
  const x = target.x + orbit.radius * Math.sin(orbit.phi) * Math.sin(orbit.theta);
  const y = target.y + orbit.radius * Math.cos(orbit.phi);
  const z = target.z + orbit.radius * Math.sin(orbit.phi) * Math.cos(orbit.theta);
  camera.position.set(x, y, z);
  camera.lookAt(target);
}

const hemi = new THREE.HemisphereLight(0xbfd4ff, 0x1b1410, 0.85);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xffe8cc, 2.1);
key.position.set(6, 11, 5);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -8;
key.shadow.camera.right = 8;
key.shadow.camera.top = 8;
key.shadow.camera.bottom = -8;
key.shadow.camera.near = 1;
key.shadow.camera.far = 30;
key.shadow.bias = -0.0004;
scene.add(key);
const rim = new THREE.DirectionalLight(0x6d8fb5, 0.7);
rim.position.set(-7, 4, -6);
scene.add(rim);
scene.add(new THREE.AmbientLight(0xffffff, 0.18));

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(8, 8),
  new THREE.MeshStandardMaterial({ color: '#1b2430', roughness: 0.95, metalness: 0.02 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(8, 8, '#3d4d61', '#263343');
grid.position.y = 0.002;
scene.add(grid);

const GEOMETRY = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.5, 32, 24),
  cone: () => new THREE.ConeGeometry(0.5, 1, 32),
};

const AXIS = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};
const movers = [];

function addObject(object) {
  const make = GEOMETRY[object.kind];
  if (!make) return;
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(object.color),
    roughness: 0.5,
    metalness: 0.08,
  });
  const mesh = new THREE.Mesh(make(), material);
  mesh.position.set(...object.position);
  mesh.rotation.set(...object.rotation);
  mesh.scale.set(...object.scale);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  scene.add(mesh);

  if (object.motion) {
    movers.push({
      mesh,
      motion: object.motion,
      base: mesh.position.clone(),
      baseRotation: mesh.rotation.clone(),
    });
  }

  const item = document.createElement('li');
  const dot = document.createElement('i');
  dot.style.background = object.color;
  item.append(dot, document.createTextNode(object.id + ' · ' + object.kind));
  legendEl.appendChild(item);
}

function setStatus(text, error) {
  statusEl.textContent = text;
  statusEl.className = 'status' + (error ? ' error' : '');
  statusEl.style.display = text ? 'block' : 'none';
}

async function loadScene() {
  try {
    const res = await fetch('/scene.json', { cache: 'no-store' });
    if (!res.ok) throw new Error('scene.json HTTP ' + res.status);
    const data = await res.json();
    const objects = Array.isArray(data.objects) ? data.objects : [];
    for (const object of objects) addObject(object);
    countEl.textContent = objects.length + ' obje';
    if (!objects.length) {
      const empty = 'Henüz merge edilmiş obje yok. Bir deterministik görev tamamlandığında sahne dolar.';
      setStatus(renderError ? renderError + ' — ' + empty : empty, !!renderError);
    } else {
      setStatus(renderError, !!renderError);
    }
  } catch (err) {
    countEl.textContent = 'sahne yok';
    setStatus('Sahne yüklenemedi: ' + err.message, true);
  }
}

let dragging = false;
let lastX = 0;
let lastY = 0;

canvas.addEventListener('pointerdown', (event) => {
  dragging = true;
  lastX = event.clientX;
  lastY = event.clientY;
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (!dragging) return;
  const dx = event.clientX - lastX;
  const dy = event.clientY - lastY;
  lastX = event.clientX;
  lastY = event.clientY;
  orbit.theta -= dx * 0.006;
  orbit.phi = Math.min(1.45, Math.max(0.15, orbit.phi - dy * 0.005));
});
const endDrag = () => { dragging = false; };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  orbit.radius = Math.min(26, Math.max(4, orbit.radius + Math.sign(event.deltaY) * 0.9));
}, { passive: false });

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (renderer) renderer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

const clock = new THREE.Clock();

function animate(t) {
  for (const mover of movers) {
    const { mesh, motion, base, baseRotation } = mover;
    if (motion.kind === 'orbit') {
      const axis = AXIS[motion.axis] || AXIS.y;
      mesh.position.copy(base).applyAxisAngle(axis, motion.speed * t);
    } else if (motion.kind === 'spin') {
      const axis = motion.axis || 'y';
      mesh.rotation.set(baseRotation.x, baseRotation.y, baseRotation.z);
      mesh.rotation[axis] += motion.speed * t;
    } else if (motion.kind === 'bob') {
      mesh.position.y = base.y + motion.amplitude * Math.sin(motion.speed * t);
    }
  }
}

function render() {
  animate(clock.getElapsedTime());
  placeCamera();
  renderer.render(scene, camera);
  requestAnimationFrame(render);
}

placeCamera();
resize();
if (renderer) render();
else setStatus(renderError, true);
loadScene();
