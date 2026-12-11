// Stage (TV / monitor / projector): shows the character and follows the controller.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { openStage } from './link.js?v=6';

const $ = (id) => document.getElementById(id);
const AVATAR = new URLSearchParams(location.search).get('avatar') || 'assets/dai.vrm';

// ---------- scene ----------
const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50);

scene.add(new THREE.HemisphereLight(0xfff6e8, 0xb9d7ff, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.6);
sun.position.set(1.2, 2.5, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -1, right: 1, top: 1.5, bottom: -0.2, near: 0.1, far: 8 });
scene.add(sun);
const rim = new THREE.DirectionalLight(0xffd6f0, 0.7);
rim.position.set(-2, 1.5, -1.5);
scene.add(rim);

// floor: soft round rug that catches the shadow
const rug = new THREE.Mesh(new THREE.CircleGeometry(0.75, 64), new THREE.MeshStandardMaterial({ color: 0xfff1c9, roughness: 1 }));
rug.rotation.x = -Math.PI / 2; rug.receiveShadow = true; scene.add(rug);
const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 0.82, 64), new THREE.MeshStandardMaterial({ color: 0xffb3c7, roughness: 1 }));
ring.rotation.x = -Math.PI / 2; ring.position.y = 0.001; scene.add(ring);

// ---------- camera framing: 'body' (full body) or 'face' (head and shoulders) ----------
const FRAMES = {
  body: { pos: new THREE.Vector3(0, 0.62, 2.9), look: new THREE.Vector3(0, 0.5, 0) },
  face: { pos: new THREE.Vector3(0, 0.74, 1.05), look: new THREE.Vector3(0, 0.68, 0) },
};
let frame = 'body';
const camPos = FRAMES.body.pos.clone(), camLook = FRAMES.body.look.clone();

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // on tall/narrow screens zoom out so the character still fits
  camera.zoom = Math.min(1, (w / h) / 1.1);
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize); resize();

// ---------- character ----------
let vrm = null;
const loader = new GLTFLoader();
loader.register((p) => new VRMLoaderPlugin(p));
loader.load(AVATAR, (gltf) => {
  vrm = gltf.userData.vrm;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  if (VRMUtils.combineSkeletons) VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
  scene.add(vrm.scene);
  if (vrm.lookAt) vrm.lookAt.autoUpdate = false;
  $('loading').classList.add('hide');
  window.vrm = vrm; // handy for debugging in the browser console
}, (e) => {
  if (e.total) $('loading').textContent = `Loading character… ${Math.round((e.loaded / e.total) * 100)}%`;
}, (err) => { $('loading').textContent = 'Could not load the character.'; console.error(err); });

// Target pose sent by the controller. Bones are VRM "normalized" humanoid bones:
// identity = T-pose, so the same data works for any VRM character.
const target = { bones: {}, expr: {}, look: null, hips: [0, 0, 0] };
let lastData = 0; // time of the last controller frame
const q = new THREE.Quaternion();

// Rest arms: the T-pose is lowered to a relaxed pose when the controller isn't driving arms.
const ARM_DOWN = 1.15; // radians
const restBones = {
  leftUpperArm: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -ARM_DOWN)),
  rightUpperArm: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, ARM_DOWN)),
  leftLowerArm: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -0.15, 0)),
  rightLowerArm: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0.15, 0)),
};

// ---------- idle life (used when nobody is controlling a part) ----------
let blinkT = 2, blinkV = 0;
const lookWander = [0, 0], lookGoal = [0, 0]; let wanderT = 1;
function idle(t, dt) {
  const out = { bones: {}, expr: {} };
  const br = Math.sin(t * 1.6) * 0.025;
  out.bones.spine = new THREE.Quaternion().setFromEuler(new THREE.Euler(br, 0, 0));
  out.bones.head = new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(t * 0.7) * 0.04, Math.sin(t * 0.45) * 0.08, Math.sin(t * 0.6) * 0.03));
  for (const k in restBones) out.bones[k] = restBones[k].clone();
  out.bones.leftUpperArm.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.sin(t * 1.6) * 0.03)));
  out.bones.rightUpperArm.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -Math.sin(t * 1.6) * 0.03)));
  blinkT -= dt;
  if (blinkT < 0) { blinkV = 1; blinkT = 2 + Math.random() * 3.5; }
  blinkV = Math.max(0, blinkV - dt * 7);
  out.expr.blink = blinkV > 0.5 ? 1 : blinkV * 2;
  wanderT -= dt;
  if (wanderT < 0) { lookGoal[0] = (Math.random() - 0.5) * 16; lookGoal[1] = (Math.random() - 0.5) * 8; wanderT = 1.5 + Math.random() * 2.5; }
  lookWander[0] += (lookGoal[0] - lookWander[0]) * Math.min(1, dt * 6);
  lookWander[1] += (lookGoal[1] - lookWander[1]) * Math.min(1, dt * 6);
  out.look = lookWander;
  return out;
}

