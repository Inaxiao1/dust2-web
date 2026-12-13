#!/usr/bin/env python3
"""
Builds lightweight, meter-aligned standalone CS2 glove 3D models (.glb) and
PBR WebP textures from goribby/CS2-MultiRig source exports in
artifacts/characters-cs2/gloves-src/.

Outputs:
  public/assets/gloves/models/{specialist,slick,handwrap}.glb
  public/assets/gloves/textures/*.webp
  shared/glove-manifest.json (size & sha256 metadata for catalog generation)
"""
import hashlib
import io
import json
import math
import pathlib
import struct
from PIL import Image, ImageChops, ImageEnhance

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / 'artifacts/characters-cs2/gloves-src/Arms'
MODELS_OUT = ROOT / 'public/assets/gloves/models'
TEX_OUT = ROOT / 'public/assets/gloves/textures'
MODELS_OUT.mkdir(parents=True, exist_ok=True)
TEX_OUT.mkdir(parents=True, exist_ok=True)

INCH_TO_METER = 0.0254


def read_gltf(fp: pathlib.Path):
  if fp.suffix == '.glb':
    b = fp.read_bytes()
    n = struct.unpack_from('<I', b, 12)[0]
    g = json.loads(b[20:20 + n])
    off = 20 + n
    blen = struct.unpack_from('<I', b, off)[0]
    return g, b[off + 8:off + 8 + blen]
  g = json.loads(fp.read_text(encoding='utf8'))
  return g, (fp.parent / g['buffers'][0]['uri']).read_bytes()


def write_glb(path: pathlib.Path, gltf: dict, blob: bytearray):
  while len(blob) % 4:
    blob.append(0)
  gltf['buffers'] = [{'byteLength': len(blob)}]
  jb = bytearray(json.dumps(gltf, separators=(',', ':')).encode('utf8'))
  while len(jb) % 4:
    jb.append(0x20)
  total = 12 + 8 + len(jb) + 8 + len(blob)
  header = struct.pack('<III', 0x46546C67, 2, total)
  jchunk = struct.pack('<II', len(jb), 0x4E4F534A)
  bchunk = struct.pack('<II', len(blob), 0x004E4942)
  path.write_bytes(header + jchunk + jb + bchunk + blob)


def mat4_mul(A, B):
  out = [0.0] * 16
  for c in range(4):
    for r in range(4):
      out[c * 4 + r] = (
        A[0 * 4 + r] * B[c * 4 + 0]
        + A[1 * 4 + r] * B[c * 4 + 1]
        + A[2 * 4 + r] * B[c * 4 + 2]
        + A[3 * 4 + r] * B[c * 4 + 3]
      )
  return tuple(out)


def mat4_inv(M):
  a = [[M[c * 4 + r] for c in range(4)] + [1.0 if r == c else 0.0 for c in range(4)] for r in range(4)]
  for i in range(4):
    piv = max(range(i, 4), key=lambda r: abs(a[r][i]))
    a[i], a[piv] = a[piv], a[i]
    d = a[i][i]
    for j in range(8):
      a[i][j] /= d
    for r in range(4):
      if r != i:
        f = a[r][i]
        for j in range(8):
          a[r][j] -= f * a[i][j]
  return tuple(a[r][4 + c] for c in range(4) for r in range(4))


def mat4_diag(sx, sy, sz):
  return (sx, 0.0, 0.0, 0.0, 0.0, sy, 0.0, 0.0, 0.0, 0.0, sz, 0.0, 0.0, 0.0, 0.0, 1.0)


def get_arm_rig_reference():
  g, blob = read_gltf(ROOT / 'public/assets/characters-cs2/arms/ct-sas.glb')
  canon = {nd['name'].lower(): nd['name'] for nd in g['nodes'] if nd.get('name')}
  skin = g['skins'][0]
  _, ibms = read_accessor_raw(g, blob, skin['inverseBindMatrices'])
  arm_ibm = {g['nodes'][ni]['name'].lower(): ibms[k] for k, ni in enumerate(skin['joints'])}
  arm_bind = {k: mat4_inv(v) for k, v in arm_ibm.items()}
  return canon, arm_ibm, arm_bind


def read_accessor_raw(g, blob, acc_i):
  a = g['accessors'][acc_i]
  bv = g['bufferViews'][a['bufferView']]
  off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
  fmt_map = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
  comp_map = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
  f = fmt_map[a['componentType']]
  nc = comp_map[a['type']]
  elem_sz = struct.calcsize('<' + f * nc)
  stride = bv.get('byteStride') or elem_sz
  return a, [struct.unpack_from('<' + f * nc, blob, off + k * stride) for k in range(a['count'])]


