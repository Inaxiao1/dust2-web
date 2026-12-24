// Sun-wing push blades. Dimensions in metres, origin at the centre of the closed fist.
// +X runs along the grip towards the little finger, +Y projects past the knuckles.
import * as T from 'three';

const obsidian = 0x101927,
  lapis = 0x153552,
  dark = 0x08131d,
  bronze = 0x975027,
  gold = 0xf4ad4e,
  light = 0xffdf92,
  ivory = 0xfff7d3,
  jade = 0x04b6ad,
  energy = 0x59fff5,
  core = 0xdffffc;

function forge(close) {
  const segments = close ? 12 : 6;
  const xyz = [],
    rgb = [],
    glow = [],
    c = new T.Color();
  const ab = new T.Vector3(),
    ad = new T.Vector3();
  function tri(col, a, b, d) {
    // A sweep narrows to one vertex at the tip and at the centre of the gem.
    // Emit the remaining triangle only; a collapsed one has no normal.
    ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    ad.set(d[0] - a[0], d[1] - a[1], d[2] - a[2]);
    if (ab.cross(ad).lengthSq() < 1e-20) return;
    xyz.push(...a, ...b, ...d);
    c.setHex(col);
    for (let n = 0; n < 3; n++) {
      rgb.push(c.r, c.g, c.b);
      glow.push(col === core ? 1 : col === energy ? 0.85 : col === jade ? 0.37 : 0);
    }
  }
  function quad(col, a, b, c, d) {
    tri(col, a, b, c);
    tri(col, a, c, d);
  }
  // Round palm bar with alternating leather bindings and metal end caps.
  function band(x1, x2, r1, r2, col) {
    const p = (x, r, i) => [
      x,
      r * Math.cos(((i * Math.PI) / segments) * 2),
      r * Math.sin(((i * Math.PI) / segments) * 2),
    ];
    for (let i = 0; i < segments; i++) quad(col, p(x1, r1, i), p(x1, r1, i + 1), p(x2, r2, i + 1), p(x2, r2, i));
  }
  band(-0.071, 0.071, 0.011, 0.009, dark);
  if (close)
    for (let i = -5; i <= 5; i++)
      band(
        i * 0.01 - 0.004,
        i * 0.01 + 0.004,
        0.011 - i * 0.00036,
        0.0125 - i * 0.00036,
        i % 2 ? obsidian : lapis,
      );
  for (const s of [-1, 1]) {
    band(s * 0.054, s * 0.062, 0.017, 0.019, bronze);
    band(s * 0.062, s * 0.067, 0.019, 0.019, gold);
    band(s * 0.067, s * 0.073, 0.019, 0.012, obsidian);
    band(s * 0.073, s * 0.074, 0.012, 0, energy);
  }
  // A section specifies centre, distance from grip, half-width, and ridge height.
  // Close both faces; the blade is visible from behind during the return slash.
  function sweep(rows, profile, colors) {
    const point = ([x, y, w, h], [u, z], s) => [x + u * w, y, h * z * s];
    for (const s of [-1, 1])
      for (let j = 1; j < rows.length; j++)
        for (let i = 1; i < profile.length; i++) {
          const a = profile[i - 1],
            b = profile[i],
            p = rows[j - 1],
            q = rows[j];
          quad(colors[i - 1], point(p, a, s), point(p, b, s), point(q, b, s), point(q, a, s));
        }
  }
  const trim = [
    [-1, 0],
    [-0.66, 0.72],
    [0, 1],
    [0.73, 0.72],
    [1, 0],
  ];
  for (const s of [-1, 1]) {
    sweep(
      [
        [s * 0.063, -0.014, 0, 0],
        [s * 0.064, 0.003, 0.009, 0.015],
        [s * 0.066, 0.056, 0.01, 0.014],
        [s * 0.055, 0.083, 0.013, 0.016],
        [s * 0.027, 0.105, 0.022, 0.02],
        [0, 0.119, 0.022, 0.018],
        [0, 0.133, 0, 0],
      ],
      trim,
      [bronze, obsidian, lapis, gold],
    );
    // Overlapping falcon feathers on the knuckle guard.
    for (let i = 0; i < 3; i++) {
      const y = 0.08 + i * 0.018;
      sweep(
        [
          [s * 0.015, y - 0.013, 0, 0],
          [s * 0.03, y, 0.021, 0.023],
          [s * 0.066, y + 0.018, 0.017, 0.02],
          [s * (0.091 - 0.008 * i), y + 0.055 + i * 0.003, 0, 0],
        ],
        trim,
        i === 1 ? [gold, lapis, jade, light] : [bronze, gold, light, gold],
      );
    }
  }
  const spine = [
    [0, 0.095, 0.024, 0.017],
    [0, 0.143, 0.041, 0.019],
    [0.018, 0.197, 0.034, 0.016],
    [0.074, 0.269, 0.038, 0.014],
    [0.117, 0.321, 0.048, 0.013],
    [0.141, 0.378, 0.044, 0.011],
    [0.15, 0.445, 0.025, 0.007],
    [0.132, 0.545, 0, 0],
  ];
  const curve = new T.CatmullRomCurve3(spine.map(([x, y]) => new T.Vector3(x, y, 0)));
  const sweepRows = [];
  for (let i = 0; i < spine.length - 1; i++) {
    const [, , w, h] = spine[i],
      [, , w2, h2] = spine[i + 1];
    for (const u of close ? [0, 0.5] : [0]) {
      const { x, y } = curve.getPoint((i + u) / (spine.length - 1));
      sweepRows.push([x, y, T.MathUtils.lerp(w, w2, u), T.MathUtils.lerp(h, h2, u)]);
    }
  }
  sweepRows.push(spine[spine.length - 1]);
  sweep(
    sweepRows,
    [
      [-1, 0],
      [-0.91, 0.22],
      [-0.78, 0.55],
      [-0.68, 0.64],
      [-0.34, 0.89],
      [-0.24, 0.94],
      [-0.07, 1],
      [0.055, 1],
      [0.2, 0.93],
      [0.43, 0.82],
      [0.63, 0.73],
      [0.84, 0.43],
      [0.92, 0.28],
      [1, 0],
    ],
    [ivory, gold, bronze, obsidian, lapis, jade, core, energy, lapis, obsidian, gold, light, bronze],
  );
  // The inner spur forms a cutout against the swept edge.
  sweep(
    [
      [0.01, 0.135, 0, 0],
      [0.007, 0.174, 0.022, 0.014],
      [-0.015, 0.215, 0.016, 0.01],
      [-0.019, 0.248, 0.009, 0.007],
      [-0.014, 0.284, 0, 0],
    ],
    trim,
    [light, gold, lapis, energy],
  );
  const polar = (r, j, z) => [
    r * 0.81 * Math.cos((Math.PI * j) / segments),
    0.119 + r * 0.81 * Math.sin((Math.PI * j) / segments),
    z,
  ];
  for (const s of [-1, 1]) {
    const ring = [
      [0.046, 0.008],
      [0.042, 0.025],
      [0.038, 0.029],
      [0.033, 0.029],
      [0.03, 0.026],
      [0.026, 0.028],
      [0.024, 0.03],
      [0.019, 0.03],
      [0, 0.045],
    ];
    const colors = [bronze, gold, light, bronze, dark, energy, obsidian, jade];
    for (let i = 1; i < ring.length; i++)
      for (let j = 0; j < 2 * segments; j++) {
        const at = (k, n) => polar(ring[k][0], n, ring[k][1] * s);
        quad(
          i === 8 && j % 6 < 3 ? energy : colors[i - 1],
          at(i - 1, j),
          at(i - 1, j + 1),
          at(i, j + 1),
          at(i, j),
        );
      }
    for (const [x, y, w, h] of spine.slice(2, 6)) {
      const z = s * (h + 0.001);
      quad(gold, [x - 0.009, y, z], [x, y + 0.014, z], [x + 0.009, y, z], [x, y - 0.014, z]);
      tri(core, [x - 0.004, y, z + s * 0.001], [x, y + 0.008, z + s * 0.001], [x + 0.004, y, z + s * 0.001]);
    }
  }
  const geo = new T.BufferGeometry();
  for (const [name, data, n] of [
    ['position', xyz, 3],
    ['color', rgb, 3],
    ['charge', glow, 1],
  ])
    geo.setAttribute(name, new T.Float32BufferAttribute(data, n));
  geo.computeVertexNormals();
  return geo;
}

