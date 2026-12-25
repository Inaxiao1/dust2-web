import { unpackMovementState } from '../../shared/movement-commands.js';
import { MovementPrediction } from '../movement-prediction.js';
import { stepRole } from '../../shared/infection-physics.js';
import { raycastWorld } from '../../shared/physics.js';
import { replaceRoomUrl } from '../room-history.js';
import WeaponWorker from '../remote-weapon-worker.js?worker&inline';
import { RemoteWeaponGeometry } from '../remote-weapon-geometry.js';
import { parseMatchRoute, lobbyHref, getStaticRuntime } from '../../shared/static-runtime.js';
import { copyRoomInvite } from '../room-access.js';
import {
  handleInfectionNotice,
  infectionFrame,
  infectionConfirmation,
  infectionSkill,
  infectionUtilityEvent,
} from './presentation.js';
import { matchModes } from '../../shared/match-modes.js';
import { hydrateHomeImages } from '../image-asset-url.js';
import { shotKick, decayKick } from '../shot-prediction.js';
import { aimPitch, eyePosition, accuracyForShot } from '../../shared/aim.js';
import { mobileDevice } from '../device-profile.js';
import { getWeapon } from '../../shared/weapons.js';
import { cs2FovToVertical } from '../../shared/cs2-settings.js';
import { normalizeFlatScale, renderPixelRatio } from '../../shared/render-quality.js';
import { feedback } from './feedback.js';
import { preferences } from '../persistence.js';
import { Crosshair } from '../crosshair.js';
import { WeaponShop } from '../shop.js';
import { readLocalEquipment } from '../toy-cloud-progress.js';
import * as T from 'three';
import { tickRate, infectionRules, supplies, infectionShopWeapons } from '../../shared/infection.js';
import { actors, arena, prepareAssets } from './visuals.js';
import { controls } from './input.js';
import './interface.css';

