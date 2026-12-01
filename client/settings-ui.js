import {mobileDevice} from './device-profile.js';
import { DEFAULT_CROSSHAIR, normalizeCrosshair, decodeCrosshairCode, DEFAULT_SENSITIVITY, MIN_SENSITIVITY, MAX_SENSITIVITY, DEFAULT_ZOOM_SENSITIVITY, normalizeMouseSensitivity } from '../shared/cs2-settings.js';
import { Crosshair } from './crosshair.js';
import { VISUAL_STYLE_PRESETS, normalizeVisualStyle } from './arena-look-presets.js';
import { preferences } from './persistence.js';

const SENS_PRESETS = [
  { value: 1.6, tag: '低敏' },
  { value: 4.0, tag: '偏稳' },
  { value: DEFAULT_SENSITIVITY, tag: '默认' },
  { value: 12.0, tag: '偏快' },
  { value: 18.0, tag: '高敏' },
  { value: 28.0, tag: '触控板' },
];

const ZOOM_PRESETS = [
  { value: 0.82, label: '0.82', tag: 'CS 经典' },
  { value: 1.0, label: '1.00', tag: '默认 1:1' },
  { value: 1.25, label: '1.25', tag: '快速甩狙' },
];

const CROSSHAIR_PRESETS = [
  { id: 'donk', label: 'donk 默认', settings: DEFAULT_CROSSHAIR },
  { id: 'classic-green', label: '经典绿十字', settings: { ...DEFAULT_CROSSHAIR, style: 4, size: 2.5, thickness: 1, gap: -2, color: 5, red: 50, green: 255, blue: 80, outline: true, outlineThickness: 1, dot: false, tStyle: false } },
  { id: 'cyan-compact', label: '紧凑青色', settings: { ...DEFAULT_CROSSHAIR, style: 4, size: 1.5, thickness: 1, gap: -3, color: 5, red: 0, green: 230, blue: 255, outline: true, outlineThickness: 0.5, dot: false, tStyle: false } },
  { id: 'dot-precision', label: '单点精瞄', settings: { ...DEFAULT_CROSSHAIR, style: 4, size: 0, thickness: 1.5, gap: 0, color: 5, red: 255, green: 230, blue: 0, outline: true, outlineThickness: 1, dot: true, tStyle: false } },
  { id: 'white-contrast', label: '高对比纯白', settings: { ...DEFAULT_CROSSHAIR, style: 4, size: 2, thickness: 1, gap: -2, color: 5, red: 255, green: 255, blue: 255, outline: true, outlineThickness: 1, dot: false, tStyle: false } },
];

const COLOR_SWATCHES = [
  { label: '薄荷绿', rgb: [0, 255, 165] },
  { label: '经典绿', rgb: [50, 255, 50] },
  { label: '亮青', rgb: [0, 230, 255] },
  { label: '亮黄', rgb: [255, 230, 0] },
  { label: '纯白', rgb: [255, 255, 255] },
  { label: '猩红', rgb: [255, 59, 48] },
];

const TAB_ICONS = {
  video: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="2.5" width="13" height="9" rx="1"/><path d="M5.5 14h5M8 11.5V14"/></svg>',
  audio: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2.5 6h2.8L9 3v10l-3.7-3H2.5V6z"/><path d="M11.5 5.5a3.5 3.5 0 0 1 0 5M13.3 3.8a6 6 0 0 1 0 8.4"/></svg>',
  mouse: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="1.5" width="8" height="13" rx="4"/><path d="M8 1.5v4.5"/></svg>',
  crosshair: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="8" cy="8" r="3.5"/><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3"/></svg>',
  keys: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="1.5" y="3.5" width="13" height="9" rx="1"/><path d="M4 6.5h1.5M7.2 6.5h1.5M10.5 6.5H12M4.5 9.5h7"/></svg>',
  bots: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="4.5" width="10" height="8" rx="1.5"/><path d="M8 2v2.5M6 8.5h.01M10 8.5h.01M6 10.8h4"/></svg>',
  touch: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="4" y="1.5" width="8" height="13" rx="1.5"/><path d="M7 12h2"/></svg>',
};

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function setRangeFill(input) {
  if (!input) return;
  const min = Number(input.min || 0), max = Number(input.max || 100), val = Number(input.value || 0);
  const pct = max > min ? clampNumber(((val - min) / (max - min)) * 100, 0, 100) : 0;
  input.style.setProperty('--range-pct', pct.toFixed(1) + '%');
}

