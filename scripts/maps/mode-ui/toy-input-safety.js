import {previewTrace, isToyEnvironment, loadToySDK} from './toy-identity.js';

const labels = {
  report_note: '补充说明',
  report_search: '搜索内容',
  crosshair_code: '准星代码',
  touch_layout: '布局代码',
};

// Only submit explicit text actions. Never read other fields in the same form.
export async function checkToyText(scene, text, current = () => true) {
  if (!text) return '';
  const unavailable = '内容检测暂不可用，请稍后重试。';
  let timer;
  let expired = false;
  const started = Date.now();
  let stage = 'sdk';
  try {
    if (!globalThis.__CS2_STATIC_RUNTIME__ && !isToyEnvironment()) return '';
    const label = labels[scene];
    if (typeof label !== 'string') return unavailable;
    if (new TextEncoder().encode(text).length > 16384) return label + '过长，请缩短后重试。';
    // Include SDK startup in the deadline. A late loader must not send an abandoned submission.
    const request = async () => {
      const toy = await loadToySDK();
      if (expired || !current()) return;
      stage = 'check';
      return toy.checkInputSafety({text, scene});
    };
    const result = await Promise.race([
      request(),
      new Promise(resolve => { timer = setTimeout(() => { expired = true; resolve(); }, 10000); }),
    ]);
    if (expired) previewTrace(stage + '.timeout', started);
    else if (result) previewTrace('check.' + (['ok','rejected','unavailable'].includes(result.status) ? result.status : 'unknown'), started);
    if (result?.status === 'ok' && result.passed === true) return '';
    if (result?.status === 'rejected') return label + '未通过内容检测，请修改后重试。';
    return unavailable;
  } catch (err) {
    previewTrace(stage + '.error', started, err);
    return Number(err?.code) === 307044 ? '检测过于频繁，请稍后重试。' : unavailable;
  } finally {
    expired = true;
    clearTimeout(timer);
  }
}

// Search and code imports apply a snapshot only while its editor is still current.
export function bindCheckedText({scene, input, button, status, prepare, apply, invalidMessage}) {
  let pending = null;
  function cancel() {
    if (!pending) return;
    pending = null;
    button.disabled = false;
    status.textContent = '';
  }

  async function submit() {
    if (pending || button.disabled) return;
    const raw = input.value.trim();
    let prepared;
    try {
      prepared = prepare ? prepare(raw) : {text:raw, value:raw};
    } catch {
      status.textContent = invalidMessage;
      return;
    }
    pending = prepared;
    button.disabled = true;
    status.textContent = '正在检测…';
    const current = () => pending === prepared && input.value.trim() === raw && !button.closest('[hidden]');
    let warning;
    try {
      warning = await checkToyText(scene, prepared.text, current);
      if (!current()) return;
    } finally {
      if (pending === prepared) cancel();
    }
    if (warning) status.textContent = warning;
    else apply(prepared.value);
  }

  input.addEventListener('input', () => { cancel(); status.textContent = ''; });
  button.addEventListener('click', submit);
  return {cancel, submit};
}
