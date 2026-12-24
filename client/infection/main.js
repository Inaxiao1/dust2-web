import { replaceRoomUrl } from '../room-history.js';
import WeaponWorker from '../remote-weapon-worker.js?worker&inline';
import { RemoteWeaponGeometry } from '../remote-weapon-geometry.js';
import { MatchSession, bindMatchPage } from '../match-session.js';
import { parseMatchRoute, lobbyHref, getStaticRuntime } from '../../shared/static-runtime.js';
import { isAutoSwitchableJoinError } from '../../shared/quick-join-rank.js';
import { consumeDirectoryJoin } from '../../scripts/maps/mode-ui/room-directory.js';
import {
  SameMapSearch,
  consumeStagedRoomPassword,
  clearStagedRoomPassword,
  promptRoomPassword,
  copyRoomInvite,
} from '../room-access.js';
import '../mobile-layout.css';
import { HUD } from '../hud.js';
import { handleInfectionNotice, infectionFrame, infectionSkill, infectionUtilityEvent } from './presentation.js';
import { matchModes } from '../../shared/match-modes.js';
import { hydrateHomeImages } from '../image-asset-url.js';
import '../style.css';
import '../controls.css';
import '../interface.css';
import '../mw-design-system.css';
import '../cs2-hud.css';
import { ShotPrediction, shotKick, decayKick } from '../shot-prediction.js';
import { aimPitch, eyePosition, accuracyForShot } from '../../shared/aim.js';
import { getWeapon } from '../../shared/weapons.js';
import { cs2FovToVertical } from '../../shared/cs2-settings.js';
import { FramePacer } from '../../shared/frame-pacer.js';
import { frameLimit } from '../frame-settings.js';
import { normalizeFlatScale, renderPixelRatio } from '../../shared/render-quality.js';
import { MatchView, createMatchRenderer, runMatchFrames } from '../match-view.js';
import { RemotePlayers } from '../remote-players.js';
import { ScopeOverlay } from '../scope-overlay.js';
import { feedback } from './feedback.js';
import { preferences } from '../persistence.js';
import { Crosshair } from '../crosshair.js';
import { WeaponShop } from '../shop.js';
import { readLocalEquipment, getSharedToyProgress } from '../toy-cloud-progress.js';
import { ToyIdentity, getStoredOperatorUid } from '../../scripts/maps/mode-ui/toy-identity.js';
import { createGameSocket } from '../rtc-transport.js';
import * as T from 'three';
import { SnapshotReceiver } from '../../shared/snapshot-delta.js';
import {
  arsenals,
  protocol,
  infectionRules,
  supplies,
  tickRate,
  snapshotTicks,
} from '../../shared/infection.js';
import { infectionShopWeapons } from '../../shared/infection.js';
import { CLIENT_BUILD, RULES_VERSION, ASSET_VERSION } from '../../shared/online-build.js';
import { actors, arena, prepareAssets, mapSight } from './visuals.js';
import { controls } from './input.js';
import '../ingame-mw.css';
import './interface.css';

const $ = (id) => document.getElementById(id);
let touch = matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints > 0;
const text = (id, value) => {
  if ($(id).textContent !== String(value)) $(id).textContent = value;
};
let sight,
  radar,
  config,
  world,
  camera,
  renderer,
  models,
  room,
  id,
  socket,
  state,
  me,
  meData,
  waiting,
  playing = false;
const remotePlayers = new RemotePlayers({ tickRate, snapshotTicks });
let renderedView = null,
  snapshots,
  lastEvent = 0;
let seq = 0,
  life = '',
  lastFrame = 0,
  lastTime = 0,
  connected = false;

const crosshair = new Crosshair($('crosshair'), {
  settings: preferences.readJSON('dust2.cs-settings.v1').crosshair,
  getViewport: () => ({ width: innerWidth, height: innerHeight }),
});
const query = new URLSearchParams(location.search);
const route = parseMatchRoute(location.href);
const mapId = route?.mapId || 'de_pyramid';
const requested = consumeDirectoryJoin(new URL(location.href), () => {});
room = requested?.code || (query.get('room') || '').toUpperCase();
const search = requested?.quickJoin
  ? new SameMapSearch({ mode: 'infection', map: { id: mapId, modes: ['infection'] } })
  : null;
