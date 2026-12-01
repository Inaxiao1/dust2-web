import {renderMatchRadar} from './match-radar.js';
import { MAP } from '../shared/map-data.js';
import {legacyBombSiteAt} from '../shared/bomb-zones.js';
import { UTILITY_IDS, EQUIPMENT } from '../shared/equipment.js';
import { getWeapon } from '../shared/weapons.js';
import { getSkin } from '../shared/skins.js';
import { STARTER_SKINS } from '../shared/progression.js';
import { AGENT_ASSETS } from '../shared/agent-assets.js';
import { uiIcon, uiIconUrl, weaponIconId, knifeDisplayName } from './ui-icons.js';
import {imageAssetURL} from './image-asset-url.js';
import { DeathScreen } from './death-screen.js';
import './death-screen.css';
import {KillCards} from './kill-cards.js';
import './kill-cards.css';
import {HudLoadout} from './hud-loadout.js';
import {keycap, shortcutHint} from './match-shortcuts.js';

const TEAM_COLORS = { CT: '#6f9ce6', T: '#eabe54' };
const now = () => performance.now();
const number = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.max(min, Math.min(max, number(value)));
const distance = (a, b) => Math.hypot(number(a?.x) - number(b?.x), number(a?.y) - number(b?.y), number(a?.z) - number(b?.z));
const clockText = seconds => {
  const value = Math.max(0, Math.ceil(number(seconds)));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};

export class HUD {
  constructor() {
    this.elements = Object.fromEntries([
      'score-ct', 'score-t', 'mode-label', 'round-time', 'round-state',
      'network-status', 'kill-feed', 'toast', 'hitmarker', 'damage-vignette',
      'center-message', 'interact-prompt', 'interact-text', 'health', 'armor', 'money',
      'slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'ammo', 'reserve', 'reload-label',
      'board-room', 'score-body', 'hit-damage',
      'kill-confirm', 'kill-title', 'kill-victim', 'kill-weapon', 'kill-combo',
      'team-roster-ct', 'team-roster-t', 'board-match-state',
    ].map(id => [id, document.getElementById(id)]));
    this.utilityBelt=document.createElement('div');this.utilityBelt.className='utility-belt';document.querySelector('#hud .bottom-right')?.append(this.utilityBelt);
    this.radar = document.getElementById('radar');
    this.context = this.radar?.getContext('2d');
    this.interactFill = this.elements['interact-prompt']?.querySelector('.interact-track i');
    this.interactTrack = this.elements['interact-prompt']?.querySelector('.interact-track');
    this.messageTitle = this.elements['center-message']?.querySelector('.round-callout-title');
    this.messageBody = this.elements['center-message']?.querySelector('.round-callout-details');
    this.countdown = this.elements['center-message']?.querySelector('.round-countdown');
    this.countdownValue = document.createElement('strong');
    this.countdown?.append(uiIcon('timer'), this.countdownValue, '秒后开始');
    this.revealed = new Map();
    this.seenEvents = new Set();
    this.feed = [];
    this.myId = null;
    this.deathScreen = new DeathScreen(document.getElementById('hud'));
    this.killCards = new KillCards(document.getElementById('hud'));
    this.loadout = new HudLoadout(document.getElementById('hud'));
    this.armorDisplay = document.createElement('div');this.armorDisplay.className='hud-armor';
    this.armorStat=document.createElement('div');this.armorStat.className='hud-armor-stat';
    this.armorIcon=uiIcon('hudArmor');this.armorValue=document.createElement('span');
    this.armorStat.append(this.armorIcon,this.armorValue);
    this.kitIcon=uiIcon('defusekit','拆弹工具');this.kitIcon.classList.add('hud-defusekit');this.armorDisplay.append(this.kitIcon,this.armorStat);
    document.querySelector('.health-stat')?.append(this.armorDisplay);
    this.snapshotTime = null;
    this.receivedAt = now();
    this.lastRadar = -Infinity;
    this.lastBoard = -Infinity;
    this.boardKey = '';
    this.radarImage = new Image();
    this.radarImage.onload = () => {
      this.radarReady = true;
      this.lastRadar = -Infinity;
    };
    // Keep nested deployments such as /dust2/ on their own asset path.
    const radarPath = String(MAP.overview?.image || 'assets/valve-dust2/de_dust2_radar_psd.png').replace(/^\/+/, '');
    this.radarImage.src = imageAssetURL(new URL(radarPath, document.baseURI).href);
  }

