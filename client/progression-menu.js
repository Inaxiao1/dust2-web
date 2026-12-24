/**
 * Growth & Bilibili Toy Social Rewards modal (#progression-menu).
 * Displays Toy user profile, cloud save status, career level/stats, Follow & Triple reward packs,
 * and milestone roadmap for skins, knives, and agents.
 */
import { getSkin } from '../shared/skins.js';
import { getAgent } from '../shared/agents.js';
import { getWeapon } from '../shared/weapons.js';
import {
  TOY_FOLLOW_SKIN_IDS,
  TOY_FOLLOW_AGENT_IDS,
  TOY_TRIPLE_SKIN_IDS,
  TOY_TRIPLE_AGENT_IDS,
  getSkinUnlockRequirement,
  getAgentUnlockRequirement,
  evaluateRequirement,
} from '../shared/progression.js';
import { getSharedToyProgress } from './toy-cloud-progress.js';
import { totalOwnedCases } from '../shared/cases.js';
import { skinPreviewURL } from './skin-preview.js';
import { mountVideoActivities } from './video-activities.js';
import './progression.css';

const FOLLOW_SHOWCASE_IDS = [
  'bayonet-vanilla',
  'flip-vanilla',
  'ak47-ice-coaled-1143',
  'm4a4-temukau-1228',
];

const TRIPLE_SHOWCASE_IDS = [
  'butterfly-vanilla',
  'karambit-vanilla',
  'ak47-vulcan',
  'awp-asiimov',
];

const ROADMAP_ITEMS = [
  { kind: 'skin', id: 'ak47-slate-1035' },
  { kind: 'skin', id: 'navaja-vanilla' },
  { kind: 'agent', id: 'ct-operator' },
  { kind: 'skin', id: 'ak47-nightwish-1141' },
  { kind: 'agent', id: 't-number-k' },
  { kind: 'skin', id: 'push-vanilla' },
  { kind: 'skin', id: 'awp-wildfire-917' },
  { kind: 'agent', id: 'ct-syfers' },
  { kind: 'skin', id: 'm4a4-poseidon' },
  { kind: 'agent', id: 't-silent-darryl' },
  { kind: 'skin', id: 'ak47-fire-serpent' },
  { kind: 'skin', id: 'm9-vanilla' },
  { kind: 'skin', id: 'm4a4-howl' },
  { kind: 'skin', id: 'awp-dragon-lore' },
  { kind: 'skin', id: 'karambit-sapphire' },
];