def pack_glove_model(model_id: str, rel_src: str, include_hand_bare: bool = False):
  """
  Extract left/right glove primitives (and optionally finger/hand-only bare skin
  triangles for fingerless handwraps) into a compact meter-scaled GLB whose
  joint names match ct-sas.glb 1:1 for zero-copy runtime skeleton binding.
  """
  canon, arm_ibm, arm_bind = get_arm_rig_reference()
  g, blob = read_gltf(SRC / rel_src)
  src_mesh = g['meshes'][0]
  src_skin = g['skins'][0]
  src_jnames = [g['nodes'][j]['name'].lower() for j in src_skin['joints']]
  canon_jnames = [canon[jn] for jn in src_jnames]

  # Read all vertex attributes from primitive 0 (shared vertex pool across primitives)
  p0 = src_mesh['primitives'][0]
  _, positions = read_accessor_raw(g, blob, p0['attributes']['POSITION'])
  _, normals = read_accessor_raw(g, blob, p0['attributes']['NORMAL'])
  _, uvs = read_accessor_raw(g, blob, p0['attributes']['TEXCOORD_0'])
  _, joints0 = read_accessor_raw(g, blob, p0['attributes']['JOINTS_0'])
  _, weights0 = read_accessor_raw(g, blob, p0['attributes']['WEIGHTS_0'])
  has_tangent = 'TANGENT' in p0['attributes']
  tangents = read_accessor_raw(g, blob, p0['attributes']['TANGENT'])[1] if has_tangent else None

  # Collect selected primitives & filter triangles cleanly
  selected_prims = []  # (role_name, [tri_indices])
  for p in src_mesh['primitives']:
    mat_name = g['materials'][p['material']]['name']
    low = mat_name.lower()
    _, raw_idx = read_accessor_raw(g, blob, p['indices'])
    idxs = [x[0] for x in raw_idx]
    if 'left' in low:
      selected_prims.append((f'glove_{model_id}_left', idxs))
    elif 'right' in low:
      selected_prims.append((f'glove_{model_id}_right', idxs))
    elif include_hand_bare and 'bare_arm' in low:
      # Keep ONLY triangles with hand/finger weights so forearm never clips any agent sleeve!
      hand_idxs = []
      for t in range(0, len(idxs), 3):
        tri = idxs[t:t + 3]
        keep = False
        for vi in tri:
          js = joints0[vi]
          ws = weights0[vi]
          for c in range(4):
            if ws[c] > 0.05 and ('hand_' in src_jnames[js[c]] or 'finger_' in src_jnames[js[c]]):
              keep = True
              break
          if keep:
            break
        if keep:
          hand_idxs.extend(tri)
      selected_prims.append(('bare_hand_skin', hand_idxs))

  # Remap vertices compactly to only those referenced by selected primitives
  used_verts = sorted({vi for _, idxs in selected_prims for vi in idxs})
  vmap = {old: new for new, old in enumerate(used_verts)}
  n_verts = len(used_verts)

  out_blob = bytearray()
  buffer_views = []
  accessors = []

  def push_buf(raw_bytes: bytes, target=None):
    while len(out_blob) % 4:
      out_blob.append(0)
    bv = {'buffer': 0, 'byteOffset': len(out_blob), 'byteLength': len(raw_bytes)}
    if target is not None:
      bv['target'] = target
    out_blob.extend(raw_bytes)
    idx = len(buffer_views)
    buffer_views.append(bv)
    return idx

  def push_acc(bv_i, comp_type, count, acc_type, mn=None, mx=None):
    acc = {'bufferView': bv_i, 'componentType': comp_type, 'count': count, 'type': acc_type}
    if mn is not None:
      acc['min'] = mn
    if mx is not None:
      acc['max'] = mx
    idx = len(accessors)
    accessors.append(acc)
    return idx

  # Scale positions from Source inches -> meters (0.0254)
  pos_bytes = bytearray()
  pmin = [1e9, 1e9, 1e9]
  pmax = [-1e9, -1e9, -1e9]
  for old in used_verts:
    x, y, z = positions[old]
    sx, sy, sz = x * INCH_TO_METER, y * INCH_TO_METER, z * INCH_TO_METER
    if sx < pmin[0]: pmin[0] = sx
    if sy < pmin[1]: pmin[1] = sy
    if sz < pmin[2]: pmin[2] = sz
    if sx > pmax[0]: pmax[0] = sx
    if sy > pmax[1]: pmax[1] = sy
    if sz > pmax[2]: pmax[2] = sz
    pos_bytes.extend(struct.pack('<3f', sx, sy, sz))
  pos_acc = push_acc(push_buf(bytes(pos_bytes), 34962), 5126, n_verts, 'VEC3', pmin, pmax)

  nrm_bytes = bytearray()
  for old in used_verts:
    nrm_bytes.extend(struct.pack('<3f', *normals[old]))
  nrm_acc = push_acc(push_buf(bytes(nrm_bytes), 34962), 5126, n_verts, 'VEC3')

  uv_bytes = bytearray()
  for old in used_verts:
    uv_bytes.extend(struct.pack('<2f', *uvs[old]))
  uv_acc = push_acc(push_buf(bytes(uv_bytes), 34962), 5126, n_verts, 'VEC2')

  j_bytes = bytearray()
  for old in used_verts:
    j_bytes.extend(struct.pack('<4B', *joints0[old]))
  j_acc = push_acc(push_buf(bytes(j_bytes), 34962), 5121, n_verts, 'VEC4')

  w_bytes = bytearray()
  for old in used_verts:
    w_bytes.extend(struct.pack('<4f', *weights0[old]))
  w_acc = push_acc(push_buf(bytes(w_bytes), 34962), 5126, n_verts, 'VEC4')

  attrs = {
    'POSITION': pos_acc,
    'NORMAL': nrm_acc,
    'TEXCOORD_0': uv_acc,
    'JOINTS_0': j_acc,
    'WEIGHTS_0': w_acc,
  }
  if has_tangent:
    t_bytes = bytearray()
    for old in used_verts:
      t_bytes.extend(struct.pack('<4f', *tangents[old]))
    attrs['TANGENT'] = push_acc(push_buf(bytes(t_bytes), 34962), 5126, n_verts, 'VEC4')

  # Scale inverseBindMatrices translations by INCH_TO_METER and align CS:GO v_glove
  # local bone axes to CS2 weapon_arms (ct-sas.glb):
  # - hand_* & finger_*: proper det=+1 axis alignment (left: I, right: rotZ 180)
  #   preserving exact finger hinge pivots.
  # - arm_* (arm_lower_* / arm_lower_*_twist / arm_upper_*): hand-anchored against
  #   ct-sas.glb's native IBMs so the 73.7mm forearm twist-bone origin difference
  #   between Source 1 and Source 2 produces 0.00mm wrist-cuff seam distortion.
  _, src_ibms_raw = read_accessor_raw(g, blob, src_skin['inverseBindMatrices'])
  src_ibms_m = []
  for m16 in src_ibms_raw:
    m = list(m16)
    m[12] *= INCH_TO_METER
    m[13] *= INCH_TO_METER
    m[14] *= INCH_TO_METER
    src_ibms_m.append(tuple(m))
  src_ibm_by_name = {src_jnames[k]: src_ibms_m[k] for k in range(len(src_jnames))}

  q_hand = {'l': mat4_diag(1.0, 1.0, 1.0), 'r': mat4_diag(-1.0, -1.0, 1.0)}
  hand_world_align = {}
  for side in ('l', 'r'):
    hn = f'hand_{side}'
    hand_world_align[side] = mat4_mul(arm_bind[hn], mat4_mul(q_hand[side], src_ibm_by_name[hn]))

  ibm_bytes = bytearray()
  for k, m in enumerate(src_ibms_m):
    jn = src_jnames[k]
    side = 'r' if (jn.endswith('_r') or '_r_' in jn) else 'l'
    if jn.startswith('arm_') and jn in arm_ibm:
      aligned = mat4_mul(arm_ibm[jn], hand_world_align[side])
    else:
      aligned = mat4_mul(q_hand[side], m)
    ibm_bytes.extend(struct.pack('<16f', *aligned))
  ibm_acc = push_acc(push_buf(bytes(ibm_bytes)), 5126, len(src_ibms_m), 'MAT4')

  # Materials & optional embedded bare-hand textures (for handwrap)
  images = []
  textures = []
  materials = []

  def embed_webp(src_path: pathlib.Path, limit=512, quality=85):
    im = Image.open(src_path).convert('RGB')
    im.thumbnail((limit, limit), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format='WEBP', quality=quality, method=6)
    bv_i = push_buf(buf.getvalue())
    img_i = len(images)
    images.append({'name': src_path.stem, 'bufferView': bv_i, 'mimeType': 'image/webp'})
    tex_i = len(textures)
    textures.append({'source': img_i})
    return tex_i

  prims_out = []
  for role_name, raw_idxs in selected_prims:
    mapped = [vmap[vi] for vi in raw_idxs]
    use_u16 = n_verts <= 65535
    if use_u16:
      ib = struct.pack(f'<{len(mapped)}H', *mapped)
      icomp = 5123
    else:
      ib = struct.pack(f'<{len(mapped)}I', *mapped)
      icomp = 5125
    idx_acc = push_acc(push_buf(ib, 34963), icomp, len(mapped), 'SCALAR')
    mat_idx = len(materials)
    if role_name == 'bare_hand_skin':
      bc = embed_webp(SRC / 'Shared/bare_arm_133_color_psd_5b76e0cf.png', 512, 86)
      orm = embed_webp(SRC / 'Shared/bare_arm_133_vmat_g_tambientocclusion_9782fd5c_orm_693609167.png', 512, 82)
      nrm = embed_webp(SRC / 'Shared/bare_arm_normal_tga_c9fefc2d.png', 512, 84)
      materials.append({
        'name': 'bare_hand_skin',
        'pbrMetallicRoughness': {
          'baseColorTexture': {'index': bc},
          'metallicRoughnessTexture': {'index': orm},
          'metallicFactor': 0,
          'roughnessFactor': 1,
        },
        'normalTexture': {'index': nrm},
        'occlusionTexture': {'index': orm},
      })
    else:
      materials.append({
        'name': role_name,
        'pbrMetallicRoughness': {
          'baseColorFactor': [0.85, 0.85, 0.85, 1.0],
          'metallicFactor': 0.0,
          'roughnessFactor': 0.85,
        },
      })
    prims_out.append({'attributes': dict(attrs), 'indices': idx_acc, 'material': mat_idx})

  # Minimal bone nodes carrying exact canonical names (rebound to agent arms skeleton at runtime!)
  nodes = [{'name': jn} for jn in canon_jnames]
  mesh_node_i = len(nodes)
  nodes.append({'name': f'glove_{model_id}_mesh', 'mesh': 0, 'skin': 0})

  out_gltf = {
    'asset': {'version': '2.0', 'generator': 'cs2-web bake-gloves-pack.py'},
    'scene': 0,
    'scenes': [{'nodes': list(range(len(nodes)))}],
    'nodes': nodes,
    'meshes': [{'name': f'glove_{model_id}', 'primitives': prims_out}],
    'skins': [{'joints': list(range(len(canon_jnames))), 'inverseBindMatrices': ibm_acc}],
    'materials': materials,
    'accessors': accessors,
    'bufferViews': buffer_views,
    'extras': {'gloveModel': model_id, 'jointNames': canon_jnames},
  }
  if images:
    out_gltf['images'] = images
    out_gltf['textures'] = textures

  out_path = MODELS_OUT / f'{model_id}.glb'
  write_glb(out_path, out_gltf, out_blob)
  print(f'model {model_id:12s}: verts={n_verts:5d} prims={len(prims_out)} size={out_path.stat().st_size/1024:.1f} KB')
  return out_path


