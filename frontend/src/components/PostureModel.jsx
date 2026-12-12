import React, { useRef, useEffect, useMemo, Suspense } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, useGLTF, RoundedBox, ContactShadows, Line } from '@react-three/drei';
import * as THREE from 'three';

import { postureOf, tierOf } from '../postures';
import { rampColor } from './Heatmap';

/* Pose per model class (radians / metres):
     hinge  whole upper body pivots at the hips: + forward, − recline
     flex   spine rounds forward, spread over lower / mid / upper back
     bend   side bend, + towards the sitter's left
     head   extra nod: + down, − up (keeps the gaze level when hinged)
     slide  pelvis slides forward on the seat
     thigh  thighs tilt down (+) or up (−) from horizontal
     knee   extra knee bend: + tucks the feet back, − pushes them forward
     cross  +1 left leg over right, −1 right over left
     view   camera angle that shows this posture best (0 = front, π/2 = side)
     lookY  height the camera aims at (higher when standing); the camera
            itself stays at one height */
const POSES = {
  upright:         { hinge: -0.04, view: 0.62 },
  lean_left:       { hinge: 0.02, flex: 0.04, bend: 0.42, view: 0.32 },
  lean_right:      { hinge: 0.02, flex: 0.04, bend: -0.42, view: 0.32 },
  lean_forward:    { hinge: 0.5, flex: 0.18, head: -0.42, view: 1.32 },
  slouch_back:     { hinge: -0.36, flex: 0.55, head: 0.05, slide: 0.13, thigh: -0.12, knee: -0.35, view: 1.32 },
  perch_edge:      { hinge: 0.1, head: -0.08, slide: 0.2, thigh: 0.3, knee: 0.3, view: 1.2 },
  cross_leg_left:  { bend: 0.04, cross: 1, view: 0.5 },
  cross_leg_right: { bend: -0.04, cross: -1, view: 0.5 },
  no_contact:      { hinge: 0.42, flex: 0.12, head: -0.34, slide: 0.04, view: 1.25 },   // off the backrest
  empty:           { standing: true, view: 0.5, lookY: 0.86 },
  // dual model (seat + backrest)
  upright_ergonomic:       { hinge: -0.06, view: 0.62 },
  normal_relaxed:          { hinge: -0.14, flex: 0.1, slide: 0.03, view: 0.9 },
  lean_back_recline:       { hinge: -0.34, flex: 0.06, head: 0.18, slide: 0.06, knee: -0.15, view: 1.32 },
  cross_leg_left_recline:  { hinge: -0.3, bend: 0.04, head: 0.14, cross: 1, view: 0.75 },
  cross_leg_right_recline: { hinge: -0.3, bend: -0.04, head: 0.14, cross: -1, view: 0.75 },
  lean_forward_no_back:    { hinge: 0.5, flex: 0.18, head: -0.42, view: 1.32 },
  perch_front_edge:        { hinge: 0.1, head: -0.08, slide: 0.2, thigh: 0.3, knee: 0.3, view: 1.2 },
  slouch_lumbar_left:      { hinge: -0.36, flex: 0.55, head: 0.05, slide: 0.13, thigh: -0.12, knee: -0.35, bend: 0.22, view: 1.0 },
  slouch_lumbar_right:     { hinge: -0.36, flex: 0.55, head: 0.05, slide: 0.13, thigh: -0.12, knee: -0.35, bend: -0.22, view: 1.0 },
  empty_seat:              { standing: true, view: 0.5, lookY: 0.86 },
};
const KEYS = ['hinge', 'flex', 'bend', 'head', 'slide', 'thigh', 'knee', 'cross'];
const poseOf = (posture) => POSES[posture] ?? POSES.empty;

// Where the figure stands when the seat is empty: beside the chair, not in it.
const ASIDE = { x: -0.58, z: 0.26 };

const lerp = THREE.MathUtils.lerp;

/** Eases every pose value toward the class target; returns the live values. */
function usePose(posture) {
  const cur = useRef({ ...Object.fromEntries(KEYS.map((k) => [k, 0])), sit: 1 });
  return (delta) => {
    const t = poseOf(posture);
    const s = Math.min(3.5 * delta, 1);
    const c = cur.current;
    for (const k of KEYS) c[k] = lerp(c[k], t[k] ?? 0, s);
    c.sit = lerp(c.sit, t.standing ? 0 : 1, s);
    return c;
  };
}

/* ─────────────────────────── Avatar from GLB ────────────────────────────
   frontend/public/boy_sitting.glb: a Mixamo-rigged avatar with a seated idle
   clip. The clip isn't played: its torso drifts ~15° forward and back, which
   would show a lean the model never predicted. One upright frame of it is the
   seated base, the file's standing bind pose is used for an empty seat, and
   each class's pose is layered on top. */