const bladeVertex = `
  attribute float charge;
  varying vec3 tint;
  varying vec3 point;
  uniform float seconds, strike;
  void main(){
    vec3 n=normalize(normalMatrix*normal);
    vec3 v=normalize(-(modelViewMatrix*vec4(position,1.)).xyz);
    float shine=abs(dot(n,normalize(vec3(.48,.8,.46))));
    float sky=reflect(-v,n).y;
    point=position;
    float beam=pow(max(0.,1.-abs(fract(position.y*1.23-seconds*.65)-.5)*6.),3.);
    float strip=pow(max(0.,1.-abs(sky-.24)*4.),3.);
    vec3 metal=color*(.25+.45*shine+.33*sky+.75*strip)+vec3(.35,.47,.56)*strip*.19;
    float power=charge*(.84+.16*sin(5.*seconds)+.55*strike);
    tint=mix(metal,color*1.4,charge)+vec3(.29,.81,1.)*power*(beam+strike);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const bladeFragment = `
  varying vec3 tint,point;
  uniform float seconds, strike;
  void main(){
    float band=max(0.,1.-abs(fract(point.y*.94-point.x*.36-seconds*.41)-.5)*17.);
    float rake=.97+.03*sin(970.*point.y-450.*point.x);
    gl_FragColor=vec4(tint*rake+vec3(.65,.84,1.)*(band*band)*(.21+strike)*smoothstep(.09,.2,point.y),1.);
    #include <colorspace_fragment>
  }`;

// Soft light over the channel and the gem, with a wider wake during the swing.
// This stays local to the weapon pass; it doesn't need a screen-sized bloom buffer.
function lightStrip() {
  const g = new T.PlaneGeometry(0.18, 0.54, 1, 28),
    p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) + 0.25;
    const u = T.MathUtils.clamp((y - 0.142) / 0.345, 0, 1);
    p.setXYZ(i, p.getX(i) + 0.15 * u * u * (3 - 2 * u), y, 0.023);
  }
  return g;
}

const glowVertex = `
  varying vec2 tex;
  uniform float strike;
  void main(){
    tex=uv;
    vec3 p=position;
    p.x+=(uv.x-.5)*strike*.14*uv.y;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  }`;
const glowFragment = `
  varying vec2 tex;
  uniform float seconds, strike;
  void main(){
    float across=abs(tex.x-.5)*2.;
    float line=(1.-smoothstep(.0,.85,across))*smoothstep(.19,.32,tex.y)*(1.-smoothstep(.8,1.,tex.y));
    float gem=1.-smoothstep(.0,.43,length((tex-vec2(.5,.247))*vec2(1.,3.)));
    float pulse=.5+.5*sin(5.*seconds-tex.y*9.);
    float intensity=line*(.16+.12*pulse+.50*strike)+gem*(.54+.21*pulse);
    gl_FragColor=vec4(.1,.93,1.,intensity);
  }`;

function material(uniforms, halo = false) {
  return new T.ShaderMaterial({
    uniforms,
    side: T.DoubleSide,
    vertexColors: !halo,
    vertexShader: halo ? glowVertex : bladeVertex,
    fragmentShader: halo ? glowFragment : bladeFragment,
    blending: halo ? T.AdditiveBlending : T.NormalBlending,
    transparent: halo,
    depthWrite: !halo,
    forceSinglePass: true,
  });
}

// Shared immutable mesh data. Only the local pair needs a separate effect clock.
let nearGeometry, remoteGeometry, strip, remoteMaterial;
const uniforms = () => ({ seconds: { value: 0 }, strike: { value: 0 } });
export function createSunBlade(close = false) {
  const geometry = close ? (nearGeometry ??= forge(true)) : (remoteGeometry ??= forge(false));
  remoteMaterial ??= material(uniforms());
  const mat = close ? material(uniforms()) : remoteMaterial;
  const mesh = new T.Mesh(geometry, mat);
  mesh.name = 'Sunwing';
  if (close) {
    strip ??= lightStrip();
    const halo = new T.Mesh(strip, material(mat.uniforms, true));
    halo.name = 'Sunwing glow';
    mesh.add(halo);
  }
  return mesh;
}

export function mountSunBlade(hand, side, close = false) {
  const mesh = createSunBlade(close);
  // Measurements in the mirrored hand_R / hand_L frames, independent of camera,
  // FOV and the weapon animation playing when the asset finishes loading.
  const grip = (close ? new T.Vector3(0.618, 0.057, -0.784) : new T.Vector3(0.44, -0.074, -0.895))
    .normalize()
    .multiplyScalar(side);
  const aim = new T.Vector3(-0.89, 0.08, -0.45).multiplyScalar(side);
  const normal = grip.clone().cross(aim).normalize();
  const forward = normal.clone().cross(grip);
  mesh.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(grip, forward, normal));
  if (close) mesh.position.set(-0.08, -0.0175, -0.0148);
  else mesh.position.set(-0.08, -0.0246, -0.0073);
  mesh.position.multiplyScalar(side);
  hand.add(mesh);
  return mesh;
}

export function mirrorGrip(arms) {
  const pairs = [];
  arms.traverse((bone) => {
    if (!/^finger_.*_R$/.test(bone.name)) return;
    const other = arms.getObjectByName(bone.name.slice(0, -1) + 'L');
    if (other) pairs.push([bone, other]);
  });
  return pairs;
}

// Keep the hand and crossbar together. The stock single-knife pose turns the
// off-hand inwards, so turn that wrist a little further out than the knife hand.
export function wristPose(blade, side) {
  const hand = blade.parent;
  const original = new T.Quaternion();
  const palm = new T.Vector3(0.26, -0.085, -0.96).normalize().multiplyScalar(side);
  const normal = palm
    .clone()
    .cross(new T.Vector3(-0.89, 0.08, -0.45).multiplyScalar(side))
    .normalize();
  const rest = new T.Matrix4().makeBasis(palm, normal.clone().cross(palm), normal);
  rest.multiply(new T.Matrix4().makeRotationZ(side === 1 ? -0.35 : -0.41));
  const rotation = new T.Quaternion().setFromRotationMatrix(rest).multiply(blade.quaternion.clone().invert());
  let applied = false;
  return {
    apply() {
      if (applied) return;
      original.copy(hand.quaternion);
      hand.quaternion.multiply(rotation);
      applied = true;
    },
    restore() {
      if (applied) hand.quaternion.copy(original);
      applied = false;
    },
  };
}

// A short ribbon from the moving edge, in rig space. Never sample the world
// camera: looking around, changing FOV or swapping heroes must not leave a streak.
export function edgeWake(root, blade) {
  const count = 8,
    geo = new T.BufferGeometry(),
    coords = new T.BufferAttribute(new Float32Array(count * 6), 3);
  coords.setUsage(T.DynamicDrawUsage);
  const uv = [],
    indices = [];
  for (let i = 0; i < count; i++) {
    uv.push(i / (count - 1), 0, i / (count - 1), 1);
    const n = 2 * i;
    if (i) indices.push(n - 2, n - 1, n, n, n - 1, n + 1);
  }
  geo.setIndex(indices);
  geo.setAttribute('position', coords);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    side: T.DoubleSide,
    forceSinglePass: true,
    vertexShader: `varying vec2 trail;
      void main(){trail=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec2 trail;
      void main(){
        float tip=smoothstep(.94,.99,trail.y);
        float a=pow(1.-trail.x,2.)*smoothstep(0.,.95,trail.y);
        gl_FragColor=vec4(mix(vec3(.03,.9,.98),vec3(1.,.86,.42),tip),a*(.46+.4*tip));
      }`,
  });
  const mesh = new T.Mesh(geo, mat);
  mesh.name = 'Sunwing wake';
  mesh.frustumCulled = false;
  mesh.visible = false;
  root.add(mesh);
  const relative = new T.Matrix4(),
    point = new T.Vector3();
  let samples = 0;
  return {
    update(enabled, dt) {
      if (!enabled || dt > 0.09) {
        samples = 0;
        mesh.visible = false;
        return;
      }
      blade.updateWorldMatrix(true, false);
      relative.copy(root.matrixWorld).invert().multiply(blade.matrixWorld);
      coords.array.copyWithin(6, 0);
      point.set(0.016, 0.188, 0).applyMatrix4(relative).toArray(coords.array, 0);
      point.set(0.132, 0.545, 0).applyMatrix4(relative).toArray(coords.array, 3);
      samples = Math.min(samples + 1, count);
      geo.setDrawRange(0, (samples - 1) * 6);
      coords.needsUpdate = true;
      mesh.visible = samples > 1;
    },
    dispose() {
      mesh.removeFromParent();
      geo.dispose();
      mat.dispose();
    },
  };
}