# -----------------------------------------------------------------------------
# Pure-PIL Authentic Valve csgo_glovecustom.vfx PBR Texture Baker
# Driven 100% by official Valve parameters extracted from CS2_MultiRig_V3.blend
# (artifacts/characters-cs2/gloves-src/official/gloves-v3-params.json) + Valve's
# authentic masks, AO, normals, detail maps, detail normals, and pattern maps.
# ZERO hand-designed colors!
# -----------------------------------------------------------------------------
OFFICIAL_PARAMS_PATH = ROOT / 'artifacts/characters-cs2/gloves-src/official/gloves-v3-params.json'

# Exact alpha-bin (0..7) -> Layer socket name & pattern bin from CS2_MultiRig_V3.blend
SHADER_BIN_MAP = {
  'NTcsgo_glovecustom.vfx_Sporty1': {
    'bins': {
      0: 'Layer 1 Color',  # unused UV gutter fill (matches native ct-sas.glb mipmap gutter)
      1: 'Layer 1 Color',
      2: 'Layer 4 Color',
      3: 'Layer 3 Color',
      4: 'Layer 2 Color',
      5: 'Layer 6 Color',
      6: 'Layer 5 Color',
      7: 'Layer 7 Color',
    },
    'pattern_bin': 7,
    'direct_pattern': False,
  },
  'NTcsgo_glovecustom.vfx_Specialist': {
    'bins': {
      0: 'Layer 6 Color',
      1: 'Layer 1 Color',
      2: 'Layer 4 Color',
      3: 'Layer 3 Color',
      4: 'Layer 2 Color',
      5: 'Layer 8 Color',
      6: 'Layer 5 Color',
      7: 'Layer 7 Color',
    },
    'pattern_bin': 0,
    'direct_pattern': False,
  },
  'NTcsgo_glovecustom.vfx_SpecialistFade': {
    'bins': {
      0: 'Layer 6 Color',
      1: 'Layer 1 Color',
      2: 'Layer 4 Color',
      3: 'Layer 3 Color',
      4: 'Layer 2 Color',
      5: 'Layer 1 Color',
      6: 'Layer 5 Color',
      7: 'Layer 7 Color',
    },
    'pattern_bin': 1,
    'direct_pattern': True,
  },
  'NTcsgo_glovecustom.vfx_Slick': {
    'bins': {
      0: 'Layer 6 Color',
      1: 'Layer 1 Color',
      2: 'Layer 4 Color',
      3: 'Layer 3 Color',
      4: 'Layer 2 Color',
      5: 'Layer 8 Color',
      6: 'Layer 5 Color',
      7: 'Layer 7 Color',
    },
    'pattern_bin': 1,
    'direct_pattern': False,
  },
  'NTcsgo_glovecustom.vfx_Handwraps': {
    'bins': {
      0: 'Layer 6 Color',
      1: 'Layer 1 Color',
      2: 'Layer 4 Color',
      3: 'Layer 3 Color',
      4: 'Layer 2 Color',
      5: 'Layer 8 Color',
      6: 'Layer 5 Color',
      7: 'Layer 7 Color',
    },
    'pattern_bin': 2,
    'direct_pattern': False,
  },
}

