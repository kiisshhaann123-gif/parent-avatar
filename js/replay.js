// Replay a recorded tracking file (📼) through exactly the same pipeline as the controller,
// so the tuning can be checked on real movements. Open: replay.html?file=test/tracking-....json
import { solveFace, solveBody, PointFilter, findTouch, headFromFace } from './solver.js?v=16';

const $ = (id) => document.getElementById(id);
const q = new URLSearchParams(location.search);
const file = q.get('file');
const speed = +(q.get('speed') || 1);
const sk = $('skel'), g = sk.getContext('2d');

// same settings as the controller
const fWorld = new PointFilter(1.0, 6.0), fImg = new PointFilter(1.2, 6.0);
const fHands = [new PointFilter(1.2, 6.0), new PointFilter(1.2, 6.0)], fHandsImg = [new PointFilter(1.2, 6), new PointFilter(1.2, 6)];
const fHead = new PointFilter(0.6, 0.4);
const touchState = {};
const P3 = (a) => ({ x: a[0], y: a[1], z: a[2], visibility: a[3] });

window.replayLog = [];
async function main() {
  while (!window.vrm || !window.__stageHandle) await new Promise((r) => setTimeout(r, 100));
  const data = await (await fetch(file)).json();
  const F = data.frames, mirror = data.mirror, aspect = data.w / data.h;
  window.__stageHandle({ t: 'mode', mode: 'body' });
  let lastFace = null, lastHands = [];
  const t0 = performance.now();
  let i = 0;
  window.replayDone = false;
  function step() {
    const el = (performance.now() - t0) * speed;
    if (el > F[F.length - 1].t) { window.replayDone = true; return; }
    while (i < F.length - 1 && F[i + 1].t <= el) i++;
    const f = F[i]; const ts = f.t / 1000;
    if (f.face) lastFace = { cats: Object.entries(f.face.cats).map(([categoryName, score]) => ({ categoryName, score })), matrix: f.face.matrix };
    else if ('face' in f) lastFace = null;
    if (f.hands) {
      const hs = f.hands.map((h) => ({ image: h.img.map((p) => ({ x: p[0], y: p[1] })), world: h.world.map((p) => ({ x: p[0], y: p[1], z: p[2] })) }));
      hs.sort((a, b) => a.image[0].x - b.image[0].x);
      lastHands = hs.map((h, k) => ({ image: fHandsImg[k].run(h.image, ts), world: fHands[k].run(h.world, ts) }));
    }
    let info = `t ${(f.t / 1000).toFixed(1)} s`;
    if (f.img) {
      const img = fImg.run(f.img.map(P3), ts), world = fWorld.run(f.world.map(P3), ts);
      const s = solveBody({ image: img, world, aspect }, lastHands, mirror, null);
      if (lastFace && lastFace.matrix) { const hq = headFromFace(lastFace.matrix, mirror, fHead, ts); s.b.neck = hq; s.b.head = hq; }
      let e = {}, l = null;
      if (lastFace) { const fs = solveFace(lastFace.cats, null, mirror, null); e = fs.e; l = fs.l; }
      const touch = findTouch(img, lastHands, aspect, mirror, touchState);
      window.__stageHandle({ t: 'm', b: s.b, h: s.h, e, l, touch, armPos: s.armPos, ts: performance.now() });
      const arms = ['left', 'right'].map((k) => (s.gestures[k] && s.gestures[k] !== 'none' ? '✓' : '✗')).join('');
      info += ` · arms ${arms} · hands ${lastHands.length} · legs ${s.legs}` + (touch ? ` · touch ${touch.part} ${touch.w}` : '') + (Object.values(s.gestures).includes('point') ? ' · point' : '');
      window.replayLog.push({ t: f.t, touch: touch ? touch.part : null, w: touch ? touch.w : 0, gestures: s.gestures, legs: s.legs });
      // stick figure of what the camera saw (mirrored like the preview)
      g.fillStyle = '#2a2140'; g.fillRect(0, 0, sk.width, sk.height);
      const X = (p) => (mirror ? 1 - p.x : p.x) * sk.width, Y = (p) => p.y * sk.height;
      const L = (a, b, c) => { g.strokeStyle = c; g.lineWidth = 3; g.beginPath(); g.moveTo(X(img[a]), Y(img[a])); g.lineTo(X(img[b]), Y(img[b])); g.stroke(); };
      for (const [a, b] of [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]) L(a, b, '#4aa8ff');
      g.fillStyle = '#ffd23f'; for (const k of [0, 2, 5, 7, 8, 9, 10]) { g.beginPath(); g.arc(X(img[k]), Y(img[k]), 3, 0, 7); g.fill(); }
      g.fillStyle = '#2bb673'; for (const h of lastHands) for (const p of h.image) { g.beginPath(); g.arc(X(p), Y(p), 2, 0, 7); g.fill(); }
    }
    $('rinfo').textContent = info;
    setTimeout(step, 1000 / 30);
  }
  step();
}
main();
