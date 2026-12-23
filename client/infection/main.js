import { ShotPrediction, shotKick, decayKick } from '../shot-prediction.js';
import { aimPitch, eyePosition, accuracyForShot } from '../../shared/aim.js';
import { getWeapon } from '../../shared/weapons.js';
import { cs2FovToVertical } from '../../shared/cs2-settings.js';
import { ScopeOverlay } from '../scope-overlay.js';
import { feedback } from './feedback.js';
import { preferences } from '../persistence.js';
import { Crosshair } from '../crosshair.js';
import * as T from 'three';
import { applyDeltaSnapshot } from '../../shared/snapshot-delta.js';
import { arsenals, protocol, infectionRules, supplies } from '../../shared/infection.js';
import { actors, arena, prepareAssets } from './visuals.js';
import { controls } from './input.js';

const $ = (id) => document.getElementById(id);
const touch = matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints > 0;
const text = (id, value) => {
  if ($(id).textContent !== String(value)) $(id).textContent = value;
};
let config,
  world,
  camera,
  renderer,
  models,
  room,
  resume,
  id,
  socket,
  state,
  me,
  meData,
  waiting,
  playing = false;
let seq = 0,
  life = '',
  timeout,
  retries = 0,
  lastFrame = 0,
  lastTime = 0,
  connected = false;
const audio = feedback();
const { tone, unlock } = audio;
const crosshair = new Crosshair($('cross'), {
  settings: preferences.readJSON('dust2.cs-settings.v1').crosshair,
  getViewport: () => ({ width: innerWidth, height: innerHeight }),
});
const feeds = [];
const fx = { hit: 0, damage: 0, notice: 0 };
const time = () => performance.now() / 1000;
function notice(msg, seconds = 2) {
  text('toast', msg);
  fx.notice = time() + seconds;
}
const prediction = new ShotPrediction();
const scope = new ScopeOverlay($('scope'));
let recoil = 0,
  zoomResume = 0;
