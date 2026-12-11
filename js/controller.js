// Controller (phone / iPad / laptop): camera tracking -> motion data -> Stage.
import { FilesetResolver, FaceLandmarker, PoseLandmarker, HandLandmarker } from '../lib/mediapipe/vision_bundle.mjs';
import * as THREE from 'three';
import { joinStage } from './link.js?v=15';
import { solveFace, solveBody, VoiceMouth, PointFilter } from './solver.js?v=15';
import { TOPICS, HOLDABLE, LANGS, loadWords, label } from './items.js?v=15';
import { ART } from './art.js?v=15';

const $ = (id) => document.getElementById(id);
const video = $('cam'), overlay = $('overlay'), ctx2d = overlay.getContext('2d');

let conn = null, mode = 'face', mirror = true, running = false;
let face = null, pose = null, hand = null, voice = null, stream = null;
let lastSend = 0, frameN = 0, lastHands = [];
// smoothing filters (One Euro) for the tracked points
// stronger smoothing on the body (low cut-off when still, opens up for fast moves)
const fWorld = new PointFilter(1.0, 6.0), fImg = new PointFilter(1.2, 6.0), fHands = [new PointFilter(1.2, 6.0), new PointFilter(1.2, 6.0)]; // calm when still, lets a 2-3 Hz wave through
const fHandsImg = [new PointFilter(1.2, 6), new PointFilter(1.2, 6)];
let hold = null, shown = null; // which character hand holds the item; the word on screen
let lastGestures = {}, lastFace = null;
const fHead = new PointFilter(0.6, 0.4); // steadies the head nod/tilt
let accurate = true;
let baseline = null, calib = null; // relaxed-face values for this parent (glasses etc.)
try { baseline = JSON.parse(localStorage.getItem('tw_face_baseline') || 'null'); } catch (e) {}

// ---------- UI ----------
function setStatus(t, on) { $('status').textContent = t; $('status').className = 'status' + (on ? ' on' : ''); }
function setMode(m) {
  mode = m;
  document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === m));
  $('hint').textContent = m === 'face'
    ? 'Hold the camera close to your face. Your expressions, eyes and mouth move the character.'
    : 'Stand back so the camera sees you from head to feet. Dai always faces the screen: arms, hands, fingers, leaning, crouching and stepping sideways follow you, and your face and voice move his face. Pick a picture below and Dai holds it up.';
  $('calib').classList.toggle('hide', m !== 'face');
  $('accwrap').classList.toggle('hide', m !== 'body');
  $('items').classList.toggle('hide', m !== 'body');
  fWorld.reset(); fImg.reset(); fHands.forEach((f) => f.reset()); fHandsImg.forEach((f) => f.reset());
  send({ t: 'mode', mode: m });
  // the camera and microphone stay on: switching mode only changes what is tracked
}
document.querySelectorAll('[data-mode]').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
$('calib').onclick = () => {
  if (!running) { $('track').textContent = 'Start the camera first'; return; }
  calib = { sums: {}, n: 0, until: performance.now() + 2000 };
  $('calib').textContent = 'Keep a relaxed face… 2 s';
};
$('accurate').onchange = async (e) => {
  accurate = e.target.checked;
  if (!pose) return;
  $('track').textContent = 'Switching body model…';
  const old = pose; pose = null;
  pose = await make(PoseLandmarker, accurate ? 'pose_landmarker_full.task' : 'pose_landmarker_lite.task', { numPoses: 1 });
  old.close();
};
$('mirror').onchange = (e) => { mirror = e.target.checked; };

