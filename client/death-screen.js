import { WEAPONS, normalizeWeapon } from '../shared/weapons.js';
import { getEquipment } from '../shared/equipment.js';
import { uiIconUrl, weaponIconId, knifeDisplayName } from './ui-icons.js';
import { canWatchBomb } from './match-view.js';
import { shortcutHint } from './match-shortcuts.js';

// References: Valve's Spectator UI (2012-08-30) describes staying in the match
// with player identity, weapon and team status visible while observing.
// https://blog.counter-strike.net/2012/08/4839/
// https://help.steampowered.com/en/faqs/view/0E82-09BC-324C-CB12
// This is our presentation of that flow, not a pixel copy of a CS2 death panel.
const numeric = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const remaining = (value, elapsed) => Math.max(0, numeric(value) - Math.max(0, numeric(elapsed)));
const label = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 80) : fallback;

export function describeDeath(snapshot, self, { event = null, elapsed = 0, spectating = null } = {}) {
  if (!snapshot || !self || self.alive !== false) return { visible: false };
  const players = Array.isArray(snapshot.players) ? snapshot.players : [];
  const kill = event?.type === 'kill' && event.victimId === self.id ? event : null;
  const killer = kill ? players.find(player => player.id === kill.killerId) : null;
  const teammates = players.filter(player => player.id !== self.id && player.team === self.team && player.alive);
  const watched = spectating?.alive && spectating.team === self.team && spectating.id !== self.id ? spectating : null;
  const mode = snapshot.mode === 'defuse' ? 'defuse' : 'deathmatch';
  const round = snapshot.round || {};
  const seconds = mode === 'deathmatch' ? remaining(self.respawnIn, elapsed) : remaining(round.timeLeft, elapsed);
  const weapon = kill ? normalizeWeapon(kill.weapon) : '';
  const weaponSkin = kill?.weaponSkin || (weapon === 'knife' && killer?.weapon === 'knife' ? killer.skinId : null);
  const resolvedWeaponIcon = weapon ? weaponIconId(weapon, weaponSkin, killer?.team) : '';
  const weaponName = weapon === 'knife'
    ? knifeDisplayName(weaponSkin, killer?.team)
    : WEAPONS[weapon]?.name || getEquipment(weapon)?.name || ({ bomb: 'C4 爆炸', c4: 'C4 爆炸', world: '环境伤害' })[weapon] || (kill ? '其他伤害' : '');
  let statusTitle, statusDetail, observedWeapon = '', observedWeaponIcon = '', observedHealth = null, clock = '', clockLabel = '';
  if (round.phase==='matchEnded'||snapshot.match?.status==='ended') {
    statusTitle='比赛结束';statusDetail='返回大厅，创建或加入下一场比赛';
  } else if (mode === 'deathmatch') {
    statusTitle = seconds > 0 ? '自动重生' : '正在重生';
    statusDetail = '重生后自动回到战斗';
    clock = seconds > 0 ? String(Math.ceil(seconds)) : '…';
    clockLabel = seconds > 0 ? '秒后' : '请稍候';
  } else if (round.phase === 'ended') {
    statusTitle = '下一回合即将开始';
    statusDetail = round.winner === 'CT' ? '防守方 CT 获胜' : round.winner === 'T' ? '进攻方 T 获胜' : '本回合结束';
    clock = String(Math.ceil(seconds)); clockLabel = '秒后';
  } else if (round.phase === 'waiting') {
    statusTitle = '等待双方玩家';
    statusDetail = '双方就绪后开始新回合';
  } else {
    statusTitle = watched ? `正在观战 ${label(watched.name, '队友')}` : canWatchBomb(self,snapshot)?'正在观战 C4':'等待下一回合';
    statusDetail = teammates.length ? `己方 ${teammates.length} 人存活 · 对局仍在继续` : '己方无人存活 · 等待回合结算';
    if (watched) {
      const held = normalizeWeapon(watched.weapon);
      observedHealth = Math.max(0, Math.ceil(numeric(watched.health)));
      if (watched.weapon) {
        observedWeapon = held === 'knife' ? knifeDisplayName(watched.skinId, watched.team) : WEAPONS[held]?.name || getEquipment(held)?.name || '';
        if (observedWeapon) observedWeaponIcon = weaponIconId(held, watched.skinId, watched.team);
      }
      statusDetail = `己方 ${teammates.length} 人存活 · 生命 ${observedHealth}${observedWeapon ? ` · ${observedWeapon}` : ''}`;
    } else if(canWatchBomb(self,snapshot)) {
      statusDetail='己方无人存活 · 炸弹已安装';clock=String(Math.ceil(remaining(snapshot.bomb.remaining,elapsed)));clockLabel='爆炸倒计时';
    }
  }
  return {
    visible: true, mode, hasKill: !!kill,
    killerName: kill ? label(killer?.name || kill.killerName, kill.killerId ? '对手' : '环境') : '你已阵亡',
    killerTeam: killer?.team === 'CT' || killer?.team === 'T' ? killer.team : '',
    weaponName, weaponId: weapon, weaponIconId: resolvedWeaponIcon, headshot: !!kill?.headshot,
    statusTitle, statusDetail, seconds, clock, clockLabel,
    teamAlive: teammates.length, observedName: watched ? label(watched.name, '队友') : '',
    observedHealth, observedWeapon, observedWeaponIcon,
  };
}

