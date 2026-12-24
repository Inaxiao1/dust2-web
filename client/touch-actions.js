// Modes describe extra labels and restrictions. A role can never re-enable a
// control denied by the normal combat, spectator or equipment gates.
const movement = new Set(['jump', 'crouch', 'walk']);
const equipment = new Set(['primary', 'secondary', 'knife', 'utility', 'bomb', 'drop', 'interact']);

function disabled(a, state) {
  if (a === 'fire' || a === 'altFire') {
    if (a === 'altFire' && state.slot === 4) return true;
    if (state.spectator && state.canCycle !== false) return false;
    if (a === 'altFire' && state.equipment && state.burstWeapon) return false;
    return !state.combat;
  }
  if (a === 'reload') return !state.combat;
  if (movement.has(a)) return !state.moving;
  if (equipment.has(a)) return !state.equipment && !(a === 'interact' && state.canTakeBot);
  if (a === 'inspect') return !state.alive || state.spectator;
  return a === 'buy' && !state.alive;
}

function label(a, state, layoutId, original) {
  if (a === 'fire') {
    if (state.spectator && layoutId !== 'fireLeft') return '下一位';
    return state.slot === 4 ? '投掷' : state.slot === 5 ? '下包' : original;
  }
  if (a === 'altFire') {
    if (state.spectator) return '上一位';
    if (state.slot === 3) return '重刀';
    if (state.weapon === 'revolver') return '扳锤';
    if (state.burstWeapon) return '切模式';
  }
  if (a === 'interact') {
    if (state.canTakeBot) return '控制人机';
    if (state.hasBomb) return '下包';
    if (state.planted) return '拆包';
  }
  return original;
}

export function bindTouchActions(buttons) {
  const entries = buttons.map((button) => ({
    button,
    action: button.dataset.action,
    layoutId: button.dataset.layoutId,
    slot: Number(button.dataset.slot),
    original: button.textContent,
    aria: button.getAttribute('aria-label'),
    required: false,
  }));
  return (state) => {
    let layoutChanged = false;
    for (const entry of entries) {
      const { button, action, slot, original, layoutId } = entry;
      const rule = state.actions?.[action];
      const blocked = !!(rule?.disabled || disabled(action, state) || (slot && !state.slots.includes(slot)));
      if (button.disabled !== blocked) button.disabled = blocked;
      if (slot) button.classList.toggle('selected', state.slot === slot);
      const hidden = !!rule?.hidden;
      if (button.hidden !== hidden) button.hidden = hidden;
      const text = rule?.label ?? label(action, state, layoutId, original);
      if (button.textContent !== text) button.textContent = text;
      const aria = rule?.ariaLabel ?? entry.aria;
      if (button.getAttribute('aria-label') !== aria) {
        if (aria == null) button.removeAttribute('aria-label');
        else button.setAttribute('aria-label', aria);
      }
      if (button.dataset.actionKind !== rule?.kind) {
        if (rule?.kind) button.dataset.actionKind = rule.kind;
        else delete button.dataset.actionKind;
      }
      if (entry.required !== !!rule?.required) {
        entry.required = !!rule?.required;
        layoutChanged = true;
      }
    }
    return layoutChanged;
  };
}