$('code').addEventListener('input', (e) => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4); });
$('connect').onclick = () => {
  const code = $('code').value;
  if (code.length !== 4) { setStatus('Type the 4-digit code shown on the big screen'); return; }
  setStatus('Connecting…');
  const link = joinStage(code, {
    onOpen: () => {
      conn = link; $('joinbox').classList.add('done'); send({ t: 'mode', mode });
      const show = () => setStatus('Connected to screen ' + code + (link.route === 'relay' ? ' (via relay)' : ' (direct)'), true);
      show(); setTimeout(show, 3000); // route may upgrade to direct a moment later
    },
    onClose: () => { conn = null; setStatus('Disconnected. Type the code again.'); $('joinbox').classList.remove('done'); },
    onError: (e) => { if (!conn) setStatus(e && e.type === 'no-screen' ? 'No screen found with that code. Check the number on the TV and that both have internet.' : 'Connection problem: ' + (e && e.type || e)); },
  });
};
$('start').onclick = async () => {
  $('start').disabled = true; $('start').textContent = 'Starting…';
  try { await loadModels(); await startCamera(); $('start').classList.add('hide'); }
  catch (e) { console.error(e); $('start').disabled = false; $('start').textContent = 'Start camera'; $('loadmsg').textContent = 'Camera problem: ' + (e.name || '') + ' ' + (e.message || ''); }
};

const SOLO = document.body.dataset.solo === '1';
function send(obj) {
  if (SOLO) { if (window.__stageHandle) window.__stageHandle(obj); return; } // same device: straight to the character
  if (conn && conn.open) { try { conn.send(obj); } catch (e) {} }
}

// ---------- tracking models ----------
async function make(Task, file, extra) {
  const fs = await FilesetResolver.forVisionTasks(new URL('../lib/mediapipe/wasm', import.meta.url).href);
  const opts = (delegate) => ({ baseOptions: { modelAssetPath: new URL('../models/' + file, import.meta.url).href, delegate }, runningMode: 'VIDEO', ...extra });
  try { return await Task.createFromOptions(fs, opts('GPU')); }
  catch (e) { console.warn('GPU failed, using CPU', e); return await Task.createFromOptions(fs, opts('CPU')); }
}
async function loadModels() {
  $('loadmsg').textContent = 'Loading tracking (first time can take a few seconds)…';
  [face, pose, hand] = await Promise.all([
    make(FaceLandmarker, 'face_landmarker.task', { numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true }),
    make(PoseLandmarker, accurate ? 'pose_landmarker_full.task' : 'pose_landmarker_lite.task', { numPoses: 1 }),
    make(HandLandmarker, 'hand_landmarker.task', { numHands: 2 }),
  ]);
  $('loadmsg').textContent = '';
}

// ---------- camera ----------
async function startCamera() {
  if (stream) return;
  const video = { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } };
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try { stream = await navigator.mediaDevices.getUserMedia({ video, audio }); }
  catch (e) { // microphone refused: still run with the camera only
    console.warn('mic', e);
    stream = await navigator.mediaDevices.getUserMedia({ video });
    $('loadmsg').textContent = 'Microphone is off: the mouth follows the camera only.';
  }
  $('cam').srcObject = stream;
  await $('cam').play();
  if (stream.getAudioTracks().length) {
    // the preview video stays muted; the mic is only measured, never played back
    voice = new VoiceMouth(new MediaStream(stream.getAudioTracks()));
    voice.resume();
  }
  try { if (navigator.wakeLock) await navigator.wakeLock.request('screen'); } catch (e) {}
  if (!running) { running = true; requestAnimationFrame(loop); }
}