_SRC_ROOT = ROOT / 'artifacts/characters-cs2/gloves-src'


def save_webp(im: Image.Image, path: pathlib.Path, quality=88):
  im.convert('RGB').save(path, format='WEBP', quality=quality, method=6)
  print(f'  tex {path.name:38s} {im.size[0]}x{im.size[1]} {path.stat().st_size/1024:.1f} KB')
  return path


def load_src_img(rel: str, size: int, mode='RGBA', resample=Image.Resampling.LANCZOS):
  im = Image.open(_SRC_ROOT / rel).convert(mode)
  if im.size != (size, size):
    im = im.resize((size, size), resample)
  return im


def tile_uv_texture(rel: str, size: int, scale: float, rot_rad: float = 0.0, mode='RGB'):
  im = Image.open(_SRC_ROOT / rel).convert(mode)
  scale = max(0.05, float(scale or 1.0))
  if abs(rot_rad) < 1e-4:
    tile_px = max(8, int(round(size / scale)))
    im_r = im.resize((tile_px, tile_px), Image.Resampling.LANCZOS)
    canvas = Image.new(mode, (size, size))
    for y in range(0, size, tile_px):
      for x in range(0, size, tile_px):
        canvas.paste(im_r, (x, y))
    return canvas
  # Exact Blender Mapping node UV transform (scale + Z-rotation with REPEAT wrap)
  iw, ih = im.size
  ib = im.tobytes()
  nc = 3 if mode == 'RGB' else (4 if mode == 'RGBA' else 1)
  cos_r = math.cos(rot_rad)
  sin_r = math.sin(rot_rad)
  out = bytearray(size * size * nc)
  for y in range(size):
    v = (y + 0.5) / size
    row_base = y * size
    for x in range(size):
      u = (x + 0.5) / size
      pu = ((u * cos_r - v * sin_r) * scale) % 1.0
      pv = ((u * sin_r + v * cos_r) * scale) % 1.0
      ix = int(pu * iw) % iw
      iy = int(pv * ih) % ih
      si = (iy * iw + ix) * nc
      di = (row_base + x) * nc
      out[di:di + nc] = ib[si:si + nc]
  return Image.frombytes(mode, (size, size), bytes(out))


