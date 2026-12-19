// LESSON stage (TV / monitor / projector): the v27 stage plus teaching with items.
//  - below the waist Dai stays still; only the upper body follows the parent
//  - small things (food, animals, colours) are held in his hand and move with it; big things float beside him
//  - he says the line himself (FUN LINGO voice, home language then the language being learnt), lips in sync
// The original stage.js is not changed by any of this.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { openStage } from './link.js?v=27';
import { loadWords, label } from './items.js?v=27';
import { SMALL } from './lesson-items.js?v=28';
import { ART, sticker } from './art.js?v=27';
loadWords();

const $ = (id) => document.getElementById(id);
const SOLO = document.body.dataset.solo === '1'; // all-in-one page: tracking + character on one device
// which character: set on the page (<body data-avatar="assets/lion.vrm">), or ?avatar=… in the address; Dai if neither
const AVATAR = new URLSearchParams(location.search).get('avatar') || document.body.dataset.avatar || 'assets/dai_v2.vrm?v=27';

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
// lesson: Dai stands at the left edge of the platform, the right side is for the word and big things
const STAGE_SHIFT = 0.45; rug.position.x = STAGE_SHIFT; ring.position.x = STAGE_SHIFT;

// ---------- camera framing: 'body' (full body) or 'face' (head and shoulders) ----------
const FRAMES = {
  body: { pos: new THREE.Vector3(0.38, 0.62, 2.9), look: new THREE.Vector3(0.38, 0.5, 0) },
  face: { pos: new THREE.Vector3(0, 0.74, 1.05), look: new THREE.Vector3(0, 0.68, 0) },
};
if (new URLSearchParams(location.search).get('cam') === 'upper') FRAMES.body = { pos: new THREE.Vector3(0, 0.6, 1.45), look: new THREE.Vector3(0, 0.55, 0) }; // test view
if (new URLSearchParams(location.search).get('cam') === 'hands') FRAMES.body = { pos: new THREE.Vector3(0, 0.5, 0.85), look: new THREE.Vector3(0, 0.5, 0) };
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
// Each character can bring its own body sizes in a small file next to it (assets/lion.vrm -> assets/lion.profile.json):
// where its nose/mouth/eyes/ears are (for face touches) and the egg shapes around its head and chest that keep
// hands out of it. Without a file, Dai's own numbers are used. (Dai's head egg is 40 cm wide: on the lion's
// 17 cm head it swallowed his shoulders and threw his arms out sideways.)
const PROFILE = {
  head: { c: [0, 0.76, 0], r: [0.20, 0.22, 0.21] },
  chest: { c: [0, 0.45, 0.005], r: [0.10, 0.13, 0.10] },
  clapFront: 0.15, clapGap: 0.042,
};
const profileReady = fetch(AVATAR.split('?')[0].replace(/\.vrm$/i, '.profile.json')).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  .then((p) => {
    if (!p) return; Object.assign(PROFILE, p); if (p.face) Object.assign(FACE_PTS, p.face);
    // the character's own full-body camera (a slim character looks lost in Dai's wide shot). The lesson keeps the
    // character left of centre: the sideways shift shrinks with the camera distance so he stays at the same spot on screen.
    if (p.frameBody && !new URLSearchParams(location.search).get('cam')) {
      const pos = new THREE.Vector3(...p.frameBody.pos), look = new THREE.Vector3(...p.frameBody.look);
      const k = pos.distanceTo(look) / FRAMES.body.pos.distanceTo(FRAMES.body.look);
      pos.x += FRAMES.body.look.x * k; look.x += FRAMES.body.look.x * k;
      FRAMES.body = { pos, look };
    }
  });
loader.load(AVATAR, async (gltf) => {
  await profileReady;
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
  if (blinkT < 0) { blinkV = 1; blinkT = 3 + Math.random(); } // every 3-4 s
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
if (!SOLO) openStage({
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
    target.bones = {}; target.expr = {}; target.look = null; target.hips = [0, 0, 0]; target.touch = null; // new mode: start clean
  } else if (d.t === 'item') {
    showItem(d);
  } else if (d.t === 'itemOff') {
    hideItem();
  } else if (d.t === 'say') {
    sayWord(d.word, d.learn, d.home);
  }
}

// ---------- jitter buffer: play frames 120 ms behind, interpolated ----------
const buf = []; let clockOffset = null; const DELAY = SOLO ? 40 : 120; // no network in all-in-one mode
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
  target.touch = B.touch || null;
  // arm positions: interpolated too (they only arrive ~30 times a second; unblended they made the arms step)
  const lerpDeep = (x, y) => {
    if (typeof y === 'number') return typeof x === 'number' ? x * (1 - a) + y * a : y;
    if (Array.isArray(y)) return y.map((v, j) => lerpDeep(x ? x[j] : undefined, v));
    if (y && typeof y === 'object') { const o = {}; for (const k in y) o[k] = lerpDeep(x ? x[k] : undefined, y[k]); return o; }
    return y;
  };
  target.armPos = B.armPos ? lerpDeep(A.armPos, B.armPos) : null;
  target.g = B.g || null;
}

// ---------- feet on the floor ----------
let hipsRest = null, footRestY = 0, hipsDropY = 0;
const touched = new Set();
const tmpV = new THREE.Vector3();
function footY() {
  const h = vrm.humanoid;
  return Math.min(h.getRawBoneNode('leftFoot').getWorldPosition(tmpV).y, h.getRawBoneNode('rightFoot').getWorldPosition(tmpV).y);
}

// ---------- lesson: lower body still, items, Dai talking ----------
// below the waist nothing follows the parent (spine, chest, neck, head, arms, hands, fingers still do)
const SMILE = 0.7; // how much Dai smiles all the time (0 = no smile, 1 = full)
const LOWER = new Set(['hips', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes']);
const qh = new THREE.Quaternion();

// sticker pictures (same as FUN LINGO)
const texCache = {};
function stickerTexture(word) {
  if (texCache[word]) return texCache[word];
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const img = new Image();
  img.onload = () => { c.getContext('2d').drawImage(img, 0, 0, 512, 512); tex.needsUpdate = true; };
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sticker(word));
  return (texCache[word] = tex);
}
const picture = (word) => new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ map: stickerTexture(word), transparent: true, alphaTest: 0.05, depthTest: false }));