// ---------- main loop ----------
let lastVideoTime = -1;
function loop() {
  requestAnimationFrame(loop);
  if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  const now = performance.now();
  frameN++;
  overlay.width = video.videoWidth; overlay.height = video.videoHeight;
  ctx2d.clearRect(0, 0, overlay.width, overlay.height);

  let msg = null;
  if (mode === 'face') {
    const r = face.detectForVideo(video, now);
    if (r.faceBlendshapes && r.faceBlendshapes.length) {
      const m = r.facialTransformationMatrixes && r.facialTransformationMatrixes[0] ? r.facialTransformationMatrixes[0].data : null;
      const cats = r.faceBlendshapes[0].categories;
      if (calib) {
        for (const c of cats) calib.sums[c.categoryName] = (calib.sums[c.categoryName] || 0) + c.score;
        calib.n++;
        if (now > calib.until && calib.n > 10) {
          baseline = {}; for (const k in calib.sums) baseline[k] = calib.sums[k] / calib.n;
          try { localStorage.setItem('tw_face_baseline', JSON.stringify(baseline)); } catch (e) {}
          calib = null; $('calib').textContent = 'Calibrated ✓ (tap to redo)';
        }
      }
      const s = solveFace(cats, m, mirror, baseline);
      if (voice) { // talking always moves the mouth, even if the camera misses small lip moves
        const v = voice.read();
        for (const k of ['aa', 'ih', 'ou', 'ee', 'oh']) s.e[k] = Math.max(s.e[k] || 0, v[k] || 0);
      }
      msg = { t: 'm', b: s.b, e: s.e, l: s.l };
      if (rec) recordFrame(now, null, null, { cats: cats, matrix: m });
      dots(r.faceLandmarks[0], '#ff5d8f', 3);
      $('track').textContent = 'Face found ✓';
    } else $('track').textContent = 'Looking for your face…';
  } else {
    if (!pose) return;
    const r = pose.detectForVideo(video, now);
    const ts = now / 1000;
    const hr = hand.detectForVideo(video, now);
    let hs = (hr.landmarks || []).map((img, i) => ({ image: img, world: hr.worldLandmarks[i] }));
    hs.sort((a, b) => a.image[0].x - b.image[0].x); // keep each filter on the same hand
    lastHands = hs.map((h, i) => ({ image: fHandsImg[i].run(h.image, ts), world: fHands[i].run(h.world, ts) }));
    // face expressions too (every other frame is plenty when standing back)
    let faceFresh = false;
    if (frameN % 2 === 0) {
      const fr = face.detectForVideo(video, now);
      lastFace = fr.faceBlendshapes && fr.faceBlendshapes.length
        ? { cats: fr.faceBlendshapes[0].categories, matrix: fr.facialTransformationMatrixes && fr.facialTransformationMatrixes[0] ? fr.facialTransformationMatrixes[0].data : null } : null;
      faceFresh = true;
    }
    if (rec) recordFrame(now, r, hr, faceFresh ? lastFace : undefined);
    let e = {}, l = null;
    if (lastFace) { const fs = solveFace(lastFace.cats, null, mirror, baseline); e = fs.e; l = fs.l; }
    if (voice) { const v = voice.read(); for (const k of ['aa', 'ih', 'ou', 'ee', 'oh']) e[k] = Math.max(e[k] || 0, v[k] || 0); }
    if (r.landmarks && r.landmarks.length) {
      const img = fImg.run(r.landmarks[0], ts), world = fWorld.run(r.worldLandmarks[0], ts);
      const s = solveBody({ image: img, world }, lastHands, mirror, hold);
      lastGestures = s.gestures;
      // head: nod and tilt from the face tracker, filtered; no face -> head stays at rest
      if (lastFace && lastFace.matrix) {
        const eu = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().fromArray(lastFace.matrix), 'YXZ');
        const [hp] = fHead.run([{ x: eu.x, y: mirror ? -eu.z : eu.z, z: 0 }], ts);
        const pitch = Math.max(-0.25, Math.min(0.25, hp.x)) * 0.5, roll = Math.max(-0.2, Math.min(0.2, hp.y)) * 0.5; // gentle: whole head at most ~14° nod, ~11° tilt
        const hq = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, 0, roll)).toArray().map((n) => Math.round(n * 1000) / 1000);
        s.b.neck = hq; s.b.head = hq;
      }
      const touch = findTouch(img, lastHands, video.videoWidth / video.videoHeight);
      msg = { t: 'm', b: s.b, h: s.h, e, l, touch };
      dots(r.landmarks[0], '#4aa8ff', 5);
      lastHands.forEach((h) => dots(h.image, '#2bb673', 3));
      const gs = touch ? ` · touching ${touch.part} 👉` : Object.values(s.gestures).includes('point') ? ' · pointing 👉' : '';
      const arms = ['left', 'right'].map((k) => (s.gestures[k] && s.gestures[k] !== 'none' ? '✓' : '✗'));
      $('track').textContent = !s.body ? 'Step back so the camera sees your shoulders…'
        : `Body ✓ · arms ${arms[0]}${arms[1]} · hands ${lastHands.length}` + (s.legs === 2 ? ' · legs ✓' : ' · legs ✗') + gs;
    } else $('track').textContent = 'Step back so the camera can see you…';
  }
  if (msg && now - lastSend > 30) { msg.ts = now; send(msg); lastSend = now; }
}