  text(id, value) {
    const element = this.elements[id];
    const content = String(value ?? '');
    if (element && element.textContent !== content) element.textContent = content;
  }

  update(snapshot, self, { ping = 0, fps = 0, transport = null, spectating = null, equippedSkins = null, slotShortcuts = ['1','2','3','4','5'], buyKey='B', fireKey='鼠标左键', interactKey='E',canTakeBot=false,touch=false, scoreboardKey = 'Tab', menuKey = 'Esc', nextSpectatorKey = '左键', previousSpectatorKey = '右键' } = {}) {
    if (!snapshot || !self) return;
    const time = now();
    if (this.snapshotTime !== snapshot.time || this.lastSnapshot?.room !== snapshot.room) {
      if (this.lastSnapshot && this.lastSnapshot.room !== snapshot.room) {
        this.revealed.clear();
        this.seenEvents.clear();
        for (const entry of this.feed) { clearTimeout(entry.timer); entry.node.remove(); }
        this.feed = [];
      }
      this.snapshotTime = snapshot.time;
      this.receivedAt = time;
    }
    this.lastSnapshot = snapshot;
    this.lastSelf = self;
    this.myId = self.id;
    this.killCards.update(snapshot,self);
    this.loadout.update(self, equippedSkins, slotShortcuts);
    const elapsed = Math.max(0, (time - this.receivedAt) / 1000);
    this.deathScreen.update(snapshot, self, { elapsed, spectating, interactKey,canTakeBot,touch,scoreboardKey, menuKey, nextSpectatorKey, previousSpectatorKey });
    const round = snapshot.round || {};
    const bomb = snapshot.bomb || {};
    const mode = snapshot.mode === 'defuse' ? 'defuse' : 'deathmatch';
    const weapon = EQUIPMENT[self.weapon] || getWeapon(self.weapon || 'pistol');
    document.getElementById('hud')?.setAttribute('data-team',self.team);

    this.text('score-ct', number(snapshot.scores?.CT));
    this.text('score-t', number(snapshot.scores?.T));
    this.text('mode-label', mode === 'defuse' ? '经典爆破' : '团队死斗');
    this.text('board-room', `${snapshot.room === 'LOCAL' ? '本地人机' : (snapshot.room || '')} · ${mode === 'defuse' ? '经典爆破' : '团队死斗'}`);
    const linkTag = transport === 'LOCAL' ? ' · 本地' : transport === 'WS' ? ' · WS' : '';
    this.text('network-status', `${Math.round(clamp(ping, 0, 9999))} ms${linkTag} · ${Math.round(clamp(fps, 0, 999))} FPS`);
    const network = this.elements['network-status'];
    if (network) network.style.color = time - this.receivedAt > 2500 ? '#f09b83' : '';
    this.text('health', Math.ceil(clamp(self.health, 0, 999)));
    const hud=document.getElementById('hud');
    if(hud){hud.style.setProperty('--health-ratio',String(clamp(self.health,0,100)/100));hud.style.setProperty('--ammo-ratio',String(weapon.magazine?clamp(number(self.ammo)/weapon.magazine,0,1):0));hud.dataset.lowHealth=String(self.alive&&number(self.health)<=25);hud.dataset.phase=snapshot.round?.phase||'waiting';hud.dataset.bombPlanted=String(snapshot.bomb?.state==='planted');hud.dataset.ammoVisible=String(weapon.slot<3);}
    this.text('armor', `护甲 ${Math.round(clamp(self.armor, 0, 999))}${self.helmet?' · 头盔':''}${self.defuseKit?' · 拆弹器':''}`);
    this.armorValue.textContent=String(Math.round(clamp(self.armor,0,999)));this.armorDisplay.setAttribute('aria-label',this.elements.armor?.textContent||'');
    if(this.armorHelmet!==!!self.helmet){this.armorHelmet=!!self.helmet;this.armorIcon.src=uiIconUrl(self.helmet?'hudHelmet':'hudArmor');}
    this.kitIcon.hidden=!self.defuseKit;
    this.text('money', `$ ${Math.max(0, Math.round(number(self.money))).toLocaleString('en-US')}`);
    const fallbackSkinId = (self.weapon === 'knife' ? equippedSkins?.knife : equippedSkins?.[self.weapon]) || STARTER_SKINS[self.weapon];
    const heldSkin = getSkin(self.skinId || fallbackSkinId);
    const knifeName = self.weapon === 'knife' ? knifeDisplayName(heldSkin?.id, self.team) : weapon.name;
    const slotLabels = ['主武器','手枪',self.weapon === 'knife' ? knifeName : '近战武器','投掷物','C4'];
    const slotLabelKey = JSON.stringify([slotLabels,slotShortcuts]);
    if (slotLabelKey !== this.slotLabelKey) {
      this.slotLabelKey = slotLabelKey;
      for (let slot=1; slot<=5; slot++) {
        const node = this.elements[`slot${slot}`], key = keycap(slotShortcuts[slot-1]);
        node?.replaceChildren(...(key ? [key, slotLabels[slot-1]] : [slotLabels[slot-1]]));
      }
    }
    const activeIconId = weaponIconId(self.weapon, heldSkin?.id, self.team);
    const silhouette = document.getElementById('active-weapon-icon');
    if (silhouette && this.iconWeapon !== `${self.weapon}:${activeIconId}`) {
      this.iconWeapon = `${self.weapon}:${activeIconId}`;
      silhouette.replaceChildren(uiIcon(activeIconId, knifeName));
    }
    this.text('ammo', [3,5].includes(weapon.slot) ? '—' : Math.max(0, Math.floor(number(self.ammo))));
    this.text('reserve', [3,5].includes(weapon.slot) ? '—' : self.reserveAmmoAsClips ? `${Math.max(0,Math.floor(number(self.reserveClips)))} 匣` : Math.max(0, Math.floor(number(self.reserve))));
    if(this.elements.slot5)this.elements.slot5.hidden=!self.hasBomb;
    for (let slot = 1; slot <= 5; slot++) {
      this.elements[`slot${slot}`]?.classList.toggle('selected', number(self.slot, weapon.slot) === slot);
    }
    const utilityKey=JSON.stringify([self.utilityCounts,self.weapon]);if(this.utilityKey!==utilityKey){this.utilityKey=utilityKey;this.utilityBelt.replaceChildren(...UTILITY_IDS.filter(id=>(self.utilityCounts?.[id]||0)>0).map(id=>{const el=document.createElement('span');el.className=self.weapon===id?'selected':'';el.append(uiIcon(id,EQUIPMENT[id].name),document.createTextNode(String(self.utilityCounts[id])));return el;}));}
    const reload = Math.max(0, number(self.reloadRemaining) - elapsed);
    const protection = Math.max(0, number(self.spawnProtectionRemaining) - elapsed);
    this.text('reload-label', reload > 0 ? `正在换弹 ${reload.toFixed(1)} s` :
      protection > 0 && self.alive ? `重生保护 ${protection.toFixed(1)} s` : '');

    const roundLeft = Math.max(0, number(round.timeLeft) - elapsed);
    const bombLeft = Math.max(0, number(bomb.remaining) - elapsed);
    const match = snapshot.match || {};
    const winTarget = number(match.winTarget, mode === 'deathmatch' ? 100 : 13);
    const expiresAt = number(match.expiresAt, 0);
    const roomLeft = expiresAt > 0 ? Math.max(0, (expiresAt - number(snapshot.time)) / 1000 - elapsed) : null;
    this.text('round-time', round.phase === 'matchEnded' ? '结束' : bomb.state === 'planted' ? clockText(bombLeft) : mode === 'deathmatch' ? (roomLeft !== null ? clockText(roomLeft) : String(winTarget)) : round.phase === 'waiting' ? '—' : clockText(roundLeft));
    if (this.elements['round-time']) {
      this.elements['round-time'].style.color = bomb.state === 'planted' ? '#ffb28c'
        : (mode === 'deathmatch' && roomLeft !== null && roomLeft <= 30) ? '#ff7c6e'
          : (mode === 'deathmatch' && roomLeft !== null && roomLeft <= 120) ? '#ffd384' : '';
    }
    const roomTag = roomLeft !== null && roomLeft <= 60 ? ` · 房间剩余 ${clockText(roomLeft)}` : '';
    this.text('round-state', bomb.state === 'planted' ? `${bomb.site ? bomb.site + ' 区 · ' : ''}C4 已安装` :
      round.phase === 'matchEnded' ? '比赛结束' : mode === 'deathmatch' ? `目标 ${winTarget} 击杀` :
      round.phase === 'waiting' || round.phase === 'freeze' ? `先胜 ${winTarget} 回合${roomTag}` :
      round.phase === 'ended' ? `下一回合即将开始${roomTag}` : `第 ${number(round.number, 1)} 回合${roomTag}`);
    if (this.elements['round-state']) {
      this.elements['round-state'].style.color = mode === 'defuse' && bomb.state !== 'planted' && roomLeft !== null && roomLeft <= 60 ? '#ffd384' : '';
    }

    this.updateRoundPrompt(mode, round, roundLeft, self, buyKey, touch);
    this.updateInteraction(snapshot, self, interactKey, fireKey, touch);
    if (time - this.lastBoard >= 250) { this.updateScoreboard(snapshot, self, roomLeft); this.updateRosters(snapshot,self); this.lastBoard = time; }
    this.pruneFeed(time);
  }