export function createInfectionRound({
  world,
  camera,
  gunScene,
  gunCamera,
  renderer,
  display,
  remotePlayers,
  observation,
  prediction,
  scope,
  audio,
  music,
  toyProgress,
  weapon,
  entry,
  snapshots,
  sendPacket,
  canSend,
  roomCode,
  recordPlayers,
  onUntrusted,
  leaveMatch,
  failMatch,
}) {
  const $ = (id) => document.getElementById(id);
  let touch = mobileDevice();
  const text = (id, value) => {
    if ($(id).textContent !== String(value)) $(id).textContent = value;
  };
  let sight,
    radar,
    config,
    models,
    room,
    id,
    state,
    me,
    meData,
    waiting,
    playing = false;
  let renderedView = null,
    lastEvent = 0;
  let seq = 0,
    life = '',
    lastFrame = 0,
    connected = false;

  const crosshair = new Crosshair($('crosshair'), {
    settings: preferences.readJSON('dust2.cs-settings.v1').crosshair,
    getViewport: () => ({ width: innerWidth, height: innerHeight }),
  });

  const route = parseMatchRoute(location.href);
  const mapId = route?.mapId || globalThis.__DUST2_PRIVATE_MAP__?.mapId;
  room = roomCode;
  const sound = feedback(weapon, audio, music);
  const { tone, unlock } = sound;
  function dispose() {
    playing = connected = false;
    models?.dispose();
    models = null;
    window.removeEventListener('resize', resize);
    shop.cancel();
    $('buy-menu').hidden = true;
    input.stop();
    input.chat.dispose();
    sound.reset();
    audio.stopAll();
    remotePlayers.clear();
    renderedView = roster = spectator = null;
    state = me = meData = null;
  }
  function leave() {
    leaveMatch();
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
      shop.update({
        player: shopPlayer(),
        mode: 'infection',
        round: { buyEndsAt: infectionRules.warmup * 1000 },
        time: state.time * 1000,
      });
      $('close-buy').focus();
    }
  }
  $('cancel-load').onclick = $('back-load').onclick = leave;
  $('retry-load').onclick = () => location.reload();
  text('loading-weapon', weapon.toUpperCase());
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
    buy: (weapon) => sendPacket({ type: 'buy', weapon }),
    refund: (weapon) => sendPacket({ type: 'refund', weapon }),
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

  let recoil = 0,
    zoomResume = 0;
  function applyKick(weapon) {
    ({ recoil, pitch: input.angles.pitch } = shotKick(weapon, recoil, input.angles.pitch));
    if (weapon.unzoomsAfterShot) zoomResume = time() + weapon.fireInterval;
  }
  function zoomed() {
    return (
      getWeapon(me?.weapon)?.zoomFovs?.length > 1 &&
      !(me.throwUntil > state.time) &&
      time() >= zoomResume &&
      !(meData?.kit?.reload > state.time)
    );
  }
  // Only the fixed 30 Hz send advances physics. Button edges also send immediately.
  let predictedBody, movedAt = 0;
  const movement = new MovementPrediction((body, move) =>
    stepRole(body, { ...move, speedScale: meData.speedScale }, config.catalog[me.role].jump), 1 / tickRate
  );
  function send(fixedStep = false) {
    if (!connected || !me || waiting || me.status !== 'alive' || !canSend()) return;
    const packet = snapshots.attach(input.packet());
    packet.pitch = aimPitch(packet.pitch, recoil);
    if (getWeapon(me.weapon).zoomFovs?.length > 1 && !zoomed()) packet.alt = false;
    sendPacket({
      type: 'input',
      seq: ++seq,
      round: state.round,
      life: me.life,
      ...renderedView,
      ...packet,
    });
    if (fixedStep === true && predictedBody && time() - lastFrame < 0.3 && movement.history.length < 9) {
      movement.step(predictedBody, packet, true, seq);
      movedAt = time();
    }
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
    if (w.reloadStyle === 'shell' && kit.reload > state.time) audio.cancelReload();
    audio.localShot(w.id, { team: teamOf(me), shooterId: id });
    applyKick(w);
  }

  let spectator,
    roster,
    ping,
    nextPing = 0;
  const input = controls({
    toast: notice,
    onUntrusted,
    sendPacket,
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

  let pixelBudget = 2350000;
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
      Math.sqrt(pixelBudget / (w * h)),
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
        {
          x: listener.x,
          y: listener.y,
          z: listener.z,
          yaw: listener === me ? input.angles.yaw : listener.yaw,
        },
        listener.id
      );
      return;
    }
    if (waiting && !['shot', 'swing', 'heavy'].includes(e.kind)) return;
    if (e.kind === 'hit') {
      if (e.by === id) {
        display.hit(e.head, e.damage);
        audio.hit({ headshot: e.head, weapon: e.weapon || me.weapon });
      }
      if (e.id === id) {
        display.damage();
        tone(97, 0.14);
      }
    }
    if (e.kind === 'shot' || e.kind === 'swing' || e.kind === 'heavy') {
      const a = state.players.find((p) => p.id === e.id);
      if (a && me) {
        audio.shotAt(
          e.kind === 'shot' ? e.weapon || a.weapon || 'ak47' : 'knife',
          a, listener, listener === me ? input.angles.yaw : listener.yaw,
          { range: 45, remote: e.id !== listener.id, heavy: e.kind === 'heavy', team: teamOf(a), shooterId: e.id }
        );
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
    const confirmation = infectionConfirmation(e, id);
    if (confirmation) {
      display.showKillConfirmation(confirmation);
      audio.kill({ headshot: !!e.head });
    }
    if (labels[e.kind]) {
      const row = display.feedRow(id, e.by, e.id);
      for (const part of [e.by && '#' + e.by, labels[e.kind], '#' + e.id]) {
        if (!part) continue;
        const label = document.createElement('span');
        label.textContent = part;
        row.append(label);
      }
      display.appendFeed(row, 3800);
      if (e.id === id) {
        const roleName = config.catalog[me.role].name;
        if (e.kind === 'infect') notice(`被 #${e.by} 感染 · 你已成为${roleName}`);
        else if (e.kind === 'origin') notice(`初始感染 · ${roleName}`);
        else if (e.kind === 'transform') notice('守卫觉醒 · 双刃可永久淘汰感染者');
        else if (e.kind === 'down') notice(`被击倒 · ${infectionRules.respawn} 秒后复活`);
        else if (e.kind === 'eliminate') notice('已被淘汰 · 本回合无法复活');
        else notice(e.item ? '获得 ' + itemName(e.item) : labels[e.kind]);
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
  function hud(wins, totalRounds) {
    const spec = config.catalog[me.role],
      kit = meData?.kit,
      slot = kit?.slots[kit.slot],
      now = state.time;
    const warm = state.phase === 'warmup',
      final = state.phase === 'finale';
    text('location', config.map.name);
    text(
      'round-time',
      Math.floor(state.remaining / 60) + ':' + String(state.remaining % 60).padStart(2, '0')
    );
    const phaseText =
      '第 ' +
      state.round + (totalRounds ? '/' + totalRounds : '') +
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
    const own = snapshot.players.find(p => p.id === id);
    if (!waiting && own?.reportId) {
      recordPlayers(snapshot, room, own.reportId, 'infection', !roster);
    }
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
      ? '观战中 · ' + (totalRounds && state.round >= totalRounds ? '本场终局' : '下局入场')
      : me.status === 'down'
        ? me.down + ' 秒后复活'
        : me.status === 'out'
          ? '本局已淘汰'
          : '';
    if (warm && !waiting) message = '感染倒计时　' + state.remaining;
    if (state.winner)
      message =
        { survivors: '幸存方获胜', infected: '感染方获胜', draw: '平局' }[state.winner] + ' · 即将换局';
    if (state.winner && state.round === totalRounds) {
      const result = wins.survivors === wins.infected ? '双方战平' : wins.survivors > wins.infected ? '人类获胜' : '感染者获胜';
      message = result + ' · ' + wins.survivors + ' : ' + wins.infected + (wins.draw ? ' · ' + wins.draw + ' 平' : '') + ' · 即将返回大厅';
    }
    banner(message);
    if ($('hud').dataset.side !== spec.base) $('hud').dataset.side = spec.base;
    $('round-time').classList.toggle('danger', !warm && state.remaining <= 20);
    const nearest = state.drops.reduce(
      (min, d) => Math.min(min, Math.hypot(d.x - me.x, d.z - me.z)),
      Infinity
    );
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
    failMatch();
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
  function message(msg) {
    if (msg.type === 'pong' && Number.isFinite(msg.time)) {
      ping = Math.max(0, Math.round(performance.now() - msg.time));
      return;
    }
    if (msg.type === 'chat') return input.chat.receive(msg);
    if (msg.type === 'error' && msg.code === 'CHAT_REJECTED') {
      notice(msg.message);
      return true;
    }
    if (msg.type === 'error') return handleInfectionNotice(msg, shop, notice);
    if (msg.type === 'purchase') {
      shop.result(msg);
      notice('已购买 ' + getWeapon(msg.weapon).name + ' · 剩余 $' + msg.money);
      return;
    }
    if (msg.type === 'welcome') {
      input.setRadio(msg.radio === true);
      ping = null;
      nextPing = 0;
      room = msg.room;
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
        input.start(`房间 ${room} · ${config.map.name} · ${modeLabel}`);
      }
      id = msg.id;

      return;
    }
    if (msg.type !== 'frame') return;
    const next = snapshots.accept(msg.state);
    if (!next) return false;
    connected = true;

    lastFrame = time();
    const prev = state;
    state = next;
    if (!prev) models.prewarm();
    if (lastFrame >= nextPing && canSend()) {
      nextPing = lastFrame + 2;
      sendPacket(snapshots.attach({ type: 'ping', time: performance.now(), rtt: ping }));
    }
    if (!prev || prev.round !== state.round) {
      shop.cancel();
      lastEvent = 0;
      observation.reset();
      models.reset();
      if (input.chat.opened) input.chat.close();
      input.chat.reset();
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
    // A new role may no longer be eligible to call toggleBuy().
    if (!$('buy-menu').hidden && (state.phase !== 'warmup' || waiting || !meData?.buyAllowed || prev?.round !== state.round)) {
      shop.cancel();
      $('buy-menu').hidden = true;
      input.shop(false);
    }
    const key = [state.round, id, me.life, waiting].join('/');
    const movementState = unpackMovementState(meData?.move);
    if (waiting || me.status !== 'alive' || !movementState) predictedBody = null;
    else if (!predictedBody || key !== life) {
      predictedBody = { ...movementState, lifeId: me.life };
      movement.reset(predictedBody);
      movedAt = 0;
    } else {
      movement.reconcile(predictedBody, { movementAck: meData.seq, movementState });
    }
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
    hud(msg.wins, msg.totalRounds);
    const listener = observedPlayer();
    sound.update(state, me, listener === me ? input.angles.yaw : listener.yaw, teamOf, waiting, listener);
    for (const e of state.events || []) {
      if (e.seq <= lastEvent) continue;
      lastEvent = e.seq;
      event(e, listener);
    }
    prediction.reconcile({ shotAck: meData?.seq });
    return true;
  }
  function disconnected() {
    predictedBody = null;
    renderedView = null;
    remotePlayers.clear();
    connected = false;
    shop.cancel();
    prediction.reset();
    input.reset({ keepPointer: true });
  }
  function observedPlayer(players = roster.players) {
    return observation.targetId == null ? me : players.find((p) => p.id === observation.targetId) || me;
  }
  function updateView(now, dt) {
    const t = now / 1000;
    if (!me) {
      const [x, z] = config.map.center;
      camera.position.set(x + 8, 6.4, z + 9.8);
      camera.lookAt(x - 6, 5.3, z - 28);
      camera.fov = 72;
      camera.updateProjectionMatrix();
      return false;
    }
    const observer = waiting || me.status !== 'alive';
    // Render, aim assistance and the server's hit query use the same pose.
    // Predict only the local body. Remote players and spectators retain server poses.
    const players = remotePlayers.samplePoses(performance.now(), roster.players);
    const target = observedPlayer(players);
    const local = !observer && connected && predictedBody && t - lastFrame < 0.3;
    const pose = local ? { ...predictedBody, ...movement.render(predictedBody, (t - movedAt) * tickRate, dt) } : target;
    const eye = eyePosition({ ...pose, crouch: pose.height < 1.6 });
    const dest = new T.Vector3(eye.x, eye.y, eye.z);
    recoil = decayKick(recoil, dt);
    input.motion(dt, !observer && connected, {
      players,
      self: { alive: !observer, id, team: teamOf(me) },
      origin: eye,
      snapshotAge: Math.max(0, (t - lastFrame) * 1000),
      recoil,
    });
    if (local || dest.distanceToSquared(camera.position) > 5) camera.position.copy(dest);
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
    const showWeapon = models.update(
      { ...state, players },
      target,
      dt,
      t,
      aim,
      observer ? 0 : Math.max(0, (meData?.kit?.reload || 0) - state.time),
      !!meData?.kit?.empty
    );
    renderedView = observer || !connected ? null : remotePlayers.reference;
    return showWeapon;
  }
  async function prepare() {
    config = await (
      await fetch(new URL(getStaticRuntime()?.infectionConfigPath || 'config', location.href), {
        signal: entry,
      })
    ).json();
    if (entry.aborted) return;
    $('loading-screen').querySelector('.loading-location').textContent = config.map.name;
    $('loading-screen').querySelector('h1').textContent = config.map.key.toUpperCase();
    radar = radarLayer(config.map.radar);
    document.title = config.map.name + ' · 生化对抗';
    loading(1, '正在准备场景与武器');
    resize();
    window.addEventListener('resize', resize);
    const [, sources] = await Promise.all([
      arena(world, renderer, config.map, touch, entry),
      prepareAssets(config.models, entry),
    ]);
    if (entry.aborted) return;
    sight = raycastWorld;
    const weaponGeometry = new RemoteWeaponGeometry(() => new WeaponWorker());
    models = actors(world, camera, config.catalog, sources, touch, weaponGeometry, gunScene, gunCamera);

    playing = true;
    crosshair.refreshLayout();
    if (!room) await models.preload(weapon);
    if (entry.aborted) return;
    loading(2, '正在加入房间');
  }
  return {
    prepare,
    suspendGraphics() {
      shop.cancel();
      predictedBody = null;
      input.suspend();
    },
    restoreGraphics(reduce) {
      if (reduce) pixelBudget = 691200;
      resize();
      world.traverse(o => { if (o.shadow) o.shadow.needsUpdate = true; });
    },
    message,
    disconnected,
    updateView,
    get playing() {
      return playing;
    },
    send,
    dispose,
    stop,
    get touch() {
      return touch;
    },
  };
}