// ---------- keyboard test (works without a controller) ----------
const keyTest = { expr: {}, wave: 0, look: null };
const KEYEXPR = { a: 'aa', i: 'ih', u: 'ou', e: 'ee', o: 'oh', 1: 'happy', 2: 'sad', 3: 'angry', 4: 'surprised', 5: 'relaxed', b: 'blink' };
addEventListener('keydown', (ev) => {
  const k = ev.key.toLowerCase();
  if (KEYEXPR[k]) keyTest.expr[KEYEXPR[k]] = 1;
  if (k === 'w') keyTest.wave = keyTest.wave ? 0 : 1;
  if (k === 'f') setFrame(frame === 'body' ? 'face' : 'body');
  const L = { arrowleft: [20, 0], arrowright: [-20, 0], arrowup: [0, 12], arrowdown: [0, -12] }[k];
  if (L) keyTest.look = L;
});
addEventListener('keyup', (ev) => {
  const k = ev.key.toLowerCase();
  if (KEYEXPR[k]) keyTest.expr[KEYEXPR[k]] = 0;
  if (k.startsWith('arrow')) keyTest.look = null;
});

function setFrame(f) { if (FRAMES[f]) frame = f; }

// ---------- link to controller ----------
let conn = null;
openStage({
  onCode: (code) => { $('code').textContent = code; $('join').classList.remove('hide'); },
  onConnect: (how) => { conn = how; $('status').textContent = 'Controller connected' + (how === 'relay' ? ' (relay)' : ''); $('status').className = 'status on'; $('join').classList.add('small'); },
  onClose: () => { conn = null; $('status').textContent = 'Waiting for controller'; $('status').className = 'status'; $('join').classList.remove('small'); },
  onData: (d) => handle(d),
});

window.__stageHandle = (d) => handle(d); // for testing
function handle(d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'm') { // motion frame -> jitter buffer (played back on a steady clock)
    const now = performance.now();
    lastData = now;
    const ts = typeof d.ts === 'number' ? d.ts : now;
    const o = now - ts;
    clockOffset = clockOffset === null ? o : Math.min(o, clockOffset + 0.3); // fastest delivery = the real offset
    if (buf.length && ts <= buf[buf.length - 1].ts) return; // late / duplicate frame
    buf.push({ ts, d });
    if (buf.length > 60) buf.shift();
  } else if (d.t === 'mode') {
    setFrame(d.mode === 'face' ? 'face' : 'body');
    buf.length = 0; clockOffset = null;
    target.bones = {}; target.expr = {}; target.look = null; target.hips = [0, 0, 0]; // new mode: start clean
  } else if (d.t === 'card' && window.showCard) {
    window.showCard(d);
  } else if (d.t === 'hideCard' && window.hideCard) {
    window.hideCard();
  }
}

// ---------- jitter buffer: play frames 120 ms behind, interpolated ----------
const buf = []; let clockOffset = null; const DELAY = 120;
const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
function sampleBuffer() {
  if (!buf.length) return;
  const pt = performance.now() - clockOffset - DELAY;
  let i = buf.length - 1;
  while (i > 0 && buf[i].ts > pt) i--;
  const A = buf[i].d, B = buf[Math.min(i + 1, buf.length - 1)].d;
  const span = buf[Math.min(i + 1, buf.length - 1)].ts - buf[i].ts;
  const a = span > 0 ? Math.min(1, Math.max(0, (pt - buf[i].ts) / span)) : 1;
  const bones = {};
  for (const k in B.b || {}) {
    if (A.b && A.b[k]) bones[k] = qa.fromArray(A.b[k]).slerp(qb.fromArray(B.b[k]), a).toArray();
    else bones[k] = B.b[k];
  }
  target.bones = bones;
  const e = {};
  for (const k in B.e || {}) e[k] = (A.e && A.e[k] != null ? A.e[k] : B.e[k]) * (1 - a) + B.e[k] * a;
  target.expr = e;
  const lerp3 = (x, y) => x.map((v, j) => v * (1 - a) + (y[j] ?? v) * a);
  target.look = B.l ? (A.l ? lerp3(A.l, B.l) : B.l) : null;
  target.hips = B.h ? (A.h ? lerp3(A.h, B.h) : B.h) : [0, 0, 0];
}

