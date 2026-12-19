// LESSON controller: the v27 controller plus voice commands ("Dai, apple!" -> Dai shows and says it).
// The original controller.js is not changed by any of this.
import { FilesetResolver, FaceLandmarker, PoseLandmarker, HandLandmarker } from '../lib/mediapipe/vision_bundle.mjs';
import * as THREE from 'three';
import { joinStage } from './link.js?v=27';
import { solveFace, solveBody, VoiceMouth, PointFilter, findTouch, headFromFace, HandSlots } from './solver.js?v=36';
import { TOPICS, LANGS, loadWords, label } from './items.js?v=27';
import { ART } from './art.js?v=27';
import { VoiceCommands, buildVocab, WAKE, WAKE_LION } from './speech.js?v=29';
import { SMALL } from './lesson-items.js?v=28';

const $ = (id) => document.getElementById(id);
const video = $('cam'), overlay = $('overlay'), ctx2d = overlay.getContext('2d');

let conn = null, mode = 'face', mirror = true, running = false;
let face = null, pose = null, hand = null, voice = null, stream = null;
let lastSend = 0, frameN = 0, lastHands = [];
// smoothing filters (One Euro) for the tracked points
// stronger smoothing on the body (low cut-off when still, opens up for fast moves)
const fWorld = new PointFilter(1.0, 6.0), fImg = new PointFilter(1.2, 6.0), fHands = [new PointFilter(1.2, 6.0), new PointFilter(1.2, 6.0)]; // calm when still, lets a 2-3 Hz wave through
const handSlots = new HandSlots(1.2, 6);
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
    : 'Stand back so the camera sees your upper body. The character stands still from the waist down; arms, hands, fingers, back and head follow you. Tap a picture or just say a word like "apple": small things go in the hand, big things appear beside, and the word is said in both languages.';
  $('calib').classList.toggle('hide', m !== 'face');
  $('accwrap').classList.toggle('hide', m !== 'body');
  $('items').classList.toggle('hide', m !== 'body');
  fWorld.reset(); fImg.reset(); fHands.forEach((f) => f.reset()); handSlots.reset();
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
  try { await loadModels(); await startCamera(); $('start').classList.add('hide'); startVoice(); } // voice commands start with the camera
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
    // iPhone/iPad Safari may keep the sound reader paused unless it is woken by a tap: wake it on every tap
    addEventListener('pointerdown', () => voice && voice.resume());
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
    lastHands = handSlots.run((hr.landmarks || []).map((img, i) => ({ image: img, world: hr.worldLandmarks[i] })), ts);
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
    const mic = voice ? (voice.ctx.state === 'running' ? ` · 🎤 ${'▮'.repeat(Math.round(voice.level * 5))}${'▯'.repeat(5 - Math.round(voice.level * 5))}` : ' · 🎤 paused (tap screen)') : ' · 🎤 off';
    if (r.landmarks && r.landmarks.length) {
      const img = fImg.run(r.landmarks[0], ts), world = fWorld.run(r.worldLandmarks[0], ts);
      const s = solveBody({ image: img, world, aspect: video.videoWidth / video.videoHeight }, lastHands, mirror, hold);
      lastGestures = s.gestures;
      // head: nod and tilt from the face tracker, filtered; no face -> head stays at rest
      if (lastFace && lastFace.matrix) { const hq = headFromFace(lastFace.matrix, mirror, fHead, ts); s.b.neck = hq; s.b.head = hq; }
      const touch = findTouch(img, lastHands, video.videoWidth / video.videoHeight, mirror, touchState);
      msg = { t: 'm', b: s.b, h: s.h, e, l, touch, armPos: s.armPos, g: s.gestures };
      dots(r.landmarks[0], '#4aa8ff', 5);
      lastHands.forEach((h) => dots(h.image, '#2bb673', 3));
      const G = Object.values(s.gestures);
      const gs = (touch ? ` · touching ${touch.part} 👉` : G.includes('heart') ? ' · finger heart 🫰' : G.includes('point') ? ' · pointing 👉' : '') + mic;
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
  if (voice) f.v = R4(voice.level);
  if (hr) f.hands = (hr.landmarks || []).map((im, i) => ({ img: im.map((p) => [R4(p.x), R4(p.y)]), world: hr.worldLandmarks[i].map((p) => [R4(p.x), R4(p.y), R4(p.z)]) }));
  if (faceData) f.face = { cats: Object.fromEntries(faceData.cats.map((c) => [c.categoryName, R4(c.score)])), matrix: faceData.matrix ? Array.from(faceData.matrix).map(R4) : null };
  rec.frames.push(f);
  const left = Math.ceil((rec.t0 + 30000 - now) / 1000);
  $('recBtn').textContent = `📼 Recording… ${left}s (tap to stop)`;
  if (left <= 0) stopRecording();
}
function stopRecording() {
  if (!rec) return;
  const data = { app: 'teach-with-me', version: 27, mode, mirror, w: video.videoWidth, h: video.videoHeight, ua: navigator.userAgent, frames: rec.frames };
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
const touchState = {};

function dots(pts, color, r) {
  if (!pts) return;
  ctx2d.fillStyle = color;
  for (const p of pts) { ctx2d.beginPath(); ctx2d.arc(p.x * overlay.width, p.y * overlay.height, r, 0, 6.3); ctx2d.fill(); }
}

// ---------- pictures to show (FUN LINGO words) ----------
const langSel = { learn: 'en', home: 'ne' };
try { Object.assign(langSel, JSON.parse(localStorage.getItem('tw_langs') || '{}')); } catch (e) {}
let WORDS = {};
async function buildItems() {
  WORDS = await loadWords();
  for (const k of ['learn', 'home']) {
    const sel = $(k + 'Lang');
    sel.innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('') + (k === 'home' ? '<option value="">(none)</option>' : '');
    sel.value = langSel[k];
    sel.onchange = () => { langSel[k] = sel.value; try { localStorage.setItem('tw_langs', JSON.stringify(langSel)); } catch (e) {} drawGrid(); voiceOptions(); };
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
function showWord(w, byVoice) {
  if (shown === w && !byVoice) { putAway(); return; }
  if (shown === w) { say(); return; } // asked for the same thing again: he just says it again
  shown = w;
  hold = SMALL.has(w) ? ($('handSel').value === 'auto' ? pickHand() : $('handSel').value) : null;
  send({ t: 'item', word: w, hand: hold, learn: langSel.learn, home: langSel.home, speak: true });
  if (voiceCmd) voiceCmd.hold(5500); // Dai is talking: don't take his own voice as a command
  drawGrid();
}
function say() {
  if (!shown) return;
  send({ t: 'say', word: shown, learn: langSel.learn, home: langSel.home });
  if (voiceCmd) voiceCmd.hold(5500);
}
function putAway() { shown = null; hold = null; send({ t: 'itemOff' }); drawGrid(); }
$('putAway').onclick = putAway;
$('sayAgain').onclick = say;

// ---------- 🎤 voice commands ----------
let voiceCmd = null;
const wakeBox = $('wake');
// plain "apple" works by default; the name first ("Dai, apple!") is an option against false starts
try { wakeBox.checked = localStorage.getItem('tw_wake2') === '1'; } catch (e) { wakeBox.checked = false; }
const NAME = document.body.dataset.name || 'Dai';
const WAKE_WORDS = NAME === 'Lion' ? WAKE_LION : WAKE;
if (wakeBox.parentElement) wakeBox.parentElement.lastChild.textContent = ` Say “${NAME}” first (e.g. “${NAME}, apple!”)`;
// the language the parent speaks the commands in (English by default; the words of the home and taught languages work too)
const listenSel = $('listenLang');
let listenLang = 'en';
try { listenLang = localStorage.getItem('tw_listen') || 'en'; } catch (e) {}
const vocabNow = () => buildVocab(WORDS, [listenLang, langSel.home, langSel.learn].filter(Boolean));
function voiceOptions() {
  if (!voiceCmd) return;
  voiceCmd.setOptions({ lang: listenLang, vocab: vocabNow(), wake: wakeBox.checked });
}
if (listenSel) {
  listenSel.innerHTML = LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  listenSel.value = listenLang;
  listenSel.onchange = () => { listenLang = listenSel.value; try { localStorage.setItem('tw_listen', listenLang); } catch (e) {} voiceOptions(); };
}
wakeBox.onchange = () => { try { localStorage.setItem('tw_wake2', wakeBox.checked ? '1' : '0'); } catch (e) {} voiceOptions(); };
function voiceLabel(state, err) {
  const b = $('voiceBtn');
  b.classList.toggle('on', state === 'listening');
  b.textContent = state === 'listening' ? '🎤 Listening for commands (tap to stop)'
    : state === 'unsupported' ? '🎤 Voice commands need Safari or Chrome'
    : state === 'error' ? '🎤 Voice commands: ' + (err === 'not-allowed' ? 'microphone not allowed' : 'restarting…')
    : '🎤 Voice commands: off (tap to start)';
}
// open the picture section that has this word (apple -> Food) so you can see it picked
function showTopicOf(w) {
  const t = Object.keys(TOPICS).find((k) => TOPICS[k].includes(w));
  if (!t || t === topic) return;
  topic = t;
  $('tabs').querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.topic === t));
}
function startVoice() {
  if (!VoiceCommands.supported()) { voiceLabel('unsupported'); return; }
  if (voiceCmd && voiceCmd.on) return;
  voiceCmd = voiceCmd || new VoiceCommands({
    onCommand: (m) => {
      if (m.putAway) { putAway(); $('heard').textContent = '✋ put away'; return; }
      if (mode !== 'body') setMode('body');
      showTopicOf(m.word);
      showWord(m.word, true);
      $('heard').textContent = '✓ ' + label(m.word, langSel.learn) + ' (' + label(m.word, langSel.home) + ')';
    },
    onHeard: (text) => { $('heard').textContent = '👂 ' + text; },
    onState: voiceLabel,
  });
  voiceCmd.wakeWords = WAKE_WORDS;
  voiceCmd.start({ lang: listenLang, vocab: vocabNow(), wake: wakeBox.checked });
}
$('voiceBtn').onclick = () => { if (voiceCmd && voiceCmd.on) voiceCmd.stop(); else startVoice(); };
voiceLabel('off');
buildItems();

setMode('face');
if (!window.isSecureContext) setStatus('The camera needs a secure (https) page. Open this from the online link.');
