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

const this_lastTwist = {}, legMax = {};
// keep only the sideways lean / forward nod of a rotation: no turning away from the camera
function noYaw(q, maxLean = 0.35, maxNod = 0.35) {
  const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
  return Q().setFromEuler(new THREE.Euler(clamp(e.x, -maxNod, maxNod), 0, clamp(e.z, -maxLean, maxLean), 'YXZ'));
}
const HAND_POSES = {
  point: { Thumb: [0.3, 0.5, 0.4], Index: [0, 0, 0], Middle: [1.4, 1.5, 1.0], Ring: [1.4, 1.5, 1.0], Little: [1.4, 1.5, 1.0] },
  fist: { Thumb: [0.4, 0.7, 0.6], Index: [1.4, 1.5, 1.0], Middle: [1.4, 1.5, 1.0], Ring: [1.4, 1.5, 1.0], Little: [1.4, 1.5, 1.0] },
  hold: { Thumb: [0.3, 0.5, 0.4], Index: [0.8, 0.9, 0.6], Middle: [0.9, 1.0, 0.6], Ring: [0.9, 1.0, 0.6], Little: [0.9, 1.0, 0.6] },
};

// Full-body solve. The body and head always face the camera (no turning); arms and legs move in 3D.
// Any part the camera can't see clearly is left out, so the stage shows its rest pose.
// pose: {world: [...33], image: [...33]} ; hands: [{world:[21], image:[21]}] ; hold: 'left' | 'right' | null
export function solveBody(pose, hands, mirror, hold = null) {
  const W = pose.world, I = pose.image;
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
  const Tw = noYaw(quatFromFrame(shL.clone().sub(shR), up), hipsSeen ? 0.18 : 0.09, 0.2);
  const Tl = Hp.clone().invert().multiply(Tw);
  const Th = half(Tl);
  b.hips = arr(Hp); b.spine = arr(Th); b.chest = arr(Th); b.upperChest = arr(Q());
  const T = Hp.clone().multiply(Tl);

  // head: set by the controller from the face tracker (much steadier than the ears)

  // arms (3D) + hands
  for (const charLeft of [true, false]) {
    const S = charLeft ? 'left' : 'right';
    const ok = seen(charLeft, P.lSh, P.rSh, 0.5) && seen(charLeft, P.lEl, P.rEl) && seen(charLeft, P.lWr, P.rWr);
    if (!ok) { gestures[S] = 'none'; continue; }
    const sh = pt(charLeft, P.lSh, P.rSh), el = pt(charLeft, P.lEl, P.rEl), wr = pt(charLeft, P.lWr, P.rWr);
    const L = hingeLimb(S + 'Arm', V(charLeft ? 1 : -1, 0, 0), V(0, 0, 1), el.clone().sub(sh), wr.clone().sub(el), 2.5);
    b[S + 'UpperArm'] = arr(limit(T.clone().invert().multiply(L.Uw), 2.9));
    b[S + 'LowerArm'] = arr(L.Ll);

    // hand: only when the hand itself is tracked; otherwise rest
    const wrImg = I[side(charLeft, P.lWr, P.rWr)];
    let best = null, bd = 0.1;
    for (const h of hands) { const d = Math.hypot(h.image[0].x - wrImg.x, h.image[0].y - wrImg.y); if (d < bd) { bd = d; best = h; } }
    let g = 'nohand';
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
      const tw = Q(local.x, 0, 0, local.w).normalize();               // twist about the forearm (local X)
      let tAng = 2 * Math.atan2(tw.x, tw.w); tAng = Math.atan2(Math.sin(tAng), Math.cos(tAng));
      const swing = local.clone().multiply(tw.clone().invert());
      const lastT = this_lastTwist[S] ?? tAng;
      if (Math.abs(tAng - lastT) > 2.4) tAng = lastT;                // ignore sudden flips (tracker mixing up front/back)
      tAng = clamp(tAng, -1.7, 1.7); this_lastTwist[S] = tAng;
      // a hanging, relaxed arm keeps a relaxed wrist (the tracker's wrist angle is unreliable there)
      const fore = V(charLeft ? 1 : -1, 0, 0).applyQuaternion(L.Lw);
      const hang = sstep(-0.5, -0.85, fore.y);               // 0 = forearm level/up, 1 = hanging down
      tAng *= 1 - 0.6 * hang;
      const half = Q().setFromAxisAngle(V(1, 0, 0), tAng / 2);
      b[S + 'LowerArm'] = arr(L.Ll.clone().multiply(half));
      b[S + 'Hand'] = arr(limit(Q().slerp(swing, 1 - 0.75 * hang), 0.5).multiply(half));
      const curls = {};
      for (const [name, ids] of Object.entries(FINGERS)) {
        const pts = [H[0], ...ids.map((i) => H[i])];
        curls[name] = [0, 1, 2].map((k) => clamp(pts[k + 1].clone().sub(pts[k]).angleTo(pts[k + 2].clone().sub(pts[k + 1])), 0, 1.6));
      }
      const sum = (nm) => curls[nm][0] + curls[nm][1] + curls[nm][2];
      g = 'open';
      if (sum('Index') < 0.9 && sum('Middle') > 1.8 && sum('Ring') > 1.8) g = 'point';
      if (hold === S) g = 'hold';
      // follow the real finger bend, a little softer (no snapping to a fist), and let the thumb fold
      // with the fingers so a half-closed hand doesn't look like a thumbs-up
      const soft = {};
      const avg = (sum('Index') + sum('Middle') + sum('Ring') + sum('Little')) / 12;
      for (const nm of Object.keys(curls)) soft[nm] = curls[nm].map((a) => a * 0.8);
      soft.Thumb = curls.Thumb.map((a) => Math.max(a, avg * 0.5));
      const src = HAND_POSES[g] || soft;
      for (const name of Object.keys(FINGERS)) {
        const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
        for (let k = 0; k < 3; k++) {
          let a = src[name][k];
          if (!HAND_POSES[g] && name !== 'Thumb' && k === 0) a = clamp(a - 0.15, 0, 1.6);
          b[S + name + segs[k]] = arr(name === 'Thumb' ? Q().setFromEuler(new THREE.Euler(0, (charLeft ? -1 : 1) * a * 0.6, 0))
            : Q().setFromEuler(new THREE.Euler(0, 0, (charLeft ? -1 : 1) * a)));
        }
      }
    } else if (hold === S) {
      g = 'hold';
      for (const name of Object.keys(FINGERS)) {
        const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
        for (let k = 0; k < 3; k++) {
          const a = HAND_POSES.hold[name][k];
          b[S + name + segs[k]] = arr(name === 'Thumb' ? Q().setFromEuler(new THREE.Euler(0, (charLeft ? -1 : 1) * a * 0.6, 0))
            : Q().setFromEuler(new THREE.Euler(0, 0, (charLeft ? -1 : 1) * a)));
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
    legInfo[S] = { alpha: c > 0.85 ? 0 : Math.acos(clamp(c / 0.85, 0, 1)), spread: clamp(Math.atan2(leg.x, -leg.y), -0.5, 0.5) };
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
    armPos[S] = { w: rel(P.lWr, P.rWr), e: rel(P.lEl, P.rEl) };
  }
  // the parent's torso length in shoulder widths (Dai's torso is much shorter than a grown-up's)
  if (hipsSeen && torso2 > 0) armPos.torso = Math.round((torso2 / sw2) * 1000) / 1000;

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

// ---------- FRONT-VIEW BODY MODE ----------
// The character always faces the camera. Only movements that read well from the front:
// arms/legs swing in the screen plane, knees bend forward when crouching, hands turn the palm
// to the camera, the body leans sideways and walks sideways. No twisting, so it stays smooth.
const Rz = (a) => Q().setFromAxisAngle(V(0, 0, 1), a);
const Rx = (a) => Q().setFromAxisAngle(V(1, 0, 0), a);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const ang = (v) => Math.atan2(v.y, v.x);
const FINGER_IDS = { Thumb: [1, 2, 3, 4], Index: [5, 6, 7, 8], Middle: [9, 10, 11, 12], Ring: [13, 14, 15, 16], Little: [17, 18, 19, 20] };

export class FrontSolver {
  constructor() { this.reset(); }
  reset() { this.legMax = {}; this.lastU = {}; this.lastL = {}; this.phi = { left: 0, right: 0 }; }

  // pose: {image:[33]} (filtered), hands: [{image:[21], world:[21]}], face: {cats, matrix} | null
  // aspect: video width/height, hold: 'left' | 'right' | null (hand holding an item)
  solve({ pose, hands, face, aspect, mirror, hold }) {
    const I = pose.image;
    const P2 = (p) => V((mirror ? 1 - p.x : p.x) * aspect, -p.y, 0);
    const idx = (charLeft, l, r) => (charLeft !== mirror ? l : r);
    const pt = (charLeft, l, r) => P2(I[idx(charLeft, l, r)]);
    const vis = (charLeft, l, r) => I[idx(charLeft, l, r)].visibility ?? 1;
    const b = {}, gestures = {};

    // body scale from the torso, so moving nearer/farther doesn't look like crouching
    const shL = pt(true, 11, 12), shR = pt(false, 11, 12), hipL = pt(true, 23, 24), hipR = pt(false, 23, 24);
    const shMid = shL.clone().add(shR).multiplyScalar(0.5), hipMid = hipL.clone().add(hipR).multiplyScalar(0.5);
    const hipsSeen = vis(true, 23, 24) > 0.5 && vis(false, 23, 24) > 0.5;
    const sw = shL.distanceTo(shR);
    const torso = hipsSeen ? shMid.distanceTo(hipMid) : sw * 1.25;

    // lean: sideways only
    const rollH = hipsSeen ? clamp(ang(hipL.clone().sub(hipR)), -0.25, 0.25) : 0;
    const rollS = clamp(wrap(ang(shL.clone().sub(shR)) - rollH), -0.35, 0.35);
    b.hips = arr(Rz(rollH)); b.spine = arr(Rz(rollS / 2)); b.chest = arr(Rz(rollS / 2)); b.upperChest = arr(Q());
    const torsoRoll = rollH + rollS;

    // head: nod and tilt only (always faces the camera)
    let pitch = 0, roll;
    if (face && face.matrix) {
      const eu = new THREE.Euler().setFromRotationMatrix(new THREE.Matrix4().fromArray(face.matrix), 'YXZ');
      pitch = clamp(eu.x, -0.35, 0.35); roll = clamp(mirror ? -eu.z : eu.z, -0.4, 0.4);
    } else {
      roll = clamp(ang(pt(true, 2, 5).sub(pt(false, 2, 5))), -0.4, 0.4);
    }
    const headLocal = Rz(wrap(roll - torsoRoll) * 0.5).multiply(Rx(pitch * 0.5));
    b.neck = arr(headLocal); b.head = arr(headLocal);

    // arms
    for (const charLeft of [true, false]) {
      const S = charLeft ? 'left' : 'right';
      const a0 = charLeft ? 0 : Math.PI;
      const ok = vis(charLeft, 11, 12) > 0.5 && vis(charLeft, 13, 14) > 0.4 && vis(charLeft, 15, 16) > 0.4;
      if (!ok) { gestures[S] = 'none'; continue; }
      const sh = pt(charLeft, 11, 12), el = pt(charLeft, 13, 14), wr = pt(charLeft, 15, 16);
      const u = el.clone().sub(sh), l = wr.clone().sub(el);
      // a limb pointing at the camera looks very short and its angle is noise: keep the last angle
      let Uz = u.length() > 0.3 * sw ? wrap(ang(u) - a0) : (this.lastU[S] ?? wrap(ang(u) - a0));
      let Lz = l.length() > 0.25 * sw ? wrap(ang(l) - a0) : (this.lastL[S] ?? Uz);
      this.lastU[S] = Uz; this.lastL[S] = Lz;
      const rel = clamp(wrap(Lz - Uz), -2.6, 2.6); Lz = Uz + rel;

      // hand that belongs to this wrist
      const wImg = I[idx(charLeft, 15, 16)];
      let hand = null, bd = 0.12;
      for (const h of hands) { const d = Math.hypot(h.image[0].x - wImg.x, h.image[0].y - wImg.y); if (d < bd) { bd = d; hand = h; } }

      // palm toward the camera or not (a turn around the forearm, split forearm/hand)
      let phiT = hold === S ? -1.2 : 0, Hz = Lz, curls = null;
      if (hand) {
        const to3 = (p) => V(mirror ? -p.x : p.x, -p.y, -p.z);
        const H = hand.world.map(to3);
        const f = H[9].clone().sub(H[0]).normalize(), sRaw = H[5].clone().sub(H[17]);
        const n = (charLeft ? V().crossVectors(f, sRaw) : V().crossVectors(sRaw, f)).normalize();
        phiT = clamp(-n.z * 1.6, -1.5, 1.5);
        if (hold === S) phiT = Math.min(phiT, -0.9);
        const hd = P2(hand.image[9]).sub(P2(hand.image[0]));
        if (hd.length() > 0.02) Hz = Lz + clamp(wrap(wrap(ang(hd) - a0) - Lz), -0.9, 0.9);
        curls = {};
        for (const [name, ids] of Object.entries(FINGER_IDS)) {
          const pts = [H[0], ...ids.map((i) => H[i])];
          curls[name] = [0, 1, 2].map((k) => clamp(pts[k + 1].clone().sub(pts[k]).angleTo(pts[k + 2].clone().sub(pts[k + 1])), 0, 1.6));
        }
      }
      this.phi[S] += (phiT - this.phi[S]) * 0.35;
      const phi = this.phi[S];
      const Uw = Rz(Uz), Lw = Rz(Lz).multiply(Rx(phi * 0.5)), Hw = Rz(Hz).multiply(Rx(phi));
      b[S + 'UpperArm'] = arr(Rz(wrap(Uz - torsoRoll)));
      b[S + 'LowerArm'] = arr(Uw.clone().invert().multiply(Lw));
      b[S + 'Hand'] = arr(Lw.clone().invert().multiply(Hw));

      // fingers: clean poses for pointing and holding, otherwise follow the hand
      let g = 'open';
      if (curls) {
        const sum = (nm) => curls[nm][0] + curls[nm][1] + curls[nm][2];
        if (sum('Index') < 0.9 && sum('Middle') > 1.8 && sum('Ring') > 1.8) g = 'point';
        else if (sum('Index') > 1.8 && sum('Middle') > 1.8 && sum('Ring') > 1.8 && sum('Little') > 1.5) g = 'fist';
      }
      if (hold === S) g = 'hold';
      gestures[S] = g;
      const POSES = {
        point: { Thumb: [0.3, 0.5, 0.4], Index: [0, 0, 0], Middle: [1.4, 1.5, 1.0], Ring: [1.4, 1.5, 1.0], Little: [1.4, 1.5, 1.0] },
        fist: { Thumb: [0.4, 0.7, 0.6], Index: [1.4, 1.5, 1.0], Middle: [1.4, 1.5, 1.0], Ring: [1.4, 1.5, 1.0], Little: [1.4, 1.5, 1.0] },
        hold: { Thumb: [0.3, 0.5, 0.4], Index: [0.8, 0.9, 0.6], Middle: [0.9, 1.0, 0.6], Ring: [0.9, 1.0, 0.6], Little: [0.9, 1.0, 0.6] },
      };
      const src = POSES[g] || curls;
      if (src) {
        for (const [name] of Object.entries(FINGER_IDS)) {
          const segs = name === 'Thumb' ? SEG.Thumb : SEG.other;
          for (let k = 0; k < 3; k++) {
            let a = src[name][k];
            if (!POSES[g] && name !== 'Thumb' && k === 0) a = clamp(a - 0.15, 0, 1.6);
            const q = name === 'Thumb' ? Q().setFromEuler(new THREE.Euler(0, (charLeft ? -1 : 1) * a * 0.6, 0))
              : Q().setFromEuler(new THREE.Euler(0, 0, (charLeft ? -1 : 1) * a));
            b[S + name + segs[k]] = arr(q);
          }
        }
      }
    }

    // legs: sideways swing + knees bending forward when crouching (from how short the leg looks)
    let legs = 0;
    for (const charLeft of [true, false]) {
      const S = charLeft ? 'left' : 'right';
      if (!(hipsSeen && vis(charLeft, 25, 26) > 0.5 && vis(charLeft, 27, 28) > 0.5)) continue;
      legs++;
      const hp = pt(charLeft, 23, 24), an = pt(charLeft, 27, 28);
      const leg = an.clone().sub(hp);
      const ratio = leg.length() / torso;
      this.legMax[S] = Math.max((this.legMax[S] || ratio) * 0.9995, ratio);
      const c = clamp(ratio / this.legMax[S], 0.35, 1);
      const alpha = c > 0.97 ? 0 : Math.acos(c);
      const spread = clamp(wrap(ang(leg) + Math.PI / 2), -0.6, 0.6);
      const ULw = Rz(spread).multiply(Rx(-alpha));
      b[S + 'UpperLeg'] = arr(Rz(-rollH).multiply(ULw));
      b[S + 'LowerLeg'] = arr(Rx(Math.min(2 * alpha, 2.3)));
      b[S + 'Foot'] = arr(Rx(-alpha).multiply(Rz(-spread)));
    }

    // walking sideways: move across the rug
    const off = clamp(((hipsSeen ? hipMid.x : shMid.x) - aspect / 2) / torso * 0.25, -0.6, 0.6);
    return { b, h: [Math.round(off * 1000) / 1000, 0, 0], legs, gestures };
  }
}

// ---------- head nod/tilt from the face tracker (shared by controller and replay) ----------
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