let prop = null, propHand = null, propPop = 0; // small thing in Dai's hand
let big = null, bigT = 0;                      // big thing floating beside him
let presentUntil = 0, presentW = 0;            // lifting the held thing up to show it
function showItem(d) {
  const card = $('card');
  const home = d.home && d.home !== d.learn ? `<div class="sub">${label(d.word, d.home)}</div>` : '';
  card.innerHTML = `<div class="word">${label(d.word, d.learn)}</div>${home}`;
  card.classList.add('caption'); card.classList.remove('hide');
  card.style.animation = 'none'; void card.offsetWidth; card.style.animation = '';
  clearProps();
  if (SMALL.has(d.word)) {
    propHand = d.hand === 'left' ? 'left' : 'right';
    prop = picture(d.word); prop.renderOrder = 10; propPop = 0; scene.add(prop);
    presentUntil = performance.now() + 2500;
  } else {
    big = picture(d.word); big.renderOrder = 9; bigT = 0; scene.add(big);
  }
  if (d.speak !== false) sayLine(d.word, d.home, d.learn);
}
function clearProps() {
  if (prop) { scene.remove(prop); prop = null; }
  if (big) { scene.remove(big); big = null; }
  propHand = null;
}
function hideItem() { $('card').classList.add('hide'); clearProps(); stopSpeech(); presentUntil = 0; }

// small thing: in the fingers, always facing the children
const pv = new THREE.Vector3(), pv2 = new THREE.Vector3();
function placeProp(dt) {
  if (!prop || !vrm || !propHand) return;
  const h = vrm.humanoid;
  const hand = h.getRawBoneNode(propHand + 'Hand'), mid = h.getRawBoneNode(propHand + 'MiddleProximal');
  hand.getWorldPosition(pv); (mid || hand).getWorldPosition(pv2);
  pv.lerp(pv2, 1.4); // a little past the knuckles: in the fingers
  pv.z += 0.03;      // in front of the hand
  propPop = Math.min(1, propPop + dt * 4);
  const sc = 0.17 * (propPop < 1 ? 1 - Math.pow(1 - propPop, 3) * (1 - Math.sin(propPop * 9) * 0.2) : 1);
  prop.position.copy(pv); prop.scale.setScalar(sc);
  prop.quaternion.copy(camera.quaternion);
}
// the word sits to the right of Dai, at head height (follows the camera, so it stays beside him on any screen)
const capAnchor = new THREE.Vector3();
function placeCaption() {
  const card = $('card'); if (card.classList.contains('hide')) return;
  capAnchor.set(0.3, 0.8, 0).project(camera);
  card.style.left = ((capAnchor.x + 1) / 2 * innerWidth) + 'px';
  card.style.top = ((1 - capAnchor.y) / 2 * innerHeight) + 'px';
}
// big thing: bounces in beside Dai, then floats and sways gently
function updateBig(dt, t) {
  if (!big) return;
  bigT += dt;
  const k = Math.min(1, bigT * 2.2);
  const pop = k < 1 ? 1 - Math.pow(1 - k, 3) * Math.cos(k * 7) : 1;
  big.position.set(0.68 + Math.sin(t * 0.9) * 0.02, 0.5 + Math.sin(t * 1.8) * 0.025, 0.12);
  big.scale.setScalar(0.44 * Math.max(0.01, pop));
  big.quaternion.copy(camera.quaternion);
  big.rotateZ(Math.sin(t * 1.3) * 0.07);
}

// lift the held thing up in front of the chest while Dai talks about it, then hand control back to the parent
function presentArms(AP, dt) {
  const want = prop && propHand && performance.now() < presentUntil ? 1 : 0;
  presentW += (want - presentW) * (1 - Math.exp(-dt * 5));
  if (presentW < 0.01 || !AP || !AP[propHand]) return AP;
  const S = propHand, sg = S === 'left' ? 1 : -1, w = presentW, A = AP[S];
  const goal = { w: [-sg * 0.3, -0.5, 1.0], e: [sg * 0.2, -0.9, 0.2], ext: 0.62, al: 1.5 }; // in front of the chest
  const mix = (x, y) => x * (1 - w) + y * w;
  const P = { ...AP };
  P[S] = { ...A, w: A.w.map((v, i) => mix(v, goal.w[i])), e: A.e.map((v, i) => mix(v, goal.e[i])), ext: mix(A.ext ?? 1, goal.ext), al: mix(A.al ?? 1.5, goal.al) };
  if (w > 0.3) P.clap = null; // showing, not clapping
  return P;
}
// fingers closed round the held thing
const GRIP_THUMB = [[-0.3, 0.3], [-0.5, 0.2], [-0.3, 0.1]], GRIP = [1.1, 1.2, 0.8];
function gripHand() {
  if (!prop || !propHand || !vrm) return [];
  const h = vrm.humanoid, S = propHand, sg = S === 'left' ? 1 : -1, saved = [];
  for (const f of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) {
    const segs = f === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
    segs.forEach((sn, k) => {
      const nd = h.getNormalizedBoneNode(S + f + sn); if (!nd) return;
      saved.push([nd, nd.quaternion.clone()]);
      if (f === 'Thumb') { const [x, y] = GRIP_THUMB[k]; nd.quaternion.setFromEuler(new THREE.Euler(x, S === 'left' ? y : -y, 0)); }
      else nd.quaternion.setFromEuler(new THREE.Euler(0, 0, -sg * GRIP[k]));
    });
  }
  return saved;
}