const MODEL_URL = '/boy_sitting.glb';
const SIT_FRAME = 3.6;          // s into the clip: torso upright, hands on thighs
const SEAT = { y: 0.0, z: -0.07 };   // seated hips sit just above the cushion, back near the backrest
/* Where each hand rests, measured from the upright seated pose, in the
   thigh's own frame: f = fraction of the way from hip to knee, h = height
   above the hip–knee line, w = sideways (towards the sitter's right), and
   the palm's direction. Kept every frame, so the hands stay on the thighs
   however the legs and torso move. */
const HAND_REST = {
  left:  { f: 0.736, h: 0.125, w: -0.009, dir: [0.946, 0.202, 0.253] },
  right: { f: 0.861, h: 0.111, w: 0.018, dir: [0.905, 0.103, -0.412] },
};

// Character-space axes: the avatar faces +z and its left is +x.
const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);
const _q = new THREE.Quaternion();
const _pq = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _n = new THREE.Vector3();
const _td = new THREE.Vector3(), _tu = new THREE.Vector3(), _tw = new THREE.Vector3();
const _target = new THREE.Vector3(), _dir = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** Turns a bone by `angle` about a character-space axis, whatever its own
 *  local axes are. Call parents before children. */
function turn(bone, axis, angle) {
  if (!bone || !angle) return;
  bone.parent.getWorldQuaternion(_pq);
  _axis.copy(axis).applyQuaternion(_pq.invert());
  bone.quaternion.premultiply(_q.setFromAxisAngle(_axis, angle));
}

/** Two-bone IK: bends the elbow until the wrist is as far from the shoulder
 *  as `target`, then swings the upper arm so the wrist lands on it. */
function reach(arm, fore, hand, target) {
  arm.getWorldPosition(_a); fore.getWorldPosition(_b); hand.getWorldPosition(_c);
  const ab = _a.distanceTo(_b), bc = _b.distanceTo(_c);
  const at = THREE.MathUtils.clamp(_a.distanceTo(target), Math.abs(ab - bc) + 1e-3, ab + bc - 1e-3);
  _v1.subVectors(_c, _b); _v2.subVectors(_a, _b);
  const want = Math.acos(THREE.MathUtils.clamp((ab * ab + bc * bc - at * at) / (2 * ab * bc), -1, 1));
  _n.crossVectors(_v1, _v2);
  if (_n.lengthSq() > 1e-12) turn(fore, _n.normalize(), _v1.angleTo(_v2) - want);

  hand.getWorldPosition(_c);
  _v1.subVectors(_c, _a); _v2.subVectors(target, _a);
  _n.crossVectors(_v1, _v2);
  if (_n.lengthSq() > 1e-12) turn(arm, _n.normalize(), _v1.angleTo(_v2));
}

/* Floor heights of the ankle and toe joints in the upright seated pose, whose
   feet sit flat on the floor. Every seated pose is brought back to these. */
const ANKLE_Y = 0.127, TOE_Y = 0.042;

/** Swings `bone` about the sideways axis until `tip` is at height `y`, keeping
 *  the tip on the side it already points to. Returns the angle turned.
 *  `weight` blends from no change (0) to fully planted (1). */
function plant(bone, tip, y, weight, onlyDown = false) {
  if (!bone || !tip || weight < 0.01) return 0;
  bone.getWorldPosition(_a); tip.getWorldPosition(_b);
  if (onlyDown && _b.y <= y) return 0;
  const dy = _b.y - _a.y, dz = _b.z - _a.z;
  const r = Math.hypot(dy, dz);
  if (r < 1e-6) return 0;
  const now = Math.atan2(dz, -dy);                       // 0 = straight down, + = forward
  const want = Math.sign(now || 1) * Math.acos(THREE.MathUtils.clamp((_a.y - y) / r, -1, 1));
  const angle = (now - want) * weight;
  turn(bone, AX, angle);
  return angle;
}

/** Turns a bone so the direction from it to `tip` becomes `dir`. */
function aim(bone, tip, dir) {
  bone.getWorldPosition(_a); tip.getWorldPosition(_b);
  _v1.subVectors(_b, _a);
  _n.crossVectors(_v1, dir);
  if (_n.lengthSq() > 1e-12) turn(bone, _n.normalize(), _v1.angleTo(dir));
}

/** Puts a hand back at its resting spot on a thigh (see HAND_REST).
 *  `weight` 0 leaves the arm as it is, 1 puts the hand fully on the thigh. */
