import { getStaticRuntime } from '../../shared/static-runtime.js';
import { fetchAssetDownload } from '../download-origin.js';
import { MeshBVH } from 'three-mesh-bvh';
import { squadAssets, squadMember } from './squad.js';
import { wallPositions } from '../../shared/infection-walls.js';
import { InfectionWeapons } from './guns.js';
import { Effects } from '../shot-effects.js';
import { allowOptionalPrefetch } from '../device-profile.js';
import { ProjectileEffects } from '../projectile-effects.js';
import { getWeapon } from '../../shared/weapons.js';
import { infectionRules } from '../../shared/infection.js';
import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { parseInfectionModel } from '../infection-models.js';
import { RoleModels } from '../role-models.js';
import {
  disposeInstanceAnimation,
  disposeInstanceSkeletons,
  disposeModelSource,
} from '../resource-lifecycle.js';

// Append after reading the GLB's baked vertex shading. Share existing texture
// batches and UV scale, so closing a passage costs no new texture or draw call.
function appendWalls(groups, walls) {
  const byName = new Map();
  for (const group of groups.values()) for (const mesh of group) byName.set(mesh.material.name, group);
  for (const wall of walls) {
    const { from, to, low, high, material, tile, shade } = wall;
    const group = byName.get(material);
    if (!group) throw Error('Unknown wall material ' + material);
    const u = Math.hypot(to[0] - from[0], to[1] - from[1]) / tile;
    const v = (high - low) / tile;
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(wallPositions(wall), 3));
    g.setAttribute('uv', new T.Float32BufferAttribute([0, v, u, v, u, 0, 0, v, u, 0, 0, 0], 2));
    const c = new Float32Array(18).fill(shade);
    g.setAttribute('color', new T.Float32BufferAttribute(c, 3));
    if (group[0].geometry.attributes.normal) g.computeVertexNormals();
    group.push(new T.Mesh(g, group[0].material));
  }
}

