import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { createSunBlade, mountSunBlade, edgeWake, wristPose, mirrorGrip } from '../client/infection/sun-blades.js';
import { createShield } from '../client/infection/shield.js';

test('Sunwing fits the mirrored fist and keeps the held crossbar between the index and pinky', () => {
  // Joint centres in hand_R space, from the stock knife idle clip. Check clearance
  // between the bone segments and the palm bar, not just the wrist origin.
  for (const [close, fingers] of [
    [
      true,
      [
        [
          [-102, 12, 18],
          [-138, -19, 9],
          [-122, -47, 17],
        ],
        [
          [-77, -6, -57],
          [-81, -41, -33],
          [-65, -38, -20],
        ],
      ],
    ],
    [
      false,
      [
        [
          [-102, 13, 20],
          [-121, -32, 15],
          [-93, -48, 22],
        ],
        [
          [-80, 2, -52],
          [-79, -39, -41],
          [-69, -56, -34],
        ],
      ],
    ],
  ])
    for (const side of [-1, 1]) {
      const hand = new T.Bone();
      const blade = mountSunBlade(hand, side, close);
      const inv = blade.matrix.clone();
      blade.updateMatrix();
      inv.copy(blade.matrix).invert();
      for (const [index, coords] of fingers.entries()) {
        const joints = coords.map((p) => new T.Vector3(...p).multiplyScalar(0.001 * side).applyMatrix4(inv));
        assert.ok(index ? joints[0].x > 0 : joints[0].x < 0);
        for (let i = 1; i < 3; i++) {
          const [a, b] = [joints[i - 1], joints[i]].map((v) => new T.Vector3(0, v.y, v.z));
          const p = new T.Line3(a, b).closestPointToPoint(new T.Vector3(), true, new T.Vector3());
          assert.ok(p.length() > 0.013 && p.length() < 0.035);
        }
      }
      const pose = wristPose(blade, side);
      const initial = hand.quaternion.clone();
      for (let i = 0; i < 120; i++) {
        pose.apply();
        pose.apply();
        pose.restore();
      }
      assert.ok(initial.equals(hand.quaternion));
    }
});

test('third person shares reduced geometry and the local energy clock is isolated', () => {
  const a = createSunBlade(),
    b = createSunBlade(),
    c = createSunBlade(true);
  assert.equal(a.geometry, b.geometry);
  assert.equal(a.material, b.material);
  for (const mesh of [a, c]) {
    const normals = mesh.geometry.attributes.normal;
    const n = new T.Vector3();
    for (let i = 0; i < normals.count; i++) assert.ok(n.fromBufferAttribute(normals, i).lengthSq() > 0.99);
  }
  assert.ok(a.geometry.attributes.position.count / 3 <= 1500);
  assert.ok(c.geometry.attributes.position.count / 3 <= 2600);
  assert.notEqual(c.material.uniforms, a.material.uniforms);
  assert.equal(c.children[0].material.uniforms, c.material.uniforms);
  for (const m of [a, c])
    for (const a of Object.values(m.geometry.attributes)) assert.ok(a.array.every(Number.isFinite));
});

test('both Sunwing meshes taper to a straight tip on the grip axis', () => {
  for (const close of [false, true]) {
    const p = createSunBlade(close).geometry.attributes.position;
    const sections = new Map();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i);
      if (y < 0.15) continue;
      const [lo, hi] = sections.get(y) ?? [Infinity, -Infinity];
      sections.set(y, [Math.min(x, lo), Math.max(x, hi)]);
    }
    for (const [lo, hi] of sections.values()) {
      assert.ok(hi <= 0.0361 && Math.abs(hi + lo) < 1e-6);
    }
    const tip = Math.max(...sections.keys());
    assert.ok(Math.abs(tip - 0.515) < 1e-6 && sections.get(tip).every((x) => x === 0));
  }
});

test('off-hand clearance varies with the swing and restores the animated arm without drift', () => {
  const shoulder = new T.Bone(), arm = new T.Bone(), hand = new T.Bone();
  shoulder.add(arm);
  arm.add(hand);
  arm.name = 'arm_lower_L';
  shoulder.rotation.set(0.4, -0.3, 0.2);
  arm.rotation.set(-0.2, 0.1, 0.3);
  hand.rotation.set(0.2, 0.3, 0.1);
  hand.position.z = -0.28;
  const pose = wristPose(mountSunBlade(hand, -1, true), -1);
  const baseArm = arm.quaternion.clone(), baseHand = hand.quaternion.clone();
  pose.apply(0);
  const idle = hand.getWorldPosition(new T.Vector3());
  pose.restore();
  for (let i = 0; i < 60; i++) {
    pose.apply(1);
    assert.ok(hand.getWorldPosition(new T.Vector3()).x < idle.x - 0.05);
    pose.restore();
    assert.ok(arm.quaternion.equals(baseArm) && hand.quaternion.equals(baseHand));
  }
});

test('blade wake drops old poses on interruption and releases its dynamic buffers', () => {
  const root = new T.Group(),
    hand = new T.Bone();
  root.add(hand);
  const blade = mountSunBlade(hand, 1, true),
    wake = edgeWake(root, blade);
  const mesh = root.getObjectByName('Sunwing wake');
  for (let i = 0; i < 50; i++) {
    hand.rotation.y = i * 0.05;
    wake.update(true, 1 / 60);
  }
  assert.ok(mesh.visible);
  const tip = new T.Vector3(0, 0.515, 0).applyMatrix4(blade.matrixWorld);
  assert.ok(new T.Vector3().fromBufferAttribute(mesh.geometry.attributes.position, 1).distanceTo(tip) < 1e-6);
  assert.equal(mesh.geometry.drawRange.count, 42);
  wake.update(true, 0.2);
  assert.ok(!mesh.visible);
  wake.update(true, 1 / 60);
  assert.ok(!mesh.visible);
  wake.update(false, 1 / 60);
  let disposed = 0;
  for (const obj of [mesh.geometry, mesh.material]) obj.addEventListener('dispose', () => disposed++);
  wake.dispose();
  assert.equal(disposed, 2);
  assert.equal(mesh.parent, null);
});

test('left fingers use only matching right bones; immunity and shield uniforms are per actor', () => {
  const arms = new T.Group();
  for (const name of ['finger_index_1_R', 'finger_index_1_L', 'hand_L', 'hand_R']) {
    const b = new T.Bone();
    b.name = name;
    arms.add(b);
  }
  assert.deepEqual(
    mirrorGrip(arms).map((pair) => pair.map((b) => b.name)),
    [['finger_index_1_R', 'finger_index_1_L']],
  );
  const a = createShield(),
    b = createShield();
  assert.equal(a.geometry, b.geometry);
  assert.equal(a.visible, false);
  assert.equal(a.material.depthWrite, false);
  a.material.uniforms.shieldOn.value = 1;
  assert.equal(b.material.uniforms.shieldOn.value, 0);
});