function restHand(arm, fore, hand, finger, upLeg, knee, rest, weight) {
  if (!arm || !fore || !hand || !finger || !upLeg || !knee || weight < 0.01) return;
  upLeg.getWorldPosition(_a); knee.getWorldPosition(_b);
  const len = _a.distanceTo(_b);
  _td.subVectors(_b, _a).normalize();
  _tu.copy(UP).addScaledVector(_td, -UP.dot(_td)).normalize();
  _tw.crossVectors(_td, _tu);
  _target.copy(_a).addScaledVector(_td, rest.f * len).addScaledVector(_tu, rest.h).addScaledVector(_tw, rest.w);
  hand.getWorldPosition(_c);
  _target.lerpVectors(_c, _target, weight);
  reach(arm, fore, hand, _target);

  _dir.set(0, 0, 0).addScaledVector(_td, rest.dir[0]).addScaledVector(_tu, rest.dir[1])
    .addScaledVector(_tw, rest.dir[2]).normalize();
  hand.getWorldPosition(_a); finger.getWorldPosition(_b);
  _v1.subVectors(_b, _a).normalize();
  _dir.lerp(_v1, 1 - weight).normalize();
  aim(hand, finger, _dir);
}

/** Bones by plain Mixamo name ("Hips_01" → "Hips"), plus the standing and
 *  seated poses. Built once per loaded scene, so a re-mount can't snapshot a
 *  pose that has already been changed. */
function rigOf(scene, animations) {
  if (scene.userData.rig) return scene.userData.rig;
  const B = {};
  scene.traverse((o) => {
    if (o.isBone) B[o.name.replace(/_\d+$/, '')] = o;
    if (o.isMesh) o.frustumCulled = false;
  });
  const bones = Object.values(B);

  // The skeleton's own lengths are in metres, but the file wraps it in
  // export transforms (Sketchfab ×1.94, FBX ×0.01, armature ×100). Undo
  // their product so the avatar is life-size: ~1.85 m standing.
  scene.updateMatrixWorld(true);
  const rootScale = B.Hips.parent.getWorldScale(new THREE.Vector3()).x
    / scene.getWorldScale(new THREE.Vector3()).x;
  const unit = 1 / rootScale;

  const snap = () => new Map(bones.map((b) => [b, { q: b.quaternion.clone(), p: b.position.clone() }]));

  const stand = snap();
  let sit = stand;
  const clip = animations?.[0];
  if (clip) {
    const mixer = new THREE.AnimationMixer(scene);
    mixer.clipAction(clip).play();
    mixer.setTime(Math.min(SIT_FRAME, clip.duration));
    sit = snap();
    mixer.stopAllAction();
    mixer.uncacheRoot(scene);
  }
  scene.userData.rig = { B, bones, stand, sit, unit };
  return scene.userData.rig;
}

function Character({ posture }) {
  const { scene, animations } = useGLTF(MODEL_URL);
  const rig = useMemo(() => rigOf(scene, animations), [scene, animations]);
  const rootRef = useRef();
  const step = usePose(posture);

  useFrame(({ clock }, delta) => {
    const { B, bones, stand, sit } = rig;
    const c = step(delta);
    const s = c.sit;

    // Base pose: standing ↔ seated.
    for (const b of bones) {
      const a = stand.get(b), z = sit.get(b);
      b.quaternion.slerpQuaternions(a.q, z.q, s);
      b.position.lerpVectors(a.p, z.p, s);
    }
    rootRef.current.position.set(
      lerp(ASIDE.x, 0, s),
      SEAT.y * s,
      lerp(ASIDE.z, SEAT.z, s) + c.slide * s,
    );

    // Upper body: a true hip hinge (the thighs are counter-turned below),
    // rounding and side bend spread up the spine, and the neck partly undoing
    // the bend so the head stays near level. Plus a slow breath.
    const breath = 0.012 * Math.sin(clock.elapsedTime * 1.7);
    turn(B.Hips, AX, c.hinge * s);
    turn(B.Spine, AX, c.flex * 0.3 * s);
    turn(B.Spine, AZ, -c.bend * 0.42 * s);
    turn(B.Spine1, AX, c.flex * 0.4 * s);
    turn(B.Spine1, AZ, -c.bend * 0.35 * s);
    turn(B.Spine2, AX, c.flex * 0.3 * s - breath);
    turn(B.Spine2, AZ, -c.bend * 0.23 * s);
    turn(B.Neck, AZ, c.bend * 0.4 * s);
    turn(B.Head, AX, c.head * s);

    // Legs: thighs keep their angle through the hip hinge, tilt and knee bend
    // per class. A crossed leg lifts and swings over the other knee, its shin
    // hanging further forward.
    for (const [side, up, low] of [[1, B.LeftUpLeg, B.LeftLeg], [-1, B.RightUpLeg, B.RightLeg]]) {
      const over = Math.max(c.cross * side, 0) * s;
      turn(up, AX, -c.hinge * s + c.thigh * s - 0.34 * over);
      turn(up, AY, -side * 0.4 * over);
      turn(low, AX, c.knee * s - 0.45 * over);
    }
    // Feet stay on the floor: a knee or thigh change would otherwise swing
    // them up into the air. The shin turns until the ankle is at floor
    // height, then the foot levels so the toes touch too. The crossed-over
    // leg is left in the air, as it should be.
    for (const [side, up, low, foot, toe] of [[1, B.LeftUpLeg, B.LeftLeg, B.LeftFoot, B.LeftToeBase], [-1, B.RightUpLeg, B.RightLeg, B.RightFoot, B.RightToeBase]]) {
      const w = s * (1 - Math.min(1, Math.max(c.cross * side, 0)));
      if (!up || !low || !foot) continue;
      // A knee raised higher than the shin is long can't reach the floor:
      // drop the thigh first, just enough to let the foot land.
      const shin = low.getWorldPosition(_a).distanceTo(foot.getWorldPosition(_b));
      plant(up, low, ANKLE_Y + 0.96 * shin, w, true);
      plant(low, foot, ANKLE_Y, w);
      plant(foot, toe, TOE_Y, w);
    }
    // Arms: hanging when standing; seated, each hand is placed back on its
    // thigh (after the legs are posed) so it never sinks into the leg.
    turn(B.LeftArm, AZ, -0.4 * (1 - s));
    turn(B.RightArm, AZ, 0.4 * (1 - s));
    restHand(B.LeftArm, B.LeftForeArm, B.LeftHand, B.LeftHandMiddle1, B.LeftUpLeg, B.LeftLeg, HAND_REST.left, s);
    restHand(B.RightArm, B.RightForeArm, B.RightHand, B.RightHandMiddle1, B.RightUpLeg, B.RightLeg, HAND_REST.right, s);
  });

  return (
    <group ref={rootRef} scale={rig.unit}>
      <primitive object={scene} />
    </group>
  );
}