function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(n => clampNumber(Math.round(n || 0), 0, 255).toString(16).padStart(2, '0')).join('');
}

function hexToRgb(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function readStoredDpi() {
  try {
    const n = Number(preferences.getItem('dust2.mouse-dpi'));
    return [400, 800, 1600, 3200].includes(n) ? n : 800;
  } catch {
    return 800;
  }
}

export function mountSettings({
  controls,
  crosshair,
  getSettings,
  onSettings,
  videoDefaults = { aspect: '16:9', display: 'bars' },
  isInMatch = () => false,
}) {
  const modal = document.createElement('div');
  modal.className = 'overlay settings-overlay';
  modal.id = 'settings-menu';
  modal.hidden = true;
  modal.setAttribute('role','dialog');
  modal.setAttribute('aria-modal','true');
  modal.setAttribute('aria-labelledby','settings-title');
  modal.innerHTML = `<section class="config-card hub-sheet">
    <header class="hub-heading"><h2 id="settings-title">游戏设置</h2><button id="close-settings" class="hub-dismiss" type="button" aria-label="关闭游戏设置" title="关闭"></button></header>
    <div class="config-body">
      <label class="settings-section-picker">设置分类<select data-settings-section></select></label>
      <nav class="config-tabs" aria-label="设置功能分区">
        <div class="nav-section" data-nav-group="av">
          <span class="nav-section-title">画面与声音</span>
          <button data-tab="video" class="selected" type="button"><i class="tab-icon" aria-hidden="true">${TAB_ICONS.video}</i><span>画面与画质</span></button>
        </div>
        <div class="nav-section" data-nav-group="control">
          <span class="nav-section-title">操控与瞄准</span>
          <button data-tab="mouse" type="button"><i class="tab-icon" aria-hidden="true">${TAB_ICONS.mouse}</i><span>鼠标灵敏度</span></button>
          <button data-tab="crosshair" type="button"><i class="tab-icon" aria-hidden="true">${TAB_ICONS.crosshair}</i><span>准星工坊</span></button>
          <button data-tab="keys" type="button"><i class="tab-icon" aria-hidden="true">${TAB_ICONS.keys}</i><span>键盘按键</span></button>
        </div>
        <div class="nav-section" data-nav-group="match" hidden>
          <span class="nav-section-title">对局与设备</span>
        </div>
      </nav>
      <div class="config-scroll">
        <section data-panel="video">
          <div class="settings-panel-head">
            <div><h3>画面与画质</h3></div>
            <button id="reset-video" class="btn-subtle" type="button">恢复默认画面</button>
          </div>

          <div class="settings-group" data-video-group="style">
            <div class="group-header-row">
              <h4>视觉风格</h4>
            </div>
            <div class="visual-style-grid" role="group" aria-label="选择地图视觉风格">
              ${VISUAL_STYLE_PRESETS.map(p => `
                <button type="button" class="visual-style-card" data-visual-style="${p.id}" aria-pressed="false">
                  <span class="vsc-swatch" style="background:${p.swatch}"></span>
                  <div class="vsc-body">
                    <div class="vsc-top"><strong>${p.name}</strong><i class="vsc-check" aria-hidden="true">✓</i></div>
                    <p>${p.summary}</p>
                  </div>
                </button>`).join('')}
            </div>
            <p id="cs-visual-style-note" class="group-hint" hidden></p>
          </div>

          <div class="settings-group" data-video-group="texture">
            <div class="group-header-row">
              <h4>地图材质</h4>
              <span id="cs-quality-badge" class="settings-badge badge-ready">✓ 对局外可切换</span>
            </div>
            <label class="config-row" id="cs-quality-row">
              <span><strong>贴图来源</strong><small id="cs-quality-desc">默认性能重制 PBR 全 9 图极速秒进；原版贴图开局载入 CS2 原版完整材质</small></span>
              <select id="cs-quality">
                <option value="low">性能重制 PBR</option>
                <option value="high">CS2 原版贴图</option>
              </select>
            </label>
          </div>

          <div class="settings-group" data-video-group="render">
            <div class="group-header-row">
              <h4>显示、雷达与性能</h4>
            </div>
            <label class="config-row" ${mobileDevice() ? 'hidden' : ''}><span><strong>屏幕比例</strong><small>4:3 经典竞技视野或 16:9 宽屏</small></span><select id="cs-aspect"><option value="16:9">16:9 · 宽屏</option><option value="4:3">4:3 · 经典</option></select></label>
            <label class="config-row" ${mobileDevice() ? 'hidden' : ''}><span><strong>显示模式</strong><small>4:3 在宽屏下选择黑边或全屏拉伸</small></span><select id="cs-display"><option value="bars">保持比例 · 黑边</option><option value="stretch">拉伸至全屏</option></select></label>
            <label class="config-row"><span><strong>雷达方向</strong><small>小地图随视角旋转或保持固定北向</small></span><select id="cs-radar-direction"><option value="view">跟随视角</option><option value="north">固定北方</option></select></label>
            <label class="config-row"><span><strong>渲染清晰度比例</strong><small>当前分辨率：<output id="cs-render-dimensions"></output></small></span><select id="cs-flat-render-scale" aria-label="渲染清晰度比例"><option value="auto">自动 · 优先保持流畅</option><option value="0.75">75%</option><option value="1">100% · 原生优先</option><option value="1.25">125%</option><option value="1.5">150%</option></select></label>
            <label class="config-row" id="cs-mobile-clarity-row" ${mobileDevice() ? '' : 'hidden'}><span><strong>手机清晰度</strong><small>默认「清晰」兼顾细节与流畅，立即生效</small></span><select id="cs-mobile-clarity"><option value="performance">省电 · 降低分辨率</option><option value="clear">清晰 · 推荐</option><option value="sharp">高清 · 更精细</option></select></label>
          </div>

          <div class="settings-group" data-video-group="brightness">
            <h4>亮度校准</h4>
            <div class="slider-control-head">
              <div><label class="control-title" for="cs-brightness">画面亮度</label><span class="control-sub">同步影响地图、人物与第一人称武器</span></div>
              <output id="brightness-value" class="value-pill">100%</output>
            </div>
            <input id="cs-brightness" class="cs-range" aria-label="亮度" type="range" min="60" max="160" step="1">
            <div class="video-calibration" aria-label="灰度对比校准条">${[12,26,42,58,74,88,98].map(l=>`<span style="background:hsl(215 14% ${l}%)"></span>`).join('')}</div>
          </div>
        </section>

        <section data-panel="mouse" hidden>
          <div class="settings-panel-head">
            <div><h3>鼠标与瞄准手感</h3></div>
            <button id="reset-mouse" class="btn-subtle" type="button">恢复默认鼠标</button>
          </div>
          <div class="settings-group">
            <h4>基础灵敏度</h4>
            <div class="slider-control-head">
              <div><label class="control-title" for="cs-sensitivity">游戏内灵敏度</label><span class="control-sub">范围 ${MIN_SENSITIVITY}–${MAX_SENSITIVITY} · 默认 ${DEFAULT_SENSITIVITY}</span></div>
              <div class="stepper-box">
                <button type="button" class="step-btn" data-step-target="sensitivity" data-step-delta="-1" aria-label="降低游戏内灵敏度">−</button>
                <input id="cs-sensitivity" type="number" min="${MIN_SENSITIVITY}" max="${MAX_SENSITIVITY}" step="0.01">
                <button type="button" class="step-btn" data-step-target="sensitivity" data-step-delta="1" aria-label="提高游戏内灵敏度">+</button>
              </div>
            </div>
            <input id="cs-sensitivity-range" class="cs-range" aria-label="游戏内灵敏度滑块" type="range" min="${MIN_SENSITIVITY}" max="${MAX_SENSITIVITY}" step="0.01">
            <details class="settings-disclosure"><summary>灵敏度预设与 DPI 换算</summary>
            <div class="preset-strip" data-presets="sensitivity">
              ${SENS_PRESETS.map(p=>`<button type="button" class="preset-chip" data-preset-key="sensitivity" data-preset-value="${p.value}"><b>${p.value.toFixed(2)}</b><span>${p.tag}</span></button>`).join('')}
            </div>
            <div class="telemetry-strip">
              <div class="telemetry-dpi">
                <span>参考鼠标 DPI</span>
                <div class="dpi-pills" role="group" aria-label="参考鼠标 DPI">
                  ${[400,800,1600,3200].map(d=>`<button type="button" class="dpi-pill" data-dpi="${d}">${d}</button>`).join('')}
                </div>
              </div>
              <div class="telemetry-metrics">
                <div><small>等效 eDPI</small><b id="mouse-edpi">800</b></div>
                <div><small>360° 转向距离</small><b id="mouse-cm360">52.0 cm</b></div>
                <div><small>手感区间</small><b id="mouse-feel-tag">主流竞技</b></div>
              </div>
            </div>
            </details>
          </div>

          <div class="settings-group">
            <h4>开镜与反转</h4>
            <div class="slider-control-head">
              <div><label class="control-title" for="cs-zoom-sensitivity">开镜灵敏度倍率</label><span class="control-sub">AWP / 狙击镜缩放比例，范围 0.05 – 10.00</span></div>
              <div class="stepper-box">
                <button type="button" class="step-btn" data-step-target="zoomSensitivity" data-step-delta="-0.05" aria-label="降低开镜灵敏度倍率">−</button>
                <input id="cs-zoom-sensitivity" type="number" min="0.05" max="10" step="0.05">
                <button type="button" class="step-btn" data-step-target="zoomSensitivity" data-step-delta="0.05" aria-label="提高开镜灵敏度倍率">+</button>
              </div>
            </div>
            <input id="cs-zoom-sensitivity-range" class="cs-range" aria-label="开镜灵敏度滑块" type="range" min="0.1" max="5" step="0.05">
            <details class="settings-disclosure"><summary>开镜倍率预设</summary>
            <div class="preset-strip" data-presets="zoomSensitivity">
              ${ZOOM_PRESETS.map(p=>`<button type="button" class="preset-chip" data-preset-key="zoomSensitivity" data-preset-value="${p.value}"><b>${p.label}</b><span>${p.tag}</span></button>`).join('')}
            </div>
            </details>
            <label class="config-row" style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.1);padding-top:13px">
              <span><strong>反转鼠标 Y 轴</strong><small>向上移动鼠标时视角向下</small></span>
              <input id="cs-invert-y" type="checkbox">
            </label>
          </div>
        </section>

        <section data-panel="keys" hidden><div id="keybindings"></div></section>

        <section data-panel="crosshair" hidden>
          <div class="settings-panel-head">
            <div><h3>准星工坊</h3></div>
            <button id="reset-crosshair" class="btn-subtle" type="button">恢复 donk 准星</button>
          </div>
          <div class="crosshair-preview" data-bg="sand">
            <div id="crosshair-preview-reticle"></div>
            <span class="preview-caption">实时预览 · 1:1 像素对齐</span>
            <div class="preview-bg-switch" role="group" aria-label="切换准星预览背景">
              <button type="button" class="active" data-preview-bg="sand">沙地</button>
              <button type="button" data-preview-bg="dark">暗墙</button>
              <button type="button" data-preview-bg="sky">亮空</button>
              <button type="button" data-preview-bg="grid">网格</button>
            </div>
          </div>
          <div class="preset-strip crosshair-presets">
            ${CROSSHAIR_PRESETS.map(p=>`<button type="button" class="preset-chip" data-ch-preset="${p.id}"><b>${p.label}</b></button>`).join('')}
          </div>
          <div class="crosshair-import">
            <input id="crosshair-code" aria-label="CS 准星分享代码" placeholder="粘贴 CS2 分享代码：CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx">
            <button id="import-crosshair" type="button">导入代码</button>
          </div>
          <p id="crosshair-import-status" role="status"></p>
          <div id="crosshair-fields" class="crosshair-fields"></div>
          <div class="crosshair-footer-note">
            <span>当前基准：donk · 2026-09-06（Spirit vs MOUZ · Nuke）</span>
            <a class="settings-source" href="https://totalcsgo.com/crosshairs/donk" target="_blank" rel="noreferrer">查看比赛准星来源 ↗</a>
          </div>
        </section>
      </div>
    </div>
  </section>`;
  document.body.append(modal);
  const select = s => modal.querySelector(s);
  controls.mountSettings(select('#keybindings'));
  const preview = new Crosshair(select('#crosshair-preview-reticle'), { settings: getSettings().crosshair, getViewport: crosshair.getViewport });
  let returnFocus;
  let referenceDpi = readStoredDpi();
  const tabHooks = new Map();

  const sectionPicker = select('[data-settings-section]');
  function refreshSectionPicker() {
    const groups = [...modal.querySelectorAll('.nav-section:not([hidden])')].map(section => {
      const group = document.createElement('optgroup');
      group.label = section.querySelector('.nav-section-title').textContent;
      for (const button of section.querySelectorAll('[data-tab]')) {
        const option = new Option(button.textContent.trim(), button.dataset.tab);
        option.selected = button.classList.contains('selected');
        group.append(option);
      }
      return group;
    });
    sectionPicker.replaceChildren(...groups);
  }
  refreshSectionPicker();
  sectionPicker.onchange = () => activateTab(sectionPicker.value);

  function activateTab(name) {
    sectionPicker.value = name;
    select('.config-scroll').scrollTop = 0;
    modal.querySelectorAll('.config-tabs [data-tab]').forEach(button => {
      const selected = button.dataset.tab === name;
      button.classList.toggle('selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    modal.querySelectorAll('.config-scroll [data-panel]').forEach(p => { p.hidden = p.dataset.panel !== name; });
    if (name === 'crosshair') preview.refreshLayout();
    if (name === 'video') videoRefresh();
    tabHooks.get(name)?.();
  }

  function registerTab({ group = 'match', id, label, icon = null, panel, onSelect = null }) {
    const navGroup = modal.querySelector(`.nav-section[data-nav-group="${group}"]`) || modal.querySelector('.config-tabs');
    if (navGroup.hasAttribute('hidden')) navGroup.hidden = false;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', 'false');
    btn.dataset.tab = id;
    const svg = icon || TAB_ICONS[id] || '';
    btn.innerHTML = `${svg ? `<i class="tab-icon" aria-hidden="true">${svg}</i>` : ''}<span>${label}</span>`;
    btn.onclick = () => activateTab(id);
    navGroup.append(btn);
    refreshSectionPicker();
    if (panel) {
      panel.dataset.panel = id;
      panel.hidden = true;
      modal.querySelector('.config-scroll').append(panel);
    }
    if (onSelect) tabHooks.set(id, onSelect);
    return btn;
  }

  function close() { if (modal.hidden) return; modal.hidden = true; controls.clear(); returnFocus?.focus(); }
  select('#close-settings').onclick = close;
  modal.addEventListener('keydown', e => { if (e.code === 'Escape' && !e.defaultPrevented) { close(); e.preventDefault(); } });
  modal.querySelectorAll('.config-tabs [data-tab]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.classList.contains('selected')));
    button.onclick = () => activateTab(button.dataset.tab);
  });

  function updateMouseTelemetry(sens) {
    const edpi = Math.round(referenceDpi * sens);
    const cm360 = (360 / (0.022 * sens * referenceDpi) * 2.54);
    select('#mouse-edpi').textContent = String(edpi);
    select('#mouse-cm360').textContent = (cm360 >= 100 ? cm360.toFixed(0) : cm360.toFixed(1)) + ' cm';
    select('#mouse-feel-tag').textContent = edpi < 600 ? '极致精准' : edpi <= 1100 ? '主流竞技' : edpi <= 1800 ? '灵活中敏' : '高速转向';
    modal.querySelectorAll('[data-dpi]').forEach(btn => btn.classList.toggle('active', Number(btn.dataset.dpi) === referenceDpi));
  }

  function syncMouse() {
    const s = getSettings();
    const sens = normalizeMouseSensitivity(s.sensitivity);
    const zoom = Number(s.zoomSensitivity) || DEFAULT_ZOOM_SENSITIVITY;
    const sensNum = select('#cs-sensitivity'), sensRange = select('#cs-sensitivity-range');
    const zoomNum = select('#cs-zoom-sensitivity'), zoomRange = select('#cs-zoom-sensitivity-range');
    if (document.activeElement !== sensNum) sensNum.value = sens.toFixed(2).replace(/\.?0+$/, '') || String(sens);
    sensRange.value = String(sens);
    setRangeFill(sensRange);
    if (document.activeElement !== zoomNum) zoomNum.value = zoom.toFixed(2).replace(/\.?0+$/, '') || String(zoom);
    zoomRange.value = String(clampNumber(zoom, 0.1, 5));
    setRangeFill(zoomRange);
    select('#cs-invert-y').checked = !!s.invertY;
    modal.querySelectorAll('[data-preset-key]').forEach(btn => {
      const current = btn.dataset.presetKey === 'sensitivity' ? sens : zoom;
      btn.classList.toggle('active', Math.abs(current - Number(btn.dataset.presetValue)) < 0.015);
    });
    updateMouseTelemetry(sens);
  }

  function setMouseValue(key, rawValue, commit = true) {
    const isSensitivity = key === 'sensitivity';
    const field = select(isSensitivity ? '#cs-sensitivity' : '#cs-zoom-sensitivity');
    const n = Number(rawValue);
    if (rawValue !== '' && Number.isFinite(n) && (isSensitivity || (n >= Number(field.min) && n <= Number(field.max)))) {
      const value = isSensitivity ? normalizeMouseSensitivity(n) : n;
      onSettings({ [key]: Math.round(value * 100) / 100 });
    } else if (!commit) {
      return;
    }
    if (commit) field.value = String(getSettings()[key]);
    syncMouse();
  }

  for (const [id, rangeId, key] of [['cs-sensitivity', 'cs-sensitivity-range', 'sensitivity'], ['cs-zoom-sensitivity', 'cs-zoom-sensitivity-range', 'zoomSensitivity']]) {
    const num = select('#' + id), range = select('#' + rangeId);
    range.addEventListener('input', () => setMouseValue(key, range.value, false));
    range.addEventListener('change', () => setMouseValue(key, range.value, true));
    num.addEventListener('input', () => {
      const n = Number(num.value);
      if (n >= Number(num.min) && n <= Number(num.max)) setMouseValue(key, num.value, false);
    });
    num.addEventListener('change', () => setMouseValue(key, num.value, true));
  }
  modal.querySelectorAll('[data-step-target]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.stepTarget, rawDelta = Number(btn.dataset.stepDelta);
      const isSensitivity = key === 'sensitivity';
      const cur = isSensitivity ? normalizeMouseSensitivity(getSettings()[key]) : Number(getSettings()[key]) || DEFAULT_ZOOM_SENSITIVITY;
      const step = isSensitivity ? (cur >= 3 ? 0.25 : 0.1) * Math.sign(rawDelta) : rawDelta;
      setMouseValue(key, isSensitivity ? cur + step : clampNumber(cur + step, 0.05, 10));
    };
  });
  modal.querySelectorAll('[data-preset-key]').forEach(btn => {
    btn.onclick = () => setMouseValue(btn.dataset.presetKey, Number(btn.dataset.presetValue), true);
  });
  modal.querySelectorAll('[data-dpi]').forEach(btn => {
    btn.onclick = () => {
      referenceDpi = Number(btn.dataset.dpi);
      try { preferences.setItem('dust2.mouse-dpi', String(referenceDpi)); } catch {}
      updateMouseTelemetry(normalizeMouseSensitivity(getSettings().sensitivity));
    };
  });
  select('#cs-invert-y').onchange = e => onSettings({ invertY: e.target.checked });
  select('#reset-mouse').onclick = () => {
    onSettings({ sensitivity: DEFAULT_SENSITIVITY, zoomSensitivity: DEFAULT_ZOOM_SENSITIVITY, invertY: false });
    syncMouse();
  };

  for (const key of ['aspect', 'display']) select('#cs-' + key).onchange = e => onSettings({ [key]: e.target.value });
  select('#cs-radar-direction').onchange = e => onSettings({ radarRotate: e.target.value === 'view' });
  select('#cs-flat-render-scale').onchange = e => { onSettings({ flatRenderScale: e.target.value==='auto'?'auto':Number(e.target.value) }); videoRefresh(); };
  select('#cs-mobile-clarity').onchange = e => { onSettings({ mobileClarity: e.target.value }); videoRefresh(); };

  modal.querySelectorAll('[data-visual-style]').forEach(btn => {
    btn.onclick = () => {
      onSettings({ visualStyle: normalizeVisualStyle(btn.dataset.visualStyle) });
      videoRefresh();
    };
  });

  function videoRefresh() {
    const s = getSettings();
    const inMatchNow = Boolean(isInMatch());

    const activeStyle = normalizeVisualStyle(s.visualStyle);
    modal.querySelectorAll('[data-visual-style]').forEach(btn => {
      const selected = btn.dataset.visualStyle === activeStyle;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    const styleNote = select('#cs-visual-style-note');
    const pm = globalThis.__DUST2_PRIVATE_MAP__;
    const usingOriginalTextured = Boolean(inMatchNow && s.quality === 'high' && pm?.texturedRender);
    if (styleNote) {
      styleNote.hidden = !usingOriginalTextured;
      if (usingOriginalTextured) {
        styleNote.textContent = '当前对局正运行 CS2 原版贴图；所选「高精电影 / 竞技清透」已保存，将在性能重制 PBR 地图中生效。';
      }
    }

    select('#cs-radar-direction').value = s.radarRotate === false ? 'north' : 'view';
    select('#cs-flat-render-scale').value = String(s.flatRenderScale ?? 'auto');
    select('#cs-mobile-clarity').value = s.mobileClarity || 'clear';
    for (const key of ['aspect', 'display']) select('#cs-' + key).value = s[key];

    const qualSelect = select('#cs-quality');
    qualSelect.value = s.quality === 'high' ? 'high' : 'low';
    qualSelect.disabled = inMatchNow;
    select('#cs-quality-row')?.classList.toggle('is-locked', inMatchNow);

    const qualBadge = select('#cs-quality-badge');
    if (qualBadge) {
      qualBadge.hidden = !inMatchNow;
      qualBadge.textContent = '对局中已锁定';
      qualBadge.className = 'settings-badge ' + (inMatchNow ? 'badge-locked' : 'badge-ready');
    }
    const descEl = select('#cs-quality-desc');
    if (descEl) {
      if (inMatchNow) {
        descEl.textContent = '返回大厅后可以更换贴图。';
      } else {
        descEl.textContent = '重制贴图加载更快，原版贴图仅适用于部分地图。';
      }
    }

    const brightnessEl = select('#cs-brightness');
    brightnessEl.value = s.brightness;
    setRangeFill(brightnessEl);
    select('#brightness-value').textContent = `${s.brightness}%`;
  }

  select('#cs-quality').onchange = e => {
    if (isInMatch()) {
      videoRefresh();
      return;
    }
    onSettings({ quality: e.target.value });
    videoRefresh();
  };
  select('#cs-brightness').oninput = e => { onSettings({ brightness: Number(e.target.value) }); videoRefresh(); };
  select('#reset-video').onclick = () => {
    const patch = {
      radarRotate: true,
      flatRenderScale: 'auto',
      mobileClarity: 'clear',
      visualStyle: 'cinematic',
      brightness: 100,
      ...videoDefaults,
    };
    if (!isInMatch()) patch.quality = 'low';
    onSettings(patch);
    videoRefresh();
  };
  videoRefresh();

  const sliderFields = [
    ['size', '长度', 0, 10, .1],
    ['thickness', '粗细', 0, 5, .1],
    ['gap', '间距', -10, 10, .1],
    ['alpha', '透明度', 0, 255, 1],
    ['outlineThickness', '描边粗细', 0, 3, .5],
  ];
  const colorFields = [
    ['red', '红 (R)', 0, 255, 1],
    ['green', '绿 (G)', 0, 255, 1],
    ['blue', '蓝 (B)', 0, 255, 1],
  ];
  const toggleFields = [
    ['dot', '中心点'],
    ['outline', '外框描边'],
    ['tStyle', 'T 字形'],
    ['followRecoil', '跟随后坐力'],
  ];
  select('#crosshair-fields').innerHTML = `
    <div class="settings-group">
      <h4>颜色与快捷色板</h4>
      <div class="color-swatch-bar">
        <div class="swatch-list">${COLOR_SWATCHES.map(c=>`<button type="button" class="color-swatch" data-swatch="${c.rgb.join(',')}" style="background:rgb(${c.rgb.join(',')})" title="${c.label}" aria-label="准星颜色：${c.label}"></button>`).join('')}</div>
        <label class="color-picker-wrap"><span>自定义颜色</span><input id="crosshair-color-picker" type="color" aria-label="自定义准星颜色"></label>
      </div>
      <div class="crosshair-sliders">
        ${colorFields.map(([key,label,min,max,step])=>`<div class="ch-slider-row"><label>${label}</label><input type="range" class="cs-range" data-crosshair-range="${key}" min="${min}" max="${max}" step="${step}" aria-label="${label}"><input data-crosshair="${key}" type="number" min="${min}" max="${max}" step="${step}"></div>`).join('')}
      </div>
    </div>
    <div class="settings-group">
      <h4>尺寸与几何参数</h4>
      <div class="crosshair-sliders">
        ${sliderFields.map(([key,label,min,max,step])=>`<div class="ch-slider-row"><label>${label}</label><input type="range" class="cs-range" data-crosshair-range="${key}" min="${min}" max="${max}" step="${step}" aria-label="${label}"><input data-crosshair="${key}" type="number" min="${min}" max="${max}" step="${step}"></div>`).join('')}
      </div>
    </div>
    <div class="settings-group">
      <h4>样式开关</h4>
      <div class="crosshair-toggles">
        ${toggleFields.map(([key,label])=>`<label class="toggle-tile"><span>${label}</span><input data-crosshair="${key}" type="checkbox"></label>`).join('')}
      </div>
    </div>`;

  function syncCrosshairExtras(settings) {
    const picker = select('#crosshair-color-picker');
    if (picker) picker.value = rgbToHex(settings.red, settings.green, settings.blue);
    for (const r of modal.querySelectorAll('[data-crosshair-range]')) {
      const v = settings[r.dataset.crosshairRange];
      r.value = String(clampNumber(Number(v), Number(r.min), Number(r.max)));
      setRangeFill(r);
    }
    modal.querySelectorAll('[data-swatch]').forEach(btn => {
      const [r, g, b] = btn.dataset.swatch.split(',').map(Number);
      btn.classList.toggle('active', settings.red === r && settings.green === g && settings.blue === b);
    });
  }

  function refresh(value) {
    const settings = normalizeCrosshair(value);
    onSettings({ crosshair: settings });
    crosshair.configure(settings);
    preview.configure(settings);
    preview.update({ alive: true });
    for (const el of modal.querySelectorAll('[data-crosshair]')) {
      const v = settings[el.dataset.crosshair];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (document.activeElement !== el) el.value = v;
    }
    syncCrosshairExtras(settings);
  }

  for (const el of modal.querySelectorAll('[data-crosshair]')) {
    const updateField = () => {
      if (el.type === 'number' && !Number.isFinite(Number(el.value))) return;
      refresh({ ...getSettings().crosshair, ...(['red', 'green', 'blue'].includes(el.dataset.crosshair) ? { color: 5 } : {}), [el.dataset.crosshair]: el.type === 'checkbox' ? el.checked : Number(el.value) });
    };
    el.oninput = updateField;
    el.onchange = updateField;
  }
  for (const r of modal.querySelectorAll('[data-crosshair-range]')) {
    const key = r.dataset.crosshairRange;
    r.addEventListener('input', () => {
      refresh({ ...getSettings().crosshair, ...(['red', 'green', 'blue'].includes(key) ? { color: 5 } : {}), [key]: Number(r.value) });
    });
  }
  modal.querySelectorAll('[data-swatch]').forEach(btn => {
    btn.onclick = () => {
      const [red, green, blue] = btn.dataset.swatch.split(',').map(Number);
      refresh({ ...getSettings().crosshair, color: 5, red, green, blue });
    };
  });
  select('#crosshair-color-picker')?.addEventListener('input', e => {
    const rgb = hexToRgb(e.target.value);
    if (rgb) refresh({ ...getSettings().crosshair, color: 5, red: rgb[0], green: rgb[1], blue: rgb[2] });
  });
  modal.querySelectorAll('[data-preview-bg]').forEach(btn => {
    btn.onclick = () => {
      modal.querySelectorAll('[data-preview-bg]').forEach(b => b.classList.toggle('active', b === btn));
      select('.crosshair-preview').dataset.bg = btn.dataset.previewBg;
    };
  });
  modal.querySelectorAll('[data-ch-preset]').forEach(btn => {
    btn.onclick = () => {
      const found = CROSSHAIR_PRESETS.find(p => p.id === btn.dataset.chPreset);
      if (found) {
        refresh({ ...found.settings });
        select('#crosshair-import-status').textContent = `已应用「${found.label}」准星预设。`;
      }
    };
  });
  select('#reset-crosshair').onclick = () => { refresh({ ...DEFAULT_CROSSHAIR }); select('#crosshair-import-status').textContent = '已恢复 donk 比赛准星。'; };
  select('#import-crosshair').onclick = () => { try { refresh(decodeCrosshairCode(select('#crosshair-code').value.trim())); select('#crosshair-import-status').textContent = '准星已导入并保存。'; } catch (error) { select('#crosshair-import-status').textContent = error.message; } };
  refresh(getSettings().crosshair);
  syncMouse();
  return {
    element: modal,
    registerTab,
    activateTab,
    syncMouse,
    videoRefresh,
    open(tabName = null) {
      videoRefresh();
      syncMouse();
      if (tabName) activateTab(tabName);
      returnFocus = document.activeElement;
      controls.clear();
      modal.hidden = false;
      preview.refreshLayout();
      select('#close-settings').focus();
    },
    close,
  };
}