// ---------- 📼 record raw tracking (for tuning): 30 s of tracker data, saved as a small file ----------
let rec = null;
const R4 = (v) => Math.round(v * 10000) / 10000;
function recordFrame(now, pr, hr, faceData) {
  const f = { t: Math.round(now - rec.t0) };
  if (pr && pr.landmarks && pr.landmarks.length) {
    f.img = pr.landmarks[0].map((p) => [R4(p.x), R4(p.y), R4(p.z), R4(p.visibility ?? 1)]);
    f.world = pr.worldLandmarks[0].map((p) => [R4(p.x), R4(p.y), R4(p.z)]);
  }
  if (hr) f.hands = (hr.landmarks || []).map((im, i) => ({ img: im.map((p) => [R4(p.x), R4(p.y)]), world: hr.worldLandmarks[i].map((p) => [R4(p.x), R4(p.y), R4(p.z)]) }));
  if (faceData) f.face = { cats: Object.fromEntries(faceData.cats.map((c) => [c.categoryName, R4(c.score)])), matrix: faceData.matrix ? Array.from(faceData.matrix).map(R4) : null };
  rec.frames.push(f);
  const left = Math.ceil((rec.t0 + 30000 - now) / 1000);
  $('recBtn').textContent = `📼 Recording… ${left}s (tap to stop)`;
  if (left <= 0) stopRecording();
}
function stopRecording() {
  if (!rec) return;
  const data = { app: 'teach-with-me', version: 15, mode, mirror, w: video.videoWidth, h: video.videoHeight, ua: navigator.userAgent, frames: rec.frames };
  rec = null;
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = 'tracking-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  $('recBtn').textContent = '📼 Saved ' + name + ' (tap to record again)';
}
$('recBtn').onclick = () => {
  if (!running) { $('track').textContent = 'Start the camera first'; return; }
  if (rec) { stopRecording(); return; }
  rec = { t0: performance.now(), frames: [] };
};

// ---------- touching the face: which part is the index fingertip on? ----------
// Measured in the camera picture against the parent's own nose, mouth, eyes and ears.
// The stage then guides Dai's finger onto HIS nose/mouth/eye/ear (his arms and head are a
// different shape, so copying the arm angles alone would miss).
let touchCand = null, touchFrames = 0;
function findTouch(I, hands, aspect) {
  const P = (i) => ({ x: I[i].x * aspect, y: I[i].y });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const unit = dist(P(11), P(12)) / 5 || 1e-3; // shoulder width / 5 ≈ the distance between the eyes
  const mid = (i, j) => ({ x: (P(i).x + P(j).x) / 2, y: (P(i).y + P(j).y) / 2 });
  const flip = (l, r) => (mirror ? r : l); // parent's left part -> character side
  const parts = { nose: P(0), mouth: mid(9, 10), [flip('leftEye', 'rightEye')]: P(2), [flip('rightEye', 'leftEye')]: P(5),
    [flip('leftEar', 'rightEar')]: P(7), [flip('rightEar', 'leftEar')]: P(8) };
  let best = null;
  for (const parentLeft of [true, false]) {
    const hand = parentLeft !== mirror ? 'left' : 'right';
    const wr = P(parentLeft ? 15 : 16);
    let tip = null, extended = true;
    for (const h of hands) {
      const w0 = { x: h.image[0].x * aspect, y: h.image[0].y };
      if (dist(w0, wr) < unit * 1.5) {
        tip = { x: h.image[8].x * aspect, y: h.image[8].y };
        // the index finger must be out (a touch, not a fist or a wave)
        const W = h.world, seg = (i, j) => ({ x: W[j].x - W[i].x, y: W[j].y - W[i].y, z: W[j].z - W[i].z });
        const angle = (u, v) => Math.acos(Math.max(-1, Math.min(1, (u.x * v.x + u.y * v.y + u.z * v.z) / (Math.hypot(u.x, u.y, u.z) * Math.hypot(v.x, v.y, v.z) || 1))));
        extended = angle(seg(5, 6), seg(6, 7)) + angle(seg(6, 7), seg(7, 8)) < 1.0;
      }
    }
    if (!tip) { const k = P(parentLeft ? 19 : 20); tip = { x: wr.x + (k.x - wr.x) * 1.6, y: wr.y + (k.y - wr.y) * 1.6 }; }
    if (!extended) continue;
    for (const [part, q] of Object.entries(parts)) {
      let d = dist(tip, q) / unit;
      if (part.endsWith('Ear')) {
        // an ear touch must be at ear height: a waving hand up beside the head is not a touch
        const eyeY = (P(2).y + P(5).y) / 2, mouthY = mid(9, 10).y;
        if (tip.y < eyeY - unit * 0.6 || tip.y > mouthY + unit * 0.4) continue;
        d *= 1.4; // and closer than for the nose or mouth
      }
      if (touchCand && touchCand.part === part && touchCand.hand === hand) d *= 0.75; // stay on the same part
      if (d < 1.0 && (!best || d < best.d)) best = { part, hand, d };
    }
  }
  // must stay on the same part for ~0.15 s before Dai reacts (no flicker when a hand passes the face)
  if (!best) { touchCand = null; touchFrames = 0; return null; }
  if (touchCand && touchCand.part === best.part && touchCand.hand === best.hand) touchFrames++; else { touchCand = best; touchFrames = 0; }
  if (touchFrames < 5) return null;
  const w = Math.round(Math.min(1, Math.max(0, (1.0 - best.d) / 0.45)) * 100) / 100;
  return { part: best.part, hand: best.hand, w };
}

