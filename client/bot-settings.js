import {botDifficultyName,normalizeBotDifficulty} from '../shared/bot-difficulty.js';

export function mountBotSettings(settingsUI, { getState, onChange }) {
  const panel = document.createElement('section');
  panel.innerHTML = `
    <div class="settings-panel-head">
      <h3>人机难度</h3>
    </div>
    <div class="settings-group">
      <label class="config-row">
        <span><strong>AI 难度</strong><small id="bot-difficulty-status" role="status"></small></span>
        <select id="bot-difficulty">
          <option value="easy">轻松 · 手机入门</option>
          <option value="normal">普通 · 均衡默认</option>
          <option value="hard">困难 · 强化枪法与配合</option>
          <option value="vitality">挑战 Vitality 全队 · 职业风格</option>
        </select>
      </label>
    </div>
    <details class="settings-disclosure">
      <summary>难度区别</summary>
      <ul class="settings-info-list">
        <li><b>轻松</b>　反应较慢，连败后维持当前难度。</li>
        <li><b>普通与困难</b>　人机会根据回合结果调整强度。困难档反应更快，瞄准更准。</li>
        <li><b>Vitality 挑战</b>　对手为 flameZ、mezii、apEX、ropz 和 ZywOo，好友加入己方。</li>
      </ul>
    </details>`;

  const select = panel.querySelector('#bot-difficulty');
  const status = panel.querySelector('#bot-difficulty-status');
  let pending = false, timer;

  function refresh() {
    const state = getState();
    if (!pending) select.value = normalizeBotDifficulty(state.value);
    select.disabled = pending || (state.connected && !state.host);
    status.textContent = pending
      ? '正在等待服务器确认…'
      : state.connected
        ? (state.host ? '你是房主，修改将同步到整个房间。' : `当前房间：${botDifficultyName(state.value)}（仅房主可修改）`)
        : '创建新房间时默认使用此难度。';
  }

  function settle() { pending = false; clearTimeout(timer); refresh(); }
  select.onchange = () => {
    const state = getState();
    if (state.connected && !state.host) { refresh(); return; }
    if (state.connected) { pending = true; timer = setTimeout(settle, 5000); }
    onChange(normalizeBotDifficulty(select.value));
    refresh();
  };

  settingsUI.registerTab({ group: 'match', id: 'bots', label: '人机难度', panel, onSelect: refresh });
  const origOpen = settingsUI.open;
  settingsUI.open = (tab) => { refresh(); origOpen(tab); };
  refresh();
  return { refresh, settle };
}
