import { mountFrameSettings } from './frame-settings.js';
import { mountTouchSettings } from './touch-controls.js';
import { mountMobileAimSettings } from './mobile-aim.js';
import { mountMusicSettings } from './match-audio.js';

export function mountMatchSettings(ui, touch, motion, music, audio, volume) {
  mountFrameSettings(ui);
  mountTouchSettings(ui, touch);
  mountMobileAimSettings(ui, motion);
  mountMusicSettings(ui, music, audio, volume);
}

import {mobileDevice, deviceTypeSummary, setStoredDeviceType, subscribeDeviceType} from './device-profile.js';
import { DEFAULT_CROSSHAIR, DEFAULT_SENSITIVITY, normalizeCrosshair, decodeCrosshairCode } from '../shared/cs2-settings.js';
import { Crosshair } from './crosshair.js';
import { VISUAL_STYLE_PRESETS, defaultVisualStyle, normalizeVisualStyle } from './arena-look-presets.js';
import { preferences } from './persistence.js';
import { bindCheckedText } from '../scripts/maps/mode-ui/toy-input-safety.js';

const SENS_PRESETS = [
  { value: 1.6, label: '1.60', tag: '低敏' },
  { value: 4.0, label: '4.00', tag: '偏稳' },
  { value: 8.0, label: '8.00', tag: '默认' },
  { value: 12.0, label: '12.0', tag: '偏快' },
  { value: 18.0, label: '18.0', tag: '高敏' },
  { value: 28.0, label: '28.0', tag: '触控板' },
];

const ZOOM_PRESETS = [
  { value: 0.82, label: '0.82', tag: 'CS 经典' },
  { value: 1.0, label: '1.00', tag: '默认 1:1' },
  { value: 1.25, label: '1.25', tag: '快速甩狙' },
];

