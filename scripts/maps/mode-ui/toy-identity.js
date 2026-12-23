/**
 * Bilibili Toy SDK identity, social interaction (follow & triple), and cloud bridge for 随时随地CS.
 * Zero UGC player input: automatically resolves player OpenID & callsign from
 * window.toy (https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js) when
 * running on Toy, or assigns a deterministic local operator ID outside Toy.
 */
const SDK_URL = 'https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js';
const IDENTITY_KEY = 'cs.toy.identity.v1';
const IDENTITY_TOKEN_KEY = 'cs.toy.id-token.v1';
const GUEST_ID_KEY = 'cs.toy.guest-id.v1';
const TOKEN_REFRESH_LEAD_MS = 90 * 1000;
const BVID_PATTERN = /^BV1[0-9A-Za-z]{9}$/;
const loaders = new WeakMap();

// toy-sdk.js prefixes errors forwarded by toy-host.js.
function missingHostId(error) {
  return error?.message === 'toy id not available on host'
    || error?.message === '[ToySDK] toy id not available on host';
}

// Only fixed labels and SDK result codes may reach the preview console.
export function previewTrace(step, start, error, probe) {
  try {
    if (!globalThis.location?.pathname?.startsWith('/toy/preview/')) return;
    const type = missingHostId(error) ? 'host_missing_id'
      : ['not_logged_in','user_denied','unsupported','invalid_param','http_error','timeout','jsb_error','no_permission'].includes(error?.type)
      ? error.type : error ? 'other' : '-';
    const code = /^-?\d{1,6}$/.test(String(error?.code)) ? Number(error.code) : '-';
    console.info('[ToyQA]', step, type, code, Date.now() - start);
    if (probe) Promise.resolve(probe.isSupport('checkInputSafety')).then(
      result => previewTrace('support.' + (result === true ? 'yes' : result === false ? 'no' : 'unknown'), start),
      err => previewTrace('support.error', start, err)
    );
  } catch { /* Diagnostics must never block the caller. */ }
}

function safeSessionStorage() {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
}

function normalizeExpiryMs(rawExpiresAt, now = Date.now()) {
  const n = Number(rawExpiresAt);
  if (!Number.isFinite(n) || n <= 0) return now + 9 * 60 * 1000;
  return n < 1e12 ? Math.floor(n * 1000) : Math.floor(n);
}

export const DEFAULT_TOY_SOCIAL_CONFIG = Object.freeze({
  authorMid: '49800433',
  bvid: 'BV1ia1KzyEXy',
  aid: 117691784432598,
  videoTitle: 'B站玩CS！免下载打开浏览器直接 5V5，9张经典图+216款皮肤全免费｜随时随地CS',
});

function safeStorage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function isToyURL(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (
      url.hostname === 'www.bilibilitoy.com' ||
      url.hostname.endsWith('.bilibilitoy.com') ||
      ((url.hostname === 'bilibili.com' || url.hostname.endsWith('.bilibili.com')) && /^\/toy(?:\/|$)/.test(url.pathname))
    );
  } catch {
    return false;
  }
}

export function isToyEnvironment(win = globalThis.window, doc = globalThis.document) {
  if (win?.toy) return true;
  return [win?.location?.href, doc?.referrer, ...Array.from(win?.location?.ancestorOrigins ?? [])].some(isToyURL);
}

export function loadToySDK(win = globalThis.window, doc = globalThis.document) {
  if (win?.toy) return Promise.resolve(win.toy);
  if (!doc?.createElement) return Promise.reject(new Error('document unavailable'));
  if (loaders.has(doc)) return loaders.get(doc);
  const promise = new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    const finish = (err) => {
      clearTimeout(timer);
      script.onload = script.onerror = null;
      if (err) { script.remove(); reject(err); }
      else resolve(win.toy);
    };
    const timer = setTimeout(() => finish(new Error('Toy SDK timeout')), 12000);
    script.src = SDK_URL;
    script.async = true;
    script.onload = () => finish(win.toy ? null : new Error('Toy SDK unavailable'));
    script.onerror = () => finish(new Error('Toy SDK load failed'));
    try { (doc.head ?? doc.documentElement).appendChild(script); } catch (err) { finish(err); }
  });
  loaders.set(doc, promise);
  promise.catch(() => loaders.delete(doc));
  return promise;
}