export async function arena(scene, renderer, map, touch, signal) {
  scene.background = new T.Color(0x40362b);
  scene.fog = new T.FogExp2(0x726253, 0.009);
  const sun = new T.DirectionalLight(0xffe3bb, 4.5);
  sun.position.set(-46, 132, 36);
  const sky = new T.HemisphereLight(0xe7edf5, 0xffc48f, 2.1);
  sky.name = 'dust2-web-sky';
  sun.name = 'dust2-web-sun';
  scene.add(sky, sun);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -66, right: 66, top: 66, bottom: -66, far: 240 });
  sun.shadow.mapSize.set(touch ? 1024 : 2048, touch ? 1024 : 2048);
  sun.shadow.normalBias = 0.05;
  sun.shadow.bias = -0.00015;
  sun.shadow.autoUpdate = false;
  sun.shadow.needsUpdate = true;
  for (const rail of map.ladders) {
    const [x, y, z] = rail.bottom,
      h = rail.top[1] - y;
    const ladder = shape('ladder' + h, (b) => {
      for (const sign of [-1, 1]) b(bronze, sign * 0.48, h / 2, 0, 0.076, h, 0.1);
      for (let i = 0.19; i < h; i += 0.29) b(gold, 0, i, 0, 1, 0.052, 0.085);
    });
    ladder.position.set(x + rail.normal[0] * 0.05, y, z + rail.normal[1] * 0.05);
    ladder.rotation.y = Math.atan2(...rail.normal);
    scene.add(ladder);
  }
  if (map.boxes) {
    for (const [x, y, z, w, h, d] of map.boxes) {
      const b = new T.Mesh(
        new T.BoxGeometry(w, h, d),
        new T.MeshStandardMaterial({ color: h < 1.1 ? 0xbfa37e : 0x82614b })
      );
      b.position.set(x, y, z);
      b.castShadow = b.receiveShadow = true;
      scene.add(b);
    }
    return;
  }
  const url = new URL(getStaticRuntime() ? 'assets/infection/arena.glb' : 'arena.glb', location.href);
  const response = await fetchAssetDownload(url, { signal });
  if (!response.ok) throw Error('HTTP ' + response.status);
  const world = (await new GLTFLoader().parseAsync(await response.arrayBuffer(), new URL('.', url).href))
    .scene;
  if (signal?.aborted) return;
  const ao = map.ao ? atob(map.ao) : '';
  const groups = new Map();
  let offset = 0;
  world.updateMatrixWorld(true);
  world.traverse((o) => {
    if (!o.isMesh || map.exclude.includes(o.name)) return;
    const g = o.geometry;
    const colors = g.attributes.color;
    if (colors && ao)
      for (let i = 0; i < colors.count; i++) {
        const f = (ao.charCodeAt(offset++) || 255) / 255;
        colors.setXYZ(i, colors.getX(i) * f, colors.getY(i) * f, colors.getZ(i) * f);
      }
    if (map.lighting !== 'skylight' || o.isSkinnedMesh || g.index || g.groups.length) return;
    const m = o.material;
    const key = [
      m.map?.uuid,
      m.normalMap?.uuid,
      m.alphaTest,
      m.side,
      m.color.getHex(),
      m.roughness,
      m.metalness,
      m.normalScale?.x,
      Object.keys(g.attributes).join(','),
    ].join('/');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(o);
  });
  if (map.walls?.length) appendWalls(groups, map.walls);
  for (const group of groups.values()) {
    const material = group[0].material;
    if (material.map) material.map.anisotropy = touch ? 2 : 4;
    if (group.length > 1) {
      const geometry = mergeGeometries(group.map((o) => o.geometry.applyMatrix4(o.matrixWorld)));
      for (const o of group) {
        o.removeFromParent();
        o.geometry.dispose();
      }
      scene.add(new T.Mesh(geometry, material));
    }
    // Static shafts and baked contact shading; no per-frame shadow render.
    material.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec3 wp;\n' +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          '#include <worldpos_vertex>\nwp=(modelMatrix*vec4(transformed,1.)).xyz;'
        );
      shader.fragmentShader =
        'varying vec3 wp;\n' +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `
    vec2 v=wp.xz+wp.y*vec2(.348,-.273);
    float lightPool=(1.-smoothstep(5.,12.,abs(v.x+3.)))*(1.-smoothstep(13.,24.,abs(v.y-5.)));
    float slot=1.-smoothstep(2.,4.,abs(fract((v.y+1.)/27.)-.5)*27.);
    outgoingLight*=mix(vec3(.53,.58,.66),vec3(1.18),max(lightPool,slot))*(1.-.48*smoothstep(13.,31.,wp.y));
    outgoingLight+=diffuseColor.rgb*vec3(.22,.19,.15);
    #include <opaque_fragment>`
        );
    };
  }
  scene.add(world);
  scene.traverse((o) => {
    if (o.isMesh && !map.exclude.includes(o.name)) o.receiveShadow = o.castShadow = true;
  });
}

// Capture the static map before adding characters. Indirect indexing keeps
// the baked geometry and material groups intact. Desktop never builds the trees.
export function mapSight(scene, exclude = []) {
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((o) => {
    if (o.isMesh && o.visible && !exclude.includes(o.name) && o.geometry?.attributes.position)
      meshes.push({
        geometry: o.geometry,
        inverse: o.matrixWorld.clone().invert(),
        matrix: o.matrixWorld.clone(),
      });
  });
  const trees = new Map(),
    worldRay = new T.Ray(),
    local = new T.Ray();
  return (origin, direction, limit) => {
    worldRay.origin.copy(origin);
    worldRay.direction.copy(direction);
    for (const { geometry, inverse, matrix } of meshes) {
      local.copy(worldRay).applyMatrix4(inverse);
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (!local.intersectsBox(geometry.boundingBox)) continue;
      if (!trees.has(geometry))
        trees.set(geometry, new MeshBVH(geometry, { indirect: true, targetLeafSize: 16 }));
      const hit = trees.get(geometry).raycastFirst(local, T.DoubleSide);
      if (hit) {
        const distance = hit.point.applyMatrix4(matrix).distanceTo(worldRay.origin);
        if (distance < limit - 0.03) return distance;
      }
    }
    return null;
  };
}