// ---------- feet on the floor ----------
let hipsRest = null, footRestY = 0, hipsDropY = 0;
const touched = new Set();
const tmpV = new THREE.Vector3();
function footY() {
  const h = vrm.humanoid;
  return Math.min(h.getRawBoneNode('leftFoot').getWorldPosition(tmpV).y, h.getRawBoneNode('rightFoot').getWorldPosition(tmpV).y);
}

// ---------- per-frame ----------
const clock = new THREE.Clock();
const cur = { look: [0, 0], expr: {} };
const EXPRS = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight', 'happy', 'angry', 'sad', 'relaxed', 'surprised',
  'mouthSmile', 'mouthFrown', 'browUp', 'browDown', 'browInnerUp', 'browAngry'];

function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.1), t = clock.elapsedTime;

  const k = 1 - Math.exp(-dt * 10); // camera ease
  camPos.lerp(FRAMES[frame].pos, k); camLook.lerp(FRAMES[frame].look, k);
  camera.position.copy(camPos); camera.lookAt(camLook);

  if (vrm) {
    const live = performance.now() - lastData < 1500; // controller is sending
    if (live) sampleBuffer();
    const id = idle(t, dt);
    const s = 1 - Math.exp(-dt * 30); // light extra smoothing (main smoothing is the buffer + filter)

    // bones: controller target if present, otherwise idle
    const h = vrm.humanoid;
    if (!hipsRest) { vrm.update(0); hipsRest = h.getNormalizedBoneNode('hips').position.clone(); footRestY = footY(); }
    if (live) for (const k in target.bones) touched.add(k);
    const names = new Set([...Object.keys(id.bones), ...touched, 'rightLowerArm', 'rightHand']);
    for (const name of names) {
      const node = h.getNormalizedBoneNode(name);
      if (!node) continue;
      if (live && target.bones[name]) q.fromArray(target.bones[name]);
      else if (id.bones[name]) q.copy(id.bones[name]);
      else q.identity();
      // keyboard wave test
      if (!live && keyTest.wave) {
        if (name === 'rightUpperArm') q.setFromEuler(new THREE.Euler(0, 0, -0.25));
        if (name === 'rightLowerArm') q.setFromEuler(new THREE.Euler(0, 0, -1.1 + Math.sin(t * 9) * 0.35));
      }
      node.quaternion.slerp(q, live ? s : 1 - Math.exp(-dt * 8));
    }
    const hips = h.getNormalizedBoneNode('hips');
    const tgt = live ? target.hips : [0, 0, 0];
    hips.position.x += (hipsRest.x + (tgt[0] || 0) - hips.position.x) * s;
    hips.position.z += (hipsRest.z + (tgt[2] || 0) - hips.position.z) * s;
    hips.position.y = hipsRest.y + hipsDropY;

    // expressions
    const em = vrm.expressionManager;
    for (const n of EXPRS) {
      let v = 0;
      if (live && target.expr[n] != null) v = target.expr[n];
      else if (n === 'blink') v = id.expr.blink; // auto-blink unless the face tracker sends blinks
      if (keyTest.expr[n]) v = 1;
      const c = cur.expr[n] || 0;
      cur.expr[n] = c + (v - c) * (live ? 1 - Math.exp(-dt * 25) : 1 - Math.exp(-dt * 14));
      if (em.getExpression(n)) em.setValue(n, cur.expr[n]);
    }

    // eyes
    const L = keyTest.look || (live && target.look ? target.look : id.look);
    cur.look[0] += (L[0] - cur.look[0]) * (1 - Math.exp(-dt * 20));
    cur.look[1] += (L[1] - cur.look[1]) * (1 - Math.exp(-dt * 20));
    if (vrm.lookAt) { vrm.lookAt.yaw = cur.look[0]; vrm.lookAt.pitch = cur.look[1]; }

    vrm.update(dt);
    // keep the lowest foot on the floor: bending knees lowers the body instead of sinking the feet
    const err = footRestY - footY();
    hipsDropY = Math.max(-0.45, Math.min(0.05, hipsDropY + err * 0.5));
  }
  renderer.render(scene, camera);
}
tick();

// ---------- fullscreen ----------
$('full').onclick = () => {
  const el = document.documentElement;
  (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el);
};
$('join-url').textContent = location.href.replace(/stage\.html.*$/, 'controller.html');