useGLTF.preload(MODEL_URL);

/* ─────────────────────────── Built-in figure ────────────────────────────
   A plain art-mannequin, built from primitives in a joint hierarchy so each
   pose value maps onto known rotations. Faces +z; its left side is +x. */

// Slate blue-grey: neutral, and clearly apart from the cream chair and the terracotta mat.
const BODY = '#7F8D9C';
const THIGH = 0.44, SHIN = 0.47, UPPER_ARM = 0.27, FOREARM = 0.24;

function Skin(props) {
  return <meshStandardMaterial color={BODY} roughness={0.88} metalness={0} {...props} />;
}

/** Smooth body part made by spinning a side profile [radius, y] around y. */
function Lathe({ profile, scale, position }) {
  const geo = useMemo(
    () => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 40),
    [profile],
  );
  return <mesh geometry={geo} scale={scale} position={position}><Skin /></mesh>;
}

/** Tapered limb hanging down from its joint, rounded at both ends. */
function Segment({ length, top, bottom = top, seg = 20 }) {
  return (
    <>
      <mesh position={[0, -length / 2, 0]}>
        <cylinderGeometry args={[top, bottom, length, seg]} />
        <Skin />
      </mesh>
      <mesh><sphereGeometry args={[top, seg, 14]} /><Skin /></mesh>
      <mesh position={[0, -length, 0]}><sphereGeometry args={[bottom, seg, 14]} /><Skin /></mesh>
    </>
  );
}

const HIPS    = [[0, -0.09], [0.09, -0.085], [0.125, -0.05], [0.132, 0], [0.125, 0.05], [0.112, 0.085], [0, 0.09]];
const ABDOMEN = [[0, -0.03], [0.108, -0.03], [0.116, 0], [0.118, 0.07], [0.117, 0.14], [0.122, 0.2], [0, 0.21]];
const CHEST   = [[0, -0.02], [0.12, -0.02], [0.13, 0.04], [0.135, 0.1], [0.13, 0.16], [0.11, 0.2], [0.07, 0.225], [0, 0.232]];

const FINGERS = [[-0.027, 0.044], [-0.009, 0.054], [0.009, 0.051], [0.027, 0.042]];

/** Palm, four fingers and a thumb. Fingers point down the arm (−y); the palm
 *  faces −z, which is the thigh when seated. */
function Hand({ side }) {
  return (
    <group>
      <RoundedBox args={[0.072, 0.082, 0.026]} radius={0.011} smoothness={3} position={[0, -0.042, 0]}>
        <Skin />
      </RoundedBox>
      {FINGERS.map(([x, len]) => (
        <group key={x} position={[x * side, -0.08, -0.002]} rotation={[0.32, 0, 0]}>
          <Segment length={len} top={0.0088} bottom={0.0078} seg={12} />
        </group>
      ))}
      <group position={[-side * 0.031, -0.024, -0.006]} rotation={[0.35, 0, -side * 0.6]}>
        <Segment length={0.046} top={0.011} bottom={0.0092} seg={12} />
      </group>
    </group>
  );
}

