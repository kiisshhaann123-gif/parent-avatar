// Turns MediaPipe results into VRM "normalized" bone rotations and expression values.
// Normalized VRM bones: identity rotation = T-pose, character faces +Z, character's left = +X.
import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const Q = () => new THREE.Quaternion();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ---------- FACE MODE ----------
// blendshapes: array of {categoryName, score}; matrix: 16 numbers (column-major)
// baseline: the parent's own relaxed face (from "Calibrate my face"), so glasses or
// face shape don't look like a half-blink or raised brows. Values are measured from it.
export function solveFace(blendshapes, matrix, mirror, baseline) {
  const s = {};
  for (const c of blendshapes) {
    const b = baseline && baseline[c.categoryName] ? Math.min(baseline[c.categoryName], 0.8) : 0;
    s[c.categoryName] = clamp((c.score - b) / (1 - b), 0, 1);
  }
  const g = (n) => s[n] || 0;
  // left/right as the PARENT's own left/right
  const pL = (base) => g(base + 'Left'), pR = (base) => g(base + 'Right');
  // character side: mirror => parent's left drives character's right
  const cL = (base) => (mirror ? pR(base) : pL(base));
  const cR = (base) => (mirror ? pL(base) : pR(base));

  const boost = (v, k = 1.4) => clamp(v * k, 0, 1);
  const e = {};
  e.blink = 0; // stops the idle auto-blink while the face is tracked
  e.blinkLeft = clamp((cL('eyeBlink') - 0.15) / 0.55, 0, 1);
  e.blinkRight = clamp((cR('eyeBlink') - 0.15) / 0.55, 0, 1);
  const jaw = g('jawOpen');
  const pucker = g('mouthPucker'), funnel = g('mouthFunnel');
  const stretch = (g('mouthStretchLeft') + g('mouthStretchRight')) / 2;
  const smile = (g('mouthSmileLeft') + g('mouthSmileRight')) / 2;
  // talking only opens the jaw a little: small real movement -> clear open mouth
  const jawN = clamp((jaw - 0.03) / 0.3, 0, 1);
  e.aa = clamp(jawN * (1 - funnel * 0.8) * (1 - pucker * 0.7), 0, 1);
  e.oh = boost(funnel * Math.max(jawN, 0.3), 2);
  e.ou = boost(pucker * (1 - jaw), 1.3);
  e.ee = boost(stretch, 2.2);
  e.ih = boost(stretch * jaw, 2);
  e.mouthSmile = boost(smile, 1.3);
  e.mouthFrown = boost((g('mouthFrownLeft') + g('mouthFrownRight')) / 2, 2);
  e.browInnerUp = boost(g('browInnerUp'), 1.3);
  e.browUp = boost((g('browOuterUpLeft') + g('browOuterUpRight')) / 2, 1.5);
  e.browDown = boost((g('browDownLeft') + g('browDownRight')) / 2, 1.6);
  for (const k in e) e[k] = Math.round(e[k] * 100) / 100;

  // eyes: parent looking to their own left
  const lookLeftP = (g('eyeLookOutLeft') + g('eyeLookInRight')) / 2 - (g('eyeLookInLeft') + g('eyeLookOutRight')) / 2;
  const lookUp = (g('eyeLookUpLeft') + g('eyeLookUpRight')) / 2 - (g('eyeLookDownLeft') + g('eyeLookDownRight')) / 2;
  const yaw = clamp((mirror ? -lookLeftP : lookLeftP) * 40, -25, 25);
  const pitch = clamp(lookUp * 30, -15, 15);

  // head rotation
  const b = {};
  if (matrix) {
    const m = new THREE.Matrix4().fromArray(matrix);
    const eu = new THREE.Euler().setFromRotationMatrix(m, 'YXZ');
    let x = eu.x, y = eu.y, z = eu.z;
    if (mirror) { y = -y; z = -z; }
    const head = Q().setFromEuler(new THREE.Euler(x * 0.6, y * 0.6, z * 0.6, 'YXZ'));
    const neck = Q().setFromEuler(new THREE.Euler(x * 0.4, y * 0.4, z * 0.4, 'YXZ'));
    b.head = head.toArray(); b.neck = neck.toArray();
  }
  return { b, e, l: [Math.round(yaw), Math.round(pitch)] };
}