export class ProgressionMenu {
  constructor({ progressStore = null, onOpenSkins = () => {}, onOpenAgents = () => {}, onOpenCases = null } = {}) {
    this.store = progressStore || getSharedToyProgress();
    this.onOpenSkins = onOpenSkins;
    this.onOpenAgents = onOpenAgents;
    this.onOpenCases = onOpenCases;
    this.busy = false;
    this.destroyed = false;

    const modal = document.createElement('div');
    modal.id = 'progression-menu';
    modal.className = 'overlay';
    modal.hidden = true;
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'prog-menu-title');
    modal.innerHTML = `
      <section class="prog-card">
        <header class="prog-header">
          <div>
            <span class="eyebrow">PROGRESSION</span>
            <h2 id="prog-menu-title">福利中心</h2>
          </div>
          <div class="prog-header-actions">
            <button type="button" class="prog-btn-subtle" data-prog-sync>同步存档</button>
            <button type="button" class="prog-close" aria-label="关闭成长任务">完成 ×</button>
          </div>
        </header>

        <div class="prog-body">
          <section data-activities hidden aria-label="视频三连活动">
            <nav class="video-nav" aria-label="活动导航"></nav>
            <div data-activity-list></div>
            <button type="button" class="prog-btn-subtle" data-refresh-activities hidden>重新加载活动</button>
          </section>
          <section class="prog-hero">
            <div class="prog-profile">
              <div class="prog-avatar" data-prog-avatar><span>OP</span></div>
              <div class="prog-profile-meta">
                <div class="prog-name-row">
                  <strong data-prog-name>干员读取中…</strong>
                  <span class="prog-rank-pill" data-prog-rank>Lv.1 列兵新秀</span>
                </div>
                <small data-prog-uid>干员状态</small>
                <div class="prog-xp-bar"><i data-prog-xp-fill style="width:0%"></i></div>
                <div class="prog-xp-meta">
                  <span data-prog-xp-text>经验 0 / 600</span>
                  <span data-prog-cloud-badge>本地存档</span>
                </div>
              </div>
              <button type="button" class="prog-btn-gold" data-prog-auth hidden>授权身份</button>
            </div>

            <div class="prog-stats-grid" data-prog-stats></div>
            <small data-prog-infection hidden></small>
          </section>

          <section class="prog-section">
            <div class="prog-section-head">
              <h3>常驻礼包</h3>
            </div>
            <div class="prog-social-grid">
              <article class="prog-social-card" data-social-card="follow">
                <div class="prog-social-top">
                  <div>
                    <div class="prog-tag-row">
                      <span class="prog-tag prog-tag-follow">关注礼包</span>
                      <span class="prog-gift-dot" data-follow-dot aria-label="可领取"></span>
                    </div>
                    <h4>刺刀 / 折叠刀等 12 件</h4>
                  </div>
                  <span class="prog-state-pill" data-follow-state>待领取</span>
                </div>
                <div class="prog-gift-showcase" data-follow-showcase></div>
                <p class="prog-social-items" data-follow-items hidden></p>
                <div class="prog-social-actions">
                  <button type="button" class="prog-btn-subtle" data-go-follow>前往关注</button>
                  <button type="button" class="prog-btn-gold prog-claim-cta" data-check-follow>
                    <span data-check-follow-label>验证领取</span>
                    <i class="prog-cta-dot" data-follow-btn-dot aria-hidden="true"></i>
                  </button>
                </div>
              </article>

              <article class="prog-social-card" data-social-card="triple">
                <div class="prog-social-top">
                  <div>
                    <div class="prog-tag-row">
                      <span class="prog-tag prog-tag-triple">三连礼包</span>
                      <span class="prog-gift-dot" data-triple-dot aria-label="可领取"></span>
                    </div>
                    <h4>蝴蝶刀 / 爪子刀等 12 件</h4>
                  </div>
                  <span class="prog-state-pill" data-triple-state>待领取</span>
                </div>
                <div class="prog-gift-showcase" data-triple-showcase></div>
                <div class="prog-triple-steps" data-triple-steps></div>
                <p class="prog-social-items" data-triple-items hidden></p>
                <div class="prog-social-actions">
                  <button type="button" class="prog-btn-subtle" data-go-video>前往三连</button>
                  <button type="button" class="prog-btn-gold prog-claim-cta" data-check-triple>
                    <span data-check-triple-label>验证领取</span>
                    <i class="prog-cta-dot" data-triple-btn-dot aria-hidden="true"></i>
                  </button>
                </div>
              </article>
            </div>
          </section>

          <section class="prog-section">
            <div class="prog-section-head">
              <h3>实战解锁路线</h3>
              <small data-prog-unlock-summary>36 / 216 皮肤 · 2 / 10 探员</small>
            </div>
            <div class="prog-roadmap" data-prog-roadmap></div>
          </section>
        </div>

        <footer class="prog-footer">
          <div class="prog-status" role="status" aria-live="polite" data-prog-status>实战击杀与互动奖励自动存档</div>
          <div class="prog-footer-links">
            ${onOpenCases ? '<button type="button" class="prog-btn-gold" data-jump-cases>去开箱 →</button>' : ''}
            <button type="button" class="prog-btn-subtle" data-jump-agents>探员</button>
            <button type="button" class="prog-btn-subtle" data-jump-skins>皮肤</button>
          </div>
        </footer>
      </section>
    `;
    document.body.append(modal);
    this.element = modal;
    this.activities = mountVideoActivities(this);