// ---------- Dai says the line himself: home language first, then the language being learnt ----------
// FUN LINGO lines ("Look! An apple!") with their lip-sync timing (content/lines/<lang>/w.<word>.look.mp3 / .json)
const LINE_URL = (w, l) => new URL(`../content/lines/${l}/w.${w}.look`, import.meta.url).href;
const voicePlayer = new Audio();
const speechMouth = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
// lip-sync mouth shapes (A..H, X) -> Dai's mouth
const SHAPES = { A: {}, B: { ih: 0.45 }, C: { ee: 0.6 }, D: { aa: 1 }, E: { oh: 0.8 }, F: { ou: 0.8 }, G: { ih: 0.3 }, H: { aa: 0.45 }, X: {} };
const cueCache = {};
let queue = [], speaking = false, cues = [], speakStart = 0, useClock = false, lineLen = 0, speechId = 0;
async function loadCues(url) {
  if (cueCache[url]) return cueCache[url];
  try { const j = await (await fetch(url + '.json')).json(); cueCache[url] = { cues: j.mouthCues || [], len: (j.metadata && j.metadata.duration) || 1.5 }; }
  catch (e) { cueCache[url] = { cues: [], len: 1.5 }; }
  return cueCache[url];
}
function sayLine(w, home, learn) {
  stopSpeech();
  queue = [home, learn].filter((l, i, a) => l && a.indexOf(l) === i).map((l) => LINE_URL(w, l));
  playNext(++speechId);
}
function sayWord(w, learn, home) { presentUntil = performance.now() + 2500; sayLine(w, home, learn); }
async function playNext(id) {
  if (id !== speechId) return;
  const url = queue.shift();
  if (!url) { speaking = false; if (prop) presentUntil = performance.now() + 1200; return; }
  const c = await loadCues(url);
  if (id !== speechId) return;
  cues = c.cues; lineLen = c.len; speaking = true; speakStart = performance.now(); useClock = !soundOn;
  if (prop) presentUntil = Infinity;
  voicePlayer.onended = () => setTimeout(() => playNext(id), 350);
  if (!useClock) { voicePlayer.src = url + '.mp3'; voicePlayer.play().catch(() => { useClock = true; speakStart = performance.now(); }); }
}
function stopSpeech() { speechId++; queue = []; speaking = false; try { voicePlayer.pause(); } catch (e) {} }
function updateSpeech() {
  for (const k in speechMouth) speechMouth[k] = 0;
  if (!speaking) return;
  const t = useClock ? (performance.now() - speakStart) / 1000 : voicePlayer.currentTime;
  if (useClock && t > lineLen) { speaking = false; const id = speechId; setTimeout(() => playNext(id), 350); return; } // no sound: mouth still moves
  const cue = cues.find((c) => t >= c.start && t < c.end);
  if (cue) Object.assign(speechMouth, SHAPES[cue.value] || {});
}
// TVs and browsers only allow sound after one tap/click on the page
let soundOn = false;
const unlock = () => { soundOn = true; voicePlayer.play().catch(() => {}); $('sound').classList.add('hide'); };
addEventListener('pointerdown', unlock, { once: true });
addEventListener('keydown', unlock, { once: true });
window.__lessonTest = () => ({ prop: !!prop, propHand, big: !!big, speaking, presentW: +presentW.toFixed(2), mouth: { ...speechMouth } });

