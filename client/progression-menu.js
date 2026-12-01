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
import { AGENT_ASSETS } from '../shared/agent-assets.js';
import { imageAssetURL } from './image-asset-url.js';
import { skinPreviewURL } from './skin-preview.js';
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

function rewardList(skins, agents) {
  return [...skins.map(id => getSkin(id)?.name), ...agents.map(id => getAgent(id)?.name)].filter(Boolean).join('、');
}

export class ProgressionMenu {
  constructor({ progressStore = null } = {}) {
    this.store = progressStore || getSharedToyProgress();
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
      <section class="prog-card hub-sheet">
        <header class="prog-header hub-heading">
          <h2 id="prog-menu-title">成长福利</h2>
          <button type="button" class="prog-close hub-dismiss" aria-label="关闭成长福利" title="关闭"></button>
        </header>

        <div class="prog-switch" role="group" aria-label="福利类别">
          <button type="button" data-prog-view="career" aria-pressed="true">实战成长</button>
          <button type="button" data-prog-view="social" aria-pressed="false">互动礼包</button>
        </div>
        <div class="prog-body">
          <section class="prog-hero" data-prog-pane="career">
            <div class="prog-profile">
              <div class="prog-avatar" data-prog-avatar><span>OP</span></div>
              <div class="prog-profile-meta">
                <div class="prog-name-row">
                  <strong data-prog-name>干员读取中…</strong>
                  <span class="prog-rank-pill" data-prog-rank>Lv.1 列兵新秀</span>
                </div>
                <div class="prog-xp-bar"><i data-prog-xp-fill style="width:0%"></i></div>
                <div class="prog-xp-meta">
                  <span data-prog-xp-text>经验 0 / 600</span>
                  <span data-prog-cloud-badge>本地存档</span>
                </div>
              </div>
              <button type="button" class="prog-btn-gold" data-prog-auth hidden>授权 B站 Toy 身份</button>
            </div>

            <div class="prog-stats-grid" data-prog-stats></div>
          </section>

          <section class="prog-section" data-prog-pane="career">
            <div class="prog-section-head">
              <h3>解锁进度</h3>
              <small data-prog-unlock-summary></small>
            </div>
            <div class="prog-roadmap" data-prog-roadmap></div>
          </section>

          <section class="prog-section" data-prog-pane="social" aria-label="互动礼包" hidden>
            <div class="prog-social-grid">
              <article class="prog-social-card" data-social-card="follow">
                <div class="prog-social-top">
                  <div>
                    <div class="prog-tag-row">
                      <h3>关注礼包</h3>
                    </div>
                    <h4>${TOY_FOLLOW_SKIN_IDS.length} 款皮肤 · ${TOY_FOLLOW_AGENT_IDS.length} 名探员</h4>
                  </div>
                </div>
                <div class="prog-gift-showcase" data-follow-showcase></div>
                <details><summary>查看奖励</summary><p class="prog-social-items" data-follow-items></p></details>
                <div class="prog-social-actions">
                  <button type="button" class="prog-btn-subtle" data-go-follow>前往 UP 主主页</button>
                  <button type="button" class="prog-btn-gold prog-claim-cta" data-check-follow>
                    <span data-check-follow-label>验证关注并领取</span>
                  </button>
                </div>
              </article>

              <article class="prog-social-card" data-social-card="triple">
                <div class="prog-social-top">
                  <div>
                    <div class="prog-tag-row">
                      <h3>三连礼包</h3>
                    </div>
                    <h4>${TOY_TRIPLE_SKIN_IDS.length} 款皮肤 · ${TOY_TRIPLE_AGENT_IDS.length} 名探员</h4>
                  </div>
                </div>
                <div class="prog-gift-showcase" data-triple-showcase></div>
                <div class="prog-triple-steps" data-triple-steps></div>
                <details><summary>查看奖励</summary><p class="prog-social-items" data-triple-items></p></details>
                <div class="prog-social-actions">
                  <button type="button" class="prog-btn-subtle" data-go-video>前往视频三连</button>
                  <button type="button" class="prog-btn-gold prog-claim-cta" data-check-triple>
                    <span data-check-triple-label>验证三连并领取</span>
                  </button>
                </div>
              </article>
            </div>
          </section>

        </div>

        <footer class="prog-footer">
          <div class="prog-status" role="status" aria-live="polite" data-prog-status></div>
        </footer>
      </section>
    `;
    document.body.append(modal);
    this.element = modal;

    modal.querySelector('.prog-close').onclick = () => this.close();
    for (const button of modal.querySelectorAll('[data-prog-view]')) {
      button.onclick = () => {
        for (const tab of modal.querySelectorAll('[data-prog-view]')) tab.setAttribute('aria-pressed',String(tab === button));
        for (const pane of modal.querySelectorAll('[data-prog-pane]')) pane.hidden = pane.dataset.progPane !== button.dataset.progView;
        modal.querySelector('.prog-body').scrollTop = 0;
        this.status('');
      };
    }
    modal.querySelector('[data-prog-auth]').onclick = () => this.runAction(async () => {
      await this.store.identity.authorize();
      await this.store.loadFromCloud();
      return this.store.identity.state.message;
    });
    modal.querySelector('[data-go-follow]').onclick = () => this.runAction(async () => {
      const ok = await this.store.identity.openAuthorSpace();
      return ok ? '已打开 UP 主主页。关注后回到这里领取。' : '请在 B 站关注 UP 主，再返回领取。';
    });
    modal.querySelector('[data-go-video]').onclick = () => this.runAction(async () => {
      const ok = await this.store.identity.openAuthorVideo();
      return ok ? '已打开关联视频。三连后回到这里领取。' : '请在关联视频完成点赞、投币和收藏，再返回领取。';
    });
    modal.querySelector('[data-check-follow]').onclick = () => this.runAction(async () => {
      const res = await this.store.verifyToyFollow();
      return res.message;
    });
    modal.querySelector('[data-check-triple]').onclick = () => this.runAction(async () => {
      const res = await this.store.verifyToyTriple();
      return res.message;
    });

    modal.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') { e.preventDefault(); this.close(); }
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

  open() {
    if (this.destroyed) return;
    this.previousFocus = document.activeElement;
    this.element.hidden = false;
    this.render();
    this.element.querySelector('.prog-close')?.focus();
  }

  close() {
    if (this.element.hidden) return;
    this.element.hidden = true;
    this.previousFocus?.focus?.({preventScroll:true});
  }

  render() {
    if (this.destroyed) return;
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
    this.element.querySelector('[data-prog-xp-fill]').style.width = `${career.pct}%`;
    this.element.querySelector('[data-prog-xp-text]').textContent = career.level >= 30
      ? `总经验 ${career.xp} · 已达满级`
      : `经验 ${career.intoLevel} / ${career.stepXp}`;
    const cloudBadge = this.element.querySelector('[data-prog-cloud-badge]');
    cloudBadge.textContent = this.store.isToy ? cloud.message : '本地存档';
    cloudBadge.dataset.status = cloud.status;

    const authBtn = this.element.querySelector('[data-prog-auth]');
    authBtn.hidden = !(idState.inToy && !idState.authenticated);
    authBtn.disabled = this.busy;

    this.element.querySelector('[data-prog-stats]').innerHTML = [
      ['击杀', p.kills],
      ['爆头', p.headshots],
      ['对局', p.matches],
      ['回合', p.rounds],
      ['胜场', p.wins],
    ].map(([label, val]) => `<div class="prog-stat-box"><strong>${val}</strong><span>${label}</span></div>`).join('');

    this.element.querySelector('[data-prog-unlock-summary]').textContent =
      `皮肤 ${summary.skinsUnlocked} / ${summary.skinsTotal} · 探员 ${summary.agentsUnlocked} / ${summary.agentsTotal}`;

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
    this.element.querySelector('[data-follow-items]').textContent = rewardList(TOY_FOLLOW_SKIN_IDS, TOY_FOLLOW_AGENT_IDS);
    this.element.querySelector('[data-social-card="follow"]').classList.toggle('unlocked', p.social.followed);
    this.element.querySelector('[data-check-follow-label]').textContent = p.social.followed ? '已解锁关注礼包' : '验证关注并领取';

    // Triple card
    renderGiftShowcase(this.element.querySelector('[data-triple-showcase]'), TRIPLE_SHOWCASE_IDS, p.social.tripled);
    this.element.querySelector('[data-triple-items]').textContent = rewardList(TOY_TRIPLE_SKIN_IDS, TOY_TRIPLE_AGENT_IDS);
    this.element.querySelector('[data-triple-steps]').innerHTML = [
      ['点赞', p.social.liked || p.social.tripled],
      ['投币', p.social.coined || p.social.tripled],
      ['收藏', p.social.favorited || p.social.tripled],
    ].map(([label, done]) => `<span class="prog-step ${done ? 'done' : ''}"><i class="prog-step-mark" aria-hidden="true">${done ? '✓' : '·'}</i>${label}</span>`).join('');
    this.element.querySelector('[data-social-card="triple"]').classList.toggle('unlocked', p.social.tripled);
    this.element.querySelector('[data-check-triple-label]').textContent = p.social.tripled ? '已解锁三连礼包' : '验证三连并领取';

    // Disable action buttons while busy
    for (const btn of this.element.querySelectorAll('[data-check-follow],[data-check-triple],[data-go-follow],[data-go-video]')) {
      const claimed = btn.matches('[data-check-follow],[data-go-follow]') ? p.social.followed : p.social.tripled;
      btn.disabled = this.busy || claimed;
      if (btn.matches('[data-go-follow],[data-go-video]')) btn.hidden = claimed;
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
      const card = document.createElement('article');
      card.className = `prog-milestone ${ev.unlocked ? 'unlocked' : 'locked'}`;
      const preview = AGENT_ASSETS[item.id]?.preview;
      const thumb = isAgent && preview
        ? `<img class="prog-ms-agent" src="${imageAssetURL(typeof preview==='string'?preview:preview.file)}" alt="" loading="lazy">`
        : isAgent ? `<span>${obj.team}</span>`
        : `<img src="${skinPreviewURL(obj)}" alt="" loading="lazy" decoding="async">`;
      const name = isAgent ? obj.name.split(/\s*\|\s*|\s+·\s+/)[0] : obj.name;
      card.title = obj.name;
      card.innerHTML = `
        <div class="prog-ms-art">${thumb}</div>
        <div class="prog-ms-info">
          <strong>${name}</strong>
          <small>${ev.unlocked ? '已解锁' : ev.progressText}</small>
          <div class="prog-ms-bar" aria-hidden="true"><i style="width:${ev.pct}%"></i></div>
        </div>
      `;
      roadmap.append(card);
    }
  }

  destroy() {
    this.destroyed = true;
    this.store.removeEventListener('change', this._onStoreChange);
    this.element.remove();
  }
}
