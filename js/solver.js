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
  // blinks: only a FULLY closed eye counts (half-closed readings, e.g. from glasses, are ignored);
  // the stage also blinks by itself every 3-4 s
  // both eyes must close together (one-eye readings were mostly glasses/angle errors, giving fake winks)
  const both = cL('eyeBlink') > 0.6 && cR('eyeBlink') > 0.6 ? 1 : 0;
  e.blinkLeft = both; e.blinkRight = both;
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

// ---------- SMOOTHING: One Euro filter ----------
// Removes the shake when still, stays quick when moving fast (standard in motion capture).
class OneEuro {
  constructor(minCutoff = 1.0, beta = 0.4, dCutoff = 1.0) { Object.assign(this, { minCutoff, beta, dCutoff, x: null, dx: 0, t: 0 }); }
  static a(cut, dt) { const r = 2 * Math.PI * cut * dt; return r / (r + 1); }
  f(v, t) {
    if (this.x === null) { this.x = v; this.t = t; return v; }
    const dt = Math.max(1e-3, t - this.t); this.t = t;
    const dx = (v - this.x) / dt;
    this.dx += OneEuro.a(this.dCutoff, dt) * (dx - this.dx);
    const cut = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.a(cut, dt) * (v - this.x);
    return this.x;
  }
}
export class PointFilter {
  constructor(minCutoff, beta) { this.m = minCutoff; this.b = beta; this.fs = []; }
  // pts: array of {x,y,z,visibility?}; t in seconds. Returns filtered copies.
  run(pts, t) {
    return pts.map((p, i) => {
      if (!this.fs[i]) this.fs[i] = [new OneEuro(this.m, this.b), new OneEuro(this.m, this.b), new OneEuro(this.m, this.b)];
      const f = this.fs[i];
      return { x: f[0].f(p.x, t), y: f[1].f(p.y, t), z: f[2].f(p.z, t), visibility: p.visibility };
    });
  }
  reset() { this.fs = []; }
}

// ---------- hands: keep each tracked hand on its own smoothing filter ----------
// (Sorting hands left-to-right mixed them up whenever one hand appeared or vanished: the filter then
// dragged one hand's points toward the other, which looked like fists and spinning hands.)
export class HandSlots {
  constructor(minCutoff = 1.2, beta = 6) { this.m = minCutoff; this.b = beta; this.slots = [null, null]; }
  run(hands, ts) {
    const out = [], used = [false, false];
    for (const h of hands) {
      const w = h.image[0];
      let best = -1, bd = 0.15;
      this.slots.forEach((sl, i) => { if (sl && !used[i]) { const d = Math.hypot(sl.x - w.x, sl.y - w.y); if (d < bd) { bd = d; best = i; } } });
      if (best < 0) { // a new hand: take an empty slot, else the one not used this frame (and start it fresh)
        best = [0, 1].find((i) => !used[i] && !this.slots[i]);
        if (best === undefined) best = [0, 1].find((i) => !used[i]);
        if (best === undefined) continue;
        this.slots[best] = null;
      }
      used[best] = true;
      if (!this.slots[best]) this.slots[best] = { fi: new PointFilter(this.m, this.b), fw: new PointFilter(this.m, this.b) };
      const sl = this.slots[best];
      sl.x = w.x; sl.y = w.y; sl.seen = ts;
      out.push({ image: sl.fi.run(h.image, ts), world: sl.fw.run(h.world, ts) });
    }
    // forget a hand that has been gone for a moment, so it starts fresh when it comes back
    this.slots.forEach((sl, i) => { if (sl && !used[i] && ts - sl.seen > 0.3) this.slots[i] = null; });
    return out;
  }
  reset() { this.slots = [null, null]; }
}