  updateRoundPrompt(mode, round, remaining, self, buyKey, touch) {
    const panel = this.elements['center-message'];
    if (!panel) return;
    const waiting = mode === 'defuse' && round.phase === 'waiting';
    const freeze = round.phase === 'freeze';
    panel.hidden = !waiting && !freeze;
    if (panel.hidden) return;
    const title = waiting ? '等待双方就位' : `第 ${number(round.number, 1)} 回合`;
    if (this.messageTitle.textContent !== title) this.messageTitle.textContent = title;
    this.countdown.hidden = !freeze;
    const seconds = String(Math.ceil(remaining));
    if (freeze && this.countdownValue.textContent !== seconds) this.countdownValue.textContent = seconds;

    const detailsKey = [waiting, self.alive, self.hasBomb, buyKey, touch].join('|');
    if (this.roundDetailsKey === detailsKey) return;
    this.roundDetailsKey = detailsKey;
    this.messageBody.replaceChildren();
    if (waiting) {
      this.messageBody.textContent = '双方有玩家后自动开始';
    } else if (self.alive) {
      const buy = touch ? '点按「商店」购买装备' : shortcutHint(buyKey, '购买装备');
      if (buy) this.messageBody.append(buy);
      if (self.hasBomb) {
        const carrier = document.createElement('span');
        carrier.className = 'round-carrier';
        carrier.append(uiIcon('c4'), '你携带 C4');
        this.messageBody.append(carrier);
      }
    }
  }

