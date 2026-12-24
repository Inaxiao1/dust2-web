import test from 'node:test';
import assert from 'node:assert/strict';
import { MeshStandardMaterial, Texture, BoxGeometry, Mesh, Group } from 'three';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { RoleModels } from '../client/role-models.js';
import { disposeModelSource } from '../client/resource-lifecycle.js';
import { infectionModels, infectionModelPath, parseInfectionModel } from '../client/infection-models.js';
import { readModelGlb, writeModelGlb, sharedMaterialRig } from '../server/model-glb.js';
import { registerRoleModels } from '../server/role-models.js';

// Deliberately put image bytes between two views. A simple truncation loses the pose.
function fixture(change = () => {}) {
  const data = Buffer.alloc(80, 39);
  data.fill(11, 0, 8);
  data.fill(23, 72);
  const doc = {
    asset: { version: '2.0' },
    buffers: [{ byteLength: data.length }],
    bufferViews: [
      [0, 8],
      [8, 64],
      [72, 8],
    ].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
    accessors: [{ bufferView: 0 }, { bufferView: 2 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 1 }, material: 0 }] }],
    skins: [{ joints: [1] }],
    images: [{ bufferView: 1, mimeType: 'image/png' }],
    textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  };
  change(doc, data);
  return writeModelGlb(doc, [data]);
}

test('shared material keeps interleaved geometry and indices, rejects dissimilar or unknown layouts', () => {
  const third = fixture();
  const first = fixture((doc, data) => {
    data[0] = 73;
  });
  const copy = Buffer.from(first);
  const { doc, data } = readModelGlb(sharedMaterialRig(third, first));
  assert.deepEqual(first, copy);
  assert.deepEqual(data, Buffer.concat([Buffer.from([73]), Buffer.alloc(7, 11), Buffer.alloc(8, 23)]));
  assert.equal(doc.accessors[1].bufferView, 1);
  assert.equal(doc.bufferViews[1].byteOffset, 8);
  for (const key of ['images', 'materials', 'textures', 'samplers']) assert.equal(doc[key], undefined);
  assert.equal(doc.meshes[0].primitives[0].material, undefined);
  for (const bad of [
    Buffer.from('invalid'),
    third.subarray(0, -4),
    fixture((d, b) => {
      b[30]++;
    }),
    fixture((d) => {
      d.materials[0].doubleSided = true;
    }),
    fixture((d) => {
      d.images[0].uri = 'external.png';
    }),
    fixture((d) => {
      d.bufferViews[1].byteOffset = 500;
    }),
    fixture((d) => {
      d.accessors[0].sparse = {};
    }),
    fixture((d) => {
      d.accessors[0].bufferView = 1;
    }),
    fixture((d) => {
      d.meshes[0].primitives.push(d.meshes[0].primitives[0]);
    }),
    fixture((d) => {
      d.extensionsUsed = ['unknown'];
    }),
    fixture((d) => {
      d.buffers[0].uri = 'outside.bin';
    }),
  ])
    assert.equal(sharedMaterialRig(third, bad), null);
});

test('role registry deduplicates skins, keeps the original view and tolerates missing files', async () => {
  const files = new Map();
  const third = fixture();
  const models = await registerRoleModels(
    files,
    { one: { model: 'runner' }, two: { model: 'runner' }, three: { model: 'missing' }, human: {} },
    async (role, view) => {
      if (role === 'missing' && view === 'third') throw Object.assign(Error(), { code: 'ENOENT' });
      return third;
    }
  );
  assert.equal(files.size, 4);
  for (const view of ['third', 'first', 'rig'])
    assert.ok(models.runner[view].startsWith('/runner-' + view + '.glb?v='));
  assert.equal(files.get('/runner-first.glb')[1], third);
  assert.equal(files.get('/runner-rig.glb')[1].length, models.runner.rigBytes);
  assert.deepEqual(Object.keys(models.missing), ['first']);
  await assert.rejects(
    registerRoleModels(new Map(), { one: { model: '../' } }, () => third),
    /Invalid/
  );
});

