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

const TEAM_COLORS = { CT: '#b6bec8', T: '#e8cfa0' };
const LOCATION_NAMES = {
  'T SPAWN': 'T 出生点', 'CT SPAWN': 'CT 出生点', A: 'A 包点', B: 'B 包点',
  MID: '中路', 'LONG A': 'A 大道', TUNNELS: 'B 洞', CATWALK: 'A 小道',
};
const now = () => performance.now();
const number = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clamp = (value, min, max) => Math.max(min, Math.min(max, number(value)));
const distanceXZ = (a, b) => Math.hypot(number(a?.x) - number(b?.x), number(a?.z) - number(b?.z));
const distance = (a, b) => Math.hypot(number(a?.x) - number(b?.x), number(a?.y) - number(b?.y), number(a?.z) - number(b?.z));
const clockText = seconds => {
  const value = Math.max(0, Math.ceil(number(seconds)));
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
};

export class HUD {
  constructor({loadRadar=true}={}) {
    this.elements = Object.fromEntries([
      'score-ct', 'score-t', 'mode-label', 'round-time', 'round-state', 'location',
      'network-status', 'room-label', 'kill-feed', 'toast', 'hitmarker', 'damage-vignette',
      'center-message', 'interact-prompt', 'interact-text', 'health', 'armor', 'money',
      'slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'weapon-name', 'ammo', 'reserve', 'reload-label',
      'board-room', 'score-body', 'buy-note', 'weapon-skin', 'hit-damage',
      'kill-confirm', 'kill-title', 'kill-victim', 'kill-weapon', 'kill-combo',
      'team-roster-ct', 'team-roster-t', 'board-match-state',
    ].map(id => [id, document.getElementById(id)]));
    this.utilityBelt=document.createElement('div');this.utilityBelt.className='utility-belt';document.getElementById('weapon-name')?.parentElement.append(this.utilityBelt);
    this.radar = document.getElementById('radar');
    this.context = this.radar?.getContext('2d');
    this.interactFill = this.elements['interact-prompt']?.querySelector('.interact-track i');
    this.interactTrack = this.elements['interact-prompt']?.querySelector('.interact-track');
    this.messageTitle = this.elements['center-message']?.querySelector('b');
    this.messageBody = this.elements['center-message']?.querySelector('span');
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
    if(loadRadar)this.radarImage.src = imageAssetURL(new URL(radarPath, document.baseURI).href);
  }

  text(id, value) {
    const element = this.elements[id];
    const content = String(value ?? '');
    if (element && element.textContent !== content) element.textContent = content;
  }

  // Common frame for all modes. Round objectives and death presentation stay with the ruleset.
  updateFrame(snapshot, self, {time = now(), modeLabel, boardLabel, labels, ping = null, fps = null, transport, equippedSkins = null} = {}) {
    if (this.snapshotTime !== snapshot.time || this.lastSnapshot?.room !== snapshot.room) {
      if (this.lastSnapshot && this.lastSnapshot.room !== snapshot.room) this.reset();
      this.snapshotTime = snapshot.time;
      this.receivedAt = time;
    }
    this.lastSnapshot = snapshot;
    this.lastSelf = self;
    this.myId = self.id;
    const elapsed = Math.max(0, (time - this.receivedAt) / 1000);
    const weapon = EQUIPMENT[self.weapon] || getWeapon(self.weapon || 'pistol');
    const hud=document.getElementById('hud');
    if(hud && hud.getAttribute('data-team')!==self.team)hud.setAttribute('data-team',self.team);

    this.text('score-ct', number(snapshot.scores?.CT));
    this.text('score-t', number(snapshot.scores?.T));
    const roomLabel = snapshot.room === 'LOCAL' ? '本地人机' : snapshot.room;
    this.text('mode-label', modeLabel);
    this.text('room-label', roomLabel || '------');
    this.text('board-room', boardLabel ?? ((roomLabel || '') + ' · ' + modeLabel));
    const linkTag = transport === 'LOCAL' ? ' · 本地人机' : transport === 'UDP' ? ' · UDP直连' : transport === 'WS' ? ' · WS' : '';
    const latency = ping == null ? '连接中' : Math.round(clamp(ping, 0, 9999)) + ' ms' + linkTag;
    const frames = fps == null ? '' : ' · ' + Math.round(clamp(fps, 0, 999)) + ' FPS';
    this.text('network-status', latency + frames);
    const network = this.elements['network-status'];
    if (network) network.style.color = time - this.receivedAt > 2500 ? '#f09b83' : '';
    this.loadout.update(self, equippedSkins);
    this.updateVitals(self,{equippedSkins,elapsed,round:snapshot.round||{},bomb:snapshot.bomb||{},weapon,hud,labels});
    return elapsed;
  }