// ---------- touch assist: guide Dai's fingertip onto his own nose / mouth / eyes / ears ----------
// Points on Dai's face (from the model, in metres); a little in front of the surface.
const FACE_PTS = {
  nose: [0, 0.694, 0.205], mouth: [0, 0.645, 0.172], leftEye: [0.0575, 0.744, 0.142], rightEye: [-0.0575, 0.744, 0.142],
  leftEar: [0.188, 0.739, -0.025], rightEar: [-0.188, 0.739, -0.025],
};
let touchRig = null, touchW = 0, touchPart = null, touchHand = null, touchGap = 0;
const V3 = (a) => new THREE.Vector3(...a);
function initTouch() {
  const h = vrm.humanoid; vrm.scene.updateMatrixWorld(true);
  const wp = (n, raw) => (raw ? h.getRawBoneNode(n) : h.getNormalizedBoneNode(n)).getWorldPosition(new THREE.Vector3());
  const head = wp('head');
  const off = {}; for (const k in FACE_PTS) off[k] = V3(FACE_PTS[k]).sub(head);
  const arm = {};
  for (const S of ['left', 'right']) {
    const sh = wp(S + 'UpperArm'), el = wp(S + 'LowerArm');
    const d2 = wp(S + 'IndexDistal', true), d1 = wp(S + 'IndexIntermediate', true);
    const tip = d2.clone().add(d2.clone().sub(d1)); // end of the index finger
    arm[S] = { a: sh.distanceTo(el), b: el.distanceTo(tip) };
  }
  touchRig = { off, arm };
}
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const axisQ = (x, y, z, a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(x, y, z), a);
function applyTouch(dt) {
  const T = target.touch;
  // switch to a new part only once the previous touch has faded out
  if (T && T.w > 0 && (touchW < 0.05 || (T.part === touchPart && T.hand === touchHand))) { touchPart = T.part; touchHand = T.hand; }
  const want = T && T.part === touchPart && T.hand === touchHand ? T.w : 0;
  touchW += (want - touchW) * (1 - Math.exp(-dt * 8));
  if (touchW < 0.01 || !touchPart) return [];
  if (!touchRig) initTouch();
  const h = vrm.humanoid, S = touchHand, sgn = S === 'left' ? 1 : -1, w = touchW;
  const head = h.getNormalizedBoneNode('head'), shoulder = h.getNormalizedBoneNode(S + 'Shoulder');
  const up = h.getNormalizedBoneNode(S + 'UpperArm'), lo = h.getNormalizedBoneNode(S + 'LowerArm'), hand = h.getNormalizedBoneNode(S + 'Hand');
  // the touch is drawn on top of the tracked pose for this frame only; saved values are put back after drawing
  const saved = [head, shoulder, up, lo, hand].filter(Boolean).map((nd) => [nd, nd.quaternion.clone()]);
  for (const f of ['Index', 'Middle', 'Ring', 'Little']) for (const sg of ['Proximal', 'Intermediate', 'Distal']) {
    const nd = h.getNormalizedBoneNode(S + f + sg); if (nd) saved.push([nd, nd.quaternion.clone()]);
  }
  // help him reach (his arms are short for his big head): lean the head into the finger, bring the shoulder forward
  const front = !touchPart.endsWith('Ear');
  if (front) head.quaternion.multiply(axisQ(1, 0, 0, w * 0.06));
  else head.quaternion.multiply(axisQ(0, 0, 1, (touchPart.startsWith(S) ? -1 : 1) * sgn * w * 0.08));
  if (shoulder) shoulder.quaternion.multiply(axisQ(0, 1, 0, -sgn * w * 0.35)).multiply(axisQ(0, 0, 1, sgn * w * 0.2));
  // full pointing finger first (it changes where the fingertip is)
  const fingerQ = [];
  for (const [f, segs] of [['Index', [0, 0, 0]], ['Middle', [1.4, 1.5, 1]], ['Ring', [1.4, 1.5, 1]], ['Little', [1.4, 1.5, 1]]]) {
    ['Proximal', 'Intermediate', 'Distal'].forEach((sg, k) => {
      const nd = h.getNormalizedBoneNode(S + f + sg); if (nd) { const q = axisQ(0, 0, 1, -sgn * segs[k]); fingerQ.push([nd, q]); nd.quaternion.copy(q); }
    });
  }
  const base = [up, lo, hand].map((nd) => nd.quaternion.clone());
  vrm.scene.updateMatrixWorld(true);
  const tgt = head.localToWorld(touchRig.off[touchPart].clone());
  const { a, b } = touchRig.arm[S];
  const d2n = h.getNormalizedBoneNode(S + 'IndexDistal'), d1n = h.getNormalizedBoneNode(S + 'IndexIntermediate');
  const tipNow = () => { vrm.scene.updateMatrixWorld(true); const p2 = d2n.getWorldPosition(new THREE.Vector3()), p1 = d1n.getWorldPosition(new THREE.Vector3()); return p2.clone().add(p2.sub(p1)); };
  const a0 = new THREE.Vector3(sgn, 0, 0), n0 = new THREE.Vector3().crossVectors(a0, new THREE.Vector3(0, 0, 1)).normalize();
  const R0 = new THREE.Matrix4().makeBasis(a0, n0, new THREE.Vector3().crossVectors(a0, n0)).transpose();
  const solveArm = (aim) => {
    const Sp = up.getWorldPosition(new THREE.Vector3());
    const d = aim.clone().sub(Sp); const dist = Math.min(Math.max(d.length(), 1e-3), (a + b) * 0.999); const dn = d.normalize();
    const pole = new THREE.Vector3(sgn * 0.7, -0.6, 0.3).normalize(); // elbow: down, out, a bit forward
    const pp = pole.sub(dn.clone().multiplyScalar(pole.dot(dn))).normalize();
    const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist))), sinA = Math.sqrt(1 - cosA * cosA);
    const E = Sp.clone().add(dn.clone().multiplyScalar(a * cosA)).add(pp.clone().multiplyScalar(a * sinA));
    const tip = Sp.clone().add(dn.clone().multiplyScalar(dist));
    const aU = E.clone().sub(Sp).normalize(), aL = tip.clone().sub(E).normalize();
    let n = new THREE.Vector3().crossVectors(aU, aL);
    if (n.lengthSq() < 1e-8) n = new THREE.Vector3().crossVectors(aU, pp); n.normalize();
    const M = new THREE.Matrix4().makeBasis(aU, n, new THREE.Vector3().crossVectors(aU, n));
    const Uw = new THREE.Quaternion().setFromRotationMatrix(M.multiply(R0));
    const bend = Math.acos(Math.min(1, Math.max(-1, aU.dot(aL))));
    let Ll = new THREE.Quaternion().setFromAxisAngle(n0, bend);
    if (a0.clone().applyQuaternion(Ll).z < 0) Ll = new THREE.Quaternion().setFromAxisAngle(n0, -bend);
    up.parent.getWorldQuaternion(_q);
    up.quaternion.copy(_q.invert().multiply(Uw)); lo.quaternion.copy(Ll); hand.quaternion.identity();
  };
  // aim, look where the fingertip really landed, correct the aim, repeat (the hand isn't perfectly in line with the arm)
  const aim = tgt.clone();
  for (let it = 0; it < 4; it++) { solveArm(aim); aim.add(tgt.clone().sub(tipNow())); }
  solveArm(aim);
  touchGap = tipNow().distanceTo(tgt);
  // blend from the tracked pose by the touch strength
  const full = [up, lo, hand].map((nd) => nd.quaternion.clone());
  [up, lo, hand].forEach((nd, i) => nd.quaternion.copy(base[i]).slerp(full[i], w));
  for (const [nd, q] of fingerQ) nd.quaternion.copy(q); // (finger values are blended below)
  for (const [nd, q0] of saved) if (fingerQ.some(([n2]) => n2 === nd)) nd.quaternion.copy(q0).slerp(fingerQ.find(([n2]) => n2 === nd)[1], w);
  return saved;
}
// ---------- place Dai's hands where the parent's hands are, relative to the body ----------
// The controller sends wrist/elbow positions measured in the parent's shoulder widths. Using Dai's
// own shoulder width puts a hand that is beside the parent's face beside HIS face, even though his
// arms are much shorter. Elbows bend the same way the parent's do.
const RETARGET = 1.0;   // 1 = full position-based arms, 0 = angle copy only
function solveTwoBone(S, wristTarget, elbowHint) {
  const h = vrm.humanoid, sgn = S === 'left' ? 1 : -1;
  const up = h.getNormalizedBoneNode(S + 'UpperArm'), lo = h.getNormalizedBoneNode(S + 'LowerArm');
  const Sp = up.getWorldPosition(new THREE.Vector3());
  const { a, b } = guardRig.arm[S];
  const d = wristTarget.clone().sub(Sp); const dist = Math.min(Math.max(d.length(), 0.02), (a + b) * 0.999); const dn = d.normalize();
  let pp = elbowHint.clone(); pp.sub(dn.clone().multiplyScalar(pp.dot(dn)));
  if (pp.lengthSq() < 1e-6) pp.set(sgn * 0.5, -0.8, 0.2); pp.normalize();
  const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist))), sinA = Math.sqrt(1 - cosA * cosA);
  const En = Sp.clone().add(dn.clone().multiplyScalar(a * cosA)).add(pp.multiplyScalar(a * sinA));
  const aU = En.clone().sub(Sp).normalize(), aL = Sp.clone().add(dn.clone().multiplyScalar(dist)).sub(En).normalize();
  const a0 = new THREE.Vector3(sgn, 0, 0), n0 = new THREE.Vector3().crossVectors(a0, new THREE.Vector3(0, 0, 1)).normalize();
  let n = new THREE.Vector3().crossVectors(aU, aL); if (n.lengthSq() < 1e-8) n = n0.clone().applyQuaternion(new THREE.Quaternion().setFromUnitVectors(a0, aU)); n.normalize();
  const M = new THREE.Matrix4().makeBasis(aU, n, new THREE.Vector3().crossVectors(aU, n));
  const R0 = new THREE.Matrix4().makeBasis(a0, n0, new THREE.Vector3().crossVectors(a0, n0)).transpose();
  const Uw = new THREE.Quaternion().setFromRotationMatrix(M.multiply(R0));
  const bend = Math.acos(Math.min(1, Math.max(-1, aU.dot(aL))));
  let Ll = new THREE.Quaternion().setFromAxisAngle(n0, bend);
  if (a0.clone().applyQuaternion(Ll).z < 0) Ll = new THREE.Quaternion().setFromAxisAngle(n0, -bend);
  const Ul = up.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(Uw);
  return { up, lo, Ul, Ll };
}
let daiShoulderW = 0, daiTorso = 0, daiHead = 0, clapW = 0; const gW = {}, twW = {}, twV = {}, tgPrev = {};
function retargetArms(dt) {
  clapW = 0;
  const P = target.armPos; if (!P || RETARGET <= 0) return [];
  if (!guardRig) initGuard();
  const h = vrm.humanoid, saved = [];
  vrm.scene.updateMatrixWorld(true);
  if (!daiShoulderW) {
    const wp = (n) => h.getNormalizedBoneNode(n).getWorldPosition(new THREE.Vector3());
    daiShoulderW = wp('leftUpperArm').distanceTo(wp('rightUpperArm'));
    daiTorso = (wp('leftUpperArm').y - wp('leftUpperLeg').y) / daiShoulderW; // in shoulder widths
    daiHead = (FACE_PTS.nose[1] - wp('leftUpperArm').y) / daiShoulderW;       // nose above the shoulders
  }
  const tg = {};
  for (const S of ['left', 'right']) {
    if (!P[S] || !P[S].w) continue;
    const up = h.getNormalizedBoneNode(S + 'UpperArm');
    const Sp = up.getWorldPosition(new THREE.Vector3());
    const { a, b } = guardRig.arm[S];
    const L = a + b, w = P[S].w;
    const ext = Math.min(1, Math.max(0.25, P[S].ext ?? 1)), reach = L * ext;
    // the hand's spot as seen from the front, in ARM lengths: Dai's arm makes the same shape as the parent's
    // (same angles, same elbow bend), just shorter. (v24 copied the spot in shoulder widths and stretched
    // raised hands by head size: his short arms over-reached, shot up and twisted round behind his head.)
    const al = P[S].al || 1.5;
    let dx = (w[0] / al) * L, dy = (w[1] / al) * L;
    let pl = Math.hypot(dx, dy);
    // never farther from the shoulder than the parent's arm is stretched (keeps the elbow bent the same)
    const maxPl = Math.min(L * 0.97, reach * 0.995);
    if (pl > maxPl) { dx *= maxPl / pl; dy *= maxPl / pl; pl = maxPl; }
    let dz = Math.sqrt(Math.max(0, reach * reach - pl * pl));
    // only as far forward as the parent's hand really is in front of the shoulder (hanging arms stay at the sides)
    dz = Math.min(dz, reach * Math.min(1, Math.max(0.15, (w[2] + 0.15) / 0.8)));
    tg[S] = { pos: Sp.clone().add(new THREE.Vector3(dx, dy, dz)), e: new THREE.Vector3(P[S].e[0], P[S].e[1], P[S].e[2] * 0.35) };
    // a real hand can't move faster than ~12 arm lengths a second (fast waving reaches ~8): a single bad tracker frame
    // (arm thrown behind the shoulder and back, ~70 arm lengths a second) is cut down to that instead of flinging the arm
    const rel = tg[S].pos.clone().sub(Sp), prv = tgPrev[S];
    if (prv) { const step = rel.clone().sub(prv), mx = L * 12 * Math.min(dt || 0.016, 0.05); if (step.length() > mx) rel.copy(prv).add(step.setLength(mx)); tg[S].pos.copy(Sp).add(rel); }
    tgPrev[S] = rel.clone();
  }
  // clap: when the parent's wrists come together, Dai's hands meet in the middle, palm to palm
  // (his arms are shorter, so on their own they stop a little short of each other)
  if (tg.left && tg.right && P.clap != null) {
    const w = Math.min(1, Math.max(0, (0.6 - P.clap) / 0.25));
    clapW = w;
    if (w > 0) {
      const mid = tg.left.pos.clone().add(tg.right.pos).multiplyScalar(0.5);
      // meet in front of his round tummy/chest (otherwise the body pushes the hands apart again)
      const chest = vrm.humanoid.getNormalizedBoneNode('chest') || vrm.humanoid.getNormalizedBoneNode('spine');
      const front = chest.getWorldPosition(new THREE.Vector3()).z + PROFILE.clapFront;
      mid.z = Math.max(mid.z, front);
      const gap = PROFILE.clapGap; // keeps the two hand centres ~3 cm apart: palms touch, no overlap
      tg.left.pos.lerp(mid.clone().add(new THREE.Vector3(gap, 0, 0)), w);
      tg.right.pos.lerp(mid.clone().add(new THREE.Vector3(-gap, 0, 0)), w);
    }
  }
  for (const S of ['left', 'right']) {
    if (!tg[S]) continue;
    const r = solveTwoBone(S, tg[S].pos, tg[S].e);
    saved.push([r.up, r.up.quaternion.clone()], [r.lo, r.lo.quaternion.clone()]);
    // no extra turn on the forearm: without twist bones the skin wrings like a towel at the wrist
    r.up.quaternion.slerp(r.Ul, RETARGET); r.lo.quaternion.slerp(r.Ll, RETARGET);
    // palm direction: keep the forearm's half of the tracked hand twist (the solver splits the twist between forearm
    // and wrist). Dropping it left palms facing sideways when the parent's palms faced the camera.
    {
      const tw = P[S].tw;
      twW[S] = (twW[S] || 0) + ((tw != null ? 1 : 0) - (twW[S] || 0)) * (1 - Math.exp(-(dt || 0.016) * 8));
      if (tw != null) twV[S] = tw;
      // (a heart or thumbs-up sets the hand's own angle below, so the forearm turn fades out then: no wrung wrist)
      if (twW[S] > 0.01 && twV[S]) r.lo.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), twV[S] * twW[S] * (1 - (gW[S] || 0))));
    }
    // thumbs-up and finger heart: show the shape clearly from the front (thumb side up, curled fingers
    // toward the camera), the way people hold them out to someone. The tracked wrist angle is too rough
    // for these small shapes: a little turn hides the thumb behind the fingers.
    const gs = target.g && target.g[S];
    const want = gs === 'thumbsup' || gs === 'heart' ? 1 : 0;
    gW[S] = (gW[S] || 0) + (want - (gW[S] || 0)) * (1 - Math.exp(-(dt || 0.016) * 12));
    if (gW[S] > 0.01 && clapW < 0.3) {
      const hand = h.getNormalizedBoneNode(S + 'Hand'); saved.push([hand, hand.quaternion.clone()]);
      vrm.scene.updateMatrixWorld(true);
      const Lw = r.lo.getWorldQuaternion(new THREE.Quaternion());
      const sg = S === 'left' ? 1 : -1;
      const fW = new THREE.Vector3(-sg * 0.45, -0.1, 1).normalize();          // curled fingers: toward the camera, a bit inward
      const zW = new THREE.Vector3(0, 1, 0); zW.sub(fW.clone().multiplyScalar(zW.dot(fW))).normalize(); // thumb side: up
      const xW = fW.clone().multiplyScalar(sg), yW = new THREE.Vector3().crossVectors(zW, xW);
      const Hw = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xW, yW, zW));
      hand.quaternion.slerp(Lw.clone().invert().multiply(Hw), gW[S] * (1 - clapW));
    }
    if (clapW > 0) { // turn the palms to face each other, so the hands meet palm to palm instead of overlapping
      const hand = h.getNormalizedBoneNode(S + 'Hand'); saved.push([hand, hand.quaternion.clone()]);
      vrm.scene.updateMatrixWorld(true);
      const Lw = r.lo.getWorldQuaternion(new THREE.Quaternion());
      const sg = S === 'left' ? 1 : -1;
      const f = new THREE.Vector3(sg, 0, 0).applyQuaternion(Lw);           // keep the fingers along the forearm
      const n = new THREE.Vector3(-sg, 0, 0); n.sub(f.clone().multiplyScalar(n.dot(f))).normalize(); // palm toward the middle
      const M = new THREE.Matrix4().makeBasis(f, n, new THREE.Vector3().crossVectors(f, n));
      const f0 = new THREE.Vector3(sg, 0, 0), n0 = new THREE.Vector3(0, -1, 0);
      const R0 = new THREE.Matrix4().makeBasis(f0, n0, new THREE.Vector3().crossVectors(f0, n0)).transpose();
      const Hw = new THREE.Quaternion().setFromRotationMatrix(M.multiply(R0));
      hand.quaternion.slerp(Lw.clone().invert().multiply(Hw), clapW);
      for (const fn of ['Thumb', 'Index', 'Middle', 'Ring', 'Little']) for (const sg2 of (fn === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'])) {
        const nd = h.getNormalizedBoneNode(S + fn + sg2); if (!nd) continue;
        saved.push([nd, nd.quaternion.clone()]); nd.quaternion.slerp(new THREE.Quaternion(), clapW); // flat hands, palm to palm
      }
    }
  }
  return saved;
}