// ---------- FULL-BODY MODE ----------
const P = { nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lEl: 13, rEl: 14, lWr: 15, rWr: 16, lHip: 23, rHip: 24,
  lKn: 25, rKn: 26, lAn: 27, rAn: 28, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32 };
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
const sstep = (a, b, t) => { t = clamp((t - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
// limit a rotation to maxAngle (radians) — stops shoulders/hips spinning into strange poses
function limit(q, maxAngle) {
  const ang = 2 * Math.acos(clamp(Math.abs(q.w), 0, 1));
  return ang <= maxAngle ? q : Q().slerp(q, maxAngle / ang);
}

// Hinge limb (arm or leg): the bend plane fixes the twist, so forearms/shins never flip.
// a0: rest direction of the limb, bend0: the way the joint bends at rest (elbow forward, knee back).
const lastN = {};
function hingeLimb(key, a0, bend0, upperDir, lowerDir, maxBend) {
  const n0 = V().crossVectors(a0, bend0).normalize();
  const aU = upperDir.clone().normalize();
  let aL = lowerDir.clone().normalize();
  const swing = Q().setFromUnitVectors(a0, aU);
  const nFallback = n0.clone().applyQuaternion(swing);
  let bend = aU.angleTo(aL);
  const nMeas = V().crossVectors(aU, aL);
  let w = sstep(0.15, 0.45, bend);
  if (nMeas.lengthSq() < 1e-8 || nMeas.normalize().dot(nFallback) < -0.2) w = 0; // would bend the wrong way: treat as straight
  let n = nFallback.clone().lerp(nMeas, w);
  // remove the part along the limb, keep continuity with last frame
  n.sub(aU.clone().multiplyScalar(n.dot(aU))).normalize();
  if (lastN[key] && n.dot(lastN[key]) < 0.2) n.lerp(lastN[key], 0.5).normalize();
  lastN[key] = n.clone();
  // joint limit: no bending backwards, not past maxBend
  if (w === 0) bend = 0;
  bend = clamp(bend, 0, maxBend);
  const c0 = V().crossVectors(a0, n0);
  const R0 = basis(a0, n0, c0).transpose();
  const Uw = Q().setFromRotationMatrix(basis(aU, n, V().crossVectors(aU, n)).multiply(R0));
  const Hinge = Q().setFromAxisAngle(n0, bend); // rotate about the joint axis in the limb's own space
  // direction of the bend in rest space: a0 rotated about n0 must go toward bend0
  const test = a0.clone().applyQuaternion(Hinge);
  const Hl = test.dot(bend0) >= 0 ? Hinge : Q().setFromAxisAngle(n0, -bend);
  const Lw = Uw.clone().multiply(Hl);
  return { Uw, Lw, Ll: Hl };
}

let bowBase = null, bowS = 0, bowT = 0, noseBase = null; // the parent's upright torso angle, and the smoothed bow (see solveBody)
const wristOff = {}; // hand-tracker wrist correction per side (smoothed)
const armSeenT = {}; // last time each arm was clearly seen
const handHold = {}; // last tracked hand per side, kept for a moment when the camera loses the hand
const twF = {}, twLast = {}, betaLast = {};       // smoothing of the hand twist per side
const hqS = {};                                    // smoothed whole-hand direction per side (see below)
const this_lastTwist = {}, legMax = {}, shapeCount = {}, shapeState = {}, handInfo = {}, legSeen = {}, armLen = {};
// keep only the sideways lean / forward nod of a rotation: no turning away from the camera
function noYaw(q, maxLean = 0.35, maxNod = 0.35) {
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  return Q().setFromEuler(new THREE.Euler(clamp(e.x, -maxNod, maxNod), 0, clamp(e.z, -maxLean, maxLean), 'YXZ'));
}
// Finger poses (radians). Fingers: bend of each joint. Thumb: [x, y] turn of each joint for Dai's LEFT
// thumb (the right one is mirrored). Checked on Dai's hand from three sides: x<0 lays the thumb over
// the front of the fingers, y>0 tucks it in toward the palm. (The old thumb turn went the other way and
// pushed the thumb OUT, which is why fists looked like thumbs-up and curled hands looked open.)
const HAND_POSES = {
  point: { Thumb: [[-0.25, 0.25], [-0.5, 0.15], [-0.4, 0.1]], Index: [0, 0, 0], Middle: [1.4, 1.5, 1.0], Ring: [1.4, 1.5, 1.0], Little: [1.4, 1.5, 1.0] },
  fist: { Thumb: [[-0.3, 0.3], [-0.6, 0.2], [-0.5, 0.2]], Index: [1.5, 1.6, 1.1], Middle: [1.5, 1.6, 1.1], Ring: [1.5, 1.6, 1.1], Little: [1.5, 1.6, 1.1] },
  hold: { Thumb: [[-0.2, 0.2], [-0.3, 0.1], [-0.2, 0]], Index: [0.8, 0.9, 0.6], Middle: [0.9, 1.0, 0.6], Ring: [0.9, 1.0, 0.6], Little: [0.9, 1.0, 0.6] },
  thumbsup: { Thumb: [[0, 0], [0, 0], [0, 0]], Index: [1.5, 1.6, 1.1], Middle: [1.5, 1.6, 1.1], Ring: [1.5, 1.6, 1.1], Little: [1.5, 1.6, 1.1] },
  heart: { Thumb: [[-0.5, 0], [-0.4, 0], [-0.2, 0]], Index: [1.1, 0.5, 0.3], Middle: [1.5, 1.6, 1.1], Ring: [1.5, 1.6, 1.1], Little: [1.5, 1.6, 1.1] },
};
// finger heart thumb: its tip is at the END of the index finger (nearer the tip than the middle joint).
// A half-bent index (the usual heart) allows a looser touch; a straight index needs the thumb right on the tip.
function heartThumb(rI, dEnd, dMid) {
  if (dEnd > dMid + 0.03) return false;
  return rI <= 1.45 ? dEnd < 0.42 : rI <= 1.8 && dEnd < 0.25;
}
// one finger joint as a rotation (thumb values may be [x, y] pairs or a single bend amount)
function fingerQ(name, v, charLeft) {
  if (name === 'Thumb') {
    const [x, y] = Array.isArray(v) ? v : [-0.45 * v, 0.25 * v];
    return Q().setFromEuler(new THREE.Euler(x, charLeft ? y : -y, 0));
  }
  return Q().setFromEuler(new THREE.Euler(0, 0, (charLeft ? -1 : 1) * v));
}

// Full-body solve. The body and head always face the camera (no turning); arms and legs move in 3D.
// Any part the camera can't see clearly is left out, so the stage shows its rest pose.
// pose: {world: [...33], image: [...33]} ; hands: [{world:[21], image:[21]}] ; hold: 'left' | 'right' | null
export function solveBody(pose, hands, mirror, hold = null) {
  const W = pose.world, I = pose.image;
  const aspect0 = pose.aspect || 4 / 3;
  const to = (p) => V(mirror ? -p.x : p.x, -p.y, -p.z);
  const side = (charLeft, l, r) => (charLeft !== mirror ? l : r);
  const pt = (charLeft, l, r) => to(W[side(charLeft, l, r)]);
  // the tracker's own confidence only (as in the version that moved best)
  const seenAt = (i, v = 0.4) => (I[i].visibility ?? 1) > v;
  const seen = (charLeft, l, r, v = 0.4) => seenAt(side(charLeft, l, r), v);

  const b = {}, gestures = {};

  const shL = pt(true, P.lSh, P.rSh), shR = pt(false, P.lSh, P.rSh);
  const hipL = pt(true, P.lHip, P.rHip), hipR = pt(false, P.lHip, P.rHip);
  const shMid = shL.clone().add(shR).multiplyScalar(0.5), hipMid = hipL.clone().add(hipR).multiplyScalar(0.5);
  const hipsSeen = seen(true, P.lHip, P.rHip, 0.5) && seen(false, P.lHip, P.rHip, 0.5);
  const up = hipsSeen ? shMid.clone().sub(hipMid) : V(0, 1, 0);

  // pelvis and torso: sideways lean and a little bend, never turned
  // lean: gentle. A close camera makes the shoulder line look tilted, so without hips in view it is halved.
  const Hp = hipsSeen ? noYaw(quatFromFrame(hipL.clone().sub(hipR), V(0, 1, 0)), 0.1, 0) : Q();
  const lean = new THREE.Euler().setFromQuaternion(noYaw(quatFromFrame(shL.clone().sub(shR), up), hipsSeen ? 0.18 : 0.09, 0.2), 'YXZ').z;
  // bowing forward: how far the shoulders are in front of the hips, in 3D. The tracker always estimates the hips
  // (even out of view, e.g. close to the camera), so this works without seeing them. Measured from the parent's own
  // upright posture (remembered, slowly forgotten), so a camera that looks up or down doesn't count as a bow.
  // (Before, the bend only counted with the hips in view and was capped at ~11°, so a bow did nothing.)
  const bowRaw = Math.atan2(shMid.z - hipMid.z, Math.max(0.05, shMid.y - hipMid.y));
  if (bowBase === null) bowBase = Math.min(bowRaw, 0.1);
  bowBase += (bowRaw - bowBase) * (bowRaw < bowBase ? 0.2 : 0.002);
  const nowB = performance.now() / 1000, dtB = clamp(nowB - (bowT || nowB), 0, 0.1); bowT = nowB;
  // A real bow also drops the head toward the shoulder line in the picture (measured: -0.6 -> -0.2/-0.35 shoulder widths);
  // the depth reading alone drifted 6-13° while standing still, which made the body lurch. Both must agree.
  let headDrop = 0;
  if (seenAt(P.nose, 0.5)) {
    const swN = Math.hypot((I[P.lSh].x - I[P.rSh].x) * aspect0, I[P.lSh].y - I[P.rSh].y) || 0.1;
    const noseRel = (I[P.nose].y - (I[P.lSh].y + I[P.rSh].y) / 2) / swN; // negative: nose above the shoulders
    if (noseBase === null) noseBase = Math.min(noseRel, -0.55); // start from a normal upright head (a recording may start mid-bow)
    noseBase += (noseRel - noseBase) * (noseRel < noseBase ? 0.2 : 0.002);
    headDrop = noseRel - noseBase;
  }
  const bowConf = sstep(0.1, 0.25, headDrop);
  bowS += ((bowRaw - bowBase) * 1.3 * bowConf - bowS) * (1 - Math.exp(-dtB * 4)); // smoothed (~0.25 s), x1.3 as the tracker under-reads depth
  let bow = Math.abs(bowS) < 0.05 ? 0 : clamp(bowS - Math.sign(bowS) * 0.05, -0.15, 0.95); // dead zone, ~55° deepest bow
  const Tw = Q().setFromEuler(new THREE.Euler(bow, 0, lean, 'YXZ'));
  const Tl = Hp.clone().invert().multiply(Tw);
  const Th = half(Tl);
  b.hips = arr(Hp); b.spine = arr(Th); b.chest = arr(Th); b.upperChest = arr(Q());
  const T = Hp.clone().multiply(Tl);

  // head: set by the controller from the face tracker (much steadier than the ears)

  // arms (3D) + hands
  for (const charLeft of [true, false]) {
    const S = charLeft ? 'left' : 'right';
    // an arm that is being tracked stays tracked through a short blurry moment (fast waving drops the wrist's visibility
    // to ~0.35 for a few frames): down to 0.15 for up to 0.5 s. Before, the arm dropped to rest and came back = a snap.
    const nowA = performance.now() / 1000, recent = armSeenT[S] != null && nowA - armSeenT[S] < 0.5;
    const vt = recent ? 0.15 : 0.4;
    const ok = seen(charLeft, P.lSh, P.rSh, recent ? 0.3 : 0.5) && seen(charLeft, P.lEl, P.rEl, vt) && seen(charLeft, P.lWr, P.rWr, vt);
    if (ok && seen(charLeft, P.lEl, P.rEl) && seen(charLeft, P.lWr, P.rWr)) armSeenT[S] = nowA; // clearly seen: refresh
    if (!ok) { gestures[S] = 'none'; continue; }
    const sh = pt(charLeft, P.lSh, P.rSh), el = pt(charLeft, P.lEl, P.rEl), wr = pt(charLeft, P.lWr, P.rWr);
    const L = hingeLimb(S + 'Arm', V(charLeft ? 1 : -1, 0, 0), V(0, 0, 1), el.clone().sub(sh), wr.clone().sub(el), 2.5);
    b[S + 'UpperArm'] = arr(limit(T.clone().invert().multiply(L.Uw), 2.9));
    b[S + 'LowerArm'] = arr(L.Ll);

    // hand: only when the hand itself is tracked; otherwise rest
    const wrImg = I[side(charLeft, P.lWr, P.rWr)];
    // which tracked hand belongs to this arm: the nearest one to the body tracker's wrist. The allowed distance grows with
    // the shoulder width (standing closer = everything bigger); a fixed 0.1 threw away one hand ~40% of the time when the
    // body tracker's wrist sat a little off. A hand clearly nearer to the OTHER wrist is never taken (no swapped hands).
    const swImg = Math.hypot((I[P.lSh].x - I[P.rSh].x) * aspect0, I[P.lSh].y - I[P.rSh].y) / aspect0;
    const othImg = I[side(!charLeft, P.lWr, P.rWr)], othOk = (othImg.visibility ?? 1) > 0.4;
    let best = null, bd = Math.max(0.1, 0.45 * swImg);
    for (const h of hands) {
      const d = Math.hypot(h.image[0].x - wrImg.x, h.image[0].y - wrImg.y);
      if (othOk && Math.hypot(h.image[0].x - othImg.x, h.image[0].y - othImg.y) < d * 0.7) continue;
      if (d < bd) { bd = d; best = h; }
    }
    let g = 'nohand';
    handInfo[S] = null;
    const hh = handHold[S];
    if (!best && hh && hh.n < 8 && hold !== S) {
      // the camera lost the hand for a moment (fast moves, blur): keep its last shape, gesture and twist for up to
      // ~0.3 s instead of snapping to an empty hand and back (that made fingers, hearts and wrists flicker)
      hh.n++;
      b[S + 'LowerArm'] = arr(L.Ll.clone().multiply(Q().setFromAxisAngle(V(1, 0, 0), hh.tw)));
      for (const k in hh.b) b[k] = hh.b[k];
      handInfo[S] = { tw: hh.tw, wrist: null, hq: hh.hq, hw: hh.hw };
      gestures[S] = hh.g;
      continue;
    }
    if (!best) { shapeState[S] = null; handHold[S] = null; hqS[S] = null; }
    if (best) {
      const H = best.world.map(to);
      // hand orientation from the hand tracker: palm toward/away from the camera and the wrist bend.
      // Split into "twist" (turning around the forearm) and "bend"; both limited so the hand never
      // spins, and half of the twist goes into the forearm so the wrist doesn't look wrung.
      const f = H[9].clone().sub(H[0]).normalize();
      const sRaw = H[5].clone().sub(H[17]);
      let n, s;
      if (charLeft) { n = V().crossVectors(f, sRaw).normalize(); s = V().crossVectors(n, f); }
      else { n = V().crossVectors(sRaw, f).normalize(); s = V().crossVectors(f, n); }
      const R0 = charLeft ? basis(V(1, 0, 0), V(0, 0, 1), V(0, -1, 0)) : basis(V(-1, 0, 0), V(0, 0, 1), V(0, -1, 0));
      const Hq = Q().setFromRotationMatrix(basis(f, s, n).multiply(R0.clone().transpose()));
      const local = L.Lw.clone().invert().multiply(Hq);               // hand relative to the forearm
      // twist about the forearm (local X). (This used Q(x,0,0,w), but Q() takes no values and always gave "no turn",
      // so the hand never turned with the parent's: palms stayed sideways.)
      const tw = new THREE.Quaternion(local.x, 0, 0, local.w).normalize();
      let tAng = 2 * Math.atan2(tw.x, tw.w); tAng = Math.atan2(Math.sin(tAng), Math.cos(tAng));
      const swing = local.clone().multiply(tw.clone().invert());
      const lastT = this_lastTwist[S] ?? tAng;
      if (Math.abs(tAng - lastT) > 2.4) tAng = lastT;                // ignore sudden flips (tracker mixing up front/back)
      tAng = clamp(tAng, -1.7, 1.7); this_lastTwist[S] = tAng;
      // a hanging, relaxed arm keeps a relaxed wrist (the tracker's wrist angle is unreliable there)
      const fore = V(charLeft ? 1 : -1, 0, 0).applyQuaternion(L.Lw);
      const hang = sstep(-0.5, -0.85, fore.y);               // 0 = forearm level/up, 1 = hanging down
      tAng *= 1 - 0.6 * hang;
      const nowT = performance.now() / 1000;
      if (!twF[S]) twF[S] = new OneEuro(1.2, 0.6);
      tAng = twF[S].f(tAng, nowT);
      // at most ~11° of twist change per camera frame: mid-wave the tracker can mix up palm and back of the hand
      // for a frame or two (palm-to-camera flips to palm-away), which spun the hand 90°+ in one frame
      if (twLast[S] != null) tAng = twLast[S] + clamp(tAng - twLast[S], -0.2, 0.2);
      twLast[S] = tAng;
      const half = Q().setFromAxisAngle(V(1, 0, 0), tAng / 2);
      b[S + 'LowerArm'] = arr(L.Ll.clone().multiply(half));
      // the whole hand's direction (fingers + palm), relative to the body, for the stage. The stage's arm is shorter and
      // leans a different way than the parent's, so a wrist angle copied relative to the forearm pointed his fingers at
      // the camera and his palm at the floor while the parent's palm faced the camera. Smoothed like the twist: quick moves
      // follow, small tracker shake is calmed, at most ~11° per frame, and a front/back mix-up (a jump of 115°+) is ignored
      // for a few frames.
      const hqT = T.clone().invert().multiply(Hq);
      let hs = hqS[S];
      if (!hs) hs = hqS[S] = { q: hqT.clone(), t: nowT, bad: 0 };
      else {
        const ang = hs.q.angleTo(hqT);
        if (ang > 2.0 && hs.bad < 4) hs.bad++;
        else {
          hs.bad = 0;
          const dtq = Math.max(1e-3, nowT - hs.t), fc = 1.0 + 0.5 * (ang / dtq), al = 1 / (1 + 1 / (2 * Math.PI * fc * dtq));
          hs.q.rotateTowards(hqT, Math.min(ang * al, 0.2));
        }
        hs.t = nowT;
      }
      handInfo[S] = { tw: tAng / 2, wrist: best.image[0], hq: hs.q.toArray().map((v) => Math.round(v * 1000) / 1000), hw: Math.round((1 - 0.8 * hang) * 100) / 100 };
      // wrist bend (waving!) read in the PICTURE: the angle between the forearm and the hand on screen.
      // (The 3D estimate had a constant offset that ate the whole allowed range, so the wrist looked stuck.)
      const A2 = (p) => V((mirror ? 1 - p.x : p.x) * aspect0, -p.y, 0);
      const el2 = A2(I[side(charLeft, P.lEl, P.rEl)]), wr2 = A2(best.image[0]), mc2 = A2(best.image[9]);
      const fa = Math.atan2(wr2.y - el2.y, wr2.x - el2.x), ha = Math.atan2(mc2.y - wr2.y, mc2.x - wr2.x);
      let beta = Math.atan2(Math.sin(ha - fa), Math.cos(ha - fa));
      beta = clamp(beta, -1.0, 1.0) * (1 - 0.7 * hang);
      if (betaLast[S] != null) beta = betaLast[S] + clamp(beta - betaLast[S], -0.2, 0.2); // same limit for the wrist bend
      betaLast[S] = beta;
      const Lw2 = L.Lw.clone().multiply(half);
      const zLocal = V(0, 0, 1).applyQuaternion(Lw2.clone().invert());   // the screen's axis, in forearm space
      b[S + 'Hand'] = arr(Q().setFromAxisAngle(zLocal, beta).multiply(half));
      const curls = {};
      for (const [name, ids] of Object.entries(FINGERS)) {
        const pts = [H[0], ...ids.map((i) => H[i])];
        curls[name] = [0, 1, 2].map((k) => clamp(pts[k + 1].clone().sub(pts[k]).angleTo(pts[k + 2].clone().sub(pts[k + 1])), 0, 1.6));
      }
      const sum = (nm) => curls[nm][0] + curls[nm][1] + curls[nm][2];
      // hand shapes, measured on real recordings (ratio = wrist-to-fingertip / wrist-to-knuckle):
      //   open hand: every finger 1.5-2.0
      //   thumbs-up: all four fingers folded (0.4-0.9), thumb sticking out
      //   finger heart: middle/ring/little folded (0.6-0.9), index only half folded (1.0-1.3) and the thumb
      //                 tip crossing the end of the index finger (within 0.2-0.4 of a palm length)
      //   fist: all four folded (index 0.6-1.1 too), thumb resting on the fingers
      //   pointing (e.g. at the eye): index straight (1.5+), thumb resting on the MIDDLE of the index, not its end
      // (Before, the heart needed the index more open than people really hold it and the thumb almost
      //  exactly on the tip, so real hearts were read as fists.)
      // Real hearts (6 recordings): thumb tip 0.22-0.31 palm lengths from the index finger's top joint and 0.30-0.45 from the
      // middle finger. A relaxed half-curled hand has it further (0.36+); a fist has it tucked over the middle finger (<0.25).
      const palm = H[0].distanceTo(H[9]) || 1e-3;
      const ratio = (m, t) => H[0].distanceTo(H[t]) / (H[0].distanceTo(H[m]) || 1e-3);
      const rI = ratio(5, 8), rM = ratio(9, 12), rR = ratio(13, 16), rL = ratio(17, 20);
      const dT = (i) => H[4].distanceTo(H[i]) / palm;
      const othersFolded = rM < 1.2 && rR < 1.2 && rL < 1.25;
      // thumb sticking out, not wrapped over the fingers. Measured: thumbs-up 0.67-0.77 from the middle finger's joint, fists 0.49-0.56
      const thumbAway = (dT(6) > 0.42 && dT(10) > 0.5) || dT(10) > 0.62;
      // the same check in the flat camera picture: a hand turned a little sideways gets a poor 3D (depth) estimate, which
      // read one hand's hearts as fists. Heart in the picture = thumb tip at the index finger's top joint (nearer it than
      // the middle joint) with the index sticking out past the folded middle finger. Used only when the 3D shape is
      // heart-like too (other fingers folded, index not curled into a fist).
      const A2h = best.image.map((p) => V((mirror ? 1 - p.x : p.x) * aspect0, -p.y, 0)), pal2 = A2h[0].distanceTo(A2h[9]) || 1e-3;
      const d2 = (i, j) => A2h[i].distanceTo(A2h[j]) / pal2;
      const heart2d = othersFolded && rI >= 0.9 && d2(4, 7) < 0.6 && d2(4, 6) > d2(4, 7) * 1.3 && d2(8, 12) > 1.0 && dT(10) > 0.26;
      const heart3dOk = othersFolded && rI >= 0.95 && rI - Math.max(rM, rR) >= 0.2 && dT(7) < 0.34 && dT(10) > 0.26 && heartThumb(rI, Math.min(dT(7), dT(8)), dT(6));
      let cand = 'open';
      if (othersFolded && rI < 1.0 && thumbAway) cand = 'thumbsup';
      else if (heart3dOk || heart2d) cand = 'heart';
      else if (othersFolded && rI < 1.15 && !thumbAway) cand = 'fist';
      else if (sum('Index') < 0.9 && sum('Middle') > 1.8 && sum('Ring') > 1.8) cand = 'point';
      // a shape must be held ~0.17 s to start and missing ~0.2 s to end: no flicker between shapes
      const st = shapeState[S] || (shapeState[S] = { cur: 'open', pend: null, n: 0 });
      if (cand === st.cur) { st.pend = null; st.n = 0; }
      else {
        if (cand === st.pend) st.n++; else { st.pend = cand; st.n = 1; }
        // a heart only gives way to a fist after ~0.5 s: a slightly loose thumb reads as a fist for a moment, which made hearts flicker
        // a heart seen only in the flat picture (not in 3D) must hold a little longer (~0.35 s): no short blips
        const need = cand === 'heart' && !heart3dOk ? 9 : st.cur === 'open' ? 5 : st.cur === 'heart' && cand === 'fist' ? 12 : 6;
        if (st.n >= need) { st.cur = cand; st.pend = null; st.n = 0; } // a heart must be held ~0.27 s
      }
      g = st.cur;
      if (hold === S) g = 'hold';
      // follow the real finger bend, a little softer (no snapping to a fist), and let the thumb fold
      // with the fingers so a half-closed hand doesn't look like a thumbs-up
      const soft = {};
      const avg = (sum('Index') + sum('Middle') + sum('Ring') + sum('Little')) / 12;
      for (const nm of Object.keys(curls)) { const k = sum(nm) > 2.4 ? 1.0 : 0.85; soft[nm] = curls[nm].map((a) => a * k); }
      soft.Thumb = curls.Thumb.map((a) => Math.max(a, avg * 0.5));
      const src = HAND_POSES[g] || soft;
      for (const name of Object.keys(FINGERS)) {
        const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
        for (let k = 0; k < 3; k++) {
          let a = src[name][k];
          if (!HAND_POSES[g] && name !== 'Thumb' && k === 0) a = clamp(a - 0.15, 0, 1.6);
          b[S + name + segs[k]] = arr(fingerQ(name, a, charLeft));
        }
      }
      // remember this hand (see the dropout hold above)
      const keep = {}; for (const k in b) if (k.startsWith(S) && k !== S + 'UpperArm' && k !== S + 'LowerArm') keep[k] = b[k];
      handHold[S] = { b: keep, g, tw: handInfo[S].tw, hq: handInfo[S].hq, hw: handInfo[S].hw, n: 0 };
    } else if (hold === S) {
      g = 'hold';
      for (const name of Object.keys(FINGERS)) {
        const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
        for (let k = 0; k < 3; k++) {
          const a = HAND_POSES.hold[name][k];
          b[S + name + segs[k]] = arr(fingerQ(name, a, charLeft));
        }
      }
    }
    gestures[S] = g;
  }

  // legs, read from the FRONT (the camera's depth guess for legs is too noisy and made knees lift):
  // sideways swing from the picture, and knees bend forward only when the leg looks shorter than when
  // standing (crouching). Leg length is measured against the torso so walking nearer doesn't count.
  let legs = 0;
  const aspect = pose.aspect || 4 / 3;
  const P2 = (i) => V((mirror ? 1 - I[i].x : I[i].x) * aspect, -I[i].y, 0);
  const id2 = (charLeft, l, r) => side(charLeft, l, r);
  const torso2 = hipsSeen ? P2(id2(true, P.lSh, P.rSh)).add(P2(id2(false, P.lSh, P.rSh))).multiplyScalar(0.5)
    .distanceTo(P2(id2(true, P.lHip, P.rHip)).add(P2(id2(false, P.lHip, P.rHip))).multiplyScalar(0.5)) : 0;
  const legInfo = {};
  for (const charLeft of [true, false]) {
    const S = charLeft ? 'left' : 'right';
    if (!(hipsSeen && torso2 > 0 && seen(charLeft, P.lKn, P.rKn, 0.5) && seen(charLeft, P.lAn, P.rAn, 0.5))) continue;
    const hp = P2(id2(charLeft, P.lHip, P.rHip)), an = P2(id2(charLeft, P.lAn, P.rAn));
    const leg = an.clone().sub(hp);
    const ratio = leg.length() / torso2;
    // the standing length is remembered but slowly forgotten (a low camera makes legs look longer when you come closer)
    legMax[S] = Math.max((legMax[S] || ratio) * 0.998, ratio);
    const c = ratio / legMax[S];
    legInfo[S] = { alpha: c > 0.85 ? 0 : Math.acos(clamp(c / 0.85, 0, 1)), spread: clamp(Math.atan2(leg.x, -leg.y), -0.75, 0.75) };
    legSeen[S] = { info: legInfo[S], n: 0 };
  }
  // feet are often at the edge of the picture and blink in and out of view: keep the last leg pose for a
  // moment (~0.3 s) instead of snapping back to standing and out again
  for (const S of ['left', 'right']) {
    if (legInfo[S] || !legSeen[S] || !hipsSeen) continue;
    if (++legSeen[S].n <= 10) legInfo[S] = legSeen[S].info; else legSeen[S] = null;
  }
  // a crouch bends both knees: use the smaller bend of the two (one leg hidden or turned can't fake a bend)
  const both = legInfo.left && legInfo.right;
  const crouch = both ? Math.min(legInfo.left.alpha, legInfo.right.alpha) : 0;
  for (const S of ['left', 'right']) {
    if (!legInfo[S]) continue;
    legs++;
    const alpha = crouch, spread = legInfo[S].spread;
    const ULw = Q().setFromAxisAngle(V(0, 0, 1), spread).multiply(Q().setFromAxisAngle(V(1, 0, 0), -alpha));
    b[S + 'UpperLeg'] = arr(Hp.clone().invert().multiply(ULw));
    b[S + 'LowerLeg'] = arr(Q().setFromAxisAngle(V(1, 0, 0), Math.min(2 * alpha, 2.3)));
    b[S + 'Foot'] = arr(Q().setFromAxisAngle(V(1, 0, 0), -alpha).multiply(Q().setFromAxisAngle(V(0, 0, 1), -spread)));
  }

  // arm positions relative to the shoulders, measured in shoulder widths. The stage uses these to put
  // Dai's hands in the same place relative to HIS body and face (his arms are short and his head big,
  // so copying only the angles left his hands too low).
  // up/down and sideways come from the PICTURE (what the parent sees, even with a low or tilted camera);
  // forward/back comes from the 3D estimate. Both measured in shoulder widths.
  const sw = shL.distanceTo(shR) || 0.35;
  let sw2 = P2(id2(true, P.lSh, P.rSh)).distanceTo(P2(id2(false, P.lSh, P.rSh))) || 0.1;
  if (torso2 > 0) sw2 = Math.max(sw2, torso2 * 0.6); // turned sideways the shoulders look narrow: don't let that stretch the arms
  const armPos = {};
  for (const charLeft of [true, false]) {
    const S = charLeft ? 'left' : 'right';
    if (!(S + 'UpperArm' in b)) continue;
    const sh3 = pt(charLeft, P.lSh, P.rSh), sh2 = P2(id2(charLeft, P.lSh, P.rSh));
    const rel = (l, r) => {
      const v2 = P2(id2(charLeft, l, r)).sub(sh2).divideScalar(sw2), v3 = pt(charLeft, l, r).sub(sh3).divideScalar(sw);
      return [v2.x, v2.y, v3.z].map((n) => Math.round(n * 1000) / 1000);
    };
    // how stretched the arm is (0 = folded, 1 = straight), from the real 3D arm lengths
    const el3 = pt(charLeft, P.lEl, P.rEl), wr3 = pt(charLeft, P.lWr, P.rWr);
    const ext = sh3.distanceTo(wr3) / ((sh3.distanceTo(el3) + el3.distanceTo(wr3)) || 1);
    const w = rel(P.lWr, P.rWr);
    const hi = handInfo[S];
    // the hand tracker's wrist is more exact than the body tracker's. Its correction is kept as a smooth offset that fades
    // out when the hand is lost (switching straight between the two made the arm jump every time the hand came and went)
    const wo = wristOff[S] || (wristOff[S] = { x: 0, y: 0 });
    if (hi && hi.wrist) {
      const hw = V((mirror ? 1 - hi.wrist.x : hi.wrist.x) * aspect, -hi.wrist.y, 0).sub(sh2).divideScalar(sw2);
      wo.x += (hw.x - w[0] - wo.x) * 0.5; wo.y += (hw.y - w[1] - wo.y) * 0.5;
    } else { wo.x *= 0.85; wo.y *= 0.85; }
    w[0] = Math.round((w[0] + wo.x) * 1000) / 1000; w[1] = Math.round((w[1] + wo.y) * 1000) / 1000;
    // the parent's arm length in shoulder widths (smoothed): hand positions are sent to Dai in ARM lengths,
    // so his much shorter arms make the same shape (same angles, same elbow bend) instead of over-reaching
    const al = clamp((sh3.distanceTo(el3) + el3.distanceTo(wr3)) / (sw || 1), 1.1, 2.0);
    armLen[S] = armLen[S] ? armLen[S] * 0.9 + al * 0.1 : al;
    armPos[S] = { w, e: rel(P.lEl, P.rEl), ext: Math.round(clamp(ext, 0.05, 1) * 1000) / 1000, al: Math.round(armLen[S] * 1000) / 1000 };
    if (hi && hi.hq) { armPos[S].hq = hi.hq; armPos[S].hw = hi.hw; } // the hand's direction relative to the body (palm facing)
    if (hi) armPos[S].tw = Math.round(hi.tw * 1000) / 1000; // forearm's half of the hand twist (the stage keeps it; palms face the right way)
  }
  // the parent's torso length in shoulder widths (Dai's torso is much shorter than a grown-up's)
  // how high the parent's nose is above the shoulders (Dai's head is much bigger, so hands near the face go higher)
  if (seenAt(P.nose, 0.5)) {
    const shM = P2(P.lSh).add(P2(P.rSh)).multiplyScalar(0.5);
    const hd = (P2(P.nose).y - shM.y) / sw2;
    if (hd > 0.15) armPos.head = Math.round(hd * 1000) / 1000;
  }
  if (hipsSeen && torso2 > 0) armPos.torso = Math.round((torso2 / sw2) * 1000) / 1000;
  // how far apart the two wrists are, in shoulder widths (clapping: about 0.25-0.35)
  if (armPos.left && armPos.right) armPos.clap = Math.round(P2(P.lWr).distanceTo(P2(P.rWr)) / sw2 * 1000) / 1000;

  // sideways stepping
  const hx = hipsSeen ? (I[P.lHip].x + I[P.rHip].x) / 2 : (I[P.lSh].x + I[P.rSh].x) / 2;
  const off = clamp((mirror ? 0.5 - hx : hx - 0.5) * 1.2, -0.45, 0.45);
  return { b, h: [Math.round(off * 1000) / 1000, 0, 0], legs, gestures, body: true, armPos };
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

export function headFromFace(matrix, mirror, filter, ts) {
  const eu = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().fromArray(matrix), 'YXZ');
  const [hp] = filter.run([{ x: eu.x, y: mirror ? -eu.z : eu.z, z: 0 }], ts);
  const pitch = clamp(hp.x, -0.25, 0.25) * 0.5, roll = clamp(hp.y, -0.2, 0.2) * 0.5; // gentle: whole head at most ~14° nod, ~11° tilt
  return Q().setFromEuler(new THREE.Euler(pitch, 0, roll)).toArray().map((n) => Math.round(n * 1000) / 1000);
}

// ---------- touching the face: which part is the index fingertip on? ----------
// Measured in the camera picture against the parent's own nose, mouth, eyes and ears.
export function findTouch(I, hands, aspect, mirror, st) {
  const P = (i) => ({ x: I[i].x * aspect, y: I[i].y });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const unit = dist(P(11), P(12)) / 5 || 1e-3; // shoulder width / 5 ≈ the distance between the eyes
  const mid = (i, j) => ({ x: (P(i).x + P(j).x) / 2, y: (P(i).y + P(j).y) / 2 });
  // both hands together in front of the face is a clap (or prayer), not a touch
  if (dist(P(15), P(16)) / (unit * 5) < 0.5) { st.cand = null; st.frames = 0; return null; }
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
        // ...and the other fingers folded: a POINTING hand. An open hand (waving, hand up near the chin) has a straight index
        // too, which made him point at his mouth/ear mid-wave. Wrist-to-tip / wrist-to-knuckle: open 1.7-1.9, folded under 1.3.
        const d3 = (i, j) => Math.hypot(W[j].x - W[i].x, W[j].y - W[i].y, W[j].z - W[i].z);
        const folded = (k, t) => d3(0, t) / (d3(0, k) || 1e-3) < 1.35;
        extended = angle(seg(5, 6), seg(6, 7)) + angle(seg(6, 7), seg(7, 8)) < 1.0 && folded(9, 12) && folded(13, 16);
      }
    }
    if (!tip) continue; // no tracked hand = can't tell a pointing finger from a waving hand: no touch
    if (!extended) continue;
    for (const [part, q] of Object.entries(parts)) {
      let d = dist(tip, q) / unit;
      if (part.endsWith('Ear')) {
        // an ear touch must be at ear height: a waving hand up beside the head is not a touch
        const eyeY = (P(2).y + P(5).y) / 2, mouthY = mid(9, 10).y;
        if (tip.y < eyeY - unit * 0.6 || tip.y > mouthY + unit * 0.4) continue;
        d *= 1.4; // and closer than for the nose or mouth
      }
      if (st.cand && st.cand.part === part && st.cand.hand === hand) d *= 0.75; // stay on the same part
      if (d < 1.0 && (!best || d < best.d)) best = { part, hand, d };
    }
  }
  // must stay on the same part for ~0.15 s before Dai reacts (no flicker when a hand passes the face)
  if (!best) { st.cand = null; st.frames = 0; return null; }
  if (st.cand && st.cand.part === best.part && st.cand.hand === best.hand) st.frames++; else { st.cand = best; st.frames = 0; }
  if (st.frames < 5) return null;
  const w = Math.round(Math.min(1, Math.max(0, (1.0 - best.d) / 0.45)) * 100) / 100;
  return { part: best.part, hand: best.hand, w };
}