export class DeathScreen {
  constructor(container) {
    this.container = container;
    this.eventRecord = null;
    this.room = null;
    this.deaths = null;
    this.visible = false;
    if (!container?.ownerDocument) return;
    const element = container.ownerDocument.createElement('div');
    element.id = 'death-screen'; element.hidden = true;
    element.innerHTML = `<div class="death-screen-shade" aria-hidden="true"></div>
      <section class="death-screen-card" aria-label="阵亡信息">
        <div class="death-screen-mark" aria-hidden="true"><img src="${uiIconUrl('death')}" alt=""></div>
        <div class="death-screen-kill"><small class="death-screen-eyebrow">你已阵亡</small><b class="death-screen-killer"></b><div class="death-screen-weapon"><img class="death-weapon-icon" alt=""><span></span><em hidden><img src="${uiIconUrl('headshot')}" alt="爆头"></em></div></div>
        <div class="death-screen-status">
          <b></b><span class="death-screen-detail"></span>
          <div class="death-screen-stats" hidden>
            <span class="death-stat"><img data-stat-icon="team" alt=""> <span data-stat="team"></span>存活</span>
            <span class="death-stat"><img src="${uiIconUrl('health')}" alt="生命"> <span data-stat="health"></span></span>
            <span class="death-stat death-stat-weapon"><img data-stat-icon="weapon" alt=""> <span data-stat="weapon"></span></span>
          </div>
          <div class="death-screen-keys"></div>
        </div>
        <div class="death-screen-clock" aria-live="off"><strong></strong><span></span></div>
      </section><span class="death-screen-announcement" role="status" aria-live="polite"></span>`;
    this.element = element;
    this.parts = Object.fromEntries(['eyebrow', 'killer', 'weapon', 'status', 'detail', 'stats', 'keys', 'clock', 'announcement'].map(name => [name, element.querySelector(`.death-screen-${name}`)]));
    this.stats = Object.fromEntries(Array.from(this.parts.stats.querySelectorAll('[data-stat]'), node => [node.dataset.stat, node]));
    this.statIcons = Object.fromEntries(Array.from(this.parts.stats.querySelectorAll('[data-stat-icon]'), node => [node.dataset.statIcon, node]));
    container.appendChild(element);
  }

  event(event, snapshot, myId) {
    if (event?.type !== 'kill' || event.victimId !== myId) return;
    const victim = snapshot?.players?.find(player => player.id === myId);
    this.eventRecord = { type: 'kill', victimId: event.victimId, killerId: event.killerId,
      killerName: event.killerName, weapon: event.weapon, weaponSkin: event.weaponSkin || null, headshot: !!event.headshot };
    this.room = snapshot?.room || null;
    this.deaths = victim?.deaths ?? null;
  }