function Foot() {
  return (
    <mesh position={[0, -0.028, 0.05]} rotation={[Math.PI / 2, 0, 0]} scale={[1, 1, 0.62]}>
      <capsuleGeometry args={[0.044, 0.13, 8, 16]} />
      <Skin />
    </mesh>
  );
}

function Leg({ side, refs }) {
  return (
    <group ref={refs.yaw} position={[side * 0.085, -0.03, 0]}>
      <group ref={refs.pitch}>
        <Segment length={THIGH} top={0.078} bottom={0.058} />
        <group ref={refs.knee} position={[0, -THIGH, 0]}>
          <Segment length={SHIN} top={0.056} bottom={0.04} />
          <group position={[0, -SHIN, 0]}>
            <Foot />
          </group>
        </group>
      </group>
    </group>
  );
}

function Arm({ side, refs }) {
  return (
    <group ref={refs.shoulder} position={[side * 0.168, 0.02, 0]}>
      <Segment length={UPPER_ARM} top={0.05} bottom={0.042} />
      <group ref={refs.elbow} position={[0, -UPPER_ARM, 0]}>
        <Segment length={FOREARM} top={0.04} bottom={0.031} />
        <group ref={refs.wrist} position={[0, -FOREARM - 0.006, 0]}>
          <Hand side={side} />
        </group>
      </group>
    </group>
  );
}

/** Smooth, featureless oval head. */
function Head() {
  return (
    <mesh position={[0, 0.1, 0.006]} rotation={[0.12, 0, 0]} scale={[0.86, 1.12, 0.98]}>
      <sphereGeometry args={[0.096, 40, 30]} />
      <Skin />
    </mesh>
  );
}

function Figure({ posture }) {
  const root = useRef(), pelvis = useRef(), spine = useRef(), chest = useRef(), upper = useRef(), neck = useRef();
  const L = { yaw: useRef(), pitch: useRef(), knee: useRef() };
  const R = { yaw: useRef(), pitch: useRef(), knee: useRef() };
  const LA = { shoulder: useRef(), elbow: useRef(), wrist: useRef() };
  const RA = { shoulder: useRef(), elbow: useRef(), wrist: useRef() };
  const step = usePose(posture);

  useFrame((_, delta) => {
    const c = step(delta);
    const sit = c.sit;

    root.current.position.set(lerp(ASIDE.x, 0, sit), 0, -0.04 + lerp(ASIDE.z, 0, sit));
    pelvis.current.position.set(0, lerp(1.0, 0.575 - 0.05 * Math.max(-c.hinge, 0), sit), c.slide * sit);

    // Upper body: hip hinge at the base, rounding and side bend spread up the
    // spine, and the neck partly undoes both so the head stays near level.
    spine.current.rotation.set((c.hinge + c.flex * 0.3) * sit, 0, -c.bend * 0.42 * sit);
    chest.current.rotation.set(c.flex * 0.4 * sit, 0, -c.bend * 0.35 * sit);
    upper.current.rotation.set(c.flex * 0.3 * sit, 0, -c.bend * 0.23 * sit);
    neck.current.rotation.set(c.head * sit, 0, c.bend * 0.4 * sit);

    // Legs: thighs pitch forward, knees fold down. A crossed leg lifts and
    // swings over the other knee, its shin hanging straighter.
    for (const [refs, side] of [[L, 1], [R, -1]]) {
      const over = Math.max(c.cross * side, 0) * sit;
      refs.yaw.current.rotation.y = -side * 0.46 * over;
      refs.yaw.current.position.y = -0.03 + 0.09 * over;
      refs.pitch.current.rotation.x = (-1.52 + c.thigh) * sit - 0.14 * over;
      refs.knee.current.rotation.x = (1.52 + c.knee) * sit - 0.42 * over;
    }

    // Arms: hanging when standing; seated, hands rest on the thighs, reaching
    // further forward as the body hinges so they stay on the legs.
    const fwd = c.hinge + c.flex;
    for (const [refs, side] of [[LA, 1], [RA, -1]]) {
      refs.shoulder.current.rotation.set(lerp(0.04, -0.3 - 1.05 * fwd, sit), 0, side * lerp(0.1, 0.07, sit));
      refs.elbow.current.rotation.x = lerp(-0.1, -0.95 + 0.45 * fwd, sit);
      refs.wrist.current.rotation.set(lerp(0, 0.25, sit), side * (Math.PI / 2) * (1 - sit), 0);
    }
  });

  return (
    <group ref={root}>
      <group ref={pelvis}>
        <Lathe profile={HIPS} scale={[1.22, 1, 0.9]} />
        <Leg side={1} refs={L} />
        <Leg side={-1} refs={R} />

        <group ref={spine} position={[0, 0.06, 0]}>
          <Lathe profile={ABDOMEN} scale={[1.18, 1, 0.82]} />
          <group ref={chest} position={[0, 0.18, 0]}>
            <Lathe profile={CHEST} scale={[1.32, 1, 0.8]} />
            <group ref={upper} position={[0, 0.15, 0]}>
              {[1, -1].map((s) => (
                <mesh key={s} position={[s * 0.165, 0.025, 0]}>
                  <sphereGeometry args={[0.06, 24, 16]} />
                  <Skin />
                </mesh>
              ))}
              <Arm side={1} refs={LA} />
              <Arm side={-1} refs={RA} />
              <group ref={neck} position={[0, 0.06, 0]}>
                <mesh position={[0, 0.03, 0]}>
                  <cylinderGeometry args={[0.043, 0.05, 0.075, 20]} />
                  <Skin />
                </mesh>
                <group position={[0, 0.055, 0]}>
                  <Head />
                </group>
              </group>
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

/** Falls back to the built-in figure if the GLB can't be loaded. */
class ModelBoundary extends React.Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() {
    console.info(`${MODEL_URL} unavailable — using the built-in figure. `
      + 'Put the file in frontend/public/ to use it.');
  }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/* ────────────────────────────── Sensor mat ────────────────────────────── */

const MAT_EDGE = '#0F766E';
const HEAT_FLOOR = 24;   // colour-scale floor in 8-bit counts, as on the 2D map

/** Live pressure as an n×n texture, upscaled smoothly by the GPU.
 *  `pick` returns this mat's grid from the latest frame (or null), and
 *  `cellToTexel` says where each mat cell lands for this surface. */
function useHeatTexture(frameRef, pick, cellToTexel, n = 10, floor = HEAT_FLOOR) {
  const tex = useMemo(() => {
    const t = new THREE.DataTexture(new Uint8Array(n * n * 4).fill(255), n, n, THREE.RGBAFormat);
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearFilter;
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }, [n]);
  const scale = useRef(floor);

  useFrame(() => {
    const g = pick(frameRef?.current);
    let peak = 0;
    if (g) for (let i = 0; i < n * n; i++) if (g[i] > peak) peak = g[i];
    scale.current = Math.max(peak, scale.current * 0.985, floor);

    const d = tex.image.data;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const [cr, cg, cb] = rampColor(g ? g[r * n + c] / scale.current : 0);
        const o = cellToTexel(r, c, n) * 4;
        d[o] = cr; d[o + 1] = cg; d[o + 2] = cb; d[o + 3] = 255;
      }
    }
    tex.needsUpdate = true;
  });
  return tex;
}