  updateInteraction(snapshot, self, interactKey, fireKey, touch) {
    const prompt = this.elements['interact-prompt'];
    if (!prompt) return;
    const bomb = snapshot.bomb || {};
    let title = '', detail = '', icon = 'c4', hold = '', progress = 0, showTrack = false;
    if (self.alive && snapshot.mode === 'defuse' && snapshot.round?.phase === 'live') {
      const site = self.plantSite!==undefined?self.plantSite:self.grounded!==false?legacyBombSiteAt(MAP,self):null;
      if (bomb.actorId === self.id && bomb.action) {
        const planting = bomb.action === 'plant';
        hold = planting ? '安装' : '拆除';
        icon = planting ? 'c4' : 'defusekit';
        title = planting ? '正在安装 C4' : '正在拆除 C4';
        detail = '保持静止';
        progress = clamp(bomb.progress, 0, 1); showTrack = true;
      } else if (bomb.state === 'planted' && self.team === 'CT' && distance(self, bomb) < 2.8) {
        icon = 'defusekit';
        if (bomb.action === 'defuse' && bomb.actorId) {
          title = '队友正在拆除 C4';
          progress = clamp(bomb.progress, 0, 1); showTrack = true;
        } else {
          title = '拆除 C4'; hold = '拆除';
          detail = `保持静止 ${self.defuseKit ? 5 : 10} 秒`;
        }
      } else if (bomb.state === 'carried' && (bomb.carrierId === self.id || self.hasBomb) && site) {
        title = `${site} 区安装 C4`; hold = '安装'; detail = '保持静止';
      } else if (bomb.state === 'dropped' && self.team === 'T' && distance(self, bomb) < 4) {
        title = '靠近拾取 C4';
      }
    }
    prompt.hidden = !title;
    if (!title) return;
    const altKey = hold === '安装' && self.weapon === 'c4' ? fireKey : '';
    const promptKey = [title, detail, interactKey, altKey, touch].join('|');
    if (this.interactionKey !== promptKey) {
      this.interactionKey = promptKey;
      const heading = document.createElement('strong');
      heading.append(uiIcon(icon), title);
      const content = this.elements['interact-text'];
      content.replaceChildren(heading);
      if (hold) {
        const action = document.createElement('span');
        action.className = 'interaction-action';
        if (touch) action.textContent = `按住「${hold}」`;
        else {
          const keys = [...new Set([interactKey, altKey])].map(keycap).filter(Boolean);
          if (keys.length) {
            action.append('按住', keys[0]);
            if (keys[1]) action.append('或', keys[1]);
          } else action.textContent = '请先在设置中绑定操作键';
        }
        content.append(action);
      }
      if (detail) {
        const note = document.createElement('span'); note.textContent = detail;
        content.append(note);
      }
    }
    if (this.interactFill) this.interactFill.style.width = `${progress * 100}%`;
    if (this.interactTrack) this.interactTrack.hidden = !showTrack;
  }