function cleanText(value, maxLen = 20) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, maxLen);
}

function shortOpenId(openId) {
  const clean = String(openId || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!clean) return '0000';
  return clean.slice(-6);
}

function getOrCreateGuestIdentity(storage = safeStorage()) {
  let code = '';
  try {
    const saved = storage?.getItem(GUEST_ID_KEY);
    if (saved && /^[A-Z0-9]{4,8}$/.test(saved)) code = saved;
  } catch {}
  if (!code) {
    const bytes = new Uint8Array(3);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    code = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('').toUpperCase().slice(0, 5);
    try { storage?.setItem(GUEST_ID_KEY, code); } catch {}
  }
  return {
    source: 'guest',
    authenticated: false,
    inToy: false,
    status: 'ready',
    uid: 'GUEST-' + code,
    shortId: code,
    displayName: '干员#' + code,
    avatar: '',
    loginRequired: false,
    message: '本地试玩干员 ID（接入 B站 Toy 后自动读取平台身份与云存档）',
  };
}

function readCachedIdentity(storage = safeStorage()) {
  try {
    const raw = storage?.getItem(IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.displayName === 'string' && parsed.displayName.trim()) return parsed;
  } catch {}
  return null;
}

function saveIdentity(state, storage = safeStorage()) {
  try {
    storage?.setItem(IDENTITY_KEY, JSON.stringify({
      source: state.source,
      uid: state.uid,
      shortId: state.shortId,
      displayName: state.displayName,
      avatar: state.avatar || '',
    }));
  } catch {}
}

/** Robustly parse Bilibili Toy SDK getAuthorRelation() payload per official ToySDK.AuthorRelationResp. */
export function parseAuthorFollowResult(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, followed: false, isFollowing: false, isAuthor: false, status: 'unavailable' };
  }
  const status = typeof raw.status === 'string' ? raw.status : 'ok';
  if (status !== 'ok') {
    return { ok: false, followed: false, isFollowing: false, isAuthor: false, status };
  }
  const payload = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const rel = payload.relation && typeof payload.relation === 'object' ? payload.relation : payload;
  const isAuthor = rel.isAuthor === true;
  const isFollowing = Boolean(
    rel.isFollowing === true ||
    rel.followed === true ||
    rel.isFollowed === true ||
    rel.following === true ||
    rel.isFollow === true ||
    rel.is_follow === true ||
    rel.is_following === true ||
    rel.follow === true ||
    Number(rel.attribute) === 2 ||
    Number(rel.attribute) === 6 ||
    Number(rel.relation) === 2 ||
    Number(rel.relation) === 6,
  );
  // Bilibili does not allow an account to follow itself; allow the verified Toy author to unlock for testing.
  const followed = isAuthor || isFollowing;
  return {
    ok: true,
    followed,
    isFollowing,
    isAuthor,
    status: 'ok',
  };
}

/**
 * Strictly parse Bilibili Toy SDK getVideoUserActions() payload per official ToySDK.VideoUserActionsResp.
 * When expectedBvid/expectedAid is supplied, ONLY that bound promotional video is accepted.
 */