function dots(pts, color, r) {
  if (!pts) return;
  ctx2d.fillStyle = color;
  for (const p of pts) { ctx2d.beginPath(); ctx2d.arc(p.x * overlay.width, p.y * overlay.height, r, 0, 6.3); ctx2d.fill(); }
}

// ---------- pictures to show (FUN LINGO words) ----------
const langSel = { learn: 'en', home: 'ne' };
try { Object.assign(langSel, JSON.parse(localStorage.getItem('tw_langs') || '{}')); } catch (e) {}
async function buildItems() {
  await loadWords();
  for (const k of ['learn', 'home']) {
    const sel = $(k + 'Lang');
    sel.innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('') + (k === 'home' ? '<option value="">(none)</option>' : '');
    sel.value = langSel[k];
    sel.onchange = () => { langSel[k] = sel.value; try { localStorage.setItem('tw_langs', JSON.stringify(langSel)); } catch (e) {} drawGrid(); };
  }
  $('tabs').innerHTML = Object.keys(TOPICS).map((t, i) => `<button class="tab${i ? '' : ' active'}" data-topic="${t}">${t}</button>`).join('');
  $('tabs').querySelectorAll('.tab').forEach((b) => (b.onclick = () => {
    $('tabs').querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === b)); topic = b.dataset.topic; drawGrid();
  }));
  drawGrid();
}
let topic = Object.keys(TOPICS)[0];
function drawGrid() {
  $('grid').innerHTML = TOPICS[topic].map((w) => `<button class="pic${shown === w ? ' on' : ''}" data-w="${w}">${ART[w] || ''}<span>${label(w, langSel.learn)}</span></button>`).join('');
  $('grid').querySelectorAll('.pic').forEach((b) => (b.onclick = () => showWord(b.dataset.w)));
}
// which hand takes the item: the one already raised higher, else the character's right
function pickHand() {
  return lastGestures.left === 'none' ? 'right' : lastGestures.right === 'none' ? 'left' : 'right';
}
function showWord(w) {
  if (shown === w) { putAway(); return; }
  shown = w;
  hold = HOLDABLE.has(w) ? ($('handSel').value === 'auto' ? pickHand() : $('handSel').value) : null;
  send({ t: 'item', word: w, hand: hold, learn: langSel.learn, home: langSel.home });
  drawGrid();
}
function putAway() { shown = null; hold = null; send({ t: 'itemOff' }); drawGrid(); }
$('putAway').onclick = putAway;
$('sayAgain').onclick = () => { if (shown) send({ t: 'say', word: shown, learn: langSel.learn, home: langSel.home }); };
buildItems();

setMode('face');
if (!window.isSecureContext) setStatus('The camera needs a secure (https) page. Open this from the online link.');