  updateScoreboard(snapshot, self, roomLeft = null) {
    const body = this.elements['score-body'];
    if (!body) return;
    const match = snapshot.match || {};
    const dm = snapshot.mode === 'deathmatch';
    const wt = number(match.winTarget, dm ? 100 : 13);
    const regTarget = number(match.regulationWinTarget, wt);
    const remText = roomLeft !== null && match.status !== 'ended' ? ` · 房间剩余 ${clockText(roomLeft)}` : '';
    this.text('board-match-state', match.status === 'ended'
      ? '比赛结束'
      : dm
        ? `团队死斗 · 目标 ${wt} 次击杀${remText}`
        : match.period === 'overtime'
          ? `加时赛 ${number(match.overtimeNumber, 1)} · 当前目标 ${wt} 回合${remText}`
          : `竞技爆破 · 率先 ${regTarget} 回合 · ${number(match.roundsPlayed)} 回合已结束${remText}`);
    const players = [...(snapshot.players || [])].sort((a, b) =>
      Number(b.team === self.team) - Number(a.team === self.team) || String(a.team).localeCompare(String(b.team)) || number(b.kills) - number(a.kills) || number(a.deaths) - number(b.deaths));
    const key = JSON.stringify([self.id,snapshot.scores,snapshot.match, ...players.map(p => [p.id, p.name, p.team, p.bot, p.alive, p.kills, p.deaths, p.assists, p.headshots, p.money,p.botBuy])]);
    if (key === this.boardKey) return;
    this.boardKey = key;
    const fragment = document.createDocumentFragment();
    let currentTeam;
    for (const player of players) {
      if(player.team!==currentTeam){currentTeam=player.team;const row=document.createElement('tr');row.className='board-team';row.dataset.team=currentTeam;const cell=document.createElement('td');cell.colSpan=6;const title=document.createElement('b');title.textContent=currentTeam==='CT'?'反恐精英':'恐怖分子';const count=document.createElement('span');count.textContent=`${players.filter(p=>p.team===currentTeam&&p.alive).length} 人存活${snapshot.mode==='defuse'&&currentTeam===self.team&&player.botBuy?' · 人机 '+player.botBuy:''}`;const score=document.createElement('strong');score.textContent=String(number(snapshot.scores?.[currentTeam]));cell.append(uiIcon(currentTeam),title,count,score);row.append(cell);fragment.append(row);}
      const row = document.createElement('tr');
      if (player.id === self.id) row.classList.add('own');
      row.style.color = TEAM_COLORS[player.team] || '#ddd';
      row.classList.toggle('dead',!player.alive);
      const values = [
        `${player.bot ? 'BOT ' : ''}${player.name || '玩家'}${player.id === self.id ? ' · 你' : ''}`,
        number(player.kills), number(player.deaths), number(player.assists),number(player.headshots),
        `$${Math.max(0,number(player.money)).toLocaleString('en-US')}`,
      ];
      for (const [i,value] of values.entries()) { const cell = document.createElement('td');if(i===0){cell.append(uiIcon(player.alive?player.team:'death'));const name=document.createElement('span');name.textContent=String(value);cell.append(name);}else cell.textContent = String(value); row.appendChild(cell); }
      fragment.appendChild(row);
    }
    body.replaceChildren(fragment);
  }