// Merge rigid parts once, share one geometry per silhouette, never clone textures per player.
const rigid = new Map();
function shape(key, draw) {
  if (!rigid.has(key)) {
    const parts = [];
    const box = (color, x, y, z, w, h, d, tilt = 0, roll = 0) => {
      const g = new T.BoxGeometry(w, h, d).toNonIndexed();
      g.rotateX(tilt);
      g.rotateZ(roll);
      g.translate(x, y, z);
      const c = new T.Color(color),
        v = [];
      for (let i = 0; i < g.attributes.position.count; i++) v.push(c.r, c.g, c.b);
      g.setAttribute('color', new T.Float32BufferAttribute(v, 3));
      parts.push(g);
    };
    const facet = (color, a, b, c) => {
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute([...a, ...b, ...c], 3));
      g.setAttribute('uv', new T.Float32BufferAttribute([0, 0, 0, 1, 1, 0], 2));
      const rgb = new T.Color(color).toArray();
      g.setAttribute('color', new T.Float32BufferAttribute([...rgb, ...rgb, ...rgb], 3));
      g.computeVertexNormals();
      parts.push(g);
    };
    draw(box, facet);
    rigid.set(key, new T.Mesh(mergeGeometries(parts), new T.MeshStandardMaterial({ vertexColors: true })));
    for (const g of parts) g.dispose();
  }
  return rigid.get(key).clone();
}
const metal = 0x30373b,
  edge = 0x687176,
  bronze = 0xb57238,
  gold = 0xf9cf74,
  grip = 0x1b2023;