// ---------- clothing correctives ----------
// A character can carry extra shapes for its clothes (lion: "armsUpLeft"/"armsUpRight", the shirt re-draped in
// Style3D with the arms raised). The clothes were draped with the arms down (A-pose, ~46° below level); as an arm
// rises from there to level (T-pose) its shape fades in, so the sides don't balloon out into "wings".
let corrMeshes = null;
const _ca = new THREE.Vector3(), _cb = new THREE.Vector3();
function updateCorrectives() {
  if (corrMeshes === null) {
    corrMeshes = [];
    vrm.scene.traverse((o) => { if (o.morphTargetDictionary && ('armsUpLeft' in o.morphTargetDictionary || 'armsUpRight' in o.morphTargetDictionary)) corrMeshes.push(o); });
  }
  if (!corrMeshes.length) return;
  const h = vrm.humanoid;
  for (const [S, key] of [['left', 'armsUpLeft'], ['right', 'armsUpRight']]) {
    const lo = h.getRawBoneNode(S + 'LowerArm'); lo.updateWorldMatrix(true, false); // only this arm's chain, not the whole scene
    h.getRawBoneNode(S + 'UpperArm').getWorldPosition(_ca); lo.getWorldPosition(_cb);
    const el = Math.asin(Math.max(-1, Math.min(1, _cb.sub(_ca).normalize().y))); // arm angle above level (radians)
    let w = Math.max(0, Math.min(1, (el + 0.81) / 0.81)); w = w * w * (3 - 2 * w);   // 0 at A-pose (-46°) .. 1 at level and above
    for (const m of corrMeshes) { const i = m.morphTargetDictionary[key]; if (i != null) m.morphTargetInfluences[i] = w; }
  }
}