    modal.querySelector('.prog-close').onclick = () => this.close();
    modal.querySelector('[data-jump-agents]').onclick = () => { this.close(); this.onOpenAgents(); };
    modal.querySelector('[data-jump-skins]').onclick = () => { this.close(); this.onOpenSkins(); };
    modal.querySelector('[data-jump-cases]')?.addEventListener('click', () => { this.close(); this.onOpenCases?.(); });
    modal.querySelector('[data-prog-auth]').onclick = () => this.runAction(async () => {
      await this.store.identity.authorize();
      await this.store.loadFromCloud();
      return this.store.identity.state.message;
    });
    modal.querySelector('[data-prog-sync]').onclick = () => this.runAction(async () => {
      if (!this.store.isToy) return '当前为本地试玩模式，进度已保存在本机；发布到 B站 Toy 后自动云端同步。';
      const r = await this.store.flushCloud({ force: true });
      if (r.status === 'synced') return 'Toy 云存档同步成功！';
      if (r.status === 'rate-limited' || r.status === 'skipped-cooldown') return '云存档请求限流冷却中（307044），请稍后再试。';
      return r.message || this.store.cloudState.message;
    });
    modal.querySelector('[data-go-follow]').onclick = () => {
      const navPromise = this.store.identity.openAuthorSpace();
      return this.runAction(async () => {
        const ok = await navPromise;
        return ok ? '已打开 UP 主主页，关注完成后点击「验证关注并领取」即可！' : '请在 B站 Toy 页面上方或视频页点击关注 UP 主，完成后点「验证关注并领取」。';
      });
    };
    modal.querySelector('[data-go-video]').onclick = () => {
      const navPromise = this.store.identity.openAuthorVideo();
      return this.runAction(async () => {
        const ok = await navPromise;
        return ok ? '已打开《随时随地CS》宣传视频，完成点赞+投币+收藏后回来点击「验证三连并领取」！' : '请前往《随时随地CS》B站宣传视频完成点赞+投币+收藏，完成后点击「验证三连并领取」。';
      });
    };
    modal.querySelector('[data-check-follow]').onclick = () => this.runAction(async () => {
      const res = await this.store.verifyToyFollow();
      return res.message;
    });
    modal.querySelector('[data-check-triple]').onclick = () => this.runAction(async () => {
      const res = await this.store.verifyToyTriple();
      return res.message;
    });

