import { seenVideos, videoNoticeKey } from '../scripts/maps/mode-ui/toy-identity.js';
import { fetchGameApi, getStaticRuntime } from '../shared/static-runtime.js';
import { activityIsOpen, normalizeVideoActivity } from '../shared/video-activities.js';
import { describeRewardGrant } from '../shared/rewards.js';
import { skinPreviewURL } from './skin-preview.js';
import { imageAssetURL } from './image-asset-url.js';

async function fetchCatalog(history = false) {
  const { response } = await fetchGameApi('/perf/activities.json' + (history ? '?history=1' : ''), { cache: 'no-store' });
  if (response.status === 404) throw Error('当前入口暂未开放视频活动');
  if (!response.ok) throw Error('活动暂时无法加载，请稍后刷新');
  const data = await response.json();
  if (!data.ok || !Array.isArray(data.activities)) throw Error('活动列表暂不可用');
  const activities = data.activities.map(normalizeVideoActivity).filter(Boolean);
  const active = [], ended = [];
  for (const task of activities) {
    if (activityIsOpen(task, data.now)) active.push(task);
    else if (task.expiresAt && task.expiresAt <= data.now) ended.push(task);
  }
  return { active, ended };
}

export async function fetchVideoActivities() {
  return (await fetchCatalog()).active;
}