const PITCH_SCALE_PRESETS = [
  { value: 0.75, label: '0.75', tag: '4:3 拉伸' },
  { value: 1.0, label: '1.00', tag: '原生 1:1' },
  { value: 1.25, label: '1.25', tag: '快压枪' },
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
  toyContainer = null,
  crosshair,
  getSettings,
  onSettings,
  getMouseTelemetry = () => null,
  matchContext = '对局内设置 · 视觉风格可实时切换',
  videoDefaults = { aspect: '16:9', display: 'bars' },
  isInMatch = () => false,
}) {
  const modal = document.createElement('div');
  modal.className = 'overlay settings-overlay';
  modal.id = 'settings-menu';
  modal.hidden = true;
  modal.innerHTML = `<section class="config-card">
    <header>
      <div class="settings-title-block">
        <span class="eyebrow">SETTINGS</span>
        <div class="settings-title-row">
          <h2>游戏设置</h2>
          <span id="settings-context-badge" class="settings-badge badge-ready">全局配置</span>
        </div>
      </div>
      <button id="close-settings" type="button">完成 ×</button>
    </header>
    <div class="config-body">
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
        <div class="nav-section" data-nav-group="about">
          <button data-tab="notices" type="button"><i class="tab-icon" aria-hidden="true">©</i><span>版权与许可</span></button>
        </div>
      </nav>
      <div class="config-scroll">
        <section data-panel="notices" hidden>
          <h3>版权与许可</h3>
          <p>随时随地CS 基于 ETO-ze/dust2-web 开发，与 Valve 无隶属关系。MIT 许可适用于项目原创代码和文档。游戏素材及第三方组件的权利归各自权利人所有。</p>
        </section>
        <section data-panel="video">
          <div class="settings-panel-head">
            <div><h3>画面与画质</h3></div>
            <button id="reset-video" class="btn-subtle" type="button">恢复默认</button>
          </div>

          <div class="settings-group" data-video-group="device">
            <div class="group-header-row">
              <h4>设备类型与操作模式</h4>
              <span id="cs-device-type-badge" class="settings-badge badge-live">自动识别</span>
            </div>
            <label class="config-row" id="cs-orientation-row" hidden>
              <span><strong>屏幕方向</strong><small id="cs-orientation-hint" role="status">大厅和对局共用，保持沉浸模式。</small></span>
              <select id="cs-orientation" aria-label="屏幕方向">
                <option value="landscape">横屏</option>
                <option value="portrait">竖屏</option>
                <option value="auto">跟随系统</option>
              </select>
            </label>
            <label class="config-row" id="cs-device-type-row">
              <span><strong>设备类型</strong><small>识别不准或外接键鼠时，可手动选择操作模式。</small></span>
              <select id="cs-device-type" aria-label="设备类型">
                <option value="auto">自动识别</option>
                <option value="desktop">电脑键鼠</option>
                <option value="mobile">手机 / 平板触屏</option>
              </select>
            </label>
          </div>

          <div class="settings-group" data-video-group="style">
            <div class="group-header-row">
              <h4>视觉风格</h4>
              <span class="settings-badge badge-live">⚡ 局内实时生效 · 0 额外显存</span>
            </div>
            <div class="visual-style-grid" role="group" aria-label="选择地图视觉风格">
              ${VISUAL_STYLE_PRESETS.map(p => `
                <button type="button" class="visual-style-card" data-visual-style="${p.id}" aria-pressed="false">
                  <span class="vsc-swatch" style="background:${p.swatch}"></span>
                  <div class="vsc-body">
                    <div class="vsc-top"><strong>${p.name}</strong><span class="vsc-tag">${p.badge}</span><i class="vsc-check" aria-hidden="true">✓</i></div>
                    <p>${p.summary}</p>
                  </div>
                </button>`).join('')}
            </div>
            <p id="cs-visual-style-note" class="group-hint" hidden></p>
          </div>

          <div class="settings-group" data-video-group="texture">
            <div class="group-header-row">
              <h4>地图贴图源</h4>
              <span id="cs-quality-badge" class="settings-badge badge-ready">✓ 对局外可切换</span>
            </div>
            <label class="config-row" id="cs-quality-row">
              <span><strong>贴图材质包</strong><small id="cs-quality-desc">默认性能重制 PBR 全 9 图极速秒进；原版贴图开局载入 CS2 原版完整材质</small></span>
              <select id="cs-quality">
                <option value="low">性能重制 PBR · 全图秒进</option>
                <option value="high">CS2 原版贴图 · 完整材质</option>
              </select>
            </label>
          </div>

          <div class="settings-group" data-video-group="render">
            <div class="group-header-row">
              <h4>显示、雷达与性能</h4>
              <span class="settings-badge badge-live">实时生效</span>
            </div>
            <label class="config-row" id="cs-aspect-row" ${mobileDevice() ? 'hidden' : ''}><span><strong>屏幕比例</strong><small>4:3 经典竞技视野或 16:9 宽屏</small></span><select id="cs-aspect"><option value="16:9">16:9 · 宽屏</option><option value="4:3">4:3 · 经典</option></select></label>
            <label class="config-row" id="cs-display-row" ${mobileDevice() ? 'hidden' : ''}><span><strong>显示模式</strong><small>4:3 在宽屏下选择黑边或全屏拉伸</small></span><select id="cs-display"><option value="bars">保持比例 · 黑边</option><option value="stretch">拉伸至全屏</option></select></label>
            <p class="group-hint" id="cs-mobile-aspect-hint" ${mobileDevice() ? '' : 'hidden'}>移动端自动适配原生屏幕比例（横屏/竖屏零拉伸），无需手动设置 4:3 拉伸。</p>
            <label class="config-row"><span><strong>雷达方向</strong><small>小地图随视角旋转或保持固定北向</small></span><select id="cs-radar-direction"><option value="view">跟随视角</option><option value="north">固定北方</option></select></label>
            <label class="config-row"><span><strong>渲染清晰度比例</strong><small>当前分辨率：<output id="cs-render-dimensions"></output></small></span><select id="cs-flat-render-scale" aria-label="渲染清晰度比例"><option value="0.75">75%</option><option value="1">100% · 原生优先</option><option value="1.25">125%</option><option value="1.5">150%</option></select></label>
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
            <div><h3>鼠标灵敏度</h3></div>
            <button id="reset-mouse" class="btn-subtle" type="button">恢复默认</button>
          </div>
          <div class="settings-group">
            <h4>基础灵敏度</h4>
            <div class="slider-control-head">
              <div><label class="control-title" for="cs-sensitivity">游戏内灵敏度</label><span class="control-sub">范围 0.05 – 100.00（滑块 0.10 – 50.00，高敏 / 触控板可按需调高）</span></div>
              <div class="stepper-box">
                <button type="button" class="step-btn" data-step-target="sensitivity" data-step-delta="-1" aria-label="降低游戏内灵敏度">−</button>
                <input id="cs-sensitivity" type="number" min="0.05" max="100" step="0.05">
                <button type="button" class="step-btn" data-step-target="sensitivity" data-step-delta="1" aria-label="提高游戏内灵敏度">+</button>
              </div>
            </div>
            <input id="cs-sensitivity-range" class="cs-range" aria-label="游戏内灵敏度滑块" type="range" min="0.1" max="50" step="0.05">
            <div class="preset-strip" data-presets="sensitivity">
              ${SENS_PRESETS.map(p=>`<button type="button" class="preset-chip" data-preset-key="sensitivity" data-preset-value="${p.value}"><b>${p.label}</b><span>${p.tag}</span></button>`).join('')}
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
          </div>

          <div class="settings-group">
            <h4>开镜与轴向</h4>
            <div class="slider-control-head">
              <div><label class="control-title" for="cs-zoom-sensitivity">开镜灵敏度倍率</label><span class="control-sub">AWP / 狙击镜缩放比例，范围 0.05 – 10.00</span></div>
              <div class="stepper-box">
                <button type="button" class="step-btn" data-step-target="zoomSensitivity" data-step-delta="-0.05" aria-label="降低开镜灵敏度倍率">−</button>
                <input id="cs-zoom-sensitivity" type="number" min="0.05" max="10" step="0.05">
                <button type="button" class="step-btn" data-step-target="zoomSensitivity" data-step-delta="0.05" aria-label="提高开镜灵敏度倍率">+</button>
              </div>
            </div>
            <input id="cs-zoom-sensitivity-range" class="cs-range" aria-label="开镜灵敏度滑块" type="range" min="0.1" max="5" step="0.05">
            <div class="preset-strip" data-presets="zoomSensitivity">
              ${ZOOM_PRESETS.map(p=>`<button type="button" class="preset-chip" data-preset-key="zoomSensitivity" data-preset-value="${p.value}"><b>${p.label}</b><span>${p.tag}</span></button>`).join('')}
            </div>

            <div class="slider-control-head" style="margin-top:14px;border-top:1px solid rgba(255,255,255,0.1);padding-top:14px">
              <div><label class="control-title" for="cs-pitch-scale">纵向（Y 轴）灵敏度比例</label><span class="control-sub">4:3 拉伸常用 0.75 对齐横纵手感，默认 1.00（范围 0.25 – 2.00）</span></div>
              <div class="stepper-box">
                <button type="button" class="step-btn" data-step-target="pitchScale" data-step-delta="-0.05" aria-label="降低纵向灵敏度比例">−</button>
                <input id="cs-pitch-scale" type="number" min="0.25" max="2" step="0.05">
                <button type="button" class="step-btn" data-step-target="pitchScale" data-step-delta="0.05" aria-label="提高纵向灵敏度比例">+</button>
              </div>
            </div>
            <input id="cs-pitch-scale-range" class="cs-range" aria-label="纵向灵敏度比例滑块" type="range" min="0.25" max="2" step="0.05">
            <div class="preset-strip" data-presets="pitchScale">
              ${PITCH_SCALE_PRESETS.map(p=>`<button type="button" class="preset-chip" data-preset-key="pitchScale" data-preset-value="${p.value}"><b>${p.label}</b><span>${p.tag}</span></button>`).join('')}
            </div>

            <label class="config-row" style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.1);padding-top:13px">
              <span><strong>按住右键开镜（Hold to Zoom）</strong><small>开启后按住右键开 1 倍镜、松开立即关镜；关闭为 CS 经典点按切换（支持 AWP 双倍镜）</small></span>
              <input id="cs-hold-to-zoom" type="checkbox">
            </label>
            <label class="config-row">
              <span><strong>反转鼠标 Y 轴</strong><small>向上移动鼠标时视角向下俯看（飞行摇杆习惯）</small></span>
              <input id="cs-invert-y" type="checkbox">
            </label>
          </div>

          <div class="settings-group">
            <div class="group-header-row">
              <h4>输入延迟与滚轮优化</h4>
              <span class="settings-badge badge-live">竞技调校</span>
            </div>
            <div class="mouse-status-pills" aria-live="polite">
              <span id="mouse-raw-pill" class="mouse-status-pill">原始输入：检测中</span>
              <span id="mouse-ll-pill" class="mouse-status-pill">高频直采：检测中</span>
              <span id="mouse-filter-pill" class="mouse-status-pill">防闪断：已开启</span>
            </div>
            <label class="config-row">
              <span><strong>原始鼠标输入（Raw Input）</strong><small>绕过 Windows 系统加速与光标回中（unadjustedMovement），不支持时自动降级，下次锁鼠标生效</small></span>
              <input id="cs-raw-input" type="checkbox">
            </label>
            <label class="config-row">
              <span><strong>高频低延迟采集（pointerrawupdate）</strong><small>原始输入生效时绕过 1 帧事件合并，提升甩枪开火精度；极少数 4K/8KHz 鼠标如遇掉帧可关闭</small></span>
              <input id="cs-low-latency-mouse" type="checkbox">
            </label>
            <label class="config-row">
              <span><strong>视角防闪断 / 跳变过滤</strong><small>零延迟剔除浏览器光标回中导致的瞬时大角度闪视角，正常高速拉枪零平滑直通</small></span>
              <input id="cs-spike-filter" type="checkbox">
            </label>
            <div style="margin-top:12px;border-top:1px solid rgba(255,255,255,0.1);padding-top:12px">
              <div class="control-title">滚轮快捷方案</div>
              <span class="control-sub">同步更新「键盘按键」中的滚轮绑定；已内置触控板/无极滚轮微抖动过滤</span>
              <div class="preset-strip" data-presets="wheel" style="margin-top:8px">
                <button type="button" class="preset-chip" data-wheel-preset="weapons"><b>滚轮切枪</b><span>默认</span></button>
                <button type="button" class="preset-chip" data-wheel-preset="bhop"><b>滚轮下滑跳</b><span>CS 连跳</span></button>
                <button type="button" class="preset-chip" data-wheel-preset="off"><b>禁用滚轮切枪</b><span>防误触</span></button>
              </div>
            </div>
          </div>
          <small class="settings-footnote">建议 Windows 关闭系统「提高指针精确度」，电竞鼠标回报率推荐 500–1000 Hz（网页端最稳）。已主动禁用高风险渲染选项以避免跨源 iframe 闪烁。</small>
        </section>

        <section data-panel="keys" hidden><div id="keybindings"></div></section>

        <section data-panel="crosshair" hidden>
          <div class="settings-panel-head">
            <div><h3>准星工坊</h3></div>
            <button id="reset-crosshair" class="btn-subtle" type="button">恢复默认</button>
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
            <input id="crosshair-code" aria-label="CS 准星分享代码" autocomplete="off" spellcheck="false" placeholder="粘贴 CS2 分享代码：CSGO-xxxxx-xxxxx-xxxxx-xxxxx-xxxxx">
            <button id="import-crosshair" type="button">导入代码</button>
          </div>
          <p id="crosshair-import-status" role="status"></p>
          <div id="crosshair-fields" class="crosshair-fields"></div>
          <div class="crosshair-footer-note">
            <span>当前基准：donk · 2026-09-06（Spirit vs MOUZ · Nuke）</span>
            <small>准星来源 · Total CS 比赛记录</small>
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

  function activateTab(name) {
    if (name !== 'crosshair') crosshairImport.cancel();
    modal.querySelectorAll('.config-tabs [data-tab]').forEach(b => b.classList.toggle('selected', b.dataset.tab === name));
    modal.querySelectorAll('.config-scroll [data-panel]').forEach(p => { p.hidden = p.dataset.panel !== name; });
    select('.config-scroll').scrollTop = 0;
    if (name === 'notices') {
      const panel = select('[data-panel="notices"]');
      if (!panel.querySelector('details')) {
        for (const [title, body] of __CS2_RELEASE_NOTICES__) {
          const item = document.createElement('details');
          const summary = document.createElement('summary');
          const text = document.createElement('pre');
          summary.textContent = title;
          text.textContent = body;
          item.append(summary, text);
          panel.append(item);
        }
      }
    }
    if (name === 'crosshair') {
      preview.refreshLayout();
      requestAnimationFrame(() => preview.refreshLayout());
    }
    if (name === 'video') videoRefresh();
    if (name === 'mouse') syncMouse();
    tabHooks.get(name)?.();
  }

  function registerTab({ group = 'match', id, label, icon = null, panel, onSelect = null }) {
    const navGroup = modal.querySelector(`.nav-section[data-nav-group="${group}"]`) || modal.querySelector('.config-tabs');
    if (navGroup.hasAttribute('hidden')) navGroup.hidden = false;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.tab = id;
    const svg = icon || TAB_ICONS[id] || '';
    btn.innerHTML = `${svg ? `<i class="tab-icon" aria-hidden="true">${svg}</i>` : ''}<span>${label}</span>`;
    btn.onclick = () => activateTab(id);
    navGroup.append(btn);
    if (panel) {
      panel.dataset.panel = id;
      panel.hidden = true;
      modal.querySelector('.config-scroll').append(panel);
    }
    if (onSelect) tabHooks.set(id, onSelect);
    return btn;
  }

  function close() { crosshairImport.cancel(); modal.hidden = true; controls.clear(); returnFocus?.focus(); }
  select('#close-settings').onclick = close;
  modal.addEventListener('keydown', e => {
    if (e.code === 'Escape' && !controls.capture) {
      close();
      e.preventDefault();
      e.stopPropagation();
    }
  });
  modal.querySelectorAll('.config-tabs [data-tab]').forEach(button => {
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
    const sens = Number(s.sensitivity) || DEFAULT_SENSITIVITY;
    const zoom = Number(s.zoomSensitivity) || 1;
    const pitchScale = clampNumber(Number(s.pitchScale) || 1, 0.25, 2);
    const rawOn = s.rawInput !== false;
    const lowLatencyOn = s.lowLatencyMouse !== false;
    const spikeFilterOn = s.spikeFilter !== false;
    const sensNum = select('#cs-sensitivity'), sensRange = select('#cs-sensitivity-range');
    const zoomNum = select('#cs-zoom-sensitivity'), zoomRange = select('#cs-zoom-sensitivity-range');
    const pitchNum = select('#cs-pitch-scale'), pitchRange = select('#cs-pitch-scale-range');
    if (document.activeElement !== sensNum) sensNum.value = sens.toFixed(2).replace(/\.?0+$/, '') || String(sens);
    sensRange.value = String(clampNumber(sens, 0.1, 50));
    setRangeFill(sensRange);
    if (document.activeElement !== zoomNum) zoomNum.value = zoom.toFixed(2).replace(/\.?0+$/, '') || String(zoom);
    zoomRange.value = String(clampNumber(zoom, 0.1, 5));
    setRangeFill(zoomRange);
    if (pitchNum && pitchRange) {
      if (document.activeElement !== pitchNum) pitchNum.value = pitchScale.toFixed(2).replace(/\.?0+$/, '') || '1';
      pitchRange.value = String(pitchScale);
      setRangeFill(pitchRange);
    }
    select('#cs-invert-y').checked = !!s.invertY;
    const holdEl = select('#cs-hold-to-zoom');
    if (holdEl) holdEl.checked = !!s.holdToZoom;
    const rawEl = select('#cs-raw-input');
    if (rawEl) rawEl.checked = rawOn;
    const llEl = select('#cs-low-latency-mouse');
    if (llEl) llEl.checked = lowLatencyOn;
    const spfEl = select('#cs-spike-filter');
    if (spfEl) spfEl.checked = spikeFilterOn;
    modal.querySelectorAll('[data-preset-key]').forEach(btn => {
      const k = btn.dataset.presetKey;
      const current = k === 'sensitivity' ? sens : k === 'zoomSensitivity' ? zoom : pitchScale;
      btn.classList.toggle('active', Math.abs(current - Number(btn.dataset.presetValue)) < 0.015);
    });
    const wheelPreset = typeof controls?.getWheelPreset === 'function' ? controls.getWheelPreset() : 'custom';
    modal.querySelectorAll('[data-wheel-preset]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.wheelPreset === wheelPreset);
    });
    const tel = getMouseTelemetry?.() || null;
    const rawPill = select('#mouse-raw-pill');
    const llPill = select('#mouse-ll-pill');
    const filterPill = select('#mouse-filter-pill');
    if (rawPill) {
      rawPill.classList.remove('is-ok', 'is-warn');
      if (!rawOn) {
        rawPill.textContent = '原始输入：已手动关闭';
      } else if (tel?.rawActive) {
        rawPill.textContent = '✓ 原始输入：已生效';
        rawPill.classList.add('is-ok');
      } else if (tel?.rawVerified && !tel?.rawDowngraded) {
        rawPill.textContent = '✓ 原始输入：已验证可用';
        rawPill.classList.add('is-ok');
      } else if (tel?.rawDowngraded) {
        rawPill.textContent = '原始输入：已自动降级标准锁';
        rawPill.classList.add('is-warn');
      } else if (tel && tel.platformRawSupported === false) {
        rawPill.textContent = '原始输入：当前系统/浏览器使用标准锁';
      } else {
        rawPill.textContent = '原始输入：就绪（锁鼠标后启用）';
      }
    }
    if (llPill) {
      llPill.classList.remove('is-ok', 'is-warn');
      if (!lowLatencyOn) {
        llPill.textContent = '高频直采：已关闭';
      } else if (tel?.lowLatencyActive) {
        llPill.textContent = '✓ 高频直采：已启用';
        llPill.classList.add('is-ok');
      } else if (tel && tel.platformLowLatencySupported === false) {
        llPill.textContent = '高频直采：当前浏览器使用帧同步';
      } else if (!rawOn || tel?.rawDowngraded) {
        llPill.textContent = '高频直采：需原始输入生效';
      } else {
        llPill.textContent = '高频直采：就绪';
      }
    }
    if (filterPill) {
      filterPill.classList.remove('is-ok', 'is-warn');
      if (!spikeFilterOn) {
        filterPill.textContent = '防闪断：已关闭';
        filterPill.classList.add('is-warn');
      } else {
        const drops = Number(tel?.droppedSpikes) || 0;
        filterPill.textContent = drops > 0 ? `✓ 防闪断：已拦截 ${drops} 次跳变` : '✓ 防闪断：已开启';
        filterPill.classList.add('is-ok');
      }
    }
    updateMouseTelemetry(sens);
  }

  function mouseKeyBounds(key) {
    if (key === 'sensitivity') return [0.05, 100];
    if (key === 'pitchScale') return [0.25, 2];
    return [0.05, 10];
  }

  function setMouseValue(key, rawValue, commit = true) {
    const [min, max] = mouseKeyBounds(key);
    const n = Number(rawValue);
    if (!Number.isFinite(n) || n < min || n > max) {
      if (commit) syncMouse();
      return;
    }
    const rounded = Math.round(n * 100) / 100;
    onSettings({ [key]: rounded });
    syncMouse();
  }

  for (const [id, rangeId, key] of [
    ['cs-sensitivity', 'cs-sensitivity-range', 'sensitivity'],
    ['cs-zoom-sensitivity', 'cs-zoom-sensitivity-range', 'zoomSensitivity'],
    ['cs-pitch-scale', 'cs-pitch-scale-range', 'pitchScale'],
  ]) {
    const num = select('#' + id), range = select('#' + rangeId);
    const [min, max] = mouseKeyBounds(key);
    range.addEventListener('input', () => setMouseValue(key, range.value, false));
    range.addEventListener('change', () => setMouseValue(key, range.value, true));
    num.addEventListener('input', () => {
      const n = Number(num.value);
      if (Number.isFinite(n) && n >= min && n <= max) {
        onSettings({ [key]: n });
        range.value = String(clampNumber(n, Number(range.min), Number(range.max)));
        setRangeFill(range);
        if (key === 'sensitivity') updateMouseTelemetry(n);
      }
    });
    num.addEventListener('change', () => setMouseValue(key, num.value, true));
  }
  modal.querySelectorAll('[data-step-target]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.stepTarget, rawDelta = Number(btn.dataset.stepDelta);
      const [min, max] = mouseKeyBounds(key);
      const cur = Number(getSettings()[key]) || 1;
      const step = key === 'sensitivity' ? (cur >= 10 ? 1 : cur >= 3 ? 0.25 : 0.1) * Math.sign(rawDelta) : rawDelta;
      setMouseValue(key, clampNumber(Math.round((cur + step) * 100) / 100, min, max), true);
    };
  });
  modal.querySelectorAll('[data-preset-key]').forEach(btn => {
    btn.onclick = () => setMouseValue(btn.dataset.presetKey, Number(btn.dataset.presetValue), true);
  });
  modal.querySelectorAll('[data-wheel-preset]').forEach(btn => {
    btn.onclick = () => {
      controls?.applyWheelPreset?.(btn.dataset.wheelPreset);
      syncMouse();
    };
  });
  controls?.subscribe?.(() => syncMouse());
  modal.querySelectorAll('[data-dpi]').forEach(btn => {
    btn.onclick = () => {
      referenceDpi = Number(btn.dataset.dpi);
      try { preferences.setItem('dust2.mouse-dpi', String(referenceDpi)); } catch {}
      updateMouseTelemetry(Number(getSettings().sensitivity) || DEFAULT_SENSITIVITY);
    };
  });
  select('#cs-invert-y').onchange = e => onSettings({ invertY: e.target.checked });
  select('#cs-hold-to-zoom').onchange = e => { onSettings({ holdToZoom: e.target.checked }); syncMouse(); };
  select('#cs-raw-input').onchange = e => { onSettings({ rawInput: e.target.checked }); syncMouse(); };
  select('#cs-low-latency-mouse').onchange = e => { onSettings({ lowLatencyMouse: e.target.checked }); syncMouse(); };
  select('#cs-spike-filter').onchange = e => { onSettings({ spikeFilter: e.target.checked }); syncMouse(); };
  select('#reset-mouse').onclick = () => {
    onSettings({
      sensitivity: DEFAULT_SENSITIVITY,
      zoomSensitivity: 1,
      invertY: false,
      pitchScale: 1,
      holdToZoom: false,
      rawInput: true,
      lowLatencyMouse: true,
      spikeFilter: true,
    });
    syncMouse();
  };

  for (const key of ['aspect', 'display']) select('#cs-' + key).onchange = e => onSettings({ [key]: e.target.value });
  const deviceTypeSelect = select('#cs-device-type');
  if (deviceTypeSelect) {
    const applyDeviceType = e => {
      const next = setStoredDeviceType(e.target.value, preferences);
      onSettings({ deviceType: next });
      videoRefresh();
    };
    deviceTypeSelect.onchange = applyDeviceType;
    deviceTypeSelect.oninput = applyDeviceType;
  }
  subscribeDeviceType(() => { videoRefresh(); });
  const orientation = select('#cs-orientation');
  const directionHint = select('#cs-orientation-hint');
  orientation.onchange = async () => {
    if (orientation.disabled || !toyContainer?.setOrientation) return;
    orientation.disabled = true;
    orientation._tacticalControl?.sync?.();
    directionHint.textContent = '正在切换屏幕方向…';
    try {
      const result = await toyContainer.setOrientation(orientation.value);
      directionHint.textContent = !result.ok
        ? (result.reason === 'unsupported' ? '此环境不支持切换，请在新版哔哩哔哩 App 中使用。' : '切换失败，已保留原设置。')
        : result.saved === false ? '已切换，本机无法保存偏好。' : '已保存到本机，大厅和对局共用。';
    } catch {
      directionHint.textContent = '切换失败，已保留原设置。';
    } finally {
      orientation.disabled = false;
      orientation.value = toyContainer.getOrientation();
      orientation._tacticalControl?.sync?.();
    }
  };
  select('#cs-radar-direction').onchange = e => onSettings({ radarRotate: e.target.value === 'view' });
  select('#cs-flat-render-scale').onchange = e => { onSettings({ flatRenderScale: Number(e.target.value) }); videoRefresh(); };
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
    const ctxBadge = select('#settings-context-badge');
    if (ctxBadge) {
      ctxBadge.textContent = inMatchNow ? matchContext : '大厅全局配置 · 全部可修改';
      ctxBadge.className = 'settings-badge ' + (inMatchNow ? 'badge-live' : 'badge-ready');
    }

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

    const devInfo = deviceTypeSummary(preferences);
    const devSelect = select('#cs-device-type');
    if (devSelect) {
      devSelect.value = devInfo.mode;
      devSelect._tacticalControl?.sync?.();
    }
    const devBadge = select('#cs-device-type-badge');
    if (devBadge) {
      devBadge.textContent = devInfo.statusText;
      devBadge.className = 'settings-badge ' + (devInfo.mode === 'auto' ? 'badge-ready' : 'badge-live');
    }
    const isMobNow = devInfo.effective === 'mobile';
    const device = toyContainer?.getState?.()?.deviceType;
    const showDirection = toyContainer?.isToy && device !== 'desktop' &&
      (device === 'phone' || device === 'tablet' || mobileDevice() || navigator.maxTouchPoints > 0);
    select('#cs-orientation-row').hidden = !showDirection;
    if (showDirection && !orientation.disabled) orientation.value = toyContainer.getOrientation();
    if (select('#cs-aspect-row')) select('#cs-aspect-row').hidden = isMobNow;
    if (select('#cs-display-row')) select('#cs-display-row').hidden = isMobNow;
    if (select('#cs-mobile-aspect-hint')) select('#cs-mobile-aspect-hint').hidden = !isMobNow;
    if (select('#cs-mobile-clarity-row')) select('#cs-mobile-clarity-row').hidden = !isMobNow;

    select('#cs-radar-direction').value = s.radarRotate === false ? 'north' : 'view';
    select('#cs-flat-render-scale').value = String(s.flatRenderScale || 1);
    select('#cs-mobile-clarity').value = s.mobileClarity || 'clear';
    for (const key of ['aspect', 'display']) select('#cs-' + key).value = s[key];

    const qualSelect = select('#cs-quality');
    qualSelect.value = s.quality === 'high' ? 'high' : 'low';
    qualSelect.disabled = inMatchNow;
    qualSelect._tacticalControl?.sync?.();
    select('#cs-quality-row')?.classList.toggle('is-locked', inMatchNow);

    const qualBadge = select('#cs-quality-badge');
    if (qualBadge) {
      qualBadge.textContent = inMatchNow ? '🔒 仅限对局外切换' : '✓ 对局外可切换';
      qualBadge.className = 'settings-badge ' + (inMatchNow ? 'badge-locked' : 'badge-ready');
    }
    const descEl = select('#cs-quality-desc');
    if (descEl) {
      if (inMatchNow) {
        descEl.textContent = '原版贴图仅支持在对局外切换；退出当前战局返回大厅设置修改，开局即直接载入对应贴图。';
      } else {
        descEl.textContent = '选择开局加载的地图贴图源：性能重制 PBR 全 9 图极速秒进；原版贴图为支持地图载入 CS2 原版完整材质。';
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
      flatRenderScale: 1,
      mobileClarity: 'clear',
      visualStyle: defaultVisualStyle(),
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

  const PRESET_RGB = [[255, 0, 0], [0, 255, 0], [255, 255, 0], [0, 0, 255], [0, 255, 255]];

  function syncCrosshairExtras(settings) {
    const activeRgb = settings.color === 5
      ? [settings.red, settings.green, settings.blue]
      : (PRESET_RGB[settings.color] || [settings.red, settings.green, settings.blue]);
    const picker = select('#crosshair-color-picker');
    if (picker) picker.value = rgbToHex(activeRgb[0], activeRgb[1], activeRgb[2]);
    for (const r of modal.querySelectorAll('[data-crosshair-range]')) {
      const v = settings[r.dataset.crosshairRange];
      r.value = String(clampNumber(Number(v), Number(r.min), Number(r.max)));
      setRangeFill(r);
    }
    modal.querySelectorAll('[data-swatch]').forEach(btn => {
      const [r, g, b] = btn.dataset.swatch.split(',').map(Number);
      btn.classList.toggle('active', activeRgb[0] === r && activeRgb[1] === g && activeRgb[2] === b);
    });
    const caption = select('.preview-caption');
    if (caption) {
      caption.textContent = `实时预览 · 长度 ${settings.size} · 粗细 ${settings.thickness} · 间距 ${settings.gap}${settings.dot ? ' · 中心点' : ''}${settings.tStyle ? ' · T形' : ''}`;
    }
  }

  function refresh(value) {
    crosshairImport.cancel();
    const settings = normalizeCrosshair(value);
    onSettings({ crosshair: settings });
    crosshair.configure(settings);
    preview.configure(settings);
    preview.update({ alive: true });
    if (!modal.hidden && !select('[data-panel="crosshair"]')?.hidden) {
      preview.refreshLayout();
    }
    for (const el of modal.querySelectorAll('[data-crosshair]')) {
      const v = settings[el.dataset.crosshair];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (document.activeElement !== el) el.value = v;
    }
    syncCrosshairExtras(settings);
  }

  function patchCrosshairField(key, value) {
    const extra = {};
    if (['red', 'green', 'blue'].includes(key)) extra.color = 5;
    if (key === 'alpha') extra.useAlpha = true;
    if (key === 'outlineThickness') extra.outline = Number(value) > 0;
    refresh({ ...getSettings().crosshair, ...extra, [key]: value });
  }

  for (const el of modal.querySelectorAll('[data-crosshair]')) {
    const updateField = () => {
      if (el.type === 'number' && !Number.isFinite(Number(el.value))) return;
      patchCrosshairField(el.dataset.crosshair, el.type === 'checkbox' ? el.checked : Number(el.value));
    };
    el.oninput = updateField;
    el.onchange = updateField;
  }
  for (const r of modal.querySelectorAll('[data-crosshair-range]')) {
    const key = r.dataset.crosshairRange;
    r.addEventListener('input', () => {
      patchCrosshairField(key, Number(r.value));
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
  const crosshairImport = bindCheckedText({
    scene: 'crosshair_code', input: select('#crosshair-code'), button: select('#import-crosshair'),
    status: select('#crosshair-import-status'),
    prepare: text => ({ text, value: decodeCrosshairCode(text) }),
    invalidMessage: '准星代码无效，请检查是否复制完整。',
    apply(settings) {
      refresh(settings);
      select('#crosshair-import-status').textContent = '准星已导入并保存。';
    },
  });
  refresh(getSettings().crosshair);
  syncMouse();
  return {
    element: modal,
    registerTab,
    activateTab,
    syncMouse,
    videoRefresh,
    open(tabName = null) {
      crosshairImport.cancel();
      videoRefresh();
      syncMouse();
      if (tabName) activateTab(tabName);
      returnFocus = document.activeElement;
      controls.clear();
      modal.hidden = false;
      preview.refreshLayout();
      requestAnimationFrame(() => preview.refreshLayout());
      select('#close-settings').focus();
    },
    close,
  };
}