const primary = query.get('primary') || preferences.readJSON('duskrain.map-graphics.v1').primary;
const weapon = Object.hasOwn(arsenals, primary) && primary !== 'deagle' ? primary : 'ak47';
const sound = feedback(weapon);
const { tone, unlock, audio } = sound;
const toyIdentity = globalThis[Symbol.for('cs2.toyIdentity')] || new ToyIdentity();
const toyProgress = getSharedToyProgress(toyIdentity);
void toyProgress.init();
const session = new MatchSession({
  mapId,
  graceMs: infectionRules.grace * 1000,
  delays: Array.from({ length: 10 }, (_, i) => Math.min(1800, 250 * (i + 1))),
});
const entry = session.begin();
const unbindPage = bindMatchPage(session, { onDispose: () => release(false) });
let disposed = false;
function release(intentional) {
  if (disposed) return;
  disposed = true;
  playing = connected = false;
  unbindPage();
  stopFrames?.();
  models?.dispose();
  models = null;
  session.end();
  clearInterval(inputTimer);
  clearInterval(frameWatchdog);
  window.removeEventListener('resize', resize);
  const old = socket;
  socket = null;
  if (intentional) old?.close(1000, 'leave');
  else old?.close();
  shop.cancel();
  $('buy-menu').hidden = true;
  input.stop();
  sound.reset();
  audio.stopAll();
  audio.ctx?.close?.()?.catch?.(() => {});
  snapshots?.reset();
  remotePlayers.clear();
  renderedView = roster = spectator = null;
  state = me = meData = null;
  renderer?.dispose();
  if (renderer?.extensions.has('WEBGL_lose_context')) renderer.forceContextLoss();
}
let password =
  requested?.quickJoin || (!room && !query.has('locked'))
    ? ''
    : consumeStagedRoomPassword(mapId, room, !!room);
function leave() {
  clearStagedRoomPassword();
  release(true);
  location.replace(lobbyHref());
}
function toggleBuy() {
  if (!connected || !me || waiting) return;
  if (config?.catalog?.[me.role]?.gun !== true) {
    notice('感染者不能购买枪械');
    return;
  }
  if ($('buy-menu').hidden && meData?.buyAllowed !== true) {
    notice(meData?.buyReason || '开战后不能购买或更换武器');
    return;
  }
  const opening = $('buy-menu').hidden;
  $('buy-menu').hidden = !opening;
  $('pause-menu').hidden = true;
  input.shop(opening);
  if (opening) {
    shop.update({ player: shopPlayer(), mode: 'infection', round: { buyEndsAt: infectionRules.warmup * 1000 }, time: state.time * 1000 });
    $('close-buy').focus();
  }
}
$('cancel-load').onclick = $('back-load').onclick = leave;
$('retry-load').onclick = () => location.reload();
$('loading-screen').querySelector('.wordmark').href = lobbyHref();
$('loading-screen').querySelector('.loading-tactical img').remove();
$('loading-screen').querySelector('h1').textContent = 'PYRAMID';
$('loading-screen').querySelector('.loading-location').textContent = '日轮石室';
$('loading-screen').querySelector('.loading-map-title p').textContent =
  '占领高台，守住通道。最后三名队员可变身守卫。';
if (location.pathname.startsWith('/perf/'))
  $('loading-screen').style.setProperty(
    '--loading-map-cover',
    'url("/perf/mode-previews/' + mapId + '-thumb.jpg")'
  );
text('loading-mode', '生化对抗 · 16 人');
text('loading-team', '随机感染');
text('loading-weapon', weapon.toUpperCase());
text('loading-tip', '枪击可以暂时击倒感染者，近战可永久淘汰。');
text('load-bytes', '空位自动补齐 · 开战后加入下回合入场');
function loading(step, label) {
  text('load-label', label);
  $('loading-screen')
    .querySelectorAll('[data-load-step]')
    .forEach((el, i) => el.classList.toggle('active', i === step));
  text('load-percent', step + 1 + ' / 3');
  $('load-fill').style.width = ((step + 1) * 100) / 3 + '%';
}
$('loading-screen').hidden = false;
loading(0, '正在获取地图资源');
hydrateHomeImages();
const display = new HUD({ loadRadar: false });
const time = () => performance.now() / 1000;
const notice = (message) => display.toast(message);
const localEquipment = readLocalEquipment();
const shopPlayer = () => {
  const kit = meData?.kit;
  const team = me ? teamOf(me) : 'CT';
  return {
    id,
    team,
    alive: Boolean(me && !waiting && me.status === 'alive'),
    money: meData?.money || 0,
    buyAllowed: meData?.buyAllowed === true,
    buyReason: meData?.buyReason || '',
    inventory: kit?.slots.map((slot) => slot.id) || [],
    utilityCounts: {},
    armor: 0,
    helmet: false,
    defuseKit: false,
    refundable: [],
    skins: localEquipment.skins,
    shopWeapons: infectionShopWeapons(team),
  };
};
const shop = new WeaponShop($('buy-menu'), {
  buy: (weapon) => socket?.send(JSON.stringify({ type: 'buy', weapon })),
  refund: (weapon) => socket?.send(JSON.stringify({ type: 'refund', weapon })),
  request: () => notice('生化对抗不支持给队友发枪'),
  donate: () => notice('生化对抗不支持给队友发枪'),
  close: () => toggleBuy(),
});
const banner = (msg) => {
  display.messageTitle.textContent = msg;
  $('center-message').hidden = !msg;
};
document.querySelector('.ct-score small').textContent = '人类';
document.querySelector('.t-score small').textContent = '感染';
const modeLabel = matchModes.labels.infection;
document.querySelector('#scoreboard h2').textContent = modeLabel;
document
  .querySelectorAll('#scoreboard th')
  .forEach((el, i) => (el.textContent = ['玩家', '身份', '等级', '生命', '状态', '得分'][i]));