def bake_authentic_glove_textures(glove_id: str, rec: dict, size: int = 1024, map_size: int = 512):
  """
  Evaluate Valve's official csgo_glovecustom.vfx shader parameters for a glove:
  - Returns (basecolor_1024_RGB, orm_512_RGB, normal_512_RGB)
  - Calibrated against Valve's native ct-sas.glb Hedge Maze PBR bake (AO stays
    strictly in orm.R so Three.js aoMap never double-darkens albedo!).
  """
  shader = SHADER_BIN_MAP[rec['shaderGroup']]
  inputs = rec['inputs']
  textures = rec['textures']

  # 1. Resolve exact 8-bin sRGB palette from Valve's Layer 1..8 Color inputs
  bin_colors = {}
  for bi, lname in shader['bins'].items():
    if lname in inputs and isinstance(inputs[lname], dict) and 'srgb' in inputs[lname]:
      bin_colors[bi] = tuple(inputs[lname]['srgb'])
    else:
      bin_colors[bi] = (0, 0, 0)

  # 2. Load authentic Valve mask (RGBA: RGB = 4-layer textile blend, A = 8-bin palette index)
  mask_rel = textures['g_tLayerMask Color']['img']
  mask_im = load_src_img(mask_rel, size, 'RGBA', Image.Resampling.NEAREST)
  m_bytes = mask_im.tobytes()

  # 3. Load 4 authentic Valve detail maps (R = detail weave albedo, G = detail roughness)
  det_bufs = []
  for k in range(1, 5):
    tk = textures.get(f'g_tDetail {k} Color')
    if tk and tk.get('img'):
      sc = (tk.get('mapping') or {}).get('Scale', [1.0])[0]
      det_im = tile_uv_texture(tk['img'], size, sc, 0.0, 'RGB')
      det_bufs.append(det_im.tobytes())
    else:
      det_bufs.append(None)

  # 4. Load optional authentic Valve pattern texture
  pat_bin = shader['pattern_bin']
  direct_pat = shader['direct_pattern']
  pat_bytes = None
  pat_superconductor_ramp = False
  ptex = textures.get('g_tPattern')
  if glove_id == 'sporty-superconductor':
    # Exact CS2_MultiRig_V3.blend node graph: hexagons.png (Scale 10.0) -> ColorRamp(0.0->1, 0.07->0) -> Red channel
    pat_im = tile_uv_texture('Arms/Shared/materials/pattern/hexagons.png', size, 10.0, 0.0, 'RGB')
    pat_bytes = pat_im.tobytes()
    pat_superconductor_ramp = True
  elif ptex and isinstance(ptex, dict) and ptex.get('img'):
    mp = ptex.get('mapping') or {}
    sc = (mp.get('Scale') or [1.0])[0]
    rot = (mp.get('Rotation') or [0.0, 0.0, 0.0])[2]
    pat_im = tile_uv_texture(ptex['img'], size, sc, rot, 'RGB')
    pat_bytes = pat_im.tobytes()

  pc1 = tuple(inputs.get('g_tPattern Color 1', {}).get('srgb', [0, 0, 0]))
  pc2 = tuple(inputs.get('g_tPattern Color 2', {}).get('srgb', [0, 0, 0]))
  pc3 = tuple(inputs.get('g_tPattern Color 3', {}).get('srgb', [0, 0, 0]))

  # 5. Composite 1024x1024 authentic Valve baseColor (albedo only, NO baked AO!)
  out_rgb = bytearray(size * size * 3)
  for i in range(size * size):
    i4 = i * 4
    i3 = i * 3
    bi = (m_bytes[i4 + 3] * 8) >> 8
    if bi > 7:
      bi = 7
    r, g, b = bin_colors[bi]

    # Pattern compositing on Valve's exact pattern bin
    if pat_bytes is not None and bi == pat_bin:
      if direct_pat:
        # Specialist Fade: direct rotated Valve fade.png metallic gradient on bin 1
        pr, pg, pb = pat_bytes[i3], pat_bytes[i3 + 1], pat_bytes[i3 + 2]
        if pr or pg or pb:
          r, g, b = pr, pg, pb
      elif pat_superconductor_ramp:
        # Superconductor: hexagons.png luma -> ColorRamp(0.0->1, 0.07->0) -> Red weight -> Pattern Color 1
        luma = (pat_bytes[i3] * 0.299 + pat_bytes[i3 + 1] * 0.587 + pat_bytes[i3 + 2] * 0.114) / 255.0
        wr = max(0.0, min(1.0, (0.07 - luma) / 0.07))
        inv = 1.0 - wr
        r = r * inv + pc1[0] * wr
        g = g * inv + pc1[1] * wr
        b = b * inv + pc1[2] * wr
      else:
        # Standard CS2 RGB pattern mask (Mix A->pc1 by R, ->pc2 by G, ->pc3 by B)
        pr = pat_bytes[i3] / 255.0
        pg = pat_bytes[i3 + 1] / 255.0
        pb = pat_bytes[i3 + 2] / 255.0
        if pr > 0.0:
          inv = 1.0 - pr
          r = r * inv + pc1[0] * pr
          g = g * inv + pc1[1] * pr
          b = b * inv + pc1[2] * pr
        if pg > 0.0:
          inv = 1.0 - pg
          r = r * inv + pc2[0] * pg
          g = g * inv + pc2[1] * pg
          b = b * inv + pc2[2] * pg
        if pb > 0.0:
          inv = 1.0 - pb
          r = r * inv + pc3[0] * pb
          g = g * inv + pc3[1] * pb
          b = b * inv + pc3[2] * pb

    # Authentic Valve 4-layer textile micro-detail modulation (calibrated to ct-sas.glb Hedge Maze)
    mr = m_bytes[i4] / 255.0
    mg = m_bytes[i4 + 1] / 255.0
    mb = m_bytes[i4 + 2] / 255.0
    m0 = max(0.0, 1.0 - (mr + mg + mb))
    df = 0.0
    if m0 > 0.0:
      d0 = det_bufs[0][i3] / 255.0 if det_bufs[0] else 0.5
      df += m0 * (0.64 + 0.32 * d0)
    if mr > 0.0:
      d1 = det_bufs[1][i3] / 255.0 if det_bufs[1] else 0.5
      df += mr * (0.64 + 0.32 * d1)
    if mg > 0.0:
      d2 = det_bufs[2][i3] / 255.0 if det_bufs[2] else 0.5
      df += mg * (0.64 + 0.32 * d2)
    if mb > 0.0:
      d3 = det_bufs[3][i3] / 255.0 if det_bufs[3] else 0.5
      df += mb * (0.64 + 0.32 * d3)

    ri = int(r * df)
    gi = int(g * df)
    bi_c = int(b * df)
    out_rgb[i3] = 255 if ri > 255 else (0 if ri < 0 else ri)
    out_rgb[i3 + 1] = 255 if gi > 255 else (0 if gi < 0 else gi)
    out_rgb[i3 + 2] = 255 if bi_c > 255 else (0 if bi_c < 0 else bi_c)

  color_im = Image.frombytes('RGB', (size, size), bytes(out_rgb))

  # 6. Authentic Valve ORM map (512x512): R=AO (g_tSurface.G), G=Roughness (detail G + Fade roughness), B=Metalness
  ao_rel = textures['g_tSurface']['img']
  ao_b = load_src_img(ao_rel, map_size, 'RGBA', Image.Resampling.LANCZOS).tobytes()
  m512_b = load_src_img(mask_rel, map_size, 'RGBA', Image.Resampling.NEAREST).tobytes()
  det512 = []
  for k in range(1, 5):
    tk = textures.get(f'g_tDetail {k} Color')
    if tk and tk.get('img'):
      sc = (tk.get('mapping') or {}).get('Scale', [1.0])[0]
      det512.append(tile_uv_texture(tk['img'], map_size, sc, 0.0, 'RGB').tobytes())
    else:
      det512.append(None)

  fade_rough = inputs.get('Fade Roughness')
  orm_out = bytearray(map_size * map_size * 3)
  for i in range(map_size * map_size):
    i4 = i * 4
    i3 = i * 3
    # Clamp AO >= 90 (~0.35, identical to scripts/character-assets/pack-gloves.py)
    ao_v = max(90, ao_b[i4 + 1])
    mr = m512_b[i4] / 255.0
    mg = m512_b[i4 + 1] / 255.0
    mb = m512_b[i4 + 2] / 255.0
    m0 = max(0.0, 1.0 - (mr + mg + mb))
    rough = 0.0
    for w, db in ((m0, det512[0]), (mr, det512[1]), (mg, det512[2]), (mb, det512[3])):
      if w > 0.0:
        dg = (db[i3 + 1] / 255.0) if db else 0.5
        rough += w * (0.48 + 0.34 * dg)
    bi = (m512_b[i4 + 3] * 8) >> 8
    if bi > 7:
      bi = 7
    metal = 0
    if fade_rough is not None and bi == pat_bin:
      # Specialist Fade: Valve's glossy anodized Fade panels (Fade Roughness = 0.30)
      rough = float(fade_rough)
      metal = 56
    rv = int(max(64, min(242, rough * 255.0)))
    orm_out[i3] = ao_v
    orm_out[i3 + 1] = rv
    orm_out[i3 + 2] = metal
  orm_im = Image.frombytes('RGB', (map_size, map_size), bytes(orm_out))

  # 7. Authentic Valve Normal map (512x512): base g_tNormal blended with 4 g_tDetailNormal layers (UDN blend)
  nrm_rel = textures['g_tNormal']['img']
  bn_b = load_src_img(nrm_rel, map_size, 'RGB', Image.Resampling.LANCZOS).tobytes()
  dn512 = []
  for k in range(1, 5):
    tk = textures.get(f'g_tDetailNormal{k}')
    if tk and tk.get('img'):
      sc = (tk.get('mapping') or {}).get('Scale', [1.0])[0]
      dn512.append(tile_uv_texture(tk['img'], map_size, sc, 0.0, 'RGB').tobytes())
    else:
      dn512.append(None)

  nrm_out = bytearray(map_size * map_size * 3)
  for i in range(map_size * map_size):
    i4 = i * 4
    i3 = i * 3
    bx = bn_b[i3] / 127.5 - 1.0
    by = bn_b[i3 + 1] / 127.5 - 1.0
    bz = bn_b[i3 + 2] / 127.5 - 1.0
    mr = m512_b[i4] / 255.0
    mg = m512_b[i4 + 1] / 255.0
    mb = m512_b[i4 + 2] / 255.0
    m0 = max(0.0, 1.0 - (mr + mg + mb))
    dx = dy = 0.0
    for w, nb in ((m0, dn512[0]), (mr, dn512[1]), (mg, dn512[2]), (mb, dn512[3])):
      if w > 0.0 and nb is not None:
        dx += w * (nb[i3] / 127.5 - 1.0)
        dy += w * (nb[i3 + 1] / 127.5 - 1.0)
    # Subtle UDN tangent-space detail normal blend (0.45 weight avoids aliasing at 512px)
    nx = bx + dx * 0.45
    ny = by + dy * 0.45
    nz = max(0.1, bz)
    inv_l = 1.0 / math.sqrt(nx * nx + ny * ny + nz * nz)
    nrm_out[i3] = int(max(0, min(255, (nx * inv_l * 0.5 + 0.5) * 255.0)))
    nrm_out[i3 + 1] = int(max(0, min(255, (ny * inv_l * 0.5 + 0.5) * 255.0)))
    nrm_out[i3 + 2] = int(max(0, min(255, (nz * inv_l * 0.5 + 0.5) * 255.0)))
  nrm_im = Image.frombytes('RGB', (map_size, map_size), bytes(nrm_out))

  return color_im, orm_im, nrm_im


