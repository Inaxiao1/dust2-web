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
