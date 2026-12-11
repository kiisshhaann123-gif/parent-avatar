// Controller (phone / iPad / laptop): camera tracking -> motion data -> Stage.
import { FilesetResolver, FaceLandmarker, PoseLandmarker, HandLandmarker } from '../lib/mediapipe/vision_bundle.mjs';
import { joinStage } from './link.js?v=6';
import { solveFace, solveBody, VoiceMouth, PointFilter } from './solver.js?v=6';

const $ = (id) => document.getElementById(id);
const video = $('cam'), overlay = $('overlay'), ctx2d = overlay.getContext('2d');

let conn = null, mode = 'face', mirror = true, running = false;
let face = null, pose = null, hand = null, voice = null, stream = null;
let lastSend = 0, frameN = 0, lastHands = [];
// smoothing filters (One Euro) for the tracked points
const fWorld = new PointFilter(1.2, 1.5), fImg = new PointFilter(1.2, 3), fHands = [new PointFilter(1.5, 3), new PointFilter(1.5, 3)];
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
    : 'Stand back so the camera sees you from head to hips (or knees). Your arms, hands and head move the character. Talk and the mouth moves.';
  $('calib').classList.toggle('hide', m !== 'face');
  $('accwrap').classList.toggle('hide', m !== 'body');
  fWorld.reset(); fImg.reset(); fHands.forEach((f) => f.reset());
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

function send(obj) { if (conn && conn.open) { try { conn.send(obj); } catch (e) {} } }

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
      dots(r.faceLandmarks[0], '#ff5d8f', 3);
      $('track').textContent = 'Face found ✓';
    } else $('track').textContent = 'Looking for your face…';
  } else {
    if (!pose) return;
    const r = pose.detectForVideo(video, now);
    const ts = now / 1000;
    if (accurate || frameN % 2 === 0) { // fast mode: hands every other frame to save battery
      const hr = hand.detectForVideo(video, now);
      lastHands = (hr.landmarks || []).map((img, i) => ({ image: img, world: hr.worldLandmarks[i] }));
      // keep each hand's filter attached to the same hand (sorted left-to-right in the image)
      lastHands.sort((a, b) => a.image[0].x - b.image[0].x);
      lastHands = lastHands.map((h, i) => ({ image: h.image, world: fHands[i].run(h.world, ts) }));
    }
    if (r.landmarks && r.landmarks.length) {
      const img = fImg.run(r.landmarks[0], ts), world = fWorld.run(r.worldLandmarks[0], ts);
      const s = solveBody({ image: img, world }, lastHands, mirror);
      msg = { t: 'm', b: s.b, h: s.h, e: voice ? voice.read() : {} };
      dots(r.landmarks[0], '#4aa8ff', 5);
      lastHands.forEach((h) => dots(h.image, '#2bb673', 3));
      $('track').textContent = 'Body found ✓' + (s.legs === 2 ? ' · legs ✓' : ' · step back to show your legs');
    } else $('track').textContent = 'Step back so the camera can see you…';
  }
  if (msg && now - lastSend > 30) { msg.ts = now; send(msg); lastSend = now; }
}

function dots(pts, color, r) {
  if (!pts) return;
  ctx2d.fillStyle = color;
  for (const p of pts) { ctx2d.beginPath(); ctx2d.arc(p.x * overlay.width, p.y * overlay.height, r, 0, 6.3); ctx2d.fill(); }
}

setMode('face');
if (!window.isSecureContext) setStatus('The camera needs a secure (https) page. Open this from the online link.');