export function parseVideoActionsResult(raw, { expectedBvid = null, expectedAid = null } = {}) {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, liked: false, coined: false, favorited: false, tripled: false, status: 'unavailable' };
  }
  const status = typeof raw.status === 'string' ? raw.status : 'ok';
  if (status !== 'ok' && status !== 'partial') {
    return { ok: false, liked: false, coined: false, favorited: false, tripled: false, status };
  }
  const payload = raw.data && typeof raw.data === 'object' ? raw.data : raw;
  const list = Array.isArray(payload.items)
    ? payload.items
    : Array.isArray(payload.videos)
      ? payload.videos
      : Array.isArray(payload.list)
        ? payload.list
        : Array.isArray(payload)
          ? payload
          : [];

  const cleanExpectedBvid = typeof expectedBvid === 'string' && BVID_PATTERN.test(expectedBvid) ? expectedBvid : '';
  const cleanExpectedAid = Number.isSafeInteger(Number(expectedAid)) && Number(expectedAid) > 0 ? Number(expectedAid) : 0;

  let candidates = list;
  if (cleanExpectedBvid || cleanExpectedAid) {
    candidates = list.filter((item) => {
      if (!item || typeof item !== 'object') return false;
      const itemBvid = typeof item.bvid === 'string' ? item.bvid : (typeof item.ref?.bvid === 'string' ? item.ref.bvid : '');
      const itemAid = Number(item.aid ?? item.ref?.aid ?? 0);
      if (cleanExpectedBvid && itemBvid === cleanExpectedBvid) return true;
      if (cleanExpectedAid && itemAid === cleanExpectedAid) return true;
      return false;
    });
    if (!candidates.length) {
      return { ok: false, liked: false, coined: false, favorited: false, tripled: false, status: 'video_not_found' };
    }
  }

  let best = { liked: false, coined: false, favorited: false, tripled: false, score: -1, matchedBvid: '' };
  let firstErrorStatus = '';
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.status === 'string' && item.status !== 'ok') {
      if (!firstErrorStatus) firstErrorStatus = item.status;
      continue;
    }
    const act = item.actions && typeof item.actions === 'object' ? item.actions : item;
    const liked = Boolean(act.liked === true || act.like === true || act.isLiked === true || act.is_liked === true || Number(act.like) > 0);
    const coined = Boolean(act.coined === true || act.coin === true || act.isCoined === true || act.is_coined === true || Number(act.coinCount) > 0 || Number(act.coin) > 0 || Number(act.coins) > 0);
    const favorited = Boolean(act.favorited === true || act.fav === true || act.favorite === true || act.isFavorited === true || act.is_favorited === true || act.collected === true || Number(act.fav) > 0);
    const tripled = Boolean(act.tripled === true || act.isTriple === true || (liked && coined && favorited));
    const score = (tripled ? 10 : 0) + (liked ? 1 : 0) + (coined ? 1 : 0) + (favorited ? 1 : 0);
    if (score > best.score) {
      best = {
        liked: liked || tripled,
        coined: coined || tripled,
        favorited: favorited || tripled,
        tripled,
        score,
        matchedBvid: typeof item.bvid === 'string' ? item.bvid : cleanExpectedBvid,
      };
    }
  }
  if (best.score < 0) {
    return {
      ok: false,
      liked: false,
      coined: false,
      favorited: false,
      tripled: false,
      status: firstErrorStatus || 'unavailable',
    };
  }
  return {
    ok: true,
    liked: best.liked,
    coined: best.coined,
    favorited: best.favorited,
    tripled: best.tripled,
    matchedBvid: best.matchedBvid,
    status: 'ok',
  };
}

function resolveSocialCampaign(win = globalThis.window) {
  const cfg = win?.__TOY_SOCIAL_CONFIG__ && typeof win.__TOY_SOCIAL_CONFIG__ === 'object' ? win.__TOY_SOCIAL_CONFIG__ : null;
  const rawMid = cfg?.authorMid ?? cfg?.author ?? DEFAULT_TOY_SOCIAL_CONFIG.authorMid;
  const authorMid = /^\d+$/.test(String(rawMid || '').trim()) ? String(rawMid).trim() : DEFAULT_TOY_SOCIAL_CONFIG.authorMid;
  const rawBvid = typeof cfg?.bvid === 'string' && BVID_PATTERN.test(cfg.bvid.trim())
    ? cfg.bvid.trim()
    : (Array.isArray(cfg?.videos) && typeof cfg.videos[0]?.bvid === 'string' && BVID_PATTERN.test(cfg.videos[0].bvid.trim())
      ? cfg.videos[0].bvid.trim()
      : DEFAULT_TOY_SOCIAL_CONFIG.bvid);
  const rawAid = Number(cfg?.aid ?? (Array.isArray(cfg?.aids) ? cfg.aids[0] : 0) ?? DEFAULT_TOY_SOCIAL_CONFIG.aid);
  const aid = Number.isSafeInteger(rawAid) && rawAid > 0 ? rawAid : DEFAULT_TOY_SOCIAL_CONFIG.aid;
  return { authorMid, bvid: rawBvid, aid };
}

function socialStatusHint(status, actionName) {
  switch (status) {
    case 'unauthorized':
      return `请先在 B站 登录账号后再验证${actionName}`;
    case 'denied':
      return `你拒绝了互动数据读取授权，请同意授权后再验证${actionName}`;
    case 'unsupported':
      return `当前浏览器不支持互动校验，请在 B站 App 或桌面正式 Toy 页面验证${actionName}`;
    case 'author_mismatch':
    case 'video_not_found':
    case 'video_invisible':
      return '未能读取到绑定的《随时随地CS》宣传视频互动状态，请稍后重试';
    default:
      return `${actionName}状态暂不可用，请确认已在 B站 Toy 内登录并稍后重试`;
  }
}