function applyKick(weapon) {
  ({ recoil, pitch: input.angles.pitch } = shotKick(weapon, recoil, input.angles.pitch));
  if (weapon.unzoomsAfterShot) zoomResume = time() + weapon.fireInterval;
}
function zoomed() {
  return me?.weapon === 'awp' && time() >= zoomResume && !(meData?.kit?.reload > state.time);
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
  const packet = input.packet();
  packet.pitch = aimPitch(packet.pitch, recoil);
  if (me.weapon === 'awp' && !zoomed()) packet.alt = false;
  socket.send(JSON.stringify({ type: 'input', seq: ++seq, round: state.round, life: me.life, ...packet }));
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
  audio.play(w.id, 0.52);
  applyKick(w);
}
const input = controls(touch, send, unlock, zoomed);
setInterval(send, 1000 / 30);
function resize() {
  camera.aspect = innerWidth / innerHeight;
  renderer.setPixelRatio(
    Math.min(devicePixelRatio, touch ? 1.25 : 1.6, Math.sqrt(2350000 / (innerWidth * innerHeight)))
  );
  renderer.setSize(innerWidth, innerHeight, false);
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
function event(e) {
  const localShot = e.kind === 'shot' && e.id === id && me.life === e.life && !waiting;
  const predicted = localShot && prediction.pending.some((p) => p.id === e.shotId && p.weapon === e.weapon);
  models.event(e, id, time(), predicted);
  if (predicted) return;
  if (localShot && e.weapon === me.weapon) applyKick(getWeapon(e.weapon));
  if (waiting && e.kind !== 'blast') return;
  if (e.kind === 'hit') {
    if (e.by === id) {
      fx.hit = time() + 0.14;
      tone(940, 0.055);
    }
    if (e.id === id) {
      fx.damage = time() + 0.18;
      tone(97, 0.14);
    }
  }
  if (e.kind === 'shot' || e.kind === 'swing' || e.kind === 'heavy') {
    const a = state.players.find((p) => p.id === e.id);
    if (a && me) {
      const d = Math.hypot(a.x - me.x, a.z - me.z);
      if (d < 20)
        audio.play(e.kind === 'shot' ? e.weapon || a.weapon || 'ak47' : 'slash', 0.52 / (1 + 0.52 * d));
    }
  }
  if (e.kind === 'blast') audio.play('blast', 0.55);
  if (e.kind === 'reload' && e.id === id) audio.play('reload', 0.35);
  if (e.kind === 'result')
    tone(
      state.winner === config.catalog[me.role].team ||
        (state.winner === 'survivors' && config.catalog[me.role].team === 'human')
        ? 830
        : 145,
      0.82,
      0.15
    );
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
    feeds.unshift({
      until: time() + 3.8,
      msg: (e.by ? '#' + e.by + '  ' : '') + labels[e.kind] + '  #' + e.id,
    });
    feeds.length = Math.min(4, feeds.length);
    if (e.id === id) {
      notice(e.item ? '获得 ' + itemName(e.item) : labels[e.kind]);
      tone(e.kind === 'infect' ? 124 : 600, 0.36, 0.12);
      if (e.kind === 'infect') fx.damage = time() + 0.45;
    }
  }
}
function radar() {
  const c = $('radar').getContext('2d');
  c.clearRect(0, 0, 240, 240);
  c.strokeStyle = '#9dc2c64a';
  c.lineWidth = 2;
  for (const r of [39, 79, 116]) {
    c.beginPath();
    c.arc(120, 120, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.save();
  c.translate(120, 120);
  c.rotate(-input.angles.yaw);
  function dot(p, color, r) {
    const dx = p.x - me.x,
      dz = p.z - me.z,
      f = Math.min(3, 108 / Math.max(0.01, Math.hypot(dx, dz)));
    c.fillStyle = color;
    c.beginPath();
    c.arc(dx * f, dz * f, r, 0, Math.PI * 2);
    c.fill();
  }
  for (const p of state.players)
    if (p.status === 'alive' && p.id !== id && config.catalog[p.role].team === config.catalog[me.role].team)
      dot(p, '#8df1dd', 5);
  for (const box of state.drops) dot(box, '#ffc75e', 9);
  c.restore();
  c.fillStyle = '#fff';
  c.beginPath();
  c.moveTo(120, 106);
  c.lineTo(110, 130);
  c.lineTo(130, 130);
  c.fill();
}
function hud(wins) {
  const spec = config.catalog[me.role],
    kit = meData?.kit,
    slot = kit?.slots[kit.slot],
    now = state.time;
  const count = (team) =>
    state.players.filter((p) => config.catalog[p.role].team === team && p.status !== 'out').length;
  const warm = state.phase === 'warmup',
    final = state.phase === 'finale';
  text('blue', '人类 ' + count('human'));
  text('red', '感染 ' + count('infected'));
  text(
    'clock',
    String(Math.floor(state.remaining / 60)).padStart(2, '0') +
      ':' +
      String(state.remaining % 60).padStart(2, '0')
  );
  text(
    'phase',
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
      wins.infected
  );
  text('identity', waiting ? '观战席' : spec.name + '　Lv.' + me.level + '　' + me.score + ' 分');
  text('hp', waiting ? '下局入场' : me.hp + ' / ' + me.maxHp);
  $('weapon').hidden = waiting;
  $('bar').hidden = waiting;
  $('radar').hidden = waiting;
  $('fill').style.width = (me.hp / me.maxHp) * 100 + '%';
  $('fill').style.background = spec.team === 'human' ? 'var(--blue)' : 'var(--red)';
  text('gear', slot ? slot.id.toUpperCase() + '　雷 ×' + kit.grenades : spec.claw ? '感染利爪' : '守卫双刃');
  text(
    'ammo',
    kit?.reload > now
      ? '换弹 ' + (kit.reload - now).toFixed(1)
      : slot && slot.id !== 'knife'
        ? slot.ammo + ' / ' + slot.reserve
        : me.shield
          ? '护盾生效'
          : spec.skill === 'shield'
            ? meData?.cooldown
              ? '冷却 ' + meData.cooldown + 's'
              : '护盾就绪'
            : '近战'
  );
  const alive = !waiting && me.status === 'alive';
  let banner = waiting
    ? '观战中 · 下局入场'
    : me.status === 'down'
      ? me.down + ' 秒后复活'
      : me.status === 'out'
        ? '本局已淘汰'
        : '';
  if (warm && !waiting) banner = '感染倒计时　' + state.remaining;
  if (state.winner)
    banner = { survivors: '幸存方获胜', infected: '感染方获胜', draw: '平局' }[state.winner] + ' · 即将换局';
  text('banner', banner);
  $('banner').classList.toggle('urgent', warm && state.remaining <= 5);
  $('hud').dataset.side = spec.base;
  $('hud').classList.toggle('final', final);
  $('clock').classList.toggle('danger', !warm && state.remaining <= 20);
  const nearest = state.drops.reduce((min, d) => Math.min(min, Math.hypot(d.x - me.x, d.z - me.z)), Infinity);
  text('supply', !waiting && kit && Number.isFinite(nearest) ? '补给  ' + Math.ceil(nearest) + ' m' : '');
  const near =
    kit && state.drops.find((b) => Math.hypot(me.x - b.x, me.y - b.y, me.z - b.z) < supplies.range);
  const skill = (final && spec.skill === 'transform') || spec.skill === 'shield';
  const action = spec.skill === 'shield' ? '开启护盾' : '变身守卫';
  text(
    'hint',
    !alive || warm || state.winner
      ? ''
      : me.ladder
        ? '沿梯攀爬 · 跳跃脱离'
        : meData?.pickup
          ? '拾取中…'
          : me.immune
            ? '复活保护 · 攻击后解除'
            : near
              ? (touch ? '按住拾取 ' : '按住 E 拾取 ') + itemName(near.type)
              : skill && !meData.cooldown
                ? (touch ? '' : 'F  ') + action
                : kit?.power > now
                  ? '强化弹药 ' + Math.ceil(kit.power - now) + 's'
                  : ''
  );
  $('touch').hidden = !touch || !alive || !!state.winner;
  $('cross').hidden = !alive;
  crosshair.update({ alive, spread: me.moving ? 1 : 0 });
  $('skill').hidden = !skill || warm;
  text('skill', spec.skill === 'shield' ? '护盾' : '变身');
  text('fire', slot && slot.id !== 'knife' ? '开火' : '轻击');
  $('alt').hidden = !!slot && slot.id !== 'knife' && slot.id !== 'awp';
  text('alt', slot?.id === 'awp' ? '开镜' : '重击');
  $('use').hidden = !near;
  $('frag').hidden = !kit?.grenades;
  $('cycle').hidden = !kit;
  $('reload').hidden = !kit || slot?.id === 'knife';
  if (kit) $('cycle').dataset.slot = (kit.slot + 1) % 3;
  text(
    'feed',
    feeds
      .filter((f) => f.until > time())
      .map((f) => f.msg)
      .join('\n')
  );
  radar();
}
function stop(msg) {
  playing = false;
  connected = false;
  input.stop();
  clearTimeout(timeout);
  const old = socket;
  socket = null;
  old?.close();
  models?.reset();
  audio.reset();
  state = null;
  me = null;
  life = '';
  resume = null;
  retries = 0;
  $('menu').hidden = false;
  $('touch').hidden = true;
  $('hud').hidden = true;
  scope.update({ weapon: {} });
  $('veil').style.opacity = 0;
  text('status', msg);
  text('play', '进入对局');
}
function connect() {
  const endpoint = new URL('match', location.href);
  endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = (socket = new WebSocket(endpoint));
  lastFrame = time();
  ws.onopen = () =>
    ws.send(JSON.stringify({ type: 'join', version: protocol, room, resume, weapon: $('loadout').value }));
  ws.onmessage = (ev) => {
    if (ws !== socket) return;
    const msg = JSON.parse(ev.data);
    if (msg.type === 'joined') {
      id = msg.id;
      resume = msg.resume;
      return;
    }
    if (msg.type !== 'frame') return;
    connected = true;
    retries = 0;
    lastFrame = time();
    const prev = state;
    state = applyDeltaSnapshot(msg.state, prev);
    if (!state) {
      ws.close();
      return;
    }
    if (!prev || prev.round !== state.round) {
      models.reset();
      audio.reset();
      feeds.length = 0;
      fx.notice = 0;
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
      prediction.reset();
      recoil = zoomResume = 0;
      input.angles.yaw = me.yaw;
      input.angles.pitch = me.pitch;
      life = key;
      input.reset();
      camera.position.set(me.x, me.y + me.height - 0.17, me.z);
    }
    prediction.expire(performance.now());
    for (const e of state.events) event(e);
    prediction.reconcile({ shotAck: meData?.seq });
    hud(msg.wins);
  };
  ws.onclose = (e) => {
    if (ws !== socket || !playing) return;
    connected = false;
    prediction.reset();
    input.reset();
    if (e.code === 4000 || ++retries > 10) {
      stop(e.reason || '连接中断，请重新进入');
      return;
    }
    text('banner', '正在恢复连接…');
    timeout = setTimeout(connect, Math.min(1800, 250 * retries));
  };
}
setInterval(() => {
  if (playing && socket?.readyState === 1 && time() - lastFrame > 5) socket.close();
}, 1000);
function frame() {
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
  const target = observer
    ? state.players.find(
        (p) =>
          p.status === 'alive' && (waiting || config.catalog[p.role].team === config.catalog[me.role].team)
      ) || me
    : me;
  const eye = eyePosition({ ...target, crouch: target.height < 1.6 });
  const dest = new T.Vector3(eye.x, eye.y, eye.z);
  recoil = decayKick(recoil, dt);
  if (dest.distanceToSquared(camera.position) > 5) camera.position.copy(dest);
  else camera.position.lerp(dest, 1 - Math.exp(-dt * 23));
  camera.rotation.set(
    observer ? target.pitch : aimPitch(input.angles.pitch, recoil),
    observer ? target.yaw : input.angles.yaw,
    0,
    'YXZ'
  );
  const aim = !observer && input.packet().alt && zoomed();
  const gun = getWeapon(target.weapon);
  const zoomLevel = aim ? 1 : 0;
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
  $('cross').hidden = observer || aim;
  camera.updateProjectionMatrix();
  $('veil').style.opacity = t < fx.damage ? 0.74 : 0;
  $('cross').classList.toggle('hit', fx.hit > t);
  $('toast').hidden = t > fx.notice;
  models.draw(
    renderer,
    state,
    target,
    dt,
    t,
    aim,
    observer ? 0 : Math.max(0, (meData?.kit?.reload || 0) - state.time),
    !!meData?.kit?.empty
  );
}
async function boot() {
  $('return').hidden = location.pathname !== '/perf/infection/';
  config = await (await fetch('config')).json();
  text('name', config.map.name);
  document.title = config.map.name + ' · 感染对抗';
  for (const id of Object.keys(arsenals))
    if (id !== 'deagle') $('loadout').add(new Option(id.toUpperCase(), id));
  if (touch) text('help', '左侧移动，右侧滑动转向。点击换枪切换主武器、副武器和刀，靠近补给箱后长按拾取。');
  world = new T.Scene();
  camera = new T.PerspectiveCamera(75, 1, 0.03, 180);
  renderer = new T.WebGLRenderer({ canvas: $('world'), antialias: !touch, alpha: false });
  renderer.autoClear = false;
  resize();
  window.addEventListener('resize', resize);
  const [, sources] = await Promise.all([
    arena(world, renderer, config.map, touch),
    prepareAssets(config.models),
  ]);
  models = actors(world, camera, config.catalog, sources);
  models.preload($('loadout').value);
  $('loadout').onchange = () => models.preload($('loadout').value);
  renderer.setAnimationLoop(frame);
  text('status', config.map.name + '　·　30 Hz 对战　/　空位自动补人');
  text('play', '进入对局');
  $('play').disabled = false;
  let pending = false;
  async function refreshRooms() {
    if (pending || playing || document.hidden) return;
    pending = true;
    try {
      const rows = await (await fetch('directory', { cache: 'no-store' })).json();
      for (const option of $('room').options) {
        const row = rows.find((r) => r.id === option.value);
        option.dataset.label ??= option.textContent;
        const phase = row.phase === 'warmup' ? '准备' : row.phase === 'ended' ? '结算' : '对局';
        option.textContent = option.dataset.label + ' · ' + row.seats + '/16 ' + (row.seats ? phase : '');
        option.disabled = row.seats >= 16;
      }
      if ($('room').selectedOptions[0]?.disabled) {
        const free = [...$('room').options].find((o) => !o.disabled);
        if (free) $('room').value = free.value;
      }
      if (!playing) {
        $('play').disabled = [...$('room').options].every((o) => o.disabled);
        text('play', $('play').disabled ? '房间已满' : '进入对局');
      }
    } catch {
      /* join validates capacity even if the directory is temporarily unavailable */
    } finally {
      pending = false;
    }
  }
  refreshRooms();
  setInterval(refreshRooms, 4000);
  $('play').onclick = () => {
    room = $('room').value;
    playing = true;
    $('menu').hidden = true;
    $('hud').hidden = false;
    $('aim').hidden = touch;
    input.start();
    models.preload('deagle');
    audio.preload('deagle');
    models.preload('knife');
    crosshair.refreshLayout();
    for (const key of [$('loadout').value, 'slash', 'reload', 'blast']) audio.preload(key);
    text('banner', '正在加入…');
    connect();
  };
  document.addEventListener('keydown', (event) => {
    if (
      playing &&
      me?.status === 'alive' &&
      !waiting &&
      !event.repeat &&
      event.code === 'KeyF' &&
      meData?.kit &&
      state.phase !== 'finale'
    )
      models.inspect();
  });
  $('back').onclick = () => stop('已退出本局');
}
boot().catch((e) => {
  console.error(e);
  text('status', '加载失败，请重新载入');
  text('play', '重新载入');
  $('play').disabled = false;
  $('play').onclick = () => location.reload();
});