// Seat mat lies flat: texel row 0 is the front edge; +x is the sitter's left.
const seatTexel = (r, c, n) => r * n + (n - 1 - c);
// Backrest mat stands upright: texel row 0 is the bottom; +x is the sitter's left.
const backTexel = (r, c, n) => (n - 1 - r) * n + (n - 1 - c);

// Which grid each mat shows. In dual mode one frame carries both mats.
const PICK = {
  seat:     (f) => (f && (f.mode === 'seat' || f.mode === 'dual') ? f.grid : null),
  backrest: (f) => (f && f.mode === 'backrest' ? f.grid : f?.mode === 'dual' ? f.back?.grid ?? null : null),
};

/** The n×n sensor lines, drawn once. */
function useGridTexture(cells = 10) {
  return useMemo(() => {
    const n = 256;
    const cv = document.createElement('canvas');
    cv.width = cv.height = n;
    const ctx = cv.getContext('2d');
    ctx.strokeStyle = 'rgba(30,42,59,0.28)';
    ctx.lineWidth = 1.5;
    for (let i = 1; i < cells; i++) {
      const p = Math.round((i / cells) * n) + 0.5;
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, n); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(n, p); ctx.stroke();
    }
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [cells]);
}

/**
 * The mat as a real pad: accent-edged slab, live heatmap on top, the 10×10
 * sensor grid over it, and an outline that stays visible through the body —
 * solid where you can see the mat, dashed where the sitter covers it.
 * Built in its local XY plane, facing +z.
 */
function SensorMat({ frameRef, mode, size, cells = 10, ...placement }) {
  const heat = useHeatTexture(frameRef, PICK[mode], mode === 'seat' ? seatTexel : backTexel,
    cells, cells === 4 ? 8 : HEAT_FLOOR);
  const grid = useGridTexture(cells);
  const [w, h] = size;
  const rim = 0.012;
  const outline = useMemo(() => {
    const x = w / 2 + rim, y = h / 2 + rim, z = 0.0025;
    return [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [-x, -y, z]];
  }, [w, h]);

  return (
    <group {...placement}>
      <mesh position={[0, 0, -0.005]}>
        <boxGeometry args={[w + 2 * rim, h + 2 * rim, 0.01]} />
        <meshStandardMaterial color={MAT_EDGE} roughness={0.6} />
      </mesh>
      <mesh position={[0, 0, 0.0006]}>
        <planeGeometry args={[w, h]} />
        <meshBasicMaterial map={heat} toneMapped={false} />
      </mesh>
      <mesh position={[0, 0, 0.0012]}>
        <planeGeometry args={[w, h]} />
        <meshBasicMaterial map={grid} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <Line points={outline} color={MAT_EDGE} lineWidth={2.5} />
      <Line points={outline} color={MAT_EDGE} lineWidth={1.6} dashed dashSize={0.02} gapSize={0.014}
        depthTest={false} transparent opacity={0.85} renderOrder={10} />
    </group>
  );
}