export class ToyIdentity extends EventTarget {
  constructor({ sdk = null, window = globalThis.window ?? globalThis, document = globalThis.document, storage = safeStorage() } = {}) {
    super();
    this._sdk = sdk;
    this._window = window;
    this._document = document;
    this._storage = storage;
    this._inToy = !!sdk || isToyEnvironment(window, document);
    this._authorProfile = null;
    this._authorVideos = null;
    const cached = readCachedIdentity(storage);
    const fallback = getOrCreateGuestIdentity(storage);
    this._guestName = fallback.displayName;
    this._state = Object.freeze(
      this._inToy
        ? {
            source: 'toy',
            authenticated: false,
            inToy: true,
            status: 'loading',
            uid: cached?.source === 'toy' ? cached.uid : null,
            shortId: cached?.source === 'toy' ? cached.shortId : '----',
            displayName: cached?.source === 'toy' ? cached.displayName : '连接 Toy 身份…',
            avatar: cached?.source === 'toy' ? (cached.avatar || '') : '',
            loginRequired: false,
            message: '正在通过 Toy SDK 获取玩家身份…',
          }
        : fallback
    );
    this._pending = null;
    this._tokenCache = null;
    this._tokenPending = null;
    this._tokenUnsupported = false;
    this._sessionStorage = safeSessionStorage();
  }

  get state() { return this._state; }
  get isToy() { return this._inToy; }
  get sdk() { return this._sdk; }
  // The loading label is only for the UI. Match and room requests need a usable name.
  get playerName() { return this._state.uid ? this._state.displayName : this._guestName; }
  get uid() { return this._state.uid; }

  _update(patch) {
    this._state = Object.freeze({ ...this._state, ...patch });
    if (this._state.uid && this._state.displayName) saveIdentity(this._state, this._storage);
    this.dispatchEvent(new Event('change'));
    return this._state;
  }

  async ensureSdk() {
    if (!this._inToy) return null;
    if (this._sdk) return this._sdk;
    this._sdk = await loadToySDK(this._window, this._document);
    return this._sdk;
  }

  async init({ explicit = false } = {}) {
    if (!this._inToy) {
      saveIdentity(this._state, this._storage);
      return this._state;
    }
    if (this._pending) return this._pending;
    this._pending = (async () => {
      this._update({ status: 'authorizing', loginRequired: false, message: '正在获取 Toy 玩家 ID…' });
      const started = Date.now();
      let stage = 'sdk';
      try {
        const sdk = await this.ensureSdk();
        stage = 'profile';
        const profile = sdk.getUserProfile();
        previewTrace('sdk.ready', started, null, sdk);
        const user = await profile;
        previewTrace(user?.toyOpenId ? 'profile.openId' : 'profile.noOpenId', started);
        const openId = cleanText(user?.toyOpenId ?? user?.openId ?? user?.uid, 128);
        const shortId = shortOpenId(openId);
        const nickname = cleanText(user?.nickname ?? user?.name, 18) || ('干员#' + shortId);
        const avatar = typeof user?.avatar === 'string' && /^https?:\/\//i.test(user.avatar) ? user.avatar : '';
        if (!openId) throw Object.assign(new Error('toy id not available'), { type: 'not_logged_in' });
        const nextState = this._update({
          source: 'toy',
          authenticated: true,
          inToy: true,
          status: 'ready',
          previewWithoutId: false,
          uid: openId,
          shortId,
          displayName: nickname,
          avatar,
          loginRequired: false,
          message: 'Toy SDK 身份已同步',
        });
        // Warm short-lived JWT in background so subsequent match joins & reports have zero extra RTT.
        void this.getIdentityToken({ timeoutMs: 3000 }).catch(() => null);
        return nextState;
      } catch (error) {
        previewTrace(stage + '.error', started, error);
        const previewWithoutId = this._window?.location?.pathname?.startsWith('/toy/preview/') === true
          && missingHostId(error);
        const needsLogin = error?.type === 'not_logged_in' ||
          String(error?.code ?? '') === '-101' ||
          error?.type === 'user_denied' ||
          String(error?.message || '').includes('unauthorized') ||
          String(error?.message || '').includes('toy id not available');
        const guest = getOrCreateGuestIdentity(this._storage);
        return this._update({
          source: 'toy',
          authenticated: false,
          inToy: true,
          status: 'error',
          uid: this._state.uid || guest.uid,
          shortId: this._state.shortId !== '----' ? this._state.shortId : guest.shortId,
          displayName: this._state.uid ? this._state.displayName : guest.displayName,
          previewWithoutId,
          loginRequired: needsLogin,
          message: previewWithoutId ? '预览中使用本地身份' : explicit
            ? (needsLogin ? '请在 B站 Toy 弹窗中完成登录与身份授权' : 'Toy 身份获取失败，点击重试')
            : '点击授权 B站 Toy 身份',
        });
      }
    })().finally(() => { this._pending = null; });
    return this._pending;
  }