export function mountVideoActivities(menu) {
  const root = menu.element;
  const panel = root.querySelector('[data-activities]');
  const list = panel.querySelector('[data-activity-list]');
  const refreshButton = root.querySelector('[data-refresh-activities]');
  const status = document.createElement('span');
  status.setAttribute('role', 'status');
  status.style.marginRight = '10px';
  refreshButton.before(status);
  const store = menu.store;
  const feedback = new Map();
  let owner = store.uid;
  const nav = panel.querySelector('.video-nav');
  const body = root.querySelector('.prog-body');
  let filter = 'home';
  let tasks = [];
  let history = [];
  let swipeStart;
  function navigate(value) {
    filter = value;
    render();
    body.scrollTop = 0;
  }
  function navButton(label, action, selected, ariaLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
    if (selected !== undefined) button.setAttribute('aria-pressed', String(selected));
    button.onclick = action;
    nav.append(button);
  }
  function pendingTasks() {
    return tasks.filter(t => !store.progress.claimedVideoIds.includes(t.bvid));
  }
  function move(delta) {
    const pending = pendingTasks();
    if (filter !== 'home' || pending.length < 2) return;
    const index = Math.max(0, pending.findIndex(t => t.bvid === featured));
    featured = pending[(index + delta + pending.length) % pending.length].bvid;
    render();
  }
  list.addEventListener('touchstart', e => {
    swipeStart = e.touches.length === 1 && e.target.closest('.featured') && !e.target.closest('button')
      ? e.touches[0] : null;
  }, { passive: true });
  list.addEventListener('touchend', e => {
    if (!swipeStart) return;
    const dx = e.changedTouches[0].clientX - swipeStart.clientX;
    const dy = e.changedTouches[0].clientY - swipeStart.clientY;
    swipeStart = null;
    if (Math.abs(dx) > Math.max(42, Math.abs(dy) * 1.5)) move(dx < 0 ? 1 : -1);
  }, { passive: true });
  let failed = false;
  let request = 0;
  let featured = null;
  let requested = null;
  const observer = new IntersectionObserver(entries => {
    if (root.hidden || document.hidden || owner !== store.uid) return;
    const seen = seenVideos(owner);
    const before = seen.size;
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.3 && list.contains(entry.target)) {
        seen.add(entry.target.dataset.video);
        observer.unobserve(entry.target);
      }
    }
    if (seen.size === before) return;
    try {
      localStorage.setItem(videoNoticeKey(owner), JSON.stringify([...seen].slice(-500)));
      window.dispatchEvent(new Event('cs2-activities-seen'));
    } catch {
      // Keep the badge if the browser refuses local storage.
    }
  }, {root: root.querySelector('.prog-body'), threshold: 0.3});

  function update({active, ended}) {
    tasks = active;
    history = ended;
    featured = requested;
    requested = null;
    failed = false;
    render();
  }

  async function refresh() {
    const seq = ++request;
    refreshButton.disabled = true;
    status.textContent = '正在查询视频活动…';
    panel.hidden = false;
    try {
      const next = await fetchCatalog(true);
      if (seq !== request) return;
      status.textContent = '';
      update(next);
    } catch (error) {
      if (seq !== request) return;
      status.textContent = error.message === '当前入口暂未开放视频活动'
        ? error.message : '活动加载失败，请检查网络后重试';
      failed = true;
      tasks = [];
      history = [];
      render();
    } finally {
      if (seq === request) refreshButton.disabled = false;
    }
  }
  refreshButton.onclick = refresh;
  document.addEventListener('visibilitychange', () => {
    if (!root.hidden && !document.hidden) render();
  });
  window.addEventListener('cs2-activities-updated', event => {
    if (root.hidden || menu.busy) return;
    const next = event.detail.map(normalizeVideoActivity).filter(Boolean);
    if (!failed && JSON.stringify(next) === JSON.stringify(tasks)) return;
    refresh();
  });

  function render() {
    observer.disconnect();
    if (root.hidden) return;
    if (owner !== store.uid) {
      feedback.clear();
      owner = store.uid;
      featured = null;
    }
    const home = filter === 'home';
    body.classList.toggle('video-browser', !home);
    panel.hidden = home && !status.textContent && !failed && !tasks.length && !history.length;
    refreshButton.hidden = !failed;
    list.replaceChildren();
    nav.replaceChildren();
    const claimedIds = new Set(store.progress.claimedVideoIds);
    const seen = seenVideos(owner);
    const pending = pendingTasks();
    const claimedTasks = tasks.filter(t => claimedIds.has(t.bvid));
    let ordered;
    if (home) {
      if (panel.hidden || failed) return;
      const first = pending.find(t => t.bvid === featured)
        || pending.find(t => t.pinned)
        || pending.find(t => !seen.has(t.bvid)) || pending[0];
      featured = first?.bvid;
      ordered = first ? [first, ...pending.filter(t => t !== first).slice(0, 2)] : [];
      const heading = document.createElement('strong');
      heading.textContent = '视频活动';
      nav.append(heading);
      if (pending.length > 1) {
        navButton('‹', () => move(-1), undefined, '上一个活动');
        const page = document.createElement('span');
        page.textContent = (pending.indexOf(first) + 1) + ' / ' + pending.length;
        nav.append(page);
        navButton('›', () => move(1), undefined, '下一个活动');
      }
      const count = tasks.length ? '（' + tasks.length + '）' : '';
      navButton('全部活动' + count + ' ›', () => navigate(tasks.length ? 'all' : 'ended'));
    } else {
      navButton('‹ 福利', () => navigate('home'));
      for (const [key, label] of [['all','全部'], ['pending','未完成'], ['claimed','已领取'], ['ended','已结束']]) {
        navButton(label, () => navigate(key), filter === key);
      }
      if (failed) return;
      ordered = {all: [...pending, ...claimedTasks], pending, claimed: claimedTasks, ended: history}[filter];
      if (!ordered.length) {
        const empty = document.createElement('p');
        empty.className = 'video-empty';
        empty.textContent = {all:'暂无进行中的活动', pending:'暂无待完成活动', claimed:'暂无已领取奖励', ended:'暂无已结束活动'}[filter];
        list.append(empty);
      }
    }
    const ended = filter === 'ended';
    for (const task of ordered) {
      const claimed = claimedIds.has(task.bvid);
      const hero = home && task.bvid === featured;
      const card = document.createElement('article');
      card.dataset.video = task.bvid;
      card.className = 'video-task' + (hero ? ' featured' : '') + (claimed ? ' claimed' : '');
      card.innerHTML = `
        <div class="video-copy">
          <div class="video-category"><span>视频三连</span><time></time></div>
          <h3></h3>
          <div class="video-rewards"></div>
          <small></small>
        </div>
        <div class="video-actions">
          <button type="button" class="prog-btn-gold">前往三连 ↗</button>
          <button type="button" class="prog-btn-subtle">验证并领取</button>
        </div>`;
      card.querySelector('h3').textContent = task.title;
      if (!ended && !claimed && !seen.has(task.bvid)) card.querySelector('.video-category').classList.add('unread');
      if (task.expiresAt) {
        const date = new Date(task.expiresAt);
        const time = card.querySelector('time');
        time.dateTime = date.toISOString();
        time.textContent = date.toLocaleString('zh-CN', {month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'}) + ' 截止';
      }
      card.querySelector('small').textContent = feedback.get(task.bvid) || '';
      const rewards = task.rewards.map(grant => describeRewardGrant(grant, { skinPreview: skinPreviewURL, assetUrl: imageAssetURL }));
      const art = rewards.find(r => r.type === 'skin') || rewards.find(r => r.previewImage);
      if (hero) {
        const base = getStaticRuntime() ? './' : '/perf/';
        card.style.backgroundImage = 'url("' + base + 'mode-previews/de_mirage-performance.webp")';
      }
      if (hero && task.coverURL) {
        const cover = new Image();
        cover.className = 'video-cover';
        cover.alt = '';
        cover.referrerPolicy = 'no-referrer';
        cover.onerror = () => cover.remove();
        cover.src = task.coverURL;
        card.prepend(cover);
      }
      if (art?.previewImage) {
        const image = new Image();
        image.loading = hero ? 'eager' : 'lazy';
        image.alt = '';
        image.className = 'video-art ' + art.type;
        image.src = art.previewImage;
        card.prepend(image);
      }
      for (const reward of rewards) {
        const item = document.createElement('span');
        const title = reward.type === 'skin' ? reward.subtitle + ' · ' + reward.title : reward.title;
        item.textContent = title + (reward.type === 'case' ? ' × ' + reward.quantity : '');
        card.querySelector('.video-rewards').append(item);
      }
      const [go, claim] = card.querySelectorAll('button');
      go.hidden = ended || claimed;
      go.disabled = menu.busy;
      go.onclick = () => menu.runAction(async () => {
        const opened = await store.identity.openAuthorVideo(task.bvid);
        return opened ? '完成点赞、投币、收藏后，返回福利中心领取' : '请在 B站打开视频 ' + task.bvid;
      });
      const needsAuth = store.isToy && !store.identity.state.authenticated;
      claim.disabled = ended || claimed || menu.busy;
      if (claimed) claim.textContent = '已领取';
      else if (ended) claim.textContent = '已结束';
      else if (needsAuth) claim.textContent = '授权并验证';
      claim.onclick = () => menu.runAction(async () => {
        if (needsAuth) await store.identity.authorize();
        const uid = store.uid;
        const message = await store.claimVideoActivity(task, fetchVideoActivities);
        if (store.uid === uid) feedback.set(task.bvid, message);
        return message;
      });
      if (home && !hero && document.body.classList.contains('arena-lobby')) {
        const select = document.createElement('button');
        select.type = 'button';
        select.className = 'video-select';
        select.setAttribute('aria-label', '查看活动 ' + task.title);
        select.textContent = '›';
        select.onclick = () => {
          featured = task.bvid;
          navigate('home');
          list.querySelector('.featured .video-actions button')?.focus({preventScroll:true});
        };
        card.append(select);
      }
      list.append(card);
      if (!ended && !claimed && !seen.has(task.bvid)) observer.observe(card);
    }
  }
  return { render, open(bvid) {
    filter = 'home';
    requested = featured = bvid || null;
    return refresh();
  } };
}