  update(snapshot, self, { elapsed = 0, spectating = null, interactKey='E',canTakeBot=false,touch=false, scoreboardKey = 'Tab', menuKey = 'Esc', nextSpectatorKey = '左键', previousSpectatorKey = '右键' } = {}) {
    if (!this.element) return;
    if (!self || self.alive || (this.room && this.room !== snapshot?.room) ||
      (this.deaths != null && self.deaths != null && this.deaths !== self.deaths)) this.eventRecord = null;
    this.room = snapshot?.room || null;
    this.deaths = self?.deaths ?? null;
    const state = describeDeath(snapshot, self, { event: this.eventRecord, elapsed, spectating });
    this.state = state;
    this.element.hidden = !state.visible;
    this.container.classList.toggle('is-dead', state.visible);
    if (!state.visible) { this.visible = false; this.setText(this.parts.announcement, ''); return; }
    const write = (node, value) => this.setText(node, value);
    write(this.parts.eyebrow, state.hasKill ? '击杀你的玩家' : '本回合');
    write(this.parts.killer, state.killerName);
    this.parts.killer.dataset.team = state.killerTeam;
    write(this.parts.weapon.querySelector('span'), state.weaponName);
    const iconKey=state.weaponIconId||state.weaponId;
    const weaponIcon=this.parts.weapon.querySelector('.death-weapon-icon');if(weaponIcon.dataset.weapon!==iconKey){weaponIcon.dataset.weapon=iconKey;weaponIcon.src=uiIconUrl(iconKey);weaponIcon.alt=state.weaponName;}
    this.parts.weapon.querySelector('em').hidden = !state.headshot;
    this.parts.weapon.hidden = !state.weaponName;
    write(this.parts.status.querySelector('b'), state.statusTitle);
    const observing = Boolean(state.observedName);
    this.parts.detail.hidden = observing;
    this.parts.stats.hidden = !observing;
    if (observing) {
      write(this.stats.team, `${state.teamAlive} 人`);
      write(this.stats.health, state.observedHealth);
      write(this.stats.weapon, state.observedWeapon);
      this.stats.weapon.parentElement.hidden = !state.observedWeapon;
      for (const [stat,id] of [['team',self.team],['weapon',state.observedWeaponIcon]]) {
        const icon = this.statIcons[stat];
        if (id && icon.dataset.icon !== id) { icon.dataset.icon = id; icon.src = uiIconUrl(id); }
      }
    } else write(this.parts.detail, state.statusDetail);
    this.updateShortcuts({observing,touch,canTakeBot,interactKey,nextSpectatorKey,previousSpectatorKey,scoreboardKey,menuKey});
    write(this.parts.clock.querySelector('strong'), state.clock);
    write(this.parts.clock.querySelector('span'), state.clockLabel);
    this.parts.clock.hidden = !state.clock;
    if (!this.visible) write(this.parts.announcement, `你已阵亡。${state.hasKill ? `${state.killerName}使用${state.weaponName}${state.headshot ? '爆头' : ''}击杀了你。` : ''}${state.statusTitle}。`);
    this.visible = true;
  }

  updateShortcuts({observing,touch,canTakeBot,interactKey,nextSpectatorKey,previousSpectatorKey,scoreboardKey,menuKey}) {
    if (touch) {
      this.keysSignature = null;
      this.setText(this.parts.keys, observing ? (canTakeBot ? '右下角可控制人机' : '右下角切换观战队友') : '');
    } else {
      const bindings = observing
        ? [[canTakeBot ? interactKey : '', '控制人机'], [nextSpectatorKey,'下一位'], [previousSpectatorKey,'上一位'], [scoreboardKey,'战况']]
        : [[scoreboardKey,'战况'], [menuKey,'菜单']];
      const signature = JSON.stringify(bindings);
      if (signature !== this.keysSignature) {
        this.keysSignature = signature;
        this.parts.keys.replaceChildren(...bindings.map(([key,action]) => shortcutHint(key,action)).filter(Boolean));
      }
    }
    this.parts.keys.hidden = !this.parts.keys.textContent;
  }

  setText(node, value) { if (node && node.textContent !== String(value ?? '')) node.textContent = String(value ?? ''); }
  reset() {
    this.eventRecord = null; this.room = null; this.deaths = null; this.visible = false; this.state = { visible: false };
    if (this.element) this.element.hidden = true;
    this.container?.classList.remove('is-dead');
    this.setText(this.parts?.announcement, '');
  }
  dispose() { this.reset(); this.element?.remove(); this.element = null; }
}
