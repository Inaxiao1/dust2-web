const edgeBand = size => Math.min(72, size * 0.075);

// A cross-origin host may take the next event without sending mouseleave.
// Only suspect a crossing when the next step at the current speed would go
// beyond the frame. The last pixel can be a deliberate stop at a screen edge.
function headingOut(value, delta, size) {
  const gap = delta < 0 ? value : size - 1 - value;
  return Math.abs(delta) >= 6 && gap > 1 && gap < Math.min(edgeBand(size), Math.abs(delta));
}

// Absolute coordinates are available only inside an unlocked game frame.
// Keep the last sample in the current frame, never across a leave or resize.
export class UnlockedMouseLook {
  constructor() {
    this.reset();
  }

  reset(outside = false) {
    this.x = this.y = null;
    this.dx = this.dy = 0;
    this.outside = outside;
    this.exitCheckAt = Infinity;
  }

  move(x, y, width, height, now = Infinity, buttons = 0) {
    if (!(x >= 0 && x < width && y >= 0 && y < height)) {
      this.reset(true);
      return;
    }
    const dx = this.x === null ? 0 : x - this.x;
    const dy = this.y === null ? 0 : y - this.y;
    this.outside = false;
    this.x = x;
    this.y = y;
    // Rebase a discontinuity without applying an artificial flick.
    const jump = Math.hypot(dx, dy) > 220;
    this.dx = jump ? 0 : dx;
    this.dy = jump ? 0 : dy;
    // Only guard a pending action. A stationary aim (including a vertical
    // flick with no buttons held) must never be mistaken for a lost mouse.
    const possibleExit = headingOut(x, dx, width) || (buttons && headingOut(y, dy, height));
    this.exitCheckAt = possibleExit ? now + (buttons ? 350 : 900) : Infinity;
  }

  confirmInside() {
    this.exitCheckAt = Infinity;
  }

  missedExit(now) {
    return now >= this.exitCheckAt;
  }

  edgeDelta(width, dt) {
    if (this.x === null || this.x >= width || !(dt > 0)) return 0;
    const band = edgeBand(width);
    const distance = Math.max(0, Math.min(this.x, width - 1 - this.x));
    if (distance >= band) return 0;
    // Ease in a little earlier in narrow iframes. Keep the same maximum
    // speed as before and use the regular sensitivity and scope multipliers.
    const t = 1 - distance / band;
    const direction = this.x < width / 2 ? -1 : 1;
    return direction * t * t * (3 - 2 * t) * 650 * Math.min(dt, 0.05);
  }
}

// WebKit can emit click.pointerType="mouse" immediately after a real tap.
// Use the gesture that started on the button, and consume it only once.
export function bindResumeInput(button, resume) {
  let source = '';
  button.addEventListener('pointerdown', event => { source = event.pointerType || ''; });
  button.addEventListener('touchstart', () => { source = 'touch'; }, { passive: true });
  button.addEventListener('pointercancel', () => { source = ''; });
  button.addEventListener('click', event => {
    const type = source || event.pointerType || '';
    source = '';
    resume(type);
  });
}

export function mountMouseRecovery(onResume) {
  const button = document.createElement('button');
  button.id = 'mouse-recovery';
  button.type = 'button';
  button.hidden = true;
  button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
    <rect x="5" y="2" width="14" height="20" rx="7"/><path d="M12 2v8M5 10h14"/>
  </svg><span>恢复鼠标控制</span>`;
  button.addEventListener('click', event => {
    event.stopPropagation();
    if (event.isTrusted && !button.hidden) onResume();
  });
  const outside = document.createElement('div');
  outside.id = 'mouse-outside';
  outside.hidden = true;
  outside.textContent = '移回画面继续转向';
  document.body.append(button, outside);
  return { button, outside };
}