/* ─────────────────────────────── Chair ──────────────────────────────── */

const CUSHION = '#EDE8DF';
const FRAME = '#667085';

function Chair({ mode, frameRef }) {
  const legs = [[-0.235, 0.32], [0.235, 0.32], [-0.235, -0.12], [0.235, -0.12]];
  return (
    <group position={[0, 0, -0.05]}>
      <RoundedBox args={[0.56, 0.07, 0.52]} radius={0.028} smoothness={4} position={[0, 0.445, 0.1]}>
        <meshStandardMaterial color={CUSHION} roughness={0.8} />
      </RoundedBox>
      <mesh position={[0, 0.39, 0.1]}>
        <boxGeometry args={[0.5, 0.045, 0.46]} />
        <meshStandardMaterial color={FRAME} roughness={0.7} />
      </mesh>

      <group position={[0, 0.9, -0.14]} rotation={[-0.1, 0, 0]}>
        <RoundedBox args={[0.52, 0.6, 0.05]} radius={0.022} smoothness={4}>
          <meshStandardMaterial color={CUSHION} roughness={0.8} />
        </RoundedBox>
        {(mode === 'backrest' || mode === 'dual') && (
          <SensorMat frameRef={frameRef} mode="backrest" size={[0.42, 0.5]} position={[0, 0, 0.035]}
            cells={mode === 'dual' ? 4 : 10} />
        )}
      </group>
      {[-0.23, 0.23].map((x) => (
        <mesh key={x} position={[x, 0.53, -0.13]} rotation={[-0.1, 0, 0]}>
          <cylinderGeometry args={[0.015, 0.017, 0.2, 14]} />
          <meshStandardMaterial color={FRAME} roughness={0.7} />
        </mesh>
      ))}
      {legs.map(([x, z]) => (
        <mesh key={`${x}${z}`} position={[x, 0.19, z]}>
          <cylinderGeometry args={[0.021, 0.016, 0.38, 14]} />
          <meshStandardMaterial color={FRAME} roughness={0.7} />
        </mesh>
      ))}

      {(mode === 'seat' || mode === 'dual') && (
        <SensorMat frameRef={frameRef} mode="seat" size={[0.44, 0.42]}
          position={[0, 0.49, 0.1]} rotation={[-Math.PI / 2, 0, 0]} />
      )}
    </group>
  );
}

/* ─────────────────────────────── Scene ──────────────────────────────── */

const CAM_DIST = 3.05, CAM_Y = 1.32, LOOK_Y = 0.6, LOOK_Z = 0.2;
// Scene width (m) that must stay in view. Narrow, tall views (phones) pull
// the camera back so the chair and sitter aren't cropped at the sides.
const SCENE_W = 2.1;
const HALF_FOV = (40 / 2) * (Math.PI / 180);

/** Swings the camera to the angle that shows the current posture best.
 *  Dragging the view hands control to you; it resumes 8 s after you let go. */
function CameraRig({ posture, controls }) {
  const { camera, size } = useThree();
  const userUntil = useRef(0);
  const goal = useMemo(() => new THREE.Vector3(), []);
  const look = useMemo(() => new THREE.Vector3(0, LOOK_Y, LOOK_Z), []);
  const lookGoal = useMemo(() => new THREE.Vector3(), []);
  const orbit = useRef(null);   // { ang, dist, y }: where the camera is on its circle

  useEffect(() => {
    const c = controls.current;
    if (!c) return undefined;
    c.target.copy(look);
    const hold = () => { userUntil.current = Infinity; orbit.current = null; };
    const release = () => { userUntil.current = performance.now() + 8000; };
    c.addEventListener('start', hold);
    c.addEventListener('end', release);
    return () => { c.removeEventListener('start', hold); c.removeEventListener('end', release); };
  }, [controls, look]);

  useFrame((_, delta) => {
    if (performance.now() < userUntil.current) return;
    const pose = poseOf(posture);
    const k = Math.min(delta * 1.6, 1);
    lookGoal.set(0, pose.lookY ?? LOOK_Y, LOOK_Z);
    look.lerp(lookGoal, k);
    const aspect = size.width / Math.max(size.height, 1);
    const dist = Math.max(CAM_DIST, SCENE_W / (2 * Math.tan(HALF_FOV) * aspect));
    // Swing around the chair on a level circle, easing angle, distance and
    // height separately. Easing the position in a straight line cut across
    // the circle, so the camera dipped in and looked down mid-swing.
    if (!orbit.current) {
      const dx = camera.position.x - look.x, dz = camera.position.z - look.z;
      orbit.current = { ang: Math.atan2(dx, dz), dist: Math.hypot(dx, dz), y: camera.position.y };
    }
    const o = orbit.current;
    const turnBy = Math.atan2(Math.sin(pose.view - o.ang), Math.cos(pose.view - o.ang));   // shortest way round
    o.ang += turnBy * k;
    o.dist = lerp(o.dist, dist, k);
    o.y = lerp(o.y, CAM_Y, k);
    goal.set(Math.sin(o.ang) * o.dist, o.y, LOOK_Z + Math.cos(o.ang) * o.dist);
    camera.position.copy(goal);
    controls.current?.target.copy(look);
    camera.lookAt(look);
    controls.current?.update();
  });
  return null;
}