  updateRosters(snapshot,self) {
    const players = snapshot.players || [];
    const key = JSON.stringify([self.id,...players.map(p=>[p.id,p.name,p.team,p.alive,p.agentId,p.hasBomb,p.health])]);
    if (key===this.rosterKey) return;
    this.rosterKey=key;
    for (const team of ['CT','T']) {
      const host=this.elements[`team-roster-${team.toLowerCase()}`];
      if (!host) continue;
      const roster=players.filter(p=>p.team===team);
      const cards=Array.from({length:Math.max(5,roster.length)},(_,i)=>{
        const p=roster[i], card=document.createElement('div');
        card.className=`roster-player${p?'':' empty'}${p&&!p.alive?' dead':''}${p?.id===self.id?' self':''}`;
        card.dataset.team=team;
        if (!p) {
          card.append(uiIcon(team));
          card.title='空位';
          return card;
        }
        const name=p.name||'玩家';
        card.title=`${name} · ${p.alive?'存活':'阵亡'}`;
        const assetPreview=AGENT_ASSETS[p.agentId]?.preview, preview=typeof assetPreview==='string'?assetPreview:assetPreview?.file;
        if (preview) {
          const image=document.createElement('img');
          image.src=imageAssetURL(preview);image.alt='';image.className='roster-portrait';
          card.append(image);
        } else card.append(uiIcon(team));
        if (!p.alive) card.append(uiIcon('death','阵亡','roster-death'));
        const label=document.createElement('span');
        const botName=p.bot&&name.match(/^(.*?)\s+(BOT\s+\d+)$/);
        if (botName) label.append(botName[1],document.createElement('br'),botName[2]);
        else label.textContent=name;
        const health=document.createElement('i');
        health.style.width=`${p.alive?(p.team===self.team?clamp(p.health,0,100):100):0}%`;
        card.append(label,health);
        if (p.hasBomb&&p.team===self.team) card.append(uiIcon('c4','携带炸弹','roster-bomb'));
        return card;
      });
      host.replaceChildren(...cards);
    }
  }

  radarFrame(snapshot,viewer,focus,time,bombCamera,rotate){
    if(!this.context||!viewer||!snapshot)return;
    const turning=focus.yaw!==this.lastRadarYaw;
    if(time-this.lastRadar<(turning?1000/60:1000/30)-.5)return;
    this.lastRadar=time;this.lastRadarYaw=focus.yaw;
    renderMatchRadar({canvas:this.radar,ctx:this.context,map:MAP,image:this.radarReady?this.radarImage:null,
      snapshot,viewer,focus,time,rotate,receivedAt:this.receivedAt,revealed:this.revealed,bombCamera});
  }