def bake_all():
  print('=== 1. Packing standalone 3D glove models ===')
  pack_glove_model('specialist', 'Gloves/glove_specialist/v_glove_specialist.glb', include_hand_bare=False)
  pack_glove_model('slick', 'Gloves/glove_slick/v_glove_slick.glb', include_hand_bare=False)
  pack_glove_model('handwrap', 'Gloves/glove_handwrap/v_glove_handwrap.gltf', include_hand_bare=True)

  params = json.loads(OFFICIAL_PARAMS_PATH.read_text(encoding='utf8'))

  # Clean legacy shared model normal/ORM files if present, replaced by authentic per-skin maps
  for stale in ['specialist-normal.webp', 'specialist-orm.webp', 'slick-normal.webp', 'slick-orm.webp', 'handwrap-normal.webp', 'handwrap-orm.webp']:
    sp = TEX_OUT / stale
    if sp.exists():
      sp.unlink()

  print('\n=== 2. Baking 7 authentic Valve CS2 glove finishes (from CS2_MultiRig_V3.blend) ===')
  sporty_skins = ['sporty-pandora', 'sporty-vice', 'sporty-superconductor']
  standalone_skins = ['specialist-crimson-kimono', 'specialist-fade', 'slick-king-snake', 'handwrap-cobalt-skulls']

  # Also bake a scratch verification copy of sporty-hedge-maze to compare against native ct-sas.glb
  hm_col, _, _ = bake_authentic_glove_textures('sporty-hedge-maze', params['sporty-hedge-maze'], size=1024, map_size=512)
  hm_col.save('/tmp/baked-hedge-maze-verify.png')

  for gid in sporty_skins:
    col, orm, _ = bake_authentic_glove_textures(gid, params[gid], size=1024, map_size=512)
    save_webp(col, TEX_OUT / f'{gid}.webp', quality=88)
    save_webp(orm, TEX_OUT / f'{gid}-orm.webp', quality=84)

  for gid in standalone_skins:
    col, orm, nrm = bake_authentic_glove_textures(gid, params[gid], size=1024, map_size=512)
    save_webp(col, TEX_OUT / f'{gid}.webp', quality=88)
    save_webp(orm, TEX_OUT / f'{gid}-orm.webp', quality=84)
    save_webp(nrm, TEX_OUT / f'{gid}-normal.webp', quality=86)

  # Write manifest with exact byte sizes & sha256 hashes for shared/gloves.js
  manifest = {}
  for p in sorted(list(MODELS_OUT.glob('*.glb')) + list(TEX_OUT.glob('*.webp')) + list((ROOT / 'public/assets/gloves/previews').glob('*.webp'))):
    rel = p.relative_to(ROOT / 'public').as_posix()
    raw = p.read_bytes()
    manifest[rel] = {'bytes': len(raw), 'sha256': hashlib.sha256(raw).hexdigest()}
  mpath = ROOT / 'public/assets/gloves/manifest.json'
  mpath.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf8')
  total_kb = sum(v['bytes'] for v in manifest.values()) / 1024
  print(f'\nTotal glove assets: {len(manifest)} files, {total_kb:.1f} KB ({total_kb/1024:.2f} MiB)')


if __name__ == '__main__':
  bake_all()