  authorize() {
    this._tokenUnsupported = false;
    return this.init({ explicit: true });
  }

  _readCachedIdentityToken(now = Date.now()) {
    const uid = this._state.uid || '';
    const isFresh = (entry) => (
      entry
      && typeof entry.token === 'string'
      && entry.token.length > 20
      && Number(entry.expiresAt) - now > TOKEN_REFRESH_LEAD_MS
      && (!uid || !entry.uid || entry.uid === uid)
    );
    if (isFresh(this._tokenCache)) return this._tokenCache;
    try {
      const raw = this._sessionStorage?.getItem(IDENTITY_TOKEN_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (isFresh(parsed)) {
          this._tokenCache = parsed;
          return parsed;
        }
      }
    } catch {}
    return null;
  }

  clearIdentityToken() {
    this._tokenCache = null;
    try { this._sessionStorage?.removeItem(IDENTITY_TOKEN_KEY); } catch {}
  }

  /**
   * Fetch & cache Bilibili Toy signed short-lived ES256 JWT (`toy.getIdentityToken()`).
   * Returns `null` gracefully outside Toy, on preview/unsupported environments, or when unauthenticated.
   */
  async getIdentityToken({ forceRefresh = false, timeoutMs = 2000 } = {}) {
    if (!this._inToy) return null;
    if (!forceRefresh) {
      const cached = this._readCachedIdentityToken();
      if (cached) return cached.token;
      if (this._tokenUnsupported) return null;
    } else {
      this._tokenUnsupported = false;
      this.clearIdentityToken();
    }
    if (this._tokenPending) return this._tokenPending;

    this._tokenPending = (async () => {
      try {
        const sdk = await this.ensureSdk();
        if (!sdk || typeof sdk.getIdentityToken !== 'function') {
          this._tokenUnsupported = true;
          return null;
        }
        if (typeof sdk.isSupport === 'function') {
          const supported = await sdk.isSupport('getIdentityToken').catch(() => true);
          if (!supported) {
            this._tokenUnsupported = true;
            return null;
          }
        }
        let timer = null;
        const raw = await Promise.race([
          sdk.getIdentityToken(),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('identity_token_timeout')), Math.max(300, Number(timeoutMs) || 2000));
          }),
        ]).finally(() => { if (timer) clearTimeout(timer); });

