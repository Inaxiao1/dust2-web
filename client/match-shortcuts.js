export function keycap(label) {
  if (!label || label === '未绑定') return null;
  const key = document.createElement('kbd');
  key.className = 'match-keycap';
  const mouse = {'鼠标左键':'left','鼠标右键':'right','鼠标中键':'middle'}[label];
  if (mouse) key.dataset.mouse = mouse;
  key.textContent = mouse ? label.slice(2) : label;
  if (mouse) key.setAttribute('aria-label', label);
  return key;
}

export function shortcutHint(label, action) {
  const key = keycap(label);
  if (!key) return null;
  const hint = document.createElement('span');
  hint.className = 'match-shortcut';
  hint.append(key, action);
  return hint;
}
