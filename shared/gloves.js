// First-person CS2 glove catalog (4 authentic CS2 glove 3D models x 8 iconic finishes).
// Sport Gloves finishes swap textures directly onto the native Sport Gloves mesh baked into
// all 10 agent arm GLBs; Specialist / Driver / Hand Wrap finishes swap in their dedicated
// meter-aligned SkinnedMesh bound live onto the active agent's weapon_arms skeleton.

export const DEFAULT_GLOVE_ID = 'sporty-hedge-maze';
export const GLOVE_STORAGE_KEY = 'dust2.gloves.v1';

export const GLOVE_MODELS = Object.freeze({
  sporty: Object.freeze({
    id: 'sporty',
    name: '运动手套',
    builtin: true,
  }),
  specialist: Object.freeze({
    id: 'specialist',
    name: '专业手套',
    builtin: false,
    model: 'assets/gloves/models/specialist.glb',
    bytes: 734740,
    sha256: '0aabe7972afe342c400eb9ebef502f7e76f9aaaf4ca9bcfb23101a7f3f903627',
  }),
  slick: Object.freeze({
    id: 'slick',
    name: '驾驶手套',
    builtin: false,
    model: 'assets/gloves/models/slick.glb',
    bytes: 316276,
    sha256: 'fcae7dbdb1a67e8497589ed2ae65eb3a1732abb778c58ee31b62c4c37f4206b2',
  }),
  handwrap: Object.freeze({
    id: 'handwrap',
    name: '裹手',
    builtin: false,
    model: 'assets/gloves/models/handwrap.glb',
    bytes: 660520,
    sha256: '0b8de980bd4186edc4561018d737172198cdfb18f3dbb4188c1a22f82176df3f',
  }),
});