const phase = document.createElement('div');
phase.id = 'phase';
const identity = document.createElement('div');
identity.id = 'identity';
$('hud').append(phase, identity);
const teamOf = (p) => (config.catalog[p.role].team === 'human' ? 'CT' : 'T');
const prediction = new ShotPrediction();
const scope = new ScopeOverlay($('scope'));
let recoil = 0,
  zoomResume = 0;
function applyKick(weapon) {
  ({ recoil, pitch: input.angles.pitch } = shotKick(weapon, recoil, input.angles.pitch));
  if (weapon.unzoomsAfterShot) zoomResume = time() + weapon.fireInterval;
}
function zoomed() {
  return (
    me?.weapon === 'awp' &&
    !(me.throwUntil > state.time) &&
    time() >= zoomResume &&
    !(meData?.kit?.reload > state.time)
  );
}
function send() {
  if (
    !connected ||
    !me ||
    waiting ||
    me.status !== 'alive' ||
    socket.readyState !== 1 ||
    socket.bufferedAmount > 16384
  )
    return;
  const packet = snapshots.attach(input.packet());
  packet.pitch = aimPitch(packet.pitch, recoil);
  if (me.weapon === 'awp' && !zoomed()) packet.alt = false;
  socket.send(
    JSON.stringify({
      type: 'input',
      seq: ++seq,
      round: state.round,
      life: me.life,
      ...renderedView,
      ...packet,
    })
  );
  // Predict the trigger edge immediately. Held shots follow the server's
  // authoritative cadence, including interrupted reloads and switch lockout.
  const held = packet.fire;
  if (!prediction.triggerReady(held, false)) return;
  prediction.triggered = true;
  const kit = meData?.kit,
    slot = kit?.slots[kit.slot];
  if (
    !slot?.ammo ||
    !['active', 'finale'].includes(state.phase) ||
    time() - lastFrame > 1.5 ||
    packet.reload ||
    packet.throw ||
    (packet.slot != null && packet.slot !== kit.slot) ||
    meData.readyAt > state.time ||
    slot.readyAt > state.time ||
    meData.pickup ||
    prediction.pending.length
  )
    return;
  const w = getWeapon(slot.id);
  if (kit.reload > state.time && w.reloadStyle !== 'shell') return;
  prediction.reserve(seq, performance.now(), w.id);
  models.fire(w.id);
  audio.shot(w.id);
  applyKick(w);
}
const observation = new MatchView();
let spectator,
  roster,
  ping,
  nextPing = 0;