  update(snapshot, self, { ping = 0, fps = 0, transport = null, spectating = null, equippedSkins = null, interactKey='E',canTakeBot=false,touch=false, scoreboardKey = 'Tab', menuKey = 'Esc', nextSpectatorKey = '左键', previousSpectatorKey = '右键' } = {}) {
    if (!snapshot || !self) return;
    const time = now();
    const mode = snapshot.mode === 'defuse' ? 'defuse' : 'deathmatch';
    const elapsed = this.updateFrame(snapshot, self, { time, ping, fps, transport, equippedSkins,
      modeLabel: mode === 'defuse' ? '经典爆破' : '团队死斗' });
    this.killCards.update(snapshot,self);
    this.deathScreen.update(snapshot, self, { elapsed, spectating, interactKey,canTakeBot,touch,scoreboardKey, menuKey, nextSpectatorKey, previousSpectatorKey });
    const round = snapshot.round || {};
    const bomb = snapshot.bomb || {};

    const closest = (MAP.labels || []).reduce((best, label) => {
      const gap = distanceXZ(self, label);
      return !best || gap < best.gap ? { label, gap } : best;
    }, null)?.label;
    this.text('location', closest ? LOCATION_NAMES[closest.text] || closest.text : MAP.name || 'Dust II');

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
    const roomTag = roomLeft !== null && round.phase !== 'matchEnded' ? ` · 房剩 ${clockText(roomLeft)}` : '';
    this.text('round-state', bomb.state === 'planted' ? `${bomb.site || ''} 区 · 炸弹已安装` :
      round.phase === 'matchEnded' ? '比赛结束' : mode === 'deathmatch' ? `目标 ${winTarget} 击杀` : round.phase === 'waiting' ? `等待双方玩家 · ${winTarget}胜${roomTag}` :
        round.phase === 'freeze' ? `回合 ${number(round.number, 1)} · 准备 · ${winTarget}胜${roomTag}` :
          round.phase === 'ended' ? `下一回合即将开始${roomTag}` : `回合 ${number(round.number, 1)} · ${winTarget}胜${roomTag}`);
    if (this.elements['round-state']) {
      this.elements['round-state'].style.color = mode === 'defuse' && bomb.state !== 'planted' && roomLeft !== null && roomLeft <= 60 ? '#ffd384' : '';
    }

    let title = '', subtitle = '';
    if (mode === 'defuse' && round.phase === 'waiting') {
      title = '等待交战双方'; subtitle = '邀请朋友加入，或添加机器人开始对局';
    } else if (round.phase === 'freeze') {
      title = `回合 ${number(round.number, 1)}`;
      subtitle = `${Math.ceil(roundLeft)} 秒后出发 · B 购买装备${self.hasBomb ? ' · 你携带炸弹' : ''}`;
    }
    if (this.messageTitle) this.messageTitle.textContent = title;
    if (this.messageBody) this.messageBody.textContent = subtitle;
    if (this.elements['center-message']) this.elements['center-message'].hidden = !title;

    this.updateInteraction(snapshot, self);
    const buyLeft = Math.max(0, (number(round.buyEndsAt) - number(snapshot.time)) / 1000 - elapsed);
    const inBuyZone = (MAP.spawns?.[self.team] || []).some(spawn => distanceXZ(self, spawn) < 9 && Math.abs(number(self.y) - number(spawn.y)) < 3);
    this.text('buy-note', mode === 'deathmatch' ? '死斗模式可免费更换武器与补充护甲。' :
      !self.alive ? '阵亡后无法购买，等待下一回合。' : buyLeft <= 0 ? '本回合购买时间已结束。' :
        !inBuyZone ? `请返回己方出生区购买 · 剩余 ${Math.ceil(buyLeft)} 秒` : `购买时间剩余 ${Math.ceil(buyLeft)} 秒 · 当前 $${number(self.money)}`);
    if (time - this.lastBoard >= 250) { this.updateScoreboard(snapshot, self, roomLeft); this.updateRosters(snapshot,self); this.lastBoard = time; }
    this.pruneFeed(time);
  }