function rifle(id) {
  const pistol = id === 'deagle',
    sniper = id === 'awp',
    heavy = ['negev', 'm249'].includes(id);
  return shape('rifle-' + id, (b) => {
    const l = pistol ? 0.22 : sniper ? 0.84 : 0.61;
    b(metal, 0, 0, -l / 2, 0.081, 0.098, l);
    b(grip, 0, -0.11, -0.09, 0.071, 0.17, 0.09, -0.23);
    b(edge, 0, 0.05, -l * 0.51, 0.057, 0.016, l * 0.85);
    b(metal, 0, 0, -l - 0.08, 0.038, 0.038, 0.18);
    b(edge, 0, 0, -l - 0.17, 0.049, 0.049, 0.045);
    b(grip, 0, 0.06, -l + 0.05, 0.026, 0.048, 0.041);
    b(gold, 0, 0.083, -l + 0.05, 0.01, 0.006, 0.01);
    if (!pistol) {
      b(heavy ? 0x535b38 : grip, 0, -0.127, -0.31, heavy ? 0.17 : 0.07, 0.19, 0.12, 0.26);
      b(id === 'ak47' ? bronze : 0x4b565d, 0, -0.016, -l + 0.13, 0.093, 0.09, 0.235);
      b(grip, 0, -0.027, 0.115, 0.09, 0.121, 0.23);
      for (let i = 0; i < 14; i++) b(grip, 0, 0.067, -0.045 - i * 0.023, 0.076, 0.018, 0.01);
      for (let i = 0; i < 5; i++) b(grip, 0, 0, -l + 0.06 + i * 0.032, 0.097, 0.041, 0.011);
      b(edge, 0.045, 0.014, -0.21, 0.044, 0.02, 0.061);
      b(metal, 0, 0.104, -0.15, 0.09, 0.064, sniper ? 0.28 : 0.053);
      b(sniper ? 0x296070 : gold, 0, 0.104, sniper ? -0.009 : -0.122, 0.061, 0.038, 0.008);
    }
    b(0x494c44, 0.05, -0.23, 0.048, 0.11, 0.116, 0.39, 0.49);
    b(grip, 0, -0.12, -0.06, 0.105, 0.12, 0.119);
    if (!pistol) {
      b(0x4f554c, -0.15, -0.19, -0.36, 0.11, 0.11, 0.42, 0.43, 0.31);
      b(grip, -0.057, -0.067, -0.44, 0.112, 0.122, 0.124);
    }
  });
}
function blade(glove = true) {
  const mesh = shape(glove ? 'blade' : 'edge', (b, face) => {
    const lo = [-0.032, 0.09, 0],
      ro = [0.032, 0.09, 0],
      mid = [0, 0.09, 0.019];
    const left = [-0.025, 0.39, 0],
      right = [0.021, 0.39, 0],
      ridge = [0, 0.39, 0.014],
      tip = [-0.014, 0.5, 0];
    face(0x8ba7ad, lo, mid, ridge);
    face(0x8ba7ad, lo, ridge, left);
    face(0x95abb1, left, ridge, tip);
    face(0xd6e1df, mid, ro, right);
    face(0xd6e1df, mid, right, ridge);
    face(0xecf5ed, ridge, right, tip);
    b(bronze, 0, 0.1, 0.02, 0.021, 0.061, 0.008, 0, 0.78);
    b(0x27817a, 0, 0.1, 0.026, 0.016, 0.016, 0.006, 0, 0.78);
    b(grip, 0, 0, 0, 0.05, 0.23, 0.05);
    b(metal, 0, 0.082, 0, 0.159, 0.024, 0.055);
    for (const sign of [-1, 1]) {
      b(bronze, 0.064 * sign, 0.097, 0, 0.054, 0.018, 0.059, 0, sign * 0.54);
      b(gold, 0.03 * sign, 0.095, 0, 0.058, 0.006, 0.056);
    }
    // Back bevel, gold spine and inset jade channel.
    face(0xe5bd7c, ridge, mid, lo);
    face(0x916a39, left, ridge, lo);
    face(0xf1d697, tip, ridge, left);
    face(0x97cacc, right, ro, mid);
    face(0x477f8a, ridge, right, mid);
    face(0x94f5ed, tip, right, ridge);
    b(0x0f635e, 0, 0.233, 0.018, 0.011, 0.246, 0.003);
    for (const y of [0.146, 0.18, 0.214]) b(0xf6d28c, 0, y, 0.022, 0.014, 0.014, 0.004, 0, 0.785);
    if (!glove) return;
    b(0x263839, 0, -0.019, 0, 0.099, 0.113, 0.093);
    for (let j = 0; j < 4; j++) {
      b(grip, -0.011, 0.022 - j * 0.027, 0.042, 0.078, 0.025, 0.039, 0, 0.07);
      b(0x364041, -0.038, 0.022 - j * 0.027, 0.06, 0.028, 0.021, 0.009, 0, 0.07);
    }
    b(0x343d3c, 0.019, 0.012, 0.068, 0.067, 0.033, 0.031, 0, -0.55);
    b(0x27464c, 0, -0.174, 0.05, 0.13, 0.26, 0.13, -0.45);
    b(bronze, 0, -0.094, 0.028, 0.137, 0.031, 0.136, -0.45);
  });
  return mesh;
}
function soldier(spec) {
  const root = new T.Group(),
    guard = spec.base === 'guardian',
    accent = guard ? gold : spec.claw ? 0xcf5137 : 0x4ddac8;
  root.add(
    shape(spec.base, (b) => {
      b(guard ? 0x203638 : 0x394344, 0, 1.09, 0, 0.45, 0.62, 0.32);
      b(grip, 0, 1.18, 0.15, 0.42, 0.42, 0.12);
      b(accent, 0, 1.31, 0.22, 0.29, 0.05, 0.023);
      b(metal, 0, 1.58, 0, 0.311, 0.33, 0.305);
      b(accent, 0, 1.61, 0.159, 0.28, 0.064, 0.022);
      b(grip, 0, 1.727, 0, 0.34, 0.104, 0.36);
      b(0x3f4944, 0, 1.14, -0.21, 0.354, 0.52, 0.15);
      for (const sign of [-1, 1]) {
        b(metal, 0.296 * sign, 1.15, 0.124, 0.15, 0.39, 0.17, -0.59);
        b(accent, 0.296 * sign, 1.305, 0.061, 0.17, 0.132, 0.21);
        b(grip, 0.24 * sign, 1.071, 0.33, 0.14, 0.14, 0.36);
        if (guard) b(gold, 0.266 * sign, 1.28, 0.53, 0.053, 0.62, 0.045, 0.42, -0.2 * sign);
      }
      if (!guard) b(metal, 0.16, 1.15, 0.51, 0.08, 0.118, 0.78);
    })
  );
  for (const sign of [-1, 1]) {
    const leg = shape('leg', (b) => {
      b(0x3a4042, 0, -0.34, 0, 0.18, 0.68, 0.239);
      b(grip, 0, -0.72, 0.04, 0.194, 0.17, 0.314);
    });
    leg.position.set(0.12 * sign, 0.81, 0);
    root.add(leg);
  }
  return root;
}
export async function prepareAssets(models, signal) {
  const roles = new RoleModels(models, parseInfectionModel, { signal });
  const sources = {
    roles,
    dispose() {
      signal?.removeEventListener('abort', sources.dispose);
      roles.dispose();
      disposeModelSource(sources.squad?.scene);
      sources.squad = null;
    },
  };
  // The other boot task (arena) may fail before the renderer owns these sources.
  signal?.addEventListener('abort', sources.dispose, { once: true });
  const squad = squadAssets(signal)
    .then((v) => {
      if (signal?.aborted) disposeModelSource(v.scene);
      else sources.squad = v;
    })
    .catch((e) => {
      if (!signal?.aborted) console.warn('备用队员模型', e.message);
    });
  await Promise.all([squad, ...Object.keys(models).map((role) => roles.request(role, 'third'))]);
  return sources;
}
// Share geometry and materials across transient effects and across rounds.
const shell = new T.SphereGeometry(1, 16, 10);
const fieldMaterial = new T.MeshBasicMaterial({
  color: 0x57d3ff,
  depthWrite: false,
  transparent: true,
  opacity: 0.29,
  blending: T.AdditiveBlending,
});
const flashMaterial = new T.MeshBasicMaterial({
  color: 0xffad53,
  depthWrite: false,
  transparent: true,
  opacity: 0.46,
  blending: T.AdditiveBlending,
});
const infectionMaterial = fieldMaterial.clone();
infectionMaterial.color.setHex(0xff492b);
function remote(spec, sources, weaponGeometry) {
  if (spec.team === 'human' && sources.squad) {
    const member = squadMember(sources.squad, spec.base === 'guardian', shape, blade, weaponGeometry);
    return {
      ...member,
      role: spec,
      dispose() {
        member.node.removeFromParent();
        member.dispose();
      },
    };
  }
  const src = sources.roles.get(spec.model, 'third'),
    node = new T.Group();
  const model = src ? clone(src.scene) : soldier(spec);
  node.add(model);
  const mixer = src && new T.AnimationMixer(model);
  if (src) {
    const scale = 1.78 / src.height;
    model.scale.setScalar(scale);
    model.position.y = -src.ground * scale;
  }
  const aura = new T.Mesh(shell, fieldMaterial);
  aura.position.y = 0.94;
  aura.scale.set(0.71, 1.1, 0.71);
  node.add(aura);
  let key = '',
    lastAction;
  return {
    node,
    role: spec,
    animate(p, dt, attack, time) {
      aura.visible = p.shield || p.immune;
      node.scale.y = p.height / 1.8;
      const name = attack > time ? 'Attack' : !p.ground ? 'Jump' : p.moving ? 'Run' : 'Idle';
      if (mixer) {
        const next = src.clips.get(name) || src.clips.get('Idle');
        if (key !== name) {
          key = name;
          lastAction?.fadeOut(0.11);
          lastAction = mixer.clipAction(next).reset().fadeIn(0.1).play();
          lastAction.timeScale = name === 'Attack' ? next.duration / 0.55 : 1;
        }
        mixer.update(dt);
      } else {
        const s = p.moving ? Math.sin(time * 12) * 0.53 : 0;
        model.children[1].rotation.x = s;
        model.children[2].rotation.x = -s;
        model.children[0].rotation.x = attack > time ? 0.27 : 0;
      }
    },
    dispose() {
      node.removeFromParent();
      disposeInstanceAnimation(mixer, model);
      disposeInstanceSkeletons(model);
    },
  };
}
export function nearestWeapons(players, viewer, catalog, eye, frustum, bounds, actors, mobile) {
  const limit = mobile ? 3 : 5;
  const range = mobile ? 10 : 16;
  const candidates = [];
  for (const p of players) {
    if (p.id === viewer || p.status !== 'alive' || !catalog[p.role].gun || !p.weapon) continue;
    bounds.center.set(p.x, p.y + 0.95, p.z);
    const distance = bounds.center.distanceToSquared(eye);
    if (distance > range * range || !frustum.intersectsSphere(bounds)) continue;
    candidates.push({ id: p.id, score: distance * (actors.get(p.id)?.detailed ? 0.84 : 1) });
  }
  candidates.sort((a, b) => a.score - b.score);
  return new Set(candidates.slice(0, limit).map((c) => c.id));
}
export function actors(scene, camera, catalog, sources, mobile, weaponGeometry, viewScene, viewCam) {
  const traces = new Effects(scene);
  const flight = new ProjectileEffects(scene);
  let native, viewerId;
  const frustum = new T.Frustum(),
    projection = new T.Matrix4(),
    bounds = new T.Sphere(new T.Vector3(), 1.65);
  const bursts = [];
  const remoteById = new Map(),
    effects = new Map(),
    attack = new Map();
  const guns = new InfectionWeapons(viewCam, blade);
  let hand,
    fallbackAt = 0,
    weapon = '',
    src,
    lastClip = '',
    kick = 0,
    heavy = false,
    tilt = 0;
  function showWeapon(spec, id) {
    if (spec.base === 'guardian') id = 'dual';
    const loaded = sources.roles.get(spec.model, 'first');
    const key = spec.base + '-' + spec.model + '-' + id + '-' + guns.ready.has(id) + '-' + !!loaded;
    if (!spec.claw && id && !guns.ready.has(id)) guns.preload(id);
    if (weapon === key) {
      if (hand && !hand.visible && performance.now() >= fallbackAt) hand.visible = true;
      return;
    }
    hand?.removeFromParent();
    weapon = key;
    src = loaded;
    if (!src && spec.model) sources.roles.request(spec.model, 'first');
    lastClip = '';
    hand = new T.Group();
    native = guns.ready.has(id);
    if (!native) guns.reset();
    if (src) hand.add(src.scene);
    else if (spec.claw) {
      // Avoid flashing block hands during a fast swap. A missing or stalled
      // download still gets a playable silhouette after this short grace period.
      if (spec.model) {
        fallbackAt = performance.now() + 350;
        hand.visible = false;
      }
      for (const sign of [-1, 1]) {
        const claw = shape('claw', (b) => {
          b(0x2b3539, 0, 0, 0, 0.115, 0.09, 0.17);
          for (const i of [-1, 0, 1]) b(0x95c5be, i * 0.041, 0, -0.144, 0.022, 0.024, 0.16, -0.22);
        });
        claw.position.set(sign * 0.24, -0.18, -0.46);
        hand.add(claw);
      }
    } else if (native) return;
    else if (id && !['knife', 'dual'].includes(id)) {
      const gun = rifle(id);
      gun.position.set(0.176, -0.152, -0.295);
      gun.rotation.y = 0.09;
      hand.add(gun);
    } else {
      for (const sign of spec.gun ? [1] : [-1, 1]) {
        const knife = blade();
        knife.position.set(0.3 * sign, -0.235, -0.59);
        knife.scale.x = sign;
        knife.rotation.set(-0.43, 0, -sign * 0.185);
        hand.add(knife);
      }
    }
    viewScene.add(hand);
  }
  return {
    sync: (snapshot) => flight.sync(snapshot),
    utilityEvent: (event) => flight.event(event),
    preload: (id) => guns.preload(id),
    prewarm() {
      sources.roles.prewarm();
      if (allowOptionalPrefetch()) guns.preload('hegrenade');
    },
    dispose() {
      this.reset();
      traces.dispose();
      flight.dispose();
      guns.dispose();
      weaponGeometry.dispose();
      sources.dispose();
    },
    inspect: () => native && guns.inspect(),
    fire(id) {
      if (!native || guns.id !== id) return;
      guns.shoot();
    },
    reset() {
      for (const r of remoteById.values()) r.dispose();
      remoteById.clear();
      attack.clear();
      for (const obj of effects.values()) obj.removeFromParent();
      effects.clear();
      for (const obj of bursts) obj.removeFromParent();
      bursts.length = 0;
      kick = tilt = 0;
      guns.reset();
      traces.clear();
      flight.clear();
      viewerId = null;
      hand?.removeFromParent();
      hand = src = null;
      weapon = '';
    },
    event(e, me, time, predicted = false) {
      if (e.kind === 'shot')
        traces.shotEvent({ ...e, shooterId: e.id }, viewerId, native ? guns : null, camera);
      if (['transform', 'origin', 'infect', 'evolve', 'down', 'eliminate'].includes(e.kind)) {
        const r = remoteById.get(e.id);
        if (r) {
          const fall = e.kind === 'down' || e.kind === 'eliminate';
          const gold = e.kind === 'transform' || e.kind === 'eliminate';
          const spark = new T.Mesh(shell, gold ? flashMaterial : fall ? fieldMaterial : infectionMaterial);
          spark.userData.fall = fall;
          spark.position.copy(r.node.position);
          spark.position.y += 0.9;
          spark.userData.until = time + 0.21;
          bursts.push(spark);
          scene.add(spark);
        }
      }
      if (['shot', 'swing', 'heavy'].includes(e.kind)) {
        attack.set(e.id, time + (e.kind === 'shot' ? 0.105 : e.kind === 'heavy' ? 0.86 : 0.49));
        if (viewerId === e.id && !predicted) {
          if (native && (!e.weapon || e.weapon === guns.id)) guns.shoot({ heavy: e.kind === 'heavy' });
          kick = e.kind === 'shot' ? 0.045 : 0.12;
          heavy = e.kind === 'heavy';
          tilt = e.kind === 'heavy' ? 1 : 0.6;
          lastClip = '';
        }
      }
    },
    update(state, me, dt, t, aim, reload, empty = false) {
      traces.update(dt);
      flight.update(dt);
      viewerId = me.id;
      for (let i = bursts.length - 1; i >= 0; i--) {
        const b = bursts[i],
          remaining = b.userData.until - t;
        if (remaining < 0) {
          b.removeFromParent();
          bursts.splice(i, 1);
        } else if (b.userData.fall) {
          // Collapse onto the impact point instead of expanding like a role change.
          const scale = remaining / 0.21;
          b.scale.set(scale * 0.75, scale * 1.1, scale * 0.75);
        } else b.scale.setScalar(0.32 + (0.21 - remaining) * 13);
      }
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(
        projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      );
      // Limit detailed guns independently of the number of seats. Near ties
      // favor the previous frame's selection to avoid constant swapping.
      const detailed = nearestWeapons(
        state.players,
        me.id,
        catalog,
        camera.position,
        frustum,
        bounds,
        remoteById,
        mobile
      );
      for (const p of state.players) {
        let r = remoteById.get(p.id);
        if (p.id === me.id || p.status !== 'alive') {
          if (r) r.node.visible = false;
          continue;
        }
        bounds.center.set(p.x, p.y + 0.95, p.z);
        if (!frustum.intersectsSphere(bounds)) {
          if (r) r.node.visible = false;
          continue;
        }
        const spec = catalog[p.role];
        if (!r || r.role !== spec) {
          r?.dispose();
          r = remote(spec, sources, weaponGeometry);
          remoteById.set(p.id, r);
          scene.add(r.node);
        }
        if (!r.node.visible) {
          r.drawn = false;
        }
        r.node.visible = true;
        // Already sampled on the shared player timeline. A second lerp
        // would shift the rendered target away from the server's hit pose.
        r.node.position.set(p.x, p.y, p.z);
        r.node.rotation.y = p.yaw + (r.headingOffset ?? Math.PI);
        r.elapsed = (r.elapsed || 0) + dt;
        if (
          !r.drawn ||
          camera.position.distanceToSquared(r.node.position) < 24 * 24 ||
          r.elapsed > 1 / 15 ||
          attack.get(p.id) > t
        ) {
          r.detailed = detailed.has(p.id);
          r.animate(p, r.elapsed, attack.get(p.id), t, r.detailed, state.time);
          r.elapsed = 0;
          r.drawn = true;
        }
      }
      const seen = new Set();
      for (const item of state.drops) {
        const { id } = item;
        seen.add(id);
        let mesh = effects.get(id);
        if (!mesh) {
          mesh = shape('crate', (b) => {
            b(0x36514d, 0, 0.37, 0, 0.85, 0.74, 0.74);
            for (const x of [-0.26, 0.26]) b(gold, x, 0.37, 0, 0.09, 0.78, 0.78);
            b(gold, 0, 1.22, 0, 0.09, 0.43, 0.09);
            b(gold, 0, 1.22, 0, 0.43, 0.09, 0.09);
          });
          effects.set(id, mesh);
          scene.add(mesh);
        }
        mesh.position.set(item.x, item.y, item.z);
      }
      for (const [key, obj] of effects)
        if (!seen.has(key)) {
          obj.removeFromParent();
          effects.delete(key);
        }
      if (me.status !== 'alive') return false;
      const throwRemaining = (me.throwUntil || 0) - state.time;
      if (throwRemaining > 0 && !guns.ready.has('hegrenade')) guns.preload('hegrenade');
      // The stock throw lowers the arm out of frame at ~0.31 s. Begin
      // drawing the next gun there, leaving the server's fire lock unchanged.
      const held =
        throwRemaining > infectionRules.throwRecovery - 0.31 && guns.ready.has('hegrenade')
          ? 'hegrenade'
          : me.weapon;
      showWeapon(catalog[me.role], held);
      viewCam.aspect = camera.aspect;
      if (!native) viewCam.fov = Math.max(57, (2 * Math.atan(0.9 / viewCam.aspect) * 180) / Math.PI);
      viewCam.updateProjectionMatrix();
      viewCam.rotation.x = src ? -0.115 : 0;
      kick *= Math.exp(-dt * 15);
      tilt *= Math.exp(-dt * 7);
      const swinging = attack.get(me.id) > t;
      if (native) {
        const dual = catalog[me.role].base === 'guardian';
        const weaponId = dual ? 'knife' : held;
        const duration = getWeapon(weaponId).reloadTime;
        guns.update(
          dt,
          {
            alive: true,
            weapon: weaponId,
            skinId: dual ? 'dual' : weaponId,
            vx: me.moving ? 5 : 0,
            throwUntil: me.throwUntil,
            throwRemaining,
            reloadRemaining: reload,
            reloadDuration: duration,
            reloadElapsed: Math.max(0, duration - reload),
            reloadEmpty: empty,
          },
          aim
        );
      } else if (src) {
        const clip = swinging ? 'Attack' : me.moving ? 'Run' : 'Idle';
        if (lastClip !== clip) {
          lastClip = clip;
          src.play(clip);
        }
        src.mixer.update(dt * (swinging ? src.clips.get('Attack').duration / 0.55 : 1));
      } else {
        hand.rotation.set(
          kick,
          me.weapon && me.weapon !== 'knife' ? 0 : tilt,
          0.02 * Math.sin(t * 10) * (me.moving ? 1 : 0)
        );
        hand.position.set(aim ? -0.052 : 0, me.moving ? 0.008 * Math.sin(t * 14) : 0, kick);
      }
      return !aim;
    },
  };
}