        const token = typeof raw?.token === 'string' ? raw.token.trim() : '';
        if (!token) return null;
        const entry = {
          token,
          expiresAt: normalizeExpiryMs(raw?.expiresAt),
          uid: this._state.uid || '',
        };
        this._tokenCache = entry;
        try { this._sessionStorage?.setItem(IDENTITY_TOKEN_KEY, JSON.stringify(entry)); } catch {}
        return token;
      } catch (err) {
        const msg = String(err?.message || '');
        if (err?.type === 'unsupported' || msg.includes('unsupported') || msg.includes('toy id not available')) {
          this._tokenUnsupported = true;
        }
        return null;
      } finally {
        this._tokenPending = null;
      }
    })();
    return this._tokenPending;
  }

  async getAuthorProfile() {
    if (this._authorProfile) return this._authorProfile;
    const sdk = await this.ensureSdk();
    if (!sdk?.getAuthorProfile) return null;
    try {
      this._authorProfile = await sdk.getAuthorProfile();
      return this._authorProfile;
    } catch {
      return null;
    }
  }

  /** Check whether the current Bilibili Toy user follows the Toy creator (关注 UP 主). */
  async checkAuthorFollow() {
    if (!this._inToy) {
      return { ok: false, followed: false, isFollowing: false, isAuthor: false, status: 'outside_toy', message: '需在 B站 Toy 平台内验证关注状态' };
    }
    try {
      const sdk = await this.ensureSdk();
      if (!sdk?.getAuthorRelation) {
        return { ok: false, followed: false, isFollowing: false, isAuthor: false, status: 'unsupported', message: '当前 Toy 容器不支持关注查询' };
      }
      if (typeof sdk.isSupport === 'function') {
        const supported = await sdk.isSupport('getAuthorRelation').catch(() => true);
        if (!supported) {
          return { ok: false, followed: false, isFollowing: false, isAuthor: false, status: 'unsupported', message: '请在 B站 App 或桌面正式 Toy 页面验证关注' };
        }
      }
      const raw = await sdk.getAuthorRelation();
      const parsed = parseAuthorFollowResult(raw);
      if (!parsed.ok) {
        return { ...parsed, message: socialStatusHint(parsed.status, '关注') };
      }
      return {
        ...parsed,
        message: parsed.isAuthor
          ? 'Toy 已核验作者本人，关注专属皮肤与探员已解锁！'
          : parsed.followed
            ? '已确认关注 UP 主，关注专属皮肤与探员已解锁！'
            : '尚未检测到关注 UP 主，点击「前往 UP 主主页」关注后再回来刷新即可秒解锁',
      };
    } catch (error) {
      return {
        ok: false,
        followed: false,
        isFollowing: false,
        isAuthor: false,
        status: error?.type || 'error',
        message: '关注状态检测失败，请确认已在 B站 Toy 内登录',
      };
    }
  }

  /**
   * Strictly check whether the current Bilibili Toy user completed Triple (一键三连：点赞+投币+收藏)
   * on the bound promotional video (BV1ia1KzyEXy / aid 117691784432598).
   */
  async checkAuthorTriple({ videos = null, aids = null, bvid = null, aid = null, allowAuthor = true } = {}) {
    if (!this._inToy) {
      return {
        ok: false,
        liked: false,
        coined: false,
        favorited: false,
        tripled: false,
        status: 'outside_toy',
        message: '需在 B站 Toy 平台内验证一键三连',
      };
    }
    try {
      const sdk = await this.ensureSdk();
      if (!sdk?.getVideoUserActions) {
        return {
          ok: false,
          liked: false,
          coined: false,
          favorited: false,
          tripled: false,
          status: 'unsupported',
          message: '当前 Toy 容器不支持视频互动检测',
        };
      }
      if (typeof sdk.isSupport === 'function') {
        const supported = await sdk.isSupport('getVideoUserActions').catch(() => true);
        if (!supported) {
          return {
            ok: false,
            liked: false,
            coined: false,
            favorited: false,
            tripled: false,
            status: 'unsupported',
            message: '请在 B站 App 或桌面正式 Toy 页面验证三连',
          };
        }
      }

      const campaign = resolveSocialCampaign(this._window);
      const explicitBvid = typeof bvid === 'string' && BVID_PATTERN.test(bvid.trim())
        ? bvid.trim()
        : (Array.isArray(videos) && typeof videos[0]?.bvid === 'string' && BVID_PATTERN.test(videos[0].bvid.trim())
          ? videos[0].bvid.trim()
          : '');
      const explicitAids = Array.isArray(aids) && aids.length
        ? aids.map(Number).filter((v) => Number.isSafeInteger(v) && v > 0)
        : (Number.isSafeInteger(Number(aid)) && Number(aid) > 0 ? [Number(aid)] : []);

      const targetBvid = explicitBvid || (!explicitAids.length ? campaign.bvid : '');
      const targetAid = explicitAids[0] || (!explicitBvid ? campaign.aid : 0);

      // Official ToySDK.VideoUserActionsReq requires exactly one of `videos` or `aids`,
      // and each video item must contain only `bvid` OR `aid` (never both).
      const raw = targetBvid
        ? await sdk.getVideoUserActions({ videos: [{ bvid: targetBvid }] })
        : await sdk.getVideoUserActions({ aids: [targetAid] });

      const parsed = parseVideoActionsResult(raw, {
        expectedBvid: targetBvid || null,
        expectedAid: targetAid || null,
      });

      // Creator cannot coin their own video on Bilibili; if SDK verifies isAuthor, unlock for self-testing.
      if (allowAuthor && parsed.ok && !parsed.tripled && sdk.getAuthorRelation) {
        try {
          const relRaw = await sdk.getAuthorRelation();
          const rel = parseAuthorFollowResult(relRaw);
          if (rel.ok && rel.isAuthor) {
            return {
              ok: true,
              liked: true,
              coined: true,
              favorited: true,
              tripled: true,
              isAuthor: true,
              matchedBvid: targetBvid,
              status: 'ok',
              message: 'Toy 已核验作者本人，三连专属顶级皮肤、蝴蝶刀与探员已解锁！',
            };
          }
        } catch {}
      }

      if (!parsed.ok) {
        return {
          ...parsed,
          message: socialStatusHint(parsed.status, '三连'),
        };
      }

      const stepLabel = `${parsed.liked ? '点赞✓' : '点赞○'} · ${parsed.coined ? '投币✓' : '投币○'} · ${parsed.favorited ? '收藏✓' : '收藏○'}`;
      return {
        ...parsed,
        message: parsed.tripled
          ? '已确认绑定视频一键三连，三连专属顶级皮肤、蝴蝶刀与探员已解锁！'
          : `绑定宣传视频进度：${stepLabel}（点击「前往视频三连」完成点赞+投币+收藏后回来刷新）`,
      };
    } catch (error) {
      return {
        ok: false,
        liked: false,
        coined: false,
        favorited: false,
        tripled: false,
        status: error?.type || 'error',
        message: '三连检测失败，请确认已在 B站 Toy 内登录',
      };
    }
  }

  /**
   * Jump to Toy author's Bilibili space using official toy.navigate({ type: 'space', id }).
   * Invoked synchronously inside the click gesture whenever window.toy is already loaded
   * so navigator.userActivation stays active.
   */
  openAuthorSpace() {
    const campaign = resolveSocialCampaign(this._window);
    const syncSdk = this._sdk || this._window?.toy;
    if (syncSdk?.navigate) {
      try {
        return Promise.resolve(syncSdk.navigate({ type: 'space', id: campaign.authorMid })).then(() => true, () => false);
      } catch {
        return Promise.resolve(false);
      }
    }
    return this.ensureSdk().then((sdk) => {
      if (!sdk?.navigate) return false;
      return Promise.resolve(sdk.navigate({ type: 'space', id: campaign.authorMid })).then(() => true, () => false);
    }).catch(() => false);
  }

  /**
   * Jump to the bound promotional video using official toy.navigate({ type: 'video', id: bvid }).
   * Invoked synchronously inside the click gesture whenever window.toy is already loaded.
   */
  openAuthorVideo(bvid = resolveSocialCampaign(this._window).bvid) {
    if (!BVID_PATTERN.test(bvid)) return Promise.resolve(false);
    const syncSdk = this._sdk || this._window?.toy;
    if (syncSdk?.navigate) {
      try {
        return Promise.resolve(syncSdk.navigate({ type: 'video', id: bvid })).then(() => true, () => false);
      } catch {
        return Promise.resolve(false);
      }
    }
    return this.ensureSdk().then((sdk) => {
      if (!sdk?.navigate) return false;
      return Promise.resolve(sdk.navigate({ type: 'video', id: bvid })).then(() => true, () => false);
    }).catch(() => false);
  }
}

export function getStoredOperatorName() {
  const cached = readCachedIdentity();
  if (cached?.displayName) return cached.displayName;
  return getOrCreateGuestIdentity().displayName;
}

export function getStoredOperatorUid() {
  const cached = readCachedIdentity();
  if (cached?.uid) return cached.uid;
  return getOrCreateGuestIdentity().uid;
}

// Both the lightweight lobby and the Vite client use this per-account browser record.
export function videoNoticeKey(uid) {
  return 'cs.video.seen.v1.' + encodeURIComponent(uid || 'guest');
}

export function seenVideos(uid) {
  try {
    const ids = JSON.parse(localStorage.getItem(videoNoticeKey(uid)) || '[]');
    return new Set(Array.isArray(ids) ? ids : []);
  } catch {
    return new Set();
  }
}