// ---------- FULL-BODY MODE ----------
const P = { nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24 };
const FINGERS = { Thumb: [1, 2, 3, 4], Index: [5, 6, 7, 8], Middle: [9, 10, 11, 12], Ring: [13, 14, 15, 16], Little: [17, 18, 19, 20] };
const SEG = { Thumb: ['Metacarpal', 'Proximal', 'Distal'], other: ['Proximal', 'Intermediate', 'Distal'] };

function basis(x, y, z) { return new THREE.Matrix4().makeBasis(x, y, z); }
function quatFromFrame(xAxis, upHint) {
  const x = xAxis.clone().normalize();
  const z = V().crossVectors(x, upHint).normalize();
  const y = V().crossVectors(z, x).normalize();
  return Q().setFromRotationMatrix(basis(x, y, z));
}
const half = (q) => Q().slerp(q, 0.5);
const arr = (q) => q.toArray().map((n) => Math.round(n * 1000) / 1000);

// pose: {world: [...33], image: [...33]} ; hands: [{world:[21], image:[21]}]
export function solveBody(pose, hands, mirror) {
  const W = pose.world, I = pose.image;
  const to = (p) => V(mirror ? -p.x : p.x, -p.y, -p.z);
  // character side -> parent's landmark index
  const side = (charLeft, l, r) => (charLeft !== mirror ? l : r);
  const pt = (charLeft, l, r) => to(W[side(charLeft, l, r)]);
  const vis = (charLeft, l, r) => (I[side(charLeft, l, r)].visibility ?? 1);

  const b = {}, clear = [];
  // torso
  const shL = pt(true, P.lSh, P.rSh), shR = pt(false, P.lSh, P.rSh);
  const hipL = pt(true, P.lHip, P.rHip), hipR = pt(false, P.lHip, P.rHip);
  const shMid = shL.clone().add(shR).multiplyScalar(0.5), hipMid = hipL.clone().add(hipR).multiplyScalar(0.5);
  const up = shMid.clone().sub(hipMid);
  const hipsSeen = vis(true, P.lHip, P.rHip) > 0.5 && vis(false, P.lHip, P.rHip) > 0.5;
  let T = quatFromFrame(shL.clone().sub(shR), hipsSeen ? up : V(0, 1, 0));
  // soften: keep the torso within a natural range
  T = Q().slerp(T, 0.8);
  const Th = half(T);
  b.spine = arr(Th); b.chest = arr(Th); b.upperChest = arr(Q());

  // head (from nose and ears)
  const earL = pt(true, P.lEar, P.rEar), earR = pt(false, P.lEar, P.rEar);
  const nose = to(W[P.nose]);
  const earMid = earL.clone().add(earR).multiplyScalar(0.5);
  const fwd = nose.clone().sub(earMid);
  const across = earL.clone().sub(earR);
  const yAxis = V().crossVectors(fwd, across).normalize(); // up
  let Hw = quatFromFrame(across, yAxis);
  Hw.multiply(Q().setFromEuler(new THREE.Euler(-0.3, 0, 0))); // nose sits below the ears
  const Hl = T.clone().invert().multiply(Hw);
  b.neck = arr(half(Hl)); b.head = arr(half(Hl));

  // arms + hands
  for (const charLeft of [true, false]) {
    const S = charLeft ? 'left' : 'right';
    const ok = vis(charLeft, P.lSh, P.rSh) > 0.5 && vis(charLeft, P.lEl, P.rEl) > 0.4 && vis(charLeft, P.lWr, P.rWr) > 0.4;
    if (!ok) { clear.push(S + 'UpperArm', S + 'LowerArm', S + 'Hand'); continue; }
    const sh = pt(charLeft, P.lSh, P.rSh), el = pt(charLeft, P.lEl, P.rEl), wr = pt(charLeft, P.lWr, P.rWr);
    const rest = V(charLeft ? 1 : -1, 0, 0);
    const Uw = Q().setFromUnitVectors(rest, el.clone().sub(sh).normalize());
    const Lw = Q().setFromUnitVectors(rest, wr.clone().sub(el).normalize());
    // keep the forearm twist sensible by limiting it to the bend plane
    b[S + 'UpperArm'] = arr(T.clone().invert().multiply(Uw));
    b[S + 'LowerArm'] = arr(Uw.clone().invert().multiply(Lw));

    // hand (matched to this wrist by image position)
    const wrImg = I[side(charLeft, P.lWr, P.rWr)];
    let best = null, bd = 0.12;
    for (const h of hands) {
      const d = Math.hypot(h.image[0].x - wrImg.x, h.image[0].y - wrImg.y);
      if (d < bd) { bd = d; best = h; }
    }
    if (!best) continue;
    const H = best.world.map(to);
    const f = H[9].clone().sub(H[0]).normalize();
    const sRaw = H[5].clone().sub(H[17]);
    let n, s;
    if (charLeft) { n = V().crossVectors(f, sRaw).normalize(); s = V().crossVectors(n, f); }
    else { n = V().crossVectors(sRaw, f).normalize(); s = V().crossVectors(f, n); }
    const M = basis(f, s, n);
    const R0 = charLeft ? basis(V(1, 0, 0), V(0, 0, 1), V(0, -1, 0)) : basis(V(-1, 0, 0), V(0, 0, 1), V(0, -1, 0));
    const Rm = M.clone().multiply(R0.clone().transpose());
    const Hq = Q().setFromRotationMatrix(Rm);
    b[S + 'Hand'] = arr(Lw.clone().invert().multiply(Hq));

    // fingers: curl from joint angles
    for (const [name, ids] of Object.entries(FINGERS)) {
      const pts = [H[0], ...ids.map((i) => H[i])];
      const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
      for (let k = 0; k < 3; k++) {
        const a = pts[k + 1].clone().sub(pts[k]), c = pts[k + 2].clone().sub(pts[k + 1]);
        let ang = clamp(a.angleTo(c), 0, 1.6);
        if (name !== 'Thumb' && k === 0) ang = clamp(ang - 0.15, 0, 1.6);
        let q;
        if (name === 'Thumb') q = Q().setFromEuler(new THREE.Euler(0, (charLeft ? -1 : 1) * ang * 0.6, 0));
        else q = Q().setFromEuler(new THREE.Euler(0, 0, (charLeft ? -1 : 1) * ang));
        b[S + name + segs[k]] = arr(q);
      }
    }
  }

  // sideways stepping: move the whole character a little
  const hx = (I[P.lHip].x + I[P.rHip].x) / 2;
  const off = clamp((mirror ? 0.5 - hx : hx - 0.5) * 1.2, -0.45, 0.45);
  return { b, clear, h: [Math.round(off * 1000) / 1000, 0, 0] };
}