for (const role of Object.keys(infectionModels)) {
  test(
    role + ' local pair retains every accessor, rig and animation while sharing the original material',
    async (t) => {
      let third, first;
      try {
        [third, first] = await Promise.all(
          ['third', 'first'].map((view) =>
            readFile(
              new URL(
                '../../地图评估/InfectionActors/' +
                  (view === 'first' ? 'Fitted/' : '') +
                  infectionModelPath(role, view),
                import.meta.url
              )
            )
          )
        );
      } catch (e) {
        if (e.code === 'ENOENT') return t.skip('needs local role sources');
        throw e;
      }
      const source = readModelGlb(first);
      const rig = sharedMaterialRig(third, first);
      assert.ok(rig && gzipSync(rig, { level: 5 }).length < gzipSync(first, { level: 5 }).length * 0.2);
      const compact = readModelGlb(rig);
      const getView = (file, index) => {
        const { byteOffset = 0, byteLength } = file.doc.bufferViews[index];
        return file.data.subarray(byteOffset, byteOffset + byteLength);
      };
      assert.deepEqual(compact.doc.skins, source.doc.skins);
      assert.deepEqual(compact.doc.animations, source.doc.animations);
      assert.deepEqual(compact.doc.nodes, source.doc.nodes);
      assert.equal(compact.doc.accessors.length, source.doc.accessors.length);
      for (const [i, a] of source.doc.accessors.entries()) {
        const b = compact.doc.accessors[i];
        assert.deepEqual({ ...b, bufferView: a.bufferView }, a);
        assert.ok(getView(compact, b.bufferView).equals(getView(source, a.bufferView)));
      }
      const material = new MeshStandardMaterial({ map: new Texture() });
      const model = await parseInfectionModel(
        role,
        'first',
        rig.buffer.slice(rig.byteOffset, rig.byteOffset + rig.length),
        material
      );
      assert.equal(model.meshes[0].material, material);
      assert.ok(model.play('Attack') > 0 && model.height > 0);
      model.mixer.update(0.1);
      const freed = [];
      for (const item of [model.meshes[0].geometry, material, material.map])
        item.addEventListener('dispose', () => freed.push(item));
      model.dispose();
      model.dispose();
      assert.deepEqual(freed, [model.meshes[0].geometry]);
      const root = new Group(),
        geometry = new BoxGeometry();
      root.add(new Mesh(geometry, material), new Mesh(geometry, material));
      disposeModelSource(root);
      assert.deepEqual(freed, [model.meshes[0].geometry, material.map, material]);
    }
  );
}

const pair = (name, rigBytes = 900000) => ({
  third: name + '-third',
  first: name + '-first',
  rig: name + '-rig',
  rigBytes,
});
function mockRoles({ catalog = { a: pair('a') }, read, parse, signal } = {}) {
  const calls = [],
    released = [];
  const roles = new RoleModels(
    catalog,
    async (role, view, bytes, material) => {
      await parse?.(role, view, bytes);
      return { bytes, sharedMaterial: material || { role }, dispose: () => released.push(role + '-' + view) };
    },
    {
      signal,
      read: async (url, signal, background) => {
        calls.push([url, background]);
        await read?.(url, signal);
        return url;
      },
    }
  );
  return { roles, calls, released };
}

test('match cache coalesces a live transformation with pending prefetch and releases views before owners', async () => {
  const gate = Promise.withResolvers();
  const { roles, calls, released } = mockRoles({ read: (path) => (path === 'a-rig' ? gate.promise : null) });
  const base = await roles.request('a', 'third');
  const warm = roles.prewarm({});
  const request = roles.request('a', 'first');
  assert.equal(request, roles.request('a', 'first'));
  gate.resolve();
  await warm;
  const first = await request;
  assert.equal(first, roles.get('a', 'first'));
  assert.equal(first.sharedMaterial, base.sharedMaterial);
  await roles.prewarm({});
  await roles.request('a', 'first');
  assert.deepEqual(calls, [
    ['a-third', false],
    ['a-rig', true],
  ]);
  roles.dispose();
  roles.dispose();
  assert.deepEqual(released, ['a-first', 'a-third']);
  assert.equal(roles.get('a', 'first'), undefined);
});