const input = controls({
  audio,
  music: sound.music,
  onVideo: resize,
  cycle(direction) {
    if (!spectator || spectator.alive) return;
    observation.cycle(spectator, roster, direction);
  },
  raycast: (...args) => (sight ? sight(...args) : 0),
  send,
  unlock,
  zoomed,
  crosshair,
  buy: () => toggleBuy(),
  onMode: (enabled) => {
    touch = enabled;
  },
  inspect: () => models?.inspect(),
  leave,
});
const inputTimer = setInterval(send, 1000 / tickRate);
function resize() {
  if (!renderer) return;
  const { brightness, mobileClarity, flatRenderScale } = input.settings;
  const w = innerWidth,
    h = innerHeight;
  if (!w || !h) return;
  camera.aspect = w / h;
  const base = renderPixelRatio({
    width: w,
    height: h,
    dpr: devicePixelRatio,
    mobile: touch,
    quality: 'high',
    clarity: mobileClarity,
  });
  const ratio = Math.min(
    base * normalizeFlatScale(flatRenderScale),
    touch ? 1.25 : 1.6,
    Math.sqrt(2350000 / (w * h)),
    renderer.capabilities.maxTextureSize / Math.max(w, h)
  );
  const canvas = renderer.domElement;
  if (canvas.width !== Math.floor(w * ratio) || canvas.height !== Math.floor(h * ratio))
    renderer.setDrawingBufferSize(w, h, ratio);
  canvas.style.filter = brightness === 100 ? 'none' : 'brightness(' + brightness + '%)';
  text('cs-render-dimensions', canvas.width + ' × ' + canvas.height);
  camera.updateProjectionMatrix();
}
const items = { grenade: '手雷', ammo: '备用弹药', power: '强化弹药' };
const itemName = (key) => items[key] || key.toUpperCase();
const labels = {
  origin: '初始感染',
  infect: '感染',
  down: '击倒',
  respawn: '复活',
  eliminate: '终结',
  evolve: '进化',
  transform: '变身守卫',
  left: '退出',
  shield: '开启护盾',
  pickup: '获得补给',
};
function event(e, listener) {
  const localShot = e.kind === 'shot' && e.id === id && me.life === e.life && !waiting;
  const predicted = localShot && prediction.pending.some((p) => p.id === e.shotId && p.weapon === e.weapon);
  models.event(e, id, time(), predicted);
  if (predicted) return;
  if (localShot && e.weapon === me.weapon) applyKick(getWeapon(e.weapon));
  const utility = infectionUtilityEvent(e);
  if (utility) {
    models.utilityEvent(utility);
    audio.utilityEvent(
      utility,
      { x: listener.x, y: listener.y, z: listener.z, yaw: listener === me ? input.angles.yaw : listener.yaw },
      listener.id
    );
    return;
  }
  if (waiting && !['shot', 'swing', 'heavy'].includes(e.kind)) return;
  if (e.kind === 'hit') {
    if (e.by === id) {
      display.hit(e.head, e.damage);
      audio.hit({ headshot: e.head, weapon: me.weapon });
    }
    if (e.id === id) {
      display.damage();
      tone(97, 0.14);
    }
  }
  if (e.kind === 'shot' || e.kind === 'swing' || e.kind === 'heavy') {
    const a = state.players.find((p) => p.id === e.id);
    if (a && me) {
      const { distance, pan } = sound.position(
        a,
        listener,
        listener === me ? input.angles.yaw : listener.yaw
      );
      if (distance < 45)
        audio.shot(e.kind === 'shot' ? e.weapon || a.weapon || 'ak47' : 'knife', distance, pan, {
          remote: e.id !== listener.id,
          heavy: e.kind === 'heavy',
        });
    }
  }
  if (e.kind === 'reload' && e.id === id)
    audio.weaponReload(e.weapon || me.weapon, { empty: meData?.kit?.empty });
  if (e.kind === 'result') {
    const team = config.catalog[me.role].team;
    const won = state.winner === team || (state.winner === 'survivors' && team === 'human');
    toyProgress.recordInfectionEvent(e, { id, waiting, won });
    tone(won ? 830 : 145, 0.82, 0.15);
  } else if (e.by === id) {
    toyProgress.recordInfectionEvent(e, { id, waiting });
  }
  if (['origin', 'infect', 'transform', 'evolve', 'shield'].includes(e.kind) && e.id === id) {
    const flash = $('pulse');
    flash.style.setProperty(
      '--tint',
      e.kind === 'transform' ? '#ffbd3e' : e.kind === 'shield' ? '#42dfff' : '#ea472b'
    );
    flash.getAnimations?.().forEach((x) => x.cancel());
    flash.animate?.([{ opacity: 0 }, { opacity: 0.89, offset: 0.14 }, { opacity: 0 }], { duration: 670 });
    tone(e.kind === 'transform' ? 1140 : 174, 0.62, 0.16);
  }
  if (e.kind === 'drop') {
    notice('补给已投放 · 查看雷达金色标记');
    tone(991, 0.35);
  }
  if (e.kind === 'finale') {
    notice('最后防线 · 队员可主动变身守卫');
    tone(710, 0.55);
  }
  if (labels[e.kind]) {
    const row = document.createElement('div');
    row.className = 'kill-entry' + (e.by === id ? ' own killer' : e.id === id ? ' victim' : '');
    for (const part of [e.by && '#' + e.by, labels[e.kind], '#' + e.id]) {
      if (!part) continue;
      const label = document.createElement('span');
      label.textContent = part;
      row.append(label);
    }
    display.appendFeed(row, 3800);
    if (e.id === id) {
      notice(e.item ? '获得 ' + itemName(e.item) : labels[e.kind]);
      tone(e.kind === 'infect' ? 124 : 600, 0.36, 0.12);
      if (e.kind === 'infect') display.damage();
    }
  }
}
function radarLayer({ step, left, top, rows }) {
  // Render once. The common radar projects the bitmap, markers and view angle.
  const image = document.createElement('canvas');
  const side = Math.max(rows.length, rows[0].length);
  image.width = image.height = side * 4;
  const ctx = image.getContext('2d');
  rows.forEach((row, y) =>
    [...row].forEach((height, x) => {
      if (height === '0') return;
      const v = 32 + Number(height) * 9;
      ctx.fillStyle = 'rgb(' + v + ',' + (v + 5) + ',' + (v + 7) + ')';
      ctx.fillRect(x * 4, y * 4, 4, 4);
    })
  );
  return {
    image,
    map: { metersPerSourceUnit: 1, overview: { size: side, scale: step, pos_x: left, pos_y: -top } },
  };
}
function hud(wins) {
  const spec = config.catalog[me.role],
    kit = meData?.kit,
    slot = kit?.slots[kit.slot],
    now = state.time;
  const warm = state.phase === 'warmup',
    final = state.phase === 'finale';
  text('location', config.map.name);
  text('round-time', Math.floor(state.remaining / 60) + ':' + String(state.remaining % 60).padStart(2, '0'));
  const phaseText =
    '第 ' +
    state.round +
    ' 局　' +
    (warm
      ? '准备阶段'
      : final
        ? '最后防线'
        : '士气 +' + Math.round(state.morale * infectionRules.moraleStep * 100) + '%') +
    '　' +
    wins.survivors +
    ' : ' +
    wins.infected;
  text('phase', phaseText);

  const { viewer, snapshot } = infectionFrame({ state, me, kit, waiting, room, teamOf });
  const { players } = snapshot;
  $('hud').classList.toggle('is-dead', !viewer.alive);
  $('hud').classList.toggle('melee-only', !kit);
  const cooldown = me.shield ? '护盾生效' : meData?.cooldown ? '冷却 ' + meData.cooldown + ' 秒' : '近战';
  display.updateFrame(snapshot, viewer, {
    modeLabel,
    boardLabel: config.map.name + ' · ' + room + ' 号房',
    ping,
    labels: {
      weapon: kit ? undefined : spec.claw ? '感染利爪' : '守卫双刃',
      skin: kit ? '手雷 × ' + kit.grenades : cooldown,
      hint: kit ? (slot.id === 'knife' ? '轻击 / 重击' : input.bind('reload') + ' 换弹') : cooldown,
    },
  });
  models.sync(snapshot);
  remotePlayers.push(snapshot, performance.now());
  spectator = viewer;
  roster = snapshot;
  observation.update(spectator, roster, performance.now());
  const watching = viewer.alive ? null : players.find((p) => p.id === observation.targetId);
  text(
    'identity',
    watching
      ? '观战 #' + watching.id + '　' + config.catalog[watching.role].name
      : waiting
        ? '观战席'
        : spec.name + '　Lv.' + me.level + '　' + me.score + ' 分'
  );
  const canCycle = !viewer.alive && observation.candidates(spectator, roster).length > 1;
  if (!$('scoreboard').hidden) {
    display.updateScoreboard(snapshot, viewer, null, {
      description: phaseText,
      teams: { CT: '人类', T: '感染' },
      key: players.map((p) => [p.role, p.hp, p.level, p.score, p.status, p.down]),
      cells: (p) => [
        config.catalog[p.role].name,
        p.level,
        p.hp,
        p.status === 'alive' ? '存活' : p.down ? p.down + ' 秒' : '淘汰',
        p.score,
      ],
    });
  }
  $('radar').hidden = waiting;
  radar.supplies = state.drops;
  const alive = viewer.alive;
  let message = waiting
    ? '观战中 · 下局入场'
    : me.status === 'down'
      ? me.down + ' 秒后复活'
      : me.status === 'out'
        ? '本局已淘汰'
        : '';
  if (warm && !waiting) message = '感染倒计时　' + state.remaining;
  if (state.winner)
    message = { survivors: '幸存方获胜', infected: '感染方获胜', draw: '平局' }[state.winner] + ' · 即将换局';
  banner(message);
  if ($('hud').dataset.side !== spec.base) $('hud').dataset.side = spec.base;
  $('round-time').classList.toggle('danger', !warm && state.remaining <= 20);
  const nearest = state.drops.reduce((min, d) => Math.min(min, Math.hypot(d.x - me.x, d.z - me.z)), Infinity);
  const supply = !waiting && kit && Number.isFinite(nearest) ? '补给 ' + Math.ceil(nearest) + ' m' : '';
  const near =
    kit && state.drops.find((b) => Math.hypot(me.x - b.x, me.y - b.y, me.z - b.z) < supplies.range);
  const skill = infectionSkill(spec.skill, state.phase, alive && !state.winner);
  const hint =
    !alive || warm || state.winner
      ? ''
      : me.ladder
        ? '沿梯攀爬 · 跳跃脱离'
        : meData?.pickup
          ? '拾取中…'
          : me.immune
            ? '复活保护 · 攻击后解除'
            : near
              ? (touch ? '按住拾取 ' : '按住 ' + input.bind('interact') + ' 拾取 ') + itemName(near.type)
              : skill && !meData.cooldown
                ? (touch ? '' : input.bind('inspect') + '  ') + skill.ariaLabel
                : kit?.power > now
                  ? '强化弹药 ' + Math.ceil(kit.power - now) + 's'
                  : '';
  const prompt = hint || supply;
  $('interact-prompt').hidden = !prompt;
  text('interact-text', prompt);
  display.interactTrack.hidden = !meData?.pickup;
  if (meData?.pickup)
    display.interactFill.style.width =
      Math.max(0, Math.min(100, (1 - (meData.pickup - now) / supplies.hold) * 100)) + '%';
  if (!$('buy-menu').hidden)
    shop.update({
      player: shopPlayer(),
      mode: 'infection',
      round: { buyEndsAt: infectionRules.warmup * 1000 },
      time: state.time * 1000,
    });
  input.update({
    kit,
    alive,
    canCycle,
    warm,
    winner: state.winner,
    action: skill,
    near,
  });
}
function stop(msg) {
  release(false);
  $('loading-screen').hidden = false;
  $('loading-error').hidden = false;
  $('loading-spinner').hidden = true;
  document.body.classList.remove('playing');
  $('crosshair').hidden = true;
  display.reset();
  $('hud').hidden = true;
  scope.update({ weapon: {} });

  $('match-password-prompt')?.remove();
  text('loading-error-text', msg);
}
async function retryQuickJoin(message) {
  const old = socket;
  socket = null;
  old.close();
  loading(2, '正在切换空闲房间');
  const rec = await search.next(room, entry);
  if (!playing || entry.aborted) return;
  if (!rec || rec.action === 'full') return stop(rec?.message || message);
  room = rec.action === 'join' ? rec.room.code : '';
  connect();
}
function connect() {
  if (!playing || entry.aborted) return;
  const resume = session.ticket(room);
  const identityToken = toyIdentity.getIdentityToken({ timeoutMs: 1200 }).catch(() => null);
  const runtime = getStaticRuntime();
  const origin = runtime?.gameServerOrigin;
  const endpoint = origin ? new URL('/perf/play/' + mapId + '/ws', origin) : new URL('ws', location.href);
  endpoint.protocol = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsFallbackUrls = (runtime?.gameServerOrigins || []).filter(base => base !== origin).map(base => {
    const url = new URL(endpoint.pathname, base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.href;
  });
  const ws = (socket = createGameSocket(endpoint.href, { enableRtc: true, wsFallbackUrls }));
  snapshots = new SnapshotReceiver((ackSid) => {
    if (ws === socket && ws.readyState === 1 && ws.bufferedAmount < 16384)
      ws.send(JSON.stringify({ type: 'snapAck', ackSid }));
  });
  lastFrame = time();
  const join = async () => {
    const token = await identityToken;
    if (!playing || entry.aborted || ws !== socket || ws.readyState !== 1) return;
    ws.send(
      JSON.stringify({
        type: 'join',
        mode: 'infection',
        version: protocol,
        clientBuild: CLIENT_BUILD,
        rulesVersion: RULES_VERSION,
        assetVersion: ASSET_VERSION,
        snapshotDelta: 1,
        ackDelta: 1,
        touchMode: touch ? 1 : 0,
        reconnect: true,
        movementProtocol: 1,
        shotProtocol: 1,
        ...(token ? { identityToken: token } : {}),
        playerUid: toyProgress.uid || getStoredOperatorUid(),
        room,
        existing: !!room,
        resumeToken: resume,
        resumeOnly: Boolean(id && session.recovering),
        weapon,
        password,
      })
    );
  };
  ws.addEventListener('open', () => {
    if (ws === socket) join();
  });
  ws.addEventListener('message', (ev) => {
    if (ws !== socket) return;
    const msg = JSON.parse(ev.data);
    if (msg.type === 'pong' && Number.isFinite(msg.time)) {
      ping = Math.max(0, Math.round(performance.now() - msg.time));
      return;
    }
    if (msg.type === 'error') {
      if (handleInfectionNotice(msg, shop, notice)) return;
      if (
        !resume &&
        room &&
        !password &&
        !id &&
        search?.available &&
        isAutoSwitchableJoinError(msg.code, msg.message)
      ) {
        return retryQuickJoin(msg.message);
      }
      if (!['PASSWORD_REQUIRED', 'WRONG_PASSWORD'].includes(msg.code)) return stop(msg.message);
      clearStagedRoomPassword();
      promptRoomPassword({
        roomCode: room,
        message: msg.message,
        isWrong: msg.code === 'WRONG_PASSWORD',
        signal: entry,
      }).then((value) => {
        if (entry.aborted || ws !== socket) return;
        if (!value) return leave();
        password = value;
        if (ws === socket && ws.readyState === 1) join();
      });
      return;
    }
    if (msg.type === 'purchase') {
      shop.result(msg);
      notice('已购买 ' + getWeapon(msg.weapon).name + ' · 剩余 $' + msg.money);
      return;
    }
    if (msg.type === 'welcome') {
      ping = null;
      nextPing = 0;
      room = msg.room;
      password = '';
      clearStagedRoomPassword();
      const invite = new URL(location.pathname, location.href);
      invite.search = new URLSearchParams({ room, join: '1', matchMode: 'infection' });
      if (route?.isStaticPlay) invite.searchParams.set('map', mapId);
      replaceRoomUrl(invite.href);
      $('invite-button').onclick = $('pause-invite').onclick = () => copyRoomInvite(invite, room, display);
      if (!$('loading-screen').hidden) {
        // An expired invite or a password challenge must not start loading
        // equipment that will be discarded before the seat is confirmed.
        models.preload(weapon);
        models.preload('deagle');
        models.preload('knife');
        $('loading-screen').hidden = true;
        $('hud').hidden = false;
        document.body.classList.add('playing');
        input.start();
      }
      id = msg.id;
      session.welcome(msg);
      return;
    }
    if (msg.type !== 'frame') return;
    const next = snapshots.accept(msg.state);
    if (!next) return;
    connected = true;
    session.synchronized();
    lastFrame = time();
    const prev = state;
    state = next;
    if (!prev) models.prewarm();
    if (lastFrame >= nextPing && ws.readyState === 1 && ws.bufferedAmount < 16384) {
      nextPing = lastFrame + 2;
      ws.send(JSON.stringify(snapshots.attach({ type: 'ping', time: performance.now(), rtt: ping })));
    }
    if (!prev || prev.round !== state.round) {
      shop.cancel();
      lastEvent = 0;
      observation.reset();
      models.reset();
      sound.reset();
      display.reset();
    }
    if (
      !msg.waiting &&
      state.phase === 'warmup' &&
      state.remaining <= 5 &&
      state.remaining !== prev?.remaining
    )
      tone(830 + (5 - state.remaining) * 90, 0.23, 0.15);
    waiting = msg.waiting;
    meData = msg.me;
    me = state.players.find((p) => p.id === id);
    const key = [state.round, id, me.life, waiting].join('/');
    if (key !== life) {
      renderedView = null;
      remotePlayers.clear();
      prediction.reset();
      recoil = zoomResume = 0;
      input.angles.yaw = me.yaw;
      input.angles.pitch = me.pitch;
      life = key;
      input.reset({ keepPointer: true });
      camera.position.set(me.x, me.y + me.height - 0.17, me.z);
    }
    prediction.expire(performance.now());
    hud(msg.wins);
    const listener = observedPlayer();
    sound.update(state, me, listener === me ? input.angles.yaw : listener.yaw, teamOf, waiting, listener);
    for (const e of state.events || []) {
      if (e.seq <= lastEvent) continue;
      lastEvent = e.seq;
      event(e, listener);
    }
    prediction.reconcile({ shotAck: meData?.seq });
  });
  ws.addEventListener('close', (e) => {
    if (ws !== socket || !playing) return;
    renderedView = null;
    remotePlayers.clear();
    connected = false;
    shop.cancel();
    prediction.reset();
    input.reset({ keepPointer: true });
    const failed = () => stop(e.reason || '连接中断，请重新进入');
    const retry = e.code !== 4000 && session.retry({ connect, expired: failed, allowInitial: !id });
    if (!retry) return failed();
    banner('正在恢复连接…');
  });
}
const frameWatchdog = setInterval(() => {
  if (!playing || !socket || $('match-password-prompt')) return;
  if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
    if (!session.remainingMs || time() - lastFrame > 5) socket.close();
  }
}, 1000);
function observedPlayer(players = roster.players) {
  return observation.targetId == null ? me : players.find((p) => p.id === observation.targetId) || me;
}
let stopFrames;
const framePacer = new FramePacer();
function frame() {
  if (!framePacer.due(performance.now(), frameLimit)) return;
  const t = time(),
    dt = Math.min(0.1, t - lastTime);
  lastTime = t;
  if (!playing || !me) {
    const [x, z] = config.map.center;
    camera.position.set(x + 8, 6.4, z + 9.8);
    camera.lookAt(x - 6, 5.3, z - 28);
    camera.fov = 72;
    camera.updateProjectionMatrix();
    renderer.clear();
    renderer.render(world, camera);
    return;
  }
  const observer = waiting || me.status !== 'alive';
  // Render, aim assistance and the server's hit query use the same pose.
  // Keep the local camera and live status on the latest authoritative frame.
  const players = remotePlayers.samplePoses(performance.now(), roster.players);
  const target = observedPlayer(players);
  const eye = eyePosition({ ...target, crouch: target.height < 1.6 });
  const dest = new T.Vector3(eye.x, eye.y, eye.z);
  recoil = decayKick(recoil, dt);
  input.motion(dt, !observer && connected, {
    players,
    self: { alive: !observer, id, team: teamOf(me) },
    origin: eye,
    snapshotAge: Math.max(0, (t - lastFrame) * 1000),
    recoil,
  });
  if (dest.distanceToSquared(camera.position) > 5) camera.position.copy(dest);
  else camera.position.lerp(dest, 1 - Math.exp(-dt * 23));
  camera.rotation.set(
    observer ? target.pitch : aimPitch(input.angles.pitch, recoil),
    observer ? target.yaw : input.angles.yaw,
    0,
    'YXZ'
  );
  if (!waiting && spectator && roster) {
    display.radarFrame(
      roster,
      spectator,
      {
        id: target.id,
        x: camera.position.x,
        y: target.y,
        z: camera.position.z,
        yaw: camera.rotation.y,
      },
      performance.now(),
      false,
      input.settings.radarRotate !== false,
      radar
    );
  }
  const zoomLevel = observer ? 0 : input.scopeLevel();
  const aim = zoomLevel > 0;
  const gun = getWeapon(target.weapon);
  const fov = cs2FovToVertical(gun.zoomFovs?.[zoomLevel] || 90);
  const targetFov =
    !aim && camera.aspect < 1
      ? Math.min(
          98,
          Math.max(
            fov,
            (2 * Math.atan(Math.tan((32 * Math.PI) / 180) / Math.max(0.35, camera.aspect)) * 180) / Math.PI
          )
        )
      : fov;
  camera.fov = T.MathUtils.lerp(camera.fov, targetFov, Math.min(1, dt / 0.05));
  const stance = { grounded: target.ground, crouch: target.height < 1.6, vx: target.moving ? 5 : 0 };
  scope.update({
    weapon: gun,
    zoomLevel,
    accuracy: accuracyForShot(gun, stance, zoomLevel).total,
    verticalFov: camera.fov,
  });
  $('crosshair').hidden = observer || aim;
  camera.updateProjectionMatrix();
  crosshair.update({
    alive: !observer,
    scoped: aim,
    zoomStyle: gun.zoomStyle,
    spread: target.moving ? 1 : 0,
    recoilY: recoil * innerHeight,
  });
  models.draw(
    renderer,
    { ...state, players },
    target,
    dt,
    t,
    aim,
    observer ? 0 : Math.max(0, (meData?.kit?.reload || 0) - state.time),
    !!meData?.kit?.empty
  );
  renderedView = observer || !connected ? null : remotePlayers.reference;
}
async function boot() {
  if (query.has('locked') && !room && !password) return stop('未能读取房间密码，请返回大厅重新创建');
  if ((query.has('join') || query.has('room')) && !/^[A-Z0-9]{4,12}$/.test(room)) return stop('房间码无效');
  config = await (await fetch(new URL(getStaticRuntime() ? 'assets/infection/config.json' : 'config', location.href), { signal: entry })).json();
  if (entry.aborted) return;
  $('loading-screen').querySelector('.loading-location').textContent = config.map.name;
  $('loading-screen').querySelector('h1').textContent = config.map.key.toUpperCase();
  radar = radarLayer(config.map.radar);
  document.title = config.map.name + ' · 生化对抗';
  loading(1, '正在准备场景与武器');
  world = new T.Scene();
  camera = new T.PerspectiveCamera(75, 1, 0.03, 180);
  renderer = createMatchRenderer($('game-canvas'), !touch);
  renderer.autoClear = false;
  resize();
  window.addEventListener('resize', resize);
  const [, sources] = await Promise.all([
    arena(world, renderer, config.map, touch, entry),
    prepareAssets(config.models, entry),
  ]);
  if (entry.aborted) return;
  sight = mapSight(world, config.map.exclude);
  const weaponGeometry = new RemoteWeaponGeometry(() => new WeaponWorker());
  models = actors(world, camera, config.catalog, sources, touch, weaponGeometry);
  stopFrames = runMatchFrames(frame);
  playing = true;
  crosshair.refreshLayout();
  if (!room) await models.preload(weapon);
  if (entry.aborted) return;
  loading(2, '正在加入房间');
  connect();
}
boot().catch((e) => {
  if (entry.aborted) return;
  console.error(e);
  stop('加载失败，请重新载入');
});