export const GLOVES = Object.freeze([
  Object.freeze({
    id: 'sporty-hedge-maze',
    name: '运动手套 | 树篱迷宫',
    shortName: '树篱迷宫',
    englishName: 'Sport Gloves | Hedge Maze',
    modelType: 'sporty',
    paintkit: 10038,
    condition: 'Factory New',
    builtin: true,
    preview: 'assets/gloves/previews/sporty-hedge-maze.webp',
    colorMap: null,
    bytes: 0,
    sha256: '',
    ormMap: null,
    ormBytes: 0,
    ormSha256: '',
    normalMap: null,
    normalBytes: 0,
    normalSha256: '',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'sporty-pandora',
    name: '运动手套 | 潘多拉之盒',
    shortName: '潘多拉之盒',
    englishName: "Sport Gloves | Pandora's Box",
    modelType: 'sporty',
    paintkit: 10037,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/sporty-pandora.webp',
    colorMap: 'assets/gloves/textures/sporty-pandora.webp',
    bytes: 110660,
    sha256: '57d64bf9000c7c99f58d03a4ad82d1ba32e4cf625a3fef60970d3140a5e1968d',
    ormMap: 'assets/gloves/textures/sporty-pandora-orm.webp',
    ormBytes: 31710,
    ormSha256: 'b96911cb6734480b1b8f1f9f6720cacb9652fd828ea4872a2877065c907cba1f',
    normalMap: null,
    normalBytes: 0,
    normalSha256: '',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'sporty-vice',
    name: '运动手套 | 迈阿密风云',
    shortName: '迈阿密风云',
    englishName: 'Sport Gloves | Vice',
    modelType: 'sporty',
    paintkit: 10048,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/sporty-vice.webp',
    colorMap: 'assets/gloves/textures/sporty-vice.webp',
    bytes: 156770,
    sha256: '22f9e6ec6ba7536a8ab60bea8078b702a1a7b14f0cf7335f6cc2ddedaed0fe1e',
    ormMap: 'assets/gloves/textures/sporty-vice-orm.webp',
    ormBytes: 30328,
    ormSha256: '920dc7b32c4f8cb97a7db3329394d2868b6fe298403cbaaf291abedbfb3c9ca4',
    normalMap: null,
    normalBytes: 0,
    normalSha256: '',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'sporty-superconductor',
    name: '运动手套 | 超导体',
    shortName: '超导体',
    englishName: 'Sport Gloves | Superconductor',
    modelType: 'sporty',
    paintkit: 10018,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/sporty-superconductor.webp',
    colorMap: 'assets/gloves/textures/sporty-superconductor.webp',
    bytes: 119378,
    sha256: '121a3b9d53ef91a89208fe2184309a8f8c586f8ee6d6d3ed9c88de5bf45f7cd4',
    ormMap: 'assets/gloves/textures/sporty-superconductor-orm.webp',
    ormBytes: 28236,
    ormSha256: '05dde3494b22fc3a456db48bf9ec068c9355a0f753e3fdde28bc99926e8b7302',
    normalMap: null,
    normalBytes: 0,
    normalSha256: '',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'specialist-crimson-kimono',
    name: '专业手套 | 深红和服',
    shortName: '深红和服',
    englishName: 'Specialist Gloves | Crimson Kimono',
    modelType: 'specialist',
    paintkit: 10033,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/specialist-crimson-kimono.webp',
    colorMap: 'assets/gloves/textures/specialist-crimson-kimono.webp',
    bytes: 137156,
    sha256: '0ef717f9bcf0a06c02baeeff5f4f2f5f6f0debf08d2cd6b49e998b636ea7e80b',
    ormMap: 'assets/gloves/textures/specialist-crimson-kimono-orm.webp',
    ormBytes: 38446,
    ormSha256: '8332496fc25b5151243cf8bbf4f57aa4e5ff77028f0ea8fe7c92ef86045fcb1f',
    normalMap: 'assets/gloves/textures/specialist-crimson-kimono-normal.webp',
    normalBytes: 64382,
    normalSha256: '1554e7eabe4397806e844f1495f45b931212662596ac113a6f87175fbef541c0',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'specialist-fade',
    name: '专业手套 | 渐变之色',
    shortName: '渐变之色',
    englishName: 'Specialist Gloves | Fade',
    modelType: 'specialist',
    paintkit: 10063,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/specialist-fade.webp',
    colorMap: 'assets/gloves/textures/specialist-fade.webp',
    bytes: 70452,
    sha256: '83d4acda821abff9af2b5997c32946e3236ef2e850c237ccfe614dcc0db6a1d6',
    ormMap: 'assets/gloves/textures/specialist-fade-orm.webp',
    ormBytes: 43378,
    ormSha256: 'f7bcfcd9ad9cda8d1161f3420fbd1d72dfbbb5b3a455439c8930b1d93113bc7f',
    normalMap: 'assets/gloves/textures/specialist-fade-normal.webp',
    normalBytes: 62858,
    normalSha256: '0a9df86d745020b9c6ac2f1c0f6fc709d54966152258ed7ccdc0b63b36ba7d29',
    metalness: 1,
    roughness: 1,
  }),
  Object.freeze({
    id: 'slick-king-snake',
    name: '驾驶手套 | 王蛇',
    shortName: '王蛇',
    englishName: 'Driver Gloves | King Snake',
    modelType: 'slick',
    paintkit: 10041,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/slick-king-snake.webp',
    colorMap: 'assets/gloves/textures/slick-king-snake.webp',
    bytes: 209390,
    sha256: '835f822fbde007fad83168d01785fb13235cebab2d3885880784dc909c8bd95c',
    ormMap: 'assets/gloves/textures/slick-king-snake-orm.webp',
    ormBytes: 27186,
    ormSha256: '42f562e3774cdd04ef99062ae51fce360f49982fa45cd4f6890e7caf2b042f69',
    normalMap: 'assets/gloves/textures/slick-king-snake-normal.webp',
    normalBytes: 29300,
    normalSha256: 'd46400729ac77542d52a4e95ee0c2a223e874f8071fd0aa54b05b324d50872a8',
    metalness: 0,
    roughness: 1,
  }),
  Object.freeze({
    id: 'handwrap-cobalt-skulls',
    name: '裹手 | 钴蓝骷髅',
    shortName: '钴蓝骷髅',
    englishName: 'Hand Wraps | Cobalt Skulls',
    modelType: 'handwrap',
    paintkit: 10053,
    condition: 'Factory New',
    builtin: false,
    preview: 'assets/gloves/previews/handwrap-cobalt-skulls.webp',
    colorMap: 'assets/gloves/textures/handwrap-cobalt-skulls.webp',
    bytes: 193464,
    sha256: '7fad757c4c0478716d10378ceb83218451fc0ee50de61b06209d2ea44e8bfd5f',
    ormMap: 'assets/gloves/textures/handwrap-cobalt-skulls-orm.webp',
    ormBytes: 36992,
    ormSha256: '2336de98d671b9610efd1856b43afebb1ae34834d239fff2eee8baa16c96d8cc',
    normalMap: 'assets/gloves/textures/handwrap-cobalt-skulls-normal.webp',
    normalBytes: 66916,
    normalSha256: '6b9435ffd7035ddf5a336531683ed6d0726deb4550fe6813969b62f308bfc336',
    metalness: 0,
    roughness: 1,
  }),
]);

const BY_ID = new Map(GLOVES.map((g) => [g.id, g]));

export function getGlove(id) {
  return BY_ID.get(id) || null;
}

export function normalizeGloveId(id) {
  return BY_ID.has(id) ? id : DEFAULT_GLOVE_ID;
}

export function gloveDownloadBytes(glove) {
  if (!glove || glove.builtin) return 0;
  const m = GLOVE_MODELS[glove.modelType];
  return (
    (glove.bytes || 0)
    + (glove.ormBytes || 0)
    + (glove.normalBytes || 0)
    + (m && !m.builtin ? (m.bytes || 0) : 0)
  );
}

export function listGloveBundleAssets() {
  const models = [];
  const textures = [];
  const previews = [];
  for (const m of Object.values(GLOVE_MODELS)) {
    if (m.model) models.push(m.model);
  }
  for (const g of GLOVES) {
    if (g.colorMap) textures.push(g.colorMap);
    if (g.ormMap) textures.push(g.ormMap);
    if (g.normalMap) textures.push(g.normalMap);
    if (g.preview) previews.push(g.preview);
  }
  return { models, textures, previews };
}