/** A soft round patch of floor under the chair, fading out at the edge, so
 *  the sitter is plainly on the ground rather than floating in space. */
function Floor() {
  const tex = useMemo(() => {
    const n = 256, cv = document.createElement('canvas');
    cv.width = cv.height = n;
    const g = cv.getContext('2d');
    const grad = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2);
    grad.addColorStop(0, 'rgba(188,178,160,0.85)');
    grad.addColorStop(0.5, 'rgba(204,196,181,0.6)');
    grad.addColorStop(1, 'rgba(226,221,210,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, n, n);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0.1]} renderOrder={-1}>
      <circleGeometry args={[1.5, 64]} />
      <meshBasicMaterial map={tex} transparent depthWrite={false} toneMapped={false} />
    </mesh>
  );
}

function SceneLighting() {
  return (
    <>
      <ambientLight intensity={0.7} color="#F7F5F0" />
      <directionalLight position={[3, 8, 5]} intensity={1.5} color="#FFFDF8" />
      <directionalLight position={[-3, 5, -3]} intensity={0.55} color="#E2DDD2" />
      <directionalLight position={[-2, 2, 4]} intensity={0.4} color="#FFFFFF" />
      <hemisphereLight skyColor="#F7F5F0" groundColor="#667085" intensity={0.5} />
    </>
  );
}

function Spinner() {
  const ref = useRef();
  useFrame((_, d) => { if (ref.current) ref.current.rotation.y += d * 2; });
  return (
    <mesh ref={ref} position={[0, 0.8, 0]}>
      <torusGeometry args={[0.25, 0.05, 8, 24]} />
      <meshStandardMaterial color="#0F766E" />
    </mesh>
  );
}

export default function PostureModel({ posture, mode = 'seat', frameRef }) {
  const p = postureOf(posture);
  const tier = tierOf(posture);
  const pose = posture ?? 'empty';
  const controls = useRef();

  return (
    <div className="card model-card">
      <div className="card-title">Posture visualisation</div>
      <div className="card-subtitle">
        Pose follows the model’s prediction ·{' '}
        {mode === 'dual' ? 'both mats show' : `the ${mode === 'seat' ? 'seat' : 'backrest'} mat shows`} live pressure
      </div>

      <div className="model-container">
        <Canvas
          camera={{ fov: 40, near: 0.01, far: 100, position: [1.75, CAM_Y, 2.6] }}
          gl={{ antialias: true, alpha: true }}
          style={{ background: 'transparent' }}
          onCreated={({ gl }) => {
            gl.toneMapping = THREE.ACESFilmicToneMapping;
            gl.toneMappingExposure = 1.1;
            gl.outputColorSpace = THREE.SRGBColorSpace;
          }}
        >
          <SceneLighting />
          <Suspense fallback={<Spinner />}>
            <Chair mode={mode} frameRef={frameRef} />
            <ModelBoundary fallback={<Figure posture={pose} />}>
              <Character posture={pose} />
            </ModelBoundary>
          </Suspense>
          <Floor />
          <ContactShadows position={[0, 0.001, 0]} opacity={0.42} scale={3} blur={2.4}
            far={1.4} resolution={512} color="#1E2A3B" />
          <OrbitControls
            ref={controls}
            enablePan={false}
            minDistance={1.2}
            maxDistance={6}
            maxPolarAngle={Math.PI / 2 - 0.05}
          />
          <CameraRig posture={pose} controls={controls} />
        </Canvas>

        <div className="model-posture-tag">
          <span className="dot" style={{ background: tier.color }} />
          {posture ? p.name : 'Waiting…'}
        </div>
      </div>
    </div>
  );
}