// ---------- VOICE -> MOUTH (full-body mode) ----------
export class VoiceMouth {
  constructor(stream) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    const src = this.ctx.createMediaStreamSource(stream);
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 1024;
    src.connect(this.an);
    this.t = new Float32Array(this.an.fftSize);
    this.f = new Uint8Array(this.an.frequencyBinCount);
    this.level = 0; this.cent = 0.5; this.floor = 0.01; this.peak = 0.05;
  }
  resume() { if (this.ctx.state !== 'running') this.ctx.resume(); }
  read() {
    this.an.getFloatTimeDomainData(this.t);
    let rms = 0; for (const v of this.t) rms += v * v; rms = Math.sqrt(rms / this.t.length);
    // adapt to the room and the device's microphone: follow the background noise and
    // the loudness of the voice, so quiet phones and loud laptops both work
    this.floor = rms < this.floor ? this.floor * 0.9 + rms * 0.1 : this.floor * 0.999 + rms * 0.001;
    this.peak = Math.max(rms, this.peak * 0.998, this.floor * 4, 0.02);
    const lvl = clamp((rms - this.floor * 1.8) / ((this.peak - this.floor * 1.8) * 0.7), 0, 1);
    this.an.getByteFrequencyData(this.f);
    const hz = this.ctx.sampleRate / this.an.fftSize;
    let num = 0, den = 0;
    for (let i = Math.floor(250 / hz); i < Math.floor(3200 / hz); i++) { num += i * hz * this.f[i]; den += this.f[i]; }
    const c = den ? clamp((num / den - 250) / 2950, 0, 1) : 0.5;
    this.level += (lvl - this.level) * (lvl > this.level ? 0.6 : 0.25);
    this.cent += (c - this.cent) * 0.2;
    const L = this.level, C = this.cent;
    const r = (v) => Math.round(clamp(v, 0, 1) * 100) / 100;
    return { aa: r(L * 0.9 * (1 - Math.abs(C - 0.45))), ee: r(L * (C - 0.5) * 2.2), ih: r(L * (C - 0.4) * 1.2), ou: r(L * (0.38 - C) * 2.5), oh: r(L * (0.48 - C) * 1.6) };
  }
}