  updateVitals(self,{labels={},equippedSkins=null,elapsed=0,round={},bomb={},weapon=getWeapon(self.weapon),hud=document.getElementById('hud')}={}) {
    this.text('health', Math.ceil(clamp(self.health, 0, self.maxHealth||999)));
    if(hud){
      const healthRatio=String(clamp(self.health,0,self.maxHealth||100)/(self.maxHealth||100));
      const ammoRatio=String(weapon.magazine?clamp(number(self.ammo)/weapon.magazine,0,1):0);
      const lowHealth=String(self.alive&&number(self.health)<=(self.maxHealth||100)*.25);
      const phase=round.phase||'waiting';
      const bombPlanted=String(bomb.state==='planted');
      const ammoVisible=String(weapon.slot<3);
      if(this._hudHealthRatio!==healthRatio){this._hudHealthRatio=healthRatio;hud.style.setProperty('--health-ratio',healthRatio);}
      if(this._hudAmmoRatio!==ammoRatio){this._hudAmmoRatio=ammoRatio;hud.style.setProperty('--ammo-ratio',ammoRatio);}
      if(hud.dataset.lowHealth!==lowHealth)hud.dataset.lowHealth=lowHealth;
      if(hud.dataset.phase!==phase)hud.dataset.phase=phase;
      if(hud.dataset.bombPlanted!==bombPlanted)hud.dataset.bombPlanted=bombPlanted;
      if(hud.dataset.ammoVisible!==ammoVisible)hud.dataset.ammoVisible=ammoVisible;
    }
    this.text('armor', `护甲 ${Math.round(clamp(self.armor, 0, 999))}${self.helmet?' · 头盔':''}${self.defuseKit?' · 拆弹器':''}`);
    this.armorValue.textContent=String(Math.round(clamp(self.armor,0,999)));this.armorDisplay.setAttribute('aria-label',this.elements.armor?.textContent||'');
    if(this.armorHelmet!==!!self.helmet){this.armorHelmet=!!self.helmet;this.armorIcon.src=uiIconUrl(self.helmet?'hudHelmet':'hudArmor');}
    this.kitIcon.hidden=!self.defuseKit;
    this.text('money', `$ ${Math.max(0, Math.round(number(self.money))).toLocaleString('en-US')}`);
    const fallbackSkinId = (self.weapon === 'knife' ? equippedSkins?.knife : equippedSkins?.[self.weapon]) || STARTER_SKINS[self.weapon];
    const heldSkin = getSkin(self.skinId || fallbackSkinId);
    const knifeName = self.weapon === 'knife' ? knifeDisplayName(heldSkin?.id, self.team) : weapon.name;
    this.text('weapon-name', labels.weapon ?? (weapon.burstSize ? knifeName + (self.burstMode ? ' · 三连发' : ' · 半自动') : knifeName));
    this.text('slot3', self.weapon === 'knife' ? '3 ' + knifeName : '3 近战武器');
    this.text('weapon-skin', labels.skin ?? (heldSkin?.name || (weapon.slot >= 4 ? '原厂装备' : '原厂涂装')));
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
      labels.hint ?? (protection > 0 && self.alive ? `重生保护 ${protection.toFixed(1)} s` :
        self.hasBomb ? '携带 C4 · 前往 A / B 包点' : weapon.slot === 4 ? '左键投掷 · 4 切换投掷物' : [3,5].includes(weapon.slot) ? '左键轻击 · 右键重击 · B 购买' : 'R 换弹 · B 购买'));

  }

  updateInteraction(snapshot, self) {
    const prompt = this.elements['interact-prompt'];
    if (!prompt) return;
    const bomb = snapshot.bomb || {};
    let text = '', progress = 0, showTrack = false;
    if (self.alive && snapshot.mode === 'defuse' && snapshot.round?.phase === 'live') {
      const site = self.plantSite!==undefined?self.plantSite:self.grounded!==false?legacyBombSiteAt(MAP,self):null;
      if (bomb.actorId === self.id && bomb.action) {
        text = bomb.action === 'plant' ? `正在安装 · ${site || bomb.site || ''} 区 · 保持按住左键 / E` : '正在拆除炸弹 · 保持按住 E';
        progress = clamp(bomb.progress, 0, 1); showTrack = true;
      } else if (bomb.state === 'planted' && self.team === 'CT' && distance(self, bomb) < 2.8) {
        text = `按住 E 拆除炸弹 · ${self.defuseKit?5:10} 秒 · 保持静止`; showTrack = true;
        if (bomb.action === 'defuse' && bomb.actorId) { text = '队友正在拆除炸弹'; progress = clamp(bomb.progress, 0, 1); }
      } else if (bomb.state === 'carried' && (bomb.carrierId === self.id || self.hasBomb) && site) {
        text = `按住${self.weapon==='c4'?'左键 / E':' E'} 安装炸弹 · ${site} 区 · 保持静止`; showTrack = true;
      } else if (bomb.state === 'dropped' && self.team === 'T' && distance(self, bomb) < 4) {
        text = '靠近地上的炸弹即可拾取';
      }
    }
    prompt.hidden = !text;
    this.text('interact-text', text);
    if (this.interactFill) this.interactFill.style.width = `${progress * 100}%`;
    if (this.interactTrack) this.interactTrack.hidden = !showTrack;
  }

  updateScoreboard(snapshot, self, roomLeft = null, presentation = null) {
    const body = this.elements['score-body'];
    if (!body) return;
    const match = snapshot.match || {};
    const dm = snapshot.mode === 'deathmatch';
    const wt = number(match.winTarget, dm ? 100 : 13);
    const regTarget = number(match.regulationWinTarget, wt);
    const remText = roomLeft !== null && match.status !== 'ended' ? ` · 房间剩余 ${clockText(roomLeft)}` : '';
    this.text('board-match-state', presentation?.description || (match.status === 'ended'
      ? '比赛结束'
      : dm
        ? `团队死斗 · 目标 ${wt} 次击杀${remText}`
        : match.period === 'overtime'
          ? `加时赛 ${number(match.overtimeNumber, 1)} · 当前目标 ${wt} 回合${remText}`
          : `竞技爆破 · 率先 ${regTarget} 回合 · ${number(match.roundsPlayed)} 回合已结束${remText}`));
    const players = [...(snapshot.players || [])].sort((a, b) =>
      Number(b.team === self.team) - Number(a.team === self.team) || String(a.team).localeCompare(String(b.team)) || number(b.kills) - number(a.kills) || number(a.deaths) - number(b.deaths));
    const key = JSON.stringify([self.id,snapshot.scores,snapshot.match,presentation?.key, ...players.map(p => [p.id, p.name, p.team, p.bot, p.alive, p.kills, p.deaths, p.assists, p.headshots, p.money,p.botBuy])]);
    if (key === this.boardKey) return;
    this.boardKey = key;
    const fragment = document.createDocumentFragment();
    let currentTeam;
    for (const player of players) {
      if(player.team!==currentTeam){currentTeam=player.team;const row=document.createElement('tr');row.className='board-team';row.dataset.team=currentTeam;const cell=document.createElement('td');cell.colSpan=6;const title=document.createElement('b');title.textContent=presentation?.teams[currentTeam]||(currentTeam==='CT'?'反恐精英':'恐怖分子');const count=document.createElement('span');count.textContent=`${players.filter(p=>p.team===currentTeam&&p.alive).length} 人存活${snapshot.mode==='defuse'&&currentTeam===self.team&&player.botBuy?' · 人机 '+player.botBuy:''}`;const score=document.createElement('strong');score.textContent=String(number(snapshot.scores?.[currentTeam]));cell.append(uiIcon(currentTeam),title,count,score);row.append(cell);fragment.append(row);}
      const row = document.createElement('tr');
      if (player.id === self.id) row.classList.add('own');
      row.style.color = TEAM_COLORS[player.team] || '#ddd';
      row.classList.toggle('dead',!player.alive);
      const values = [
        `${player.bot ? 'BOT ' : ''}${player.name || '玩家'}${player.id === self.id ? ' · 你' : ''}`,
        ...(presentation?presentation.cells(player):[number(player.kills), number(player.deaths), number(player.assists),number(player.headshots),
        `$${Math.max(0,number(player.money)).toLocaleString('en-US')}`]),
      ];
      for (const [i,value] of values.entries()) { const cell = document.createElement('td');if(i===0){cell.append(uiIcon(player.alive?player.team:'death'));const name=document.createElement('span');name.textContent=String(value);cell.append(name);}else cell.textContent = String(value); row.appendChild(cell); }
      fragment.appendChild(row);
    }
    body.replaceChildren(fragment);
  }

  updateRosters(snapshot,self){
    const key=JSON.stringify([self.id,...(snapshot.players||[]).map(p=>[p.id,p.name,p.team,p.alive,p.agentId,p.hasBomb,p.health])]);if(key===this.rosterKey)return;this.rosterKey=key;
    for(const team of ['CT','T']){const host=this.elements[`team-roster-${team.toLowerCase()}`];if(!host)continue;const players=(snapshot.players||[]).filter(p=>p.team===team);host.replaceChildren(...Array.from({length:Math.max(5,players.length)},(_,i)=>{const p=players[i],card=document.createElement('div');card.className=`roster-player${p?'':' empty'}${p&&!p.alive?' dead':''}${p?.id===self.id?' self':''}`;card.dataset.team=team;if(!p){card.append(uiIcon(team));card.title='空位';return card;}card.title=`${p.bot?'BOT ':''}${p.name} · ${p.alive?'存活':'阵亡'}`;const assetPreview=AGENT_ASSETS[p.agentId]?.preview,preview=typeof assetPreview==='string'?assetPreview:assetPreview?.file;if(preview){const image=document.createElement('img');image.src=imageAssetURL(preview);image.alt='';image.className='roster-portrait';card.append(image);}else card.append(uiIcon(team));if(!p.alive)card.append(uiIcon('death','阵亡','roster-death'));const label=document.createElement('span');label.textContent=p.name||'玩家';card.append(label);const health=document.createElement('i');health.style.width=`${p.alive?(p.team===self.team?clamp(p.health,0,100):100):0}%`;card.append(health);if(p.hasBomb&&p.team===self.team)card.append(uiIcon('c4','携带炸弹','roster-bomb'));return card;}));}
  }

  radarFrame(snapshot,viewer,focus,time,bombCamera,rotate,layer){
    if(!this.context||!viewer||!snapshot)return;
    const turning=focus.yaw!==this.lastRadarYaw;
    if(time-this.lastRadar<(turning?1000/60:1000/30)-.5)return;
    this.lastRadar=time;this.lastRadarYaw=focus.yaw;
    renderMatchRadar({canvas:this.radar,ctx:this.context,map:layer?.map||MAP,
      image:layer?layer.image:(this.radarReady?this.radarImage:null),supplies:layer?.supplies,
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
    const rawMe = players.find(player => player.id === myId);
    const me = rawMe || this.lastSelf;
    if (event.type === 'kill') {
      const cardMe = (this.lastSelf && this.lastSelf.id === myId)
        ? (rawMe && (Number(rawMe.roundKills) > Number(this.lastSelf.roundKills || 0) || Number(rawMe.lifeKills) > Number(this.lastSelf.lifeKills || 0)) ? rawMe : this.lastSelf)
        : me;
      this.killCards.update(snapshot, cardMe);
    }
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
      const node = this.feedRow(myId, event.killerId, event.victimId, ownAssist);
      const killerLabel = document.createElement('span');
      killerLabel.textContent = event.killerName || killer?.name || (event.killerId ? '玩家' : '环境');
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
      this.appendFeed(node,lifetime);
      this.revealed.delete(event.victimId);
    } else if (event.type === 'round_start') {
      this.combo = 0;
      this.revealed.clear(); this.toast('新回合开始 · B 购买装备');
    } else if (event.type === 'bomb_planted') {
      this.toast(`${event.site || ''} 区炸弹已安装 · 40 秒倒计时`);
    } else if (event.type === 'bomb_defused') {
      this.toast('炸弹已拆除');
    } else if (event.type === 'bomb_exploded') {
      this.toast('炸弹爆炸');
    } else if (event.type === 'buy' && event.playerId === myId) {
      this.toast(event.weapon === 'armor' ? '护甲已补充' : `已装备 ${(EQUIPMENT[event.weapon]||getWeapon(event.weapon)).name}`);
    }
  }

  appendFeed(node,lifetime=5000) {
      const entry = { node, expiresAt: now() + lifetime };
      entry.timer = setTimeout(() => { node.remove(); this.feed = this.feed.filter(item => item !== entry); }, lifetime);
      this.feed.push(entry); this.elements['kill-feed']?.appendChild(node);
      while (this.feed.length > 5) { const old = this.feed.shift(); clearTimeout(old.timer); old.node.remove(); }
  }

  pruneFeed(time) {
    this.feed = this.feed.filter(entry => {
      if (entry.expiresAt > time) return true;
      clearTimeout(entry.timer); entry.node.remove(); return false;
    });
  }

  toast(text) {
    this.text('toast', text);
    const element = this.elements.toast;
    if (!element) return;
    clearTimeout(this.toastTimer); element.style.opacity = '1';
    this.toastTimer = setTimeout(() => { element.style.opacity = '0'; }, 2800);
  }

  reset() {
    this.deathScreen.reset();
    this.killCards.reset();
    this.seenEvents.clear(); this.revealed.clear(); this.combo = 0; this.lastKillAt = -Infinity;
    for (const entry of this.feed) { clearTimeout(entry.timer); entry.node.remove(); }
    this.feed = []; this.lastSnapshot = null; this.lastSelf=null; this.myId=null;
    this.snapshotTime = null; this.lastRadar = -Infinity;
    this.boardKey='';this.rosterKey='';
    for(const timer of [this.killTimer, this.toastTimer, this.hitTimer, this.damageTimer])clearTimeout(timer);
    this.elements['kill-confirm']?.classList.remove('visible', 'expire');
    for(const id of ['toast', 'hitmarker', 'hit-damage', 'damage-vignette']){
      const el=this.elements[id];
      if(el)el.style.opacity='0';
    }
    this.text('toast','');
    this.text('hit-damage','');
  }

  feedRow(myId, killerId, victimId, ownAssist = false) {
    const node = document.createElement('div');
    node.className = `kill-entry${ownAssist?' own assister':''}${killerId === myId ? ' own killer' : ''}${victimId === myId?' victim':''}`;
    return node;
  }

  confirmKill(event, victim,snapshot) {
    const time = now();
    this.combo = snapshot?.mode==='defuse'?event.killerRoundKills:event.killerLifeKills;
    this.lastKillAt = time;
    const weapon = EQUIPMENT[event.weapon]||getWeapon(event.weapon);
    this.showKillConfirmation({
      title: event.headshot ? '爆头击杀' : this.combo > 1 ? `${this.combo} 连杀` : '击杀确认',
      victim: victim?.name || event.victimName || '对手',
      weapon: weapon.name, combo: this.combo, headshot: event.headshot,
    });
  }

  showKillConfirmation({title, victim, weapon = '', combo = 0, headshot = false}) {
    this.text('kill-title', title);
    this.text('kill-victim', victim);
    this.text('kill-weapon', weapon);
    this.text('kill-combo', combo > 1 ? `×${combo}` : '');
    const element = this.elements['kill-confirm'];
    if (!element) return;
    clearTimeout(this.killTimer); element.classList.remove('visible', 'expire');
    element.classList.remove('assist');element.classList.toggle('headshot', !!headshot);
    element.querySelector('.kill-medal img')?.replaceWith(uiIcon(headshot?'headshot':'kill',headshot?'爆头击杀':'击杀'));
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