// ---------- keep hands and elbows out of the head and body ----------
// Dai is shaped differently from a person (big head, round body), so copied arm angles can push a
// hand into him. Simple egg shapes around his head and chest push the elbow and wrist back out.
let guardRig = null;
function initGuard() {
  const h = vrm.humanoid; vrm.scene.updateMatrixWorld(true);
  const wp = (n) => h.getNormalizedBoneNode(n).getWorldPosition(new THREE.Vector3());
  const chestBone = h.getNormalizedBoneNode('chest') ? 'chest' : 'spine';
  guardRig = {
    shapes: [
      { bone: 'head', c: new THREE.Vector3(...PROFILE.head.c).sub(wp('head')), r: new THREE.Vector3(...PROFILE.head.r) },
      { bone: chestBone, c: new THREE.Vector3(...PROFILE.chest.c).sub(wp(chestBone)), r: new THREE.Vector3(...PROFILE.chest.r) },
    ],
    arm: Object.fromEntries(['left', 'right'].map((S) => [S, { a: wp(S + 'UpperArm').distanceTo(wp(S + 'LowerArm')), b: wp(S + 'LowerArm').distanceTo(wp(S + 'Hand')) }])),
  };
}
// returns the point moved to the outside of the shapes it is in (or null if it is outside all of them)
function pushOut(p, skipHead) {
  let moved = null;
  for (const sh of guardRig.shapes) {
    if (skipHead && sh.bone === 'head') continue;
    const node = vrm.humanoid.getNormalizedBoneNode(sh.bone);
    const l = node.worldToLocal((moved || p).clone()).sub(sh.c);
    const k = (l.x / sh.r.x) ** 2 + (l.y / sh.r.y) ** 2 + (l.z / sh.r.z) ** 2;
    if (k >= 1) continue;
    if (l.lengthSq() < 1e-8) l.set(0, 0, 1);
    l.multiplyScalar(1 / Math.sqrt(Math.max(k, 1e-6)));
    moved = node.localToWorld(l.add(sh.c));
  }
  return moved;
}
function guardArms(touchingHand) {
  if (!guardRig) initGuard();
  const h = vrm.humanoid, saved = [];
  for (const S of ['left', 'right']) {
    const sgn = S === 'left' ? 1 : -1;
    const up = h.getNormalizedBoneNode(S + 'UpperArm'), lo = h.getNormalizedBoneNode(S + 'LowerArm'), hand = h.getNormalizedBoneNode(S + 'Hand');
    const skipHead = touchingHand === S; // the touching hand is placed on the face on purpose
    vrm.scene.updateMatrixWorld(true);
    const Sp = up.getWorldPosition(new THREE.Vector3());
    let E = lo.getWorldPosition(new THREE.Vector3());
    const E2 = clapW > 0.3 ? null : pushOut(E, false); // while clapping the elbows tuck in by the sides: leave them
    if (E2) { // swing the upper arm so the elbow comes out
      saved.push([up, up.quaternion.clone()], [lo, lo.quaternion.clone()]);
      const dq = new THREE.Quaternion().setFromUnitVectors(E.clone().sub(Sp).normalize(), E2.clone().sub(Sp).normalize());
      const Uw = up.getWorldQuaternion(new THREE.Quaternion()).premultiply(dq);
      up.quaternion.copy(up.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(Uw));
      vrm.scene.updateMatrixWorld(true); E = lo.getWorldPosition(new THREE.Vector3());
    }
    const W = hand.getWorldPosition(new THREE.Vector3());
    const W2 = pushOut(W, skipHead || clapW > 0.3); // clapping in front of the chin: let the hands meet
    if (!W2) continue;
    if (!E2) saved.push([up, up.quaternion.clone()], [lo, lo.quaternion.clone()]);
    // two-bone reach for the pushed-out wrist, keeping the elbow on the side it already was
    const { a, b } = guardRig.arm[S];
    const d = W2.clone().sub(Sp); const dist = Math.min(Math.max(d.length(), 1e-3), (a + b) * 0.999); const dn = d.normalize();
    let pp = E.clone().sub(Sp); pp.sub(dn.clone().multiplyScalar(pp.dot(dn)));
    if (pp.lengthSq() < 1e-8) pp.set(sgn * 0.7, -0.6, 0.3); pp.normalize();
    const cosA = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist))), sinA = Math.sqrt(1 - cosA * cosA);
    const En = Sp.clone().add(dn.clone().multiplyScalar(a * cosA)).add(pp.multiplyScalar(a * sinA));
    const aU = En.clone().sub(Sp).normalize(), aL = Sp.clone().add(dn.clone().multiplyScalar(dist)).sub(En).normalize();
    const a0 = new THREE.Vector3(sgn, 0, 0), n0 = new THREE.Vector3().crossVectors(a0, new THREE.Vector3(0, 0, 1)).normalize();
    let n = new THREE.Vector3().crossVectors(aU, aL); if (n.lengthSq() < 1e-8) n = n0.clone(); n.normalize();
    const M = new THREE.Matrix4().makeBasis(aU, n, new THREE.Vector3().crossVectors(aU, n));
    const R0 = new THREE.Matrix4().makeBasis(a0, n0, new THREE.Vector3().crossVectors(a0, n0)).transpose();
    const Uw = new THREE.Quaternion().setFromRotationMatrix(M.multiply(R0));
    const bend = Math.acos(Math.min(1, Math.max(-1, aU.dot(aL))));
    let Ll = new THREE.Quaternion().setFromAxisAngle(n0, bend);
    if (a0.clone().applyQuaternion(Ll).z < 0) Ll = new THREE.Quaternion().setFromAxisAngle(n0, -bend);
    up.quaternion.copy(up.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(Uw));
    lo.quaternion.copy(Ll);
  }
  return saved;
}
window.__guardTest = () => { vrm.scene.updateMatrixWorld(true); const h = vrm.humanoid; const r = {};
  for (const S of ['left', 'right']) { r[S] = { wristInside: !!pushOut(h.getNormalizedBoneNode(S + 'Hand').getWorldPosition(new THREE.Vector3()), false), elbowInside: !!pushOut(h.getNormalizedBoneNode(S + 'LowerArm').getWorldPosition(new THREE.Vector3()), false) }; }
  return r; };