  event(event, snapshot = this.lastSnapshot, myId = this.myId) {
    if (!event || (event.id != null && this.seenEvents.has(event.id))) return;
    if (event.id != null) {
      this.seenEvents.add(event.id);
      if (this.seenEvents.size > 512) this.seenEvents.delete(this.seenEvents.values().next().value);
    }
    this.deathScreen.event(event, snapshot, myId);
    const players = snapshot?.players || [];
    const me = players.find(player => player.id === myId) || this.lastSelf;
    const find = id => players.find(player => player.id === id);
    if (event.type === 'shot') {
      const shooter = find(event.shooterId);
      const origin = event.origin || shooter;
      if (me && shooter && origin && shooter.team !== me.team) this.revealed.set(shooter.id, { x: number(origin.x), z: number(origin.z), until: now() + 1400 });
    } else if (event.type === 'hit') {
      if (event.shooterId === myId) this.hit(event.headshot, event.damage);
      if (event.targetId === myId) this.damage();
    } else if (event.type === 'kill') {
      const killer = find(event.killerId), victim = find(event.victimId);
      if (event.killerId === myId && event.victimId !== myId&&event.credited!==false) this.confirmKill(event, victim,snapshot);
      const ownAssist=event.assisterId===(me?.controllerId||myId);if(ownAssist)this.confirmAssist(event);
      if (event.victimId === myId) this.combo = 0;
      const node = document.createElement('div');
      node.className = `kill-entry${ownAssist?' own assister':''}${event.killerId === myId ? ' own killer' : ''}${event.victimId === myId?' victim':''}`;
      const killerLabel = document.createElement('span');
      killerLabel.textContent = event.weapon === 'c4' && !event.killerId
        ? 'C4'
        : event.killerName || killer?.name || (event.killerId ? '玩家' : '环境');
      killerLabel.style.color = TEAM_COLORS[killer?.team] || '#d2d8cc';
      const killKnifeSkin = event.weapon === 'knife' ? (event.weaponSkin || (killer?.weapon === 'knife' ? killer.skinId : null)) : null;
      const killIcon = weaponIconId(event.weapon, killKnifeSkin, killer?.team);
      const killWeaponTitle = event.weapon === 'world' ? '环境伤害' : event.weapon === 'knife' ? knifeDisplayName(killKnifeSkin, killer?.team) : (EQUIPMENT[event.weapon] || getWeapon(event.weapon)).name;
      const weaponLabel = uiIcon(killIcon, killWeaponTitle, 'kill-weapon-icon');
      const victimLabel = document.createElement('span');
      victimLabel.textContent = victim?.name || event.victimName || '玩家'; victimLabel.style.color = TEAM_COLORS[victim?.team] || '#d2d8cc';
      node.append(killerLabel);
      if(event.assisterId){const assist=find(event.assisterId),label=document.createElement('span');label.className='kill-assister';label.textContent=`+ ${assist?.name||event.assisterName||'队友'}`;label.style.color=TEAM_COLORS[assist?.team]||'';node.append(label);if(event.flashAssist)node.append(uiIcon('assist','闪光助攻'));}
      if(event.attackerBlind)node.append(uiIcon('blind','致盲时击杀'));
      node.append(weaponLabel);
      for(const [flag,icon,title]of [['headshot','headshot','爆头'],['penetrated','wallbang','穿透击杀'],['throughSmoke','smoke','穿烟击杀'],['noScope','noscope','未开镜击杀'],['attackerInAir','airborne','空中击杀']])if(event[flag])node.append(uiIcon(icon,title,'kill-detail-icon'));
      node.append(victimLabel);
      const lifetime=ownAssist||event.killerId===myId||event.victimId===myId?7500:5000;
      const entry = { node, expiresAt: now() + lifetime };
      entry.timer = setTimeout(() => { node.remove(); this.feed = this.feed.filter(item => item !== entry); }, lifetime);
      this.feed.push(entry); this.elements['kill-feed']?.appendChild(node);
      while (this.feed.length > 5) { const old = this.feed.shift(); clearTimeout(old.timer); old.node.remove(); }
      this.revealed.delete(event.victimId);
    } else if (event.type === 'round_start') {
      this.combo = 0;
      this.revealed.clear();
    } else if (event.type === 'bomb_planted') {
      this.toast(uiIcon('c4'), event.site ? `${event.site} 区已安装 C4` : 'C4 已安装');
    } else if (event.type === 'bomb_defused') {
      this.toast(uiIcon('defusekit'), 'C4 已拆除');
    } else if (event.type === 'bomb_exploded') {
      this.toast(uiIcon('c4'), 'C4 已引爆');
    }
  }

