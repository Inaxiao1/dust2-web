// Sun-wing push blades. Dimensions in metres, origin at the centre of the closed fist.
// +X runs along the grip towards the little finger, +Y projects past the knuckles.
import * as T from 'three';

const obsidian = 0x22272b,
  lapis = 0x38424a,
  dark = 0x14191d,
  bronze = 0x916037,
  gold = 0xc89554,
  light = 0xf6d18c,
  steel = 0xa6b3bd,
  polish = 0xe8eef1,
  satin = 0x738593,
  energy = 0x39ada9;

const bladeTip = 0.515;
const guardY = 0.111;

function forge(close) {
  const segments = close ? 12 : 6;
  const xyz = [],
    rgb = [],
    glow = [],
    c = new T.Color();
  const ab = new T.Vector3(),
    ad = new T.Vector3();
  function tri(col, a, b, d) {
    // A sweep narrows to one vertex at the tip and at the centre of the medallion.
    // Emit the remaining triangle only; a collapsed one has no normal.
    ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    ad.set(d[0] - a[0], d[1] - a[1], d[2] - a[2]);
    if (ab.cross(ad).lengthSq() < 1e-20) return;
    xyz.push(...a, ...b, ...d);
    c.setHex(col);
    for (let n = 0; n < 3; n++) {
      rgb.push(c.r, c.g, c.b);
      glow.push(col === energy ? 0.65 : 0);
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
    band(s * 0.067, s * 0.073, 0.019, 0.012, lapis);
    band(s * 0.073, s * 0.074, 0.012, 0, bronze);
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
  }
  // Low swept brass shoulders, a steel collar and a symmetrical spear point.
  // Keep the centreline on the grip axis, including the end of the fuller.
  sweep(
    [
      [0, 0.074, 0.054, 0.007],
      [0, 0.088, 0.074, 0.014],
      [0, 0.102, 0.081, 0.016],
      [0, 0.112, 0.077, 0.015],
      [0, 0.128, 0.041, 0.014],
      [0, 0.138, 0.034, 0.012],
    ],
    [
      [-1, 0],
      [-0.95, 0.62],
      [-0.86, 0.9],
      [0.86, 0.9],
      [0.95, 0.62],
      [1, 0],
    ],
    [bronze, gold, obsidian, gold, bronze],
  );
  sweep(
    [
      [0, 0.126, 0.035, 0.013],
      [0, 0.136, 0.036, 0.014],
      [0, 0.141, 0.032, 0.012],
    ],
    trim,
    [bronze, gold, gold, bronze],
  );
  const rows = [
    [0, 0.131, 0.031, 0.009],
    [0, 0.156, 0.031, 0.009],
    [0, 0.165, 0.036, 0.008],
    [0, 0.195, 0.035, 0.008],
    [0, 0.348, 0.03, 0.007],
    [0, 0.422, 0.027, 0.006],
    [0, 0.456, 0.019, 0.004],
    [0, bladeTip, 0, 0],
  ];
  // Machine-ground bevels meet the recessed, darkened central groove.
  sweep(
    rows,
    [
      [-1, 0],
      [-0.945, 0.1],
      [-0.61, 0.86],
      [-0.56, 0.94],
      [-0.16, 1],
      [-0.11, 0.74],
      [0.11, 0.74],
      [0.16, 1],
      [0.56, 0.94],
      [0.61, 0.86],
      [0.945, 0.1],
      [1, 0],
    ],
    [polish, satin, steel, steel, lapis, obsidian, satin, steel, polish, steel, polish],
  );
  for (const s of [-1, 1]) {
    // Narrow enamel inlay confined to the ricasso, leaving the cutting edge bare.
    const z = s * 0.00635;
    quad(energy, [-0.002, 0.152, z], [0.002, 0.152, z], [0.001, 0.226, z], [-0.001, 0.226, z]);
    tri(gold, [-0.003, 0.233, z], [0.003, 0.233, z], [0, 0.247, z]);
  }
  const polar = (r, j, z) => [
    r * 0.57 * Math.cos((Math.PI * j) / segments),
    guardY + r * 0.57 * Math.sin((Math.PI * j) / segments),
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
      [0, 0.032],
    ];
    const colors = [obsidian, bronze, gold, light, dark, bronze, gold, lapis];
    for (let i = 1; i < ring.length; i++)
      for (let j = 0; j < 2 * segments; j++) {
        const at = (k, n) => polar(ring[k][0], n, ring[k][1] * s);
        quad(
          i === 8 && j % segments === 0 ? light : colors[i - 1],
          at(i - 1, j),
          at(i - 1, j + 1),
          at(i, j + 1),
          at(i, j),
        );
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
    point=position;
    vec3 r=reflect(-v,n);
    float sky=smoothstep(-.5,.6,r.y);
    float highlight=pow(max(0.,1.-abs(r.y+.12*r.x-.28)*3.),4.);
    float grazing=pow(1.-clamp(abs(dot(n,v)),0.,1.),3.);
    vec3 env=mix(vec3(.24,.17,.12),vec3(1.18,1.26,1.34),sky);
    vec3 metal=color*(env+highlight*1.35+grazing*.24)+.026*highlight;
    tint=mix(metal,color*(.94+.12*sin(5.*seconds)+.4*strike),charge);
    gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
  }`;
const bladeFragment = `
  varying vec3 tint,point;
  uniform float seconds, strike;
  void main(){
    float band=max(0.,1.-abs(fract(point.y*.94-point.x*.36-seconds*.41)-.5)*17.);
    float grain=sin(1183.*point.y+84.*point.x)*sin(1763.*point.y-42.*point.x);
    float rake=1.+.055*grain;
    float sheen=sin(point.y*13.+point.x*8.);
    rake*=mix(1.,.80+.21*sheen,smoothstep(.14,.19,point.y));
    gl_FragColor=vec4(tint*rake+vec3(.65,.84,1.)*(band*band)*(.018+.21*strike)*smoothstep(.135,.195,point.y),1.);
    #include <colorspace_fragment>
  }`;

// A small light on the inlay, with an edge glint only during an attack.
function lightStrip() {
  return new T.PlaneGeometry(0.088, bladeTip - guardY).translate(0, (bladeTip + guardY) * 0.5, 0.009);
}

const glowVertex = `
  varying vec2 tex;
  uniform float strike;
  void main(){
    tex=uv;
    vec3 p=position;
    p.x+=(uv.x-.5)*strike*.028*uv.y;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  }`;
const glowFragment = `
  varying vec2 tex;
  uniform float seconds, strike;
  void main(){
    float across=abs(tex.x-.5)*2.;
    float inlay=(1.-smoothstep(.0,.38,across))*smoothstep(.08,.13,tex.y)*(1.-smoothstep(.21,.32,tex.y));
    float line=(1.-smoothstep(.0,.78,across))*smoothstep(.11,.2,tex.y)*(1.-smoothstep(.69,.97,tex.y));
    float intensity=inlay*(.16+.05*sin(5.*seconds))+line*.18*strike;
    gl_FragColor=vec4(.16,.76,.82,intensity);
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
  // The shared knife slash sweeps through the normally empty off hand.
  // Move the forearm (including its twist bones) away from that path in view space.
  const elbow = hand.parent?.name === (side === 1 ? 'arm_lower_R' : 'arm_lower_L') ? hand.parent : null;
  const saved = new T.Quaternion(),
    parentRotation = new T.Quaternion();
  const turn = new T.Quaternion(),
    angles = new T.Euler();
  let applied = false;
  return {
    apply(clearance = 0) {
      if (applied) return;
      if (elbow) {
        saved.copy(elbow.quaternion);
        elbow.parent.getWorldQuaternion(parentRotation);
        angles.set(side === -1 ? -clearance * 0.31 : 0, side === -1 ? 0.255 + clearance * 0.44 : -0.11, 0);
        turn.setFromEuler(angles).multiply(parentRotation).premultiply(parentRotation.invert());
        elbow.quaternion.premultiply(turn);
      }
      original.copy(hand.quaternion);
      hand.quaternion.multiply(rotation);
      applied = true;
    },
    restore() {
      if (applied && elbow) elbow.quaternion.copy(saved);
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
        gl_FragColor=vec4(mix(vec3(.03,.9,.98),vec3(1.,.86,.42),tip),a*(.24+.32*tip));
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
      point.set(0, 0.165, 0).applyMatrix4(relative).toArray(coords.array, 0);
      point.set(0, bladeTip, 0).applyMatrix4(relative).toArray(coords.array, 3);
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