test('prefetch respects network and combined byte limits, and never starts full downloads', async () => {
  for (const connection of [{ saveData: true }, { effectiveType: '2g' }, { effectiveType: '3g' }]) {
    const { roles, calls } = mockRoles();
    await roles.request('a', 'third');
    await roles.prewarm(connection);
    assert.equal(calls.length, 1);
    await roles.request('a', 'first');
    assert.deepEqual(calls[1], ['a-rig', false]);
    roles.dispose();
  }
  const catalog = {
    a: pair('a', 1500000),
    b: pair('b', 1000000),
    c: pair('c', 400000),
    d: pair('d', 512),
    e: { first: 'full', third: 'base' },
  };
  const { roles, calls } = mockRoles({ catalog });
  await Promise.all(Object.keys(catalog).map((name) => roles.request(name, 'third')));
  await roles.prewarm({});
  assert.deepEqual(calls.slice(5), [
    ['a-rig', true],
    ['c-rig', true],
  ]);
  await roles.request('e', 'first');
  assert.deepEqual(calls.at(-1), ['full', false]);
  roles.dispose();
});

test('a broken compact model only loads the full version on demand and does not poison the cache', async () => {
  const { roles, calls } = mockRoles({
    parse: (_role, _view, path) => {
      if (path === 'a-rig') throw Error('decode');
    },
  });
  const base = await roles.request('a', 'third');
  await roles.prewarm({});
  assert.equal(roles.get('a', 'first'), undefined);
  assert.deepEqual(
    calls.map(([path]) => path),
    ['a-third', 'a-rig']
  );
  const model = await roles.request('a', 'first');
  assert.equal(model.bytes, 'a-first');
  assert.notEqual(model.sharedMaterial, base.sharedMaterial);
  assert.deepEqual(calls, [
    ['a-third', false],
    ['a-rig', true],
    ['a-first', false],
  ]);
  roles.dispose();
});

test('a missing base uses the original first person, while a rate limit avoids a second larger download', async (t) => {
  const { roles, calls } = mockRoles({
    read: (path) => {
      if (path.endsWith('-rig')) throw Object.assign(Error('rate limited'), { status: 429 });
    },
    catalog: { orphan: { first: 'original', rig: 'orphan-rig' }, a: pair('a') },
  });
  t.mock.method(console, 'warn', () => {});
  await roles.request('orphan', 'first');
  await roles.request('a', 'third');
  assert.equal(await roles.request('a', 'first'), undefined);
  assert.deepEqual(
    calls.map(([path]) => path),
    ['original', 'a-third', 'a-rig']
  );
  roles.dispose();
});

test('leaving mid-download cancels work and a late decoded view is disposed instead of being installed', async () => {
  for (const stage of ['read', 'parse']) {
    const entered = Promise.withResolvers(),
      gate = Promise.withResolvers();
    const controller = new AbortController();
    let reading;
    const { roles, released, calls } = mockRoles({
      signal: controller.signal,
      read: (url, signal) => {
        reading = signal;
        if (stage === 'read' && url === 'a-rig') {
          entered.resolve();
          return gate.promise;
        }
      },
      parse: (_role, view) => {
        if (stage === 'parse' && view === 'first') {
          entered.resolve();
          return gate.promise;
        }
      },
    });
    await roles.request('a', 'third');
    const request = roles.request('a', 'first');
    await entered.promise;
    controller.abort();
    assert.ok(reading.aborted);
    gate.resolve();
    await request;
    assert.equal(roles.get('a', 'first'), undefined);
    await roles.request('a', 'first');
    assert.equal(calls.length, 2);
    assert.deepEqual(released, stage === 'parse' ? ['a-third', 'a-first'] : ['a-third']);
  }
});

test('packaged infection arms load the matching body once even when requested first', async () => {
  const {roles, calls} = mockRoles({catalog:{a:{third:'body',rig:'arms',rigBytes:100}}});
  const [arms, body] = await Promise.all([roles.request('a','first'), roles.request('a','third')]);
  assert.equal(arms.sharedMaterial, body.sharedMaterial);
  assert.deepEqual(calls.map(([name]) => name), ['body','arms']);
  roles.dispose();
});