  pruneFeed(time) {
    this.feed = this.feed.filter(entry => {
      if (entry.expiresAt > time) return true;
      clearTimeout(entry.timer); entry.node.remove(); return false;
    });
  }

  toast(...parts) {
    const element = this.elements.toast;
    if (!element) return;
    element.replaceChildren(...parts.filter(Boolean));
    clearTimeout(this.toastTimer); element.style.opacity = '1';
    this.toastTimer = setTimeout(() => { element.style.opacity = '0'; }, 2800);
  }

  reset() {
    this.deathScreen.reset();
    this.killCards.reset();
    this.seenEvents.clear(); this.revealed.clear(); this.combo = 0; this.lastKillAt = -Infinity;
    for (const entry of this.feed) { clearTimeout(entry.timer); entry.node.remove(); }
    this.feed = []; this.lastSnapshot = null; this.snapshotTime = null; this.lastRadar = -Infinity;
    this.boardKey='';this.rosterKey='';
    clearTimeout(this.killTimer); this.elements['kill-confirm']?.classList.remove('visible', 'expire');
  }

  confirmKill(event, victim,snapshot) {
    const time = now();
    this.combo = snapshot?.mode==='defuse'?event.killerRoundKills:event.killerLifeKills;
    this.lastKillAt = time;
    const weapon = EQUIPMENT[event.weapon]||getWeapon(event.weapon);
    this.text('kill-title', event.headshot ? '爆头击杀' : this.combo > 1 ? `${this.combo} 连杀` : '击杀确认');
    this.text('kill-victim', victim?.name || event.victimName || '对手');
    this.text('kill-weapon', weapon.name);
    this.text('kill-combo', this.combo > 1 ? `×${this.combo}` : '');
    const element = this.elements['kill-confirm'];
    if (!element) return;
    clearTimeout(this.killTimer); element.classList.remove('visible', 'expire');
    element.classList.remove('assist');element.classList.toggle('headshot', !!event.headshot);
    element.querySelector('.kill-medal img')?.replaceWith(uiIcon(event.headshot?'headshot':'kill',event.headshot?'爆头击杀':'击杀'));
    void element.offsetWidth; element.classList.add('visible');
    this.killTimer = setTimeout(() => { element.classList.remove('visible'); element.classList.add('expire'); }, 2400);
  }

  confirmAssist(event){
    this.text('kill-title',event.flashAssist?'闪光助攻':'伤害助攻');this.text('kill-victim',event.victimName||'对手');
    this.text('kill-weapon',event.flashAssist?'闪光辅助队友完成击杀':`累计造成 ${event.assisterDamage||0} 伤害`);this.text('kill-combo','');
    const element=this.elements['kill-confirm'];if(!element)return;clearTimeout(this.killTimer);
    element.classList.remove('visible','expire','headshot');element.classList.add('assist');element.querySelector('.kill-medal img')?.replaceWith(uiIcon('assist','助攻'));
    void element.offsetWidth;element.classList.add('visible');this.killTimer=setTimeout(()=>{element.classList.remove('visible');element.classList.add('expire');},2200);
  }

  hit(headshot = false, damage = 0) {
    const element = this.elements.hitmarker;
    if (!element) return;
    clearTimeout(this.hitTimer); element.style.color = headshot ? '#ffb46e' : '#ffefc1'; element.style.opacity = '1';
    const label = this.elements['hit-damage'];
    if (label) { label.textContent = `${headshot ? '爆头 ' : ''}${damage ? Math.round(damage) : ''}`; label.style.opacity = '1'; }
    this.hitTimer = setTimeout(() => { element.style.opacity = '0'; if (label) label.style.opacity = '0'; }, headshot ? 700 : 290);
  }

  damage() {
    const element = this.elements['damage-vignette'];
    if (!element) return;
    clearTimeout(this.damageTimer); element.style.transition = 'none'; element.style.opacity = '1';
    this.damageTimer = setTimeout(() => { element.style.transition = 'opacity .28s'; element.style.opacity = '0'; }, 70);
  }
}