window.__touchTest = () => ({ part: touchPart, hand: touchHand, w: +touchW.toFixed(2), gap_cm: +(touchGap * 100).toFixed(1) });

// ---------- little hearts float up from a finger-heart 🫰 ----------
const hearts = [];
const emojiTex = {}, heartCool = { left: 0, right: 0 }, thumbCool = { left: 0, right: 0 };
function emojiSprite(ch) {
  if (!emojiTex[ch]) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
    g.font = '100px serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(ch, 64, 70);
    emojiTex[ch] = new THREE.CanvasTexture(c); emojiTex[ch].colorSpace = THREE.SRGBColorSpace;
  }
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: emojiTex[ch], transparent: true, depthTest: false }));
}
const heartSprite = () => emojiSprite('❤️');
function updateHearts(dt) {
  if (vrm && target.g) for (const S of ['left', 'right']) {
    heartCool[S] -= dt;
    if (target.g[S] === 'heart' && !target.touch && heartCool[S] <= 0) { // no hearts while a finger is on the face
      heartCool[S] = 0.35;
      const sp = heartSprite(); sp.renderOrder = 11;
      vrm.humanoid.getRawBoneNode(S + 'IndexIntermediate').getWorldPosition(sp.position);
      sp.position.z += 0.03; sp.userData = { life: 0, vx: (Math.random() - 0.5) * 0.05 };
      scene.add(sp); hearts.push(sp);
    }
    // thumbs-up 👍: little thumbs float up from the thumb, a bit slower than the hearts
    thumbCool[S] -= dt;
    if (target.g[S] === 'thumbsup' && !target.touch && thumbCool[S] <= 0) {
      thumbCool[S] = 0.5;
      const sp = emojiSprite('👍'); sp.renderOrder = 11;
      vrm.humanoid.getRawBoneNode(S + 'ThumbDistal').getWorldPosition(sp.position);
      sp.position.z += 0.03; sp.userData = { life: 0, vx: (Math.random() - 0.5) * 0.05 };
      scene.add(sp); hearts.push(sp);
    }
  }
  for (let i = hearts.length - 1; i >= 0; i--) {
    const sp = hearts[i]; sp.userData.life += dt;
    const k = sp.userData.life;
    sp.position.y += dt * 0.12; sp.position.x += sp.userData.vx * dt;
    sp.scale.setScalar(0.03 + Math.min(k, 0.3) * 0.15);
    sp.material.opacity = Math.max(0, 1 - k / 1.4);
    if (k > 1.4) { scene.remove(sp); sp.material.dispose(); hearts.splice(i, 1); }
  }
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
    const s = 1 - Math.exp(-dt * 25); // light easing (the filter + buffer already smooth); fast enough for waving

    // bones: controller target if present, otherwise idle
    const h = vrm.humanoid;
    if (!hipsRest) { vrm.update(0); hipsRest = h.getNormalizedBoneNode('hips').position.clone(); footRestY = footY(); }
    if (live) for (const k in target.bones) touched.add(k);
    const names = new Set([...Object.keys(id.bones), ...touched, 'rightLowerArm', 'rightHand']);
    for (const name of names) {
      const node = h.getNormalizedBoneNode(name);
      if (!node) continue;
      if (LOWER.has(name)) { node.quaternion.slerp(q.identity(), 1 - Math.exp(-dt * 8)); continue; } // below the waist: still
      if (live && target.bones[name]) q.fromArray(target.bones[name]);
      else if (id.bones[name]) q.copy(id.bones[name]);
      else q.identity();
      // keyboard wave test
      if (!live && keyTest.wave) {
        if (name === 'rightUpperArm') q.setFromEuler(new THREE.Euler(0, 0, -0.25));
        if (name === 'rightLowerArm') q.setFromEuler(new THREE.Euler(0, 0, -1.1 + Math.sin(t * 9) * 0.35));
      }
      // the hips don't turn any more, so the spine takes over the parent's lean
      if (name === 'spine' && live && target.bones.hips) q.premultiply(qh.fromArray(target.bones.hips));
      // a hand/finger the tracker lost goes back to rest gently (snapping back and forth looked like jitter)
      const lost = live && !target.bones[name] && /Hand|Thumb|Index|Middle|Ring|Little/.test(name);
      node.quaternion.slerp(q, lost ? 1 - Math.exp(-dt * 3) : live ? s : 1 - Math.exp(-dt * 8));
    }
    let touchSaved = [];
    const realArmPos = target.armPos;
    if (live) target.armPos = presentArms(target.armPos, dt); // Dai lifts the item up to show it while he talks
    if (live) touchSaved = touchSaved.concat(retargetArms(dt));
    target.armPos = realArmPos;
    touchSaved = touchSaved.concat(gripHand());
    if (live) touchSaved = touchSaved.concat(applyTouch(dt)); else touchW = 0;
    // order matters: saved values are restored in reverse so the original tracked pose comes back
    touchSaved = touchSaved.concat(guardArms(touchW > 0.3 ? touchHand : null));
    if (window.__armLog && live && daiShoulderW) { // test recording (replay page only)
      vrm.scene.updateMatrixWorld(true);
      const wp = (n) => h.getNormalizedBoneNode(n).getWorldPosition(new THREE.Vector3());
      const rec = { t: window.__replayT, g: target.g, kh: target.armPos && target.armPos.head };
      for (const S of ['left', 'right']) {
        const sh = wp(S + 'UpperArm'), hd = wp(S + 'Hand'), el = wp(S + 'LowerArm');
        const th = wp(S + 'ThumbDistal').sub(hd).normalize(), ix = wp(S + 'IndexProximal').sub(hd).normalize();
        const r3 = (v) => [v.x, v.y, v.z].map((n) => Math.round(n * 100) / 100);
        rec[S] = { hand: r3(hd.sub(sh).divideScalar(daiShoulderW)), elbow: r3(el.sub(sh).divideScalar(daiShoulderW)), thumb: r3(th), index: r3(ix),
          w: target.armPos && target.armPos[S] ? target.armPos[S].w : null };
      }
      for (const S of ['left', 'right']) { const hp = wp(S + 'UpperLeg'), ft = wp(S + 'Foot'); rec[S].foot = [ft.x - hp.x, ft.y - hp.y, ft.z - hp.z].map((n) => Math.round(n / daiShoulderW * 100) / 100); }
      window.__armLog.push(rec);
    }
    const hips = h.getNormalizedBoneNode('hips');
    const tgt = [0, 0, 0]; // lesson: no stepping sideways or crouching
    hips.position.x += (hipsRest.x + (tgt[0] || 0) - hips.position.x) * s;
    hips.position.z += (hipsRest.z + (tgt[2] || 0) - hips.position.z) * s;
    hips.position.y = hipsRest.y + hipsDropY;

    // expressions
    const em = vrm.expressionManager;
    for (const n of EXPRS) {
      let v = 0;
      if (live && target.expr[n] != null) v = target.expr[n];
      if (n === 'blink') v = Math.max(v, id.expr.blink); // auto-blink always runs; tracked blinks are full closes only
      if (keyTest.expr[n]) v = 1;
      if (speaking) { if (n in speechMouth) v = speechMouth[n]; if (n === 'happy') v = Math.max(v, 0.35); } // his own voice moves his mouth
      if (n === 'mouthSmile') v = Math.max(v, SMILE); // lesson: always a friendly smile
      const c = cur.expr[n] || 0;
      cur.expr[n] = c + (v - c) * (live ? 1 - Math.exp(-dt * 25) : 1 - Math.exp(-dt * 14));
      if (em.getExpression(n)) em.setValue(n, cur.expr[n]);
    }

    // eyes
    const L = keyTest.look || (live && target.look ? target.look : id.look);
    cur.look[0] += (L[0] - cur.look[0]) * (1 - Math.exp(-dt * 20));
    cur.look[1] += (L[1] - cur.look[1]) * (1 - Math.exp(-dt * 20));
    // Dai's eyeballs only have eye-white painted in the middle: past ~9° the painted lid/skin edge shows, so keep the gaze small
    if (vrm.lookAt) { vrm.lookAt.yaw = 0; vrm.lookAt.pitch = 0; } // eyes stay looking straight ahead (blinks only)

    vrm.update(dt);
    for (const [nd, q0] of touchSaved.reverse()) nd.quaternion.copy(q0); // tracked pose stays clean for the next frame
    updateCorrectives(); // clothes re-drape for raised arms (uses the pose just drawn)
    // keep the lowest foot on the floor: bending knees lowers the body instead of sinking the feet
    const err = footRestY - footY();
    hipsDropY = Math.max(-0.45, Math.min(0.05, hipsDropY + err * 0.5));
  }
  updateSpeech();
  placeProp(dt);
  updateBig(dt, clock.elapsedTime);
  placeCaption();
  updateHearts(dt);
  renderer.render(scene, camera);
}
tick();

// ---------- fullscreen ----------
$('full').onclick = () => {
  const el = document.documentElement;
  (el.requestFullscreen || el.webkitRequestFullscreen || (() => {})).call(el);
};
if ($('join-url')) $('join-url').textContent = location.href.replace(/lesson-stage\.html.*$/, 'lesson-controller.html');