    modal.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
    });

    this._onStoreChange = () => { if (!this.element.hidden) this.render(); };
    this.store.addEventListener('change', this._onStoreChange);
  }

  status(text) {
    const el = this.element.querySelector('[data-prog-status]');
    if (el) el.textContent = text;
  }

  async runAction(fn) {
    if (this.busy) return;
    this.busy = true;
    this.render();
    try {
      const msg = await fn();
      if (msg) this.status(msg);
    } catch (err) {
      this.status(err?.message || '操作失败，请稍后重试');
    } finally {
      this.busy = false;
      this.render();
    }
  }

  open(bvid) {
    if (this.destroyed) return;
    this.element.hidden = false;
    this.element.querySelector('.prog-body').scrollTop = 0;
    this.activities.open(bvid);
    this.render();
    this.element.querySelector('.prog-close')?.focus();
  }

  close() {
    this.element.hidden = true;
  }

  render() {
    if (this.destroyed) return;
    this.activities.render();
    const p = this.store.progress;
    const idState = this.store.identity.state;
    const career = this.store.career;
    const summary = this.store.summary;
    const cloud = this.store.cloudState;

    const av = this.element.querySelector('[data-prog-avatar]');
    if (av) {
      if (idState.avatar) {
        const img = new Image();
        img.src = idState.avatar;
        img.alt = '';
        av.replaceChildren(img);
      } else {
        const badgeChar = (idState.displayName || '').replace(/^干员#?/, '').trim().slice(0, 1) || 'OP';
        av.textContent = '';
        const span = document.createElement('span');
        span.textContent = badgeChar;
        av.append(span);
      }
    }
    this.element.querySelector('[data-prog-name]').textContent = idState.displayName;
    this.element.querySelector('[data-prog-rank]').textContent = `Lv.${career.level} ${career.rankTitle}`;
    this.element.querySelector('[data-prog-uid]').textContent = idState.source === 'toy' && idState.authenticated
      ? 'B站 Toy 身份 · 云存档已同步'
      : '本地干员 · 离线存档';
    this.element.querySelector('[data-prog-xp-fill]').style.width = `${career.pct}%`;
    this.element.querySelector('[data-prog-xp-text]').textContent = career.level >= 30
      ? `总经验 ${career.xp} · 已达满级`
      : `经验 ${career.intoLevel} / ${career.stepXp}（累计 ${career.xp}）`;
    const cloudBadge = this.element.querySelector('[data-prog-cloud-badge]');
    cloudBadge.textContent = cloud.message;
    cloudBadge.dataset.status = cloud.status;

    const authBtn = this.element.querySelector('[data-prog-auth]');
    authBtn.hidden = !(idState.inToy && !idState.authenticated);
    authBtn.disabled = this.busy;

    const econ = p.economy || {};
    this.element.querySelector('[data-prog-stats]').innerHTML = [
      ['军需点数', econ.points || 0],
      ['持有箱数', totalOwnedCases(econ)],
      ['累计击杀', p.kills],
      ['完成局数', p.matches],
      ['总胜场', p.wins],
    ].map(([label, val]) => `<div class="prog-stat-box"><strong>${val}</strong><span>${label}</span></div>`).join('');

    const bio = p.infection;
    const line = this.element.querySelector('[data-prog-infection]');
    line.hidden = !bio || !(bio.rounds || bio.downs || bio.eliminations || bio.infections);
    line.textContent = line.hidden ? '' :
      `生化对抗 · ${bio.rounds} 回合 · ${bio.wins} 胜 · ${bio.downs} 击倒 · ${bio.headshots} 爆头 · ${bio.infections} 感染 · ${bio.eliminations} 永久淘汰`;

    this.element.querySelector('[data-prog-unlock-summary]').textContent =
      `已解锁 ${summary.skinsUnlocked} / ${summary.skinsTotal} 皮肤与匕首 · ${summary.glovesUnlocked} / ${summary.glovesTotal} 手套 · ${summary.agentsUnlocked} / ${summary.agentsTotal} 探员`;

    // Render real bundled knife & gun preview showcase cards for Follow & Triple gifts
    const renderGiftShowcase = (container, skinIds, unlocked) => {
      if (!container) return;
      container.replaceChildren();
      for (const id of skinIds) {
        const s = getSkin(id);
        if (!s) continue;
        const isKnife = s.weapon === 'knife';
        const cleanName = s.name.replace(' · 原厂涂装', '');
        const sub = isKnife ? '匕首' : (getWeapon(s.weapon)?.name || s.weapon);
        const tile = document.createElement('div');
        tile.className = `prog-gift-tile ${isKnife ? 'is-knife' : 'is-gun'}${unlocked ? ' owned' : ''}`;
        tile.dataset.previewSkin = s.id;
        tile.innerHTML = `
          <div class="prog-gift-art">
            <span class="prog-gift-kind">${isKnife ? '匕首' : sub}</span>
            <img src="${skinPreviewURL(s)}" alt="${cleanName}" loading="eager" decoding="async">
          </div>
          <div class="prog-gift-caption">
            <strong>${cleanName}</strong>
          </div>
        `;
        container.append(tile);
      }
    };

    // Follow card
    renderGiftShowcase(this.element.querySelector('[data-follow-showcase]'), FOLLOW_SHOWCASE_IDS, p.social.followed);
    const followAgents = TOY_FOLLOW_AGENT_IDS.map((id) => getAgent(id)?.name?.split(' ')[0] || id).join('、');
    this.element.querySelector('[data-follow-items]').textContent =
      `另含 ${followAgents} 2 名专属探员与 6 款步枪/狙击/手枪涂装，共 ${TOY_FOLLOW_AGENT_IDS.length + TOY_FOLLOW_SKIN_IDS.length} 件永久解锁`;
    const followState = this.element.querySelector('[data-follow-state]');
    followState.textContent = p.social.followed ? '已领取' : '待领取';
    followState.classList.toggle('done', p.social.followed);
    this.element.querySelector('[data-social-card="follow"]').classList.toggle('unlocked', p.social.followed);
    this.element.querySelector('[data-follow-dot]').hidden = p.social.followed;
    this.element.querySelector('[data-follow-btn-dot]').hidden = p.social.followed;
    this.element.querySelector('[data-check-follow-label]').textContent = p.social.followed ? '已解锁关注礼包' : '验证关注并领取';

    // Triple card
    renderGiftShowcase(this.element.querySelector('[data-triple-showcase]'), TRIPLE_SHOWCASE_IDS, p.social.tripled);
    const tripleAgents = TOY_TRIPLE_AGENT_IDS.map((id) => getAgent(id)?.name?.split(' ')[0] || id).join('、');
    this.element.querySelector('[data-triple-items]').textContent =
      `另含 ${tripleAgents} 2 名王牌探员与 6 款人气枪械涂装，共 ${TOY_TRIPLE_AGENT_IDS.length + TOY_TRIPLE_SKIN_IDS.length} 件永久解锁`;
    this.element.querySelector('[data-triple-steps]').innerHTML = [
      ['点赞', p.social.liked || p.social.tripled],
      ['投币', p.social.coined || p.social.tripled],
      ['收藏', p.social.favorited || p.social.tripled],
    ].map(([label, done]) => `<span class="prog-step ${done ? 'done' : ''}"><i class="prog-step-mark" aria-hidden="true">${done ? '✓' : '·'}</i>${label}</span>`).join('');
    const tripleState = this.element.querySelector('[data-triple-state]');
    tripleState.textContent = p.social.tripled ? '已领取' : '待三连';
    tripleState.classList.toggle('done', p.social.tripled);
    this.element.querySelector('[data-social-card="triple"]').classList.toggle('unlocked', p.social.tripled);
    this.element.querySelector('[data-triple-dot]').hidden = p.social.tripled;
    this.element.querySelector('[data-triple-btn-dot]').hidden = p.social.tripled;
    this.element.querySelector('[data-check-triple-label]').textContent = p.social.tripled ? '已解锁三连礼包' : '验证三连并领取';

    // Disable action buttons while busy
    for (const btn of this.element.querySelectorAll('[data-prog-sync],[data-check-follow],[data-check-triple],[data-go-follow],[data-go-video]')) {
      btn.disabled = this.busy;
    }

    // Milestone roadmap
    const roadmap = this.element.querySelector('[data-prog-roadmap]');
    roadmap.replaceChildren();
    for (const item of ROADMAP_ITEMS) {
      const isAgent = item.kind === 'agent';
      const obj = isAgent ? getAgent(item.id) : getSkin(item.id);
      if (!obj) continue;
      const req = isAgent ? getAgentUnlockRequirement(item.id) : getSkinUnlockRequirement(item.id);
      const ev = evaluateRequirement(req, p);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `prog-milestone ${ev.unlocked ? 'unlocked' : 'locked'}`;
      const thumb = isAgent
        ? `<div class="prog-ms-badge">${obj.team}</div>`
        : `<img src="${skinPreviewURL(obj)}" alt="" loading="lazy" decoding="async">`;
      const subtitle = isAgent ? `${obj.team} 探员` : (obj.weapon === 'knife' ? '近战匕首' : (getWeapon(obj.weapon)?.name || obj.weapon));
      card.innerHTML = `
        <div class="prog-ms-art">${thumb}</div>
        <div class="prog-ms-info">
          <span class="prog-ms-sub">${subtitle}</span>
          <strong>${obj.name}</strong>
          <small>${ev.progressText}</small>
          <div class="prog-ms-bar"><i style="width:${ev.pct}%"></i></div>
        </div>
        <span class="prog-ms-status">${ev.unlocked ? '去装备 →' : `${ev.pct}%`}</span>
      `;
      card.onclick = () => {
        this.close();
        if (isAgent) this.onOpenAgents();
        else this.onOpenSkins();
      };
      roadmap.append(card);
    }
  }

  destroy() {
    this.destroyed = true;
    this.store.removeEventListener('change', this._onStoreChange);
    this.element.remove();
  }
}
