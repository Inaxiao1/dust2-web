import {mouseRadiansPerCount,wrapAngleRad} from '../shared/cs2-settings.js';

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
    this.suspectExit = false;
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
    let jump = Math.hypot(dx, dy) > 220;
    // The sample after an unconfirmed exit may be a return from outside the
    // frame, so rebase it instead of applying the gap as a flick.
    if (this.suspectExit) jump = true;
    this.suspectExit = false;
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

  // A suspected exit without a leave notice is ambiguous: the cursor may have
  // left a cross-origin frame, or the player may have stopped inside the edge
  // band to keep edge-turning. Never treat it as leaving the frame (that
  // stopped edge turning while the cursor was still inside). Only release held
  // mouse buttons, which a release outside the frame would not report, and
  // rebase the next sample in case the cursor really did leave and came back.
  settleSuspectExit() {
    if (this.exitCheckAt === Infinity) return false;
    this.exitCheckAt = Infinity;
    this.suspectExit = true;
    return true;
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
  const start = event => { source = event.pointerType || ''; };
  const touch = () => { source = 'touch'; };
  const cancel = () => { source = ''; };
  const click = event => {
    const type = source || event.pointerType || '';
    source = '';
    resume(type);
  };
  button.addEventListener('pointerdown', start);
  button.addEventListener('touchstart', touch, { passive: true });
  button.addEventListener('pointercancel', cancel);
  button.addEventListener('click', click);
  return () => {
    button.removeEventListener('pointerdown', start);
    button.removeEventListener('touchstart', touch);
    button.removeEventListener('pointercancel', cancel);
    button.removeEventListener('click', click);
  };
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

export function getPointerLockElement(){
  return document.pointerLockElement||document.webkitPointerLockElement||document.mozPointerLockElement||null;
}
export function supportsElementPointerLock(el){
  return Boolean(el&&(typeof el.requestPointerLock==='function'||typeof el.webkitRequestPointerLock==='function'||typeof el.mozRequestPointerLock==='function'));
}
export function requestElementPointerLock(el,options){
  if(typeof el?.requestPointerLock==='function'){
    return options?el.requestPointerLock(options):el.requestPointerLock();
  }
  if(typeof el?.webkitRequestPointerLock==='function')return el.webkitRequestPointerLock();
  if(typeof el?.mozRequestPointerLock==='function')return el.mozRequestPointerLock();
  throw new Error('PointerLockUnsupported');
}
export function exitDocumentPointerLock(){
  (document.exitPointerLock||document.webkitExitPointerLock||document.mozExitPointerLock)?.call(document);
}

// Reuse the caller's angles so high-frequency pointer events don't allocate.
export function moveLook(angles, dx, dy, scale, fov, sensitivity, zoomSensitivity, pitchScale, invertY) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  angles.yaw = wrapAngleRad(angles.yaw - dx * scale * mouseRadiansPerCount(sensitivity,'yaw',fov,zoomSensitivity));
  const pitch = dy * scale * mouseRadiansPerCount(sensitivity,'pitch',fov,zoomSensitivity) * pitchScale;
  angles.pitch = Math.min(1.48, Math.max(-1.48, angles.pitch + (invertY ? pitch : -pitch)));
}

export function holdScope(holdToZoom,source) {
  return holdToZoom && source !== 'drag-tap' && !String(source || '').startsWith('Virtual:');
}

export function cycleScope(weapon,level) {
  return weapon?.zoomFovs?.length > 1 ? (level+1)%weapon.zoomFovs.length : 0;
}

function trySinglePointerLock(canvas,options,timeoutMs=1800){
  return new Promise(resolve=>{
    if(getPointerLockElement()===canvas){resolve({ok:true});return;}
    if(!supportsElementPointerLock(canvas)){resolve({ok:false,reason:'unsupported',errorName:'Unsupported'});return;}
    let settled=false;
    const changeEvents=['pointerlockchange','webkitpointerlockchange','mozpointerlockchange'];
    const errorEvents=['pointerlockerror','webkitpointerlockerror','mozpointerlockerror'];
    const finish=result=>{
      if(settled)return;
      settled=true;
      clearTimeout(timer);
      for(const ev of changeEvents)document.removeEventListener(ev,onChange);
      for(const ev of errorEvents)document.removeEventListener(ev,onError);
      resolve(result);
    };
    const onChange=()=>{if(getPointerLockElement()===canvas)finish({ok:true});};
    const onError=()=>{finish({ok:false,reason:'pointerlockerror',errorName:'PointerLockError'});};
    for(const ev of changeEvents)document.addEventListener(ev,onChange);
    for(const ev of errorEvents)document.addEventListener(ev,onError);
    const timer=setTimeout(()=>{
      finish(getPointerLockElement()===canvas?{ok:true}:{ok:false,reason:'timeout',errorName:'TimeoutError'});
    },timeoutMs);
    let pending;
    try{
      pending=requestElementPointerLock(canvas,options);
    }catch(err){
      finish({ok:false,reason:'throw',errorName:err?.name||'Error',message:err?.message||''});
      return;
    }
    if(pending&&typeof pending.then==='function'){
      pending.then(()=>{
        queueMicrotask(()=>{
          if(getPointerLockElement()===canvas){finish({ok:true});return;}
          setTimeout(()=>{if(getPointerLockElement()===canvas)finish({ok:true});},60);
        });
      },err=>{
        finish({ok:false,reason:'reject',errorName:err?.name||'Error',message:err?.message||''});
      });
    }
  });
}
export async function acquirePointerLock(canvas,attempt,{fastTimeout=false,raw,verified,current,downgrade}){
  const plainTimeout=fastTimeout?300:1200;
  if(raw){
    attempt.mode='raw';
    const rawRes=await trySinglePointerLock(canvas,{unadjustedMovement:true},300);
    if(rawRes.ok||!current())return rawRes;
    // Chrome rejects pointer lock with SecurityError ("exited the lock") during its ~1.3s Esc cooldown.
    // Never permanently downgrade raw input on a transient Esc cooldown.
    if(/exited the lock/i.test(rawRes.message||'')){
      return rawRes;
    }
    const explicitUnsupported=rawRes.errorName==='NotSupportedError'||rawRes.errorName==='TypeError';
    const rawSecurityErr=rawRes.errorName==='SecurityError';
    attempt.mode='standard';
    const plainRes=await trySinglePointerLock(canvas,null,plainTimeout);
    if(!current())return plainRes;
    if(plainRes.ok){
      downgrade();
      return plainRes;
    }
    if(/exited the lock/i.test(plainRes.message||'')){
      return plainRes;
    }
    // Only permanently downgrade if unadjustedMovement explicitly errored as unsupported
    // or failed with a non-SecurityError when it has never succeeded (never downgrade on
    // SecurityError from missing user gesture, e.g. Escape closing a menu).
    if(explicitUnsupported||(!verified&&!rawSecurityErr&&plainRes.errorName!=='SecurityError')){
      downgrade();
      return {...plainRes,unadjustedFallbackRetry:true};
    }
    return plainRes;
  }
  return trySinglePointerLock(canvas,null,plainTimeout);
}

// Reuse caller-owned scratch buffers in both the raw and mousemove paths.
export function applyLockedDelta(filter, opts, out, apply, dx, dy, now, enabled, sensitivity, zoom, fov, width, height) {
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return false;
  if (enabled) {
    opts.viewportWidth = width;
    opts.viewportHeight = height;
    opts.degPerCount = mouseRadiansPerCount(sensitivity, 'yaw', fov, zoom) * (180 / Math.PI);
    const result = filter.filter(dx, dy, now, opts, out);
    if (result.dropped) return false;
    dx = result.dx;
    dy = result.dy;
  }
  apply(dx, dy, 1);
  return true;
}

// A real gesture may be the first evidence of a touchscreen or an external mouse.
export function selectResumeDevice(canvas, touch, pointerType) {
  if (pointerType === 'mouse' && supportsElementPointerLock(canvas) && touch?.enabled && touch.settings.mode === 'auto')
    touch.disableForMouseInteraction();
  else if (!touch?.enabled && touch?.settings.mode !== 'off' && (pointerType === 'touch' || pointerType === 'pen'))
    touch?.enableForTouchInteraction();
}

// Keep the browser event stream and teardown identical across matches. Match
// code decides when input is live and what a lock change means for its menus.
export function bindMatchInput({
  canvas, controls, look, onLockChange, onUntrusted, onBlur, onHidden, onVisible,
  onResize, onMouseDown, onLeave, onDrag, dragging, onLockedDelta,
  rawEnabled, onRaw, rawUntil, canLook = () => true,
}) {
  const remove = [];
  function listen(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    remove.push(() => target.removeEventListener(type, handler, options));
  }
  const locked = () => getPointerLockElement() === canvas;
  const inside = e => e.clientX >= 0 && e.clientX < innerWidth && e.clientY >= 0 && e.clientY < innerHeight;
  for (const name of ['pointerlockchange', 'webkitpointerlockchange', 'mozpointerlockchange'])
    listen(document, name, onLockChange);
  listen(canvas, 'mousedown', e => {
    if (e.isTrusted === false) return onUntrusted();
    onMouseDown(e);
  });
  if (rawEnabled) listen(document, 'pointerrawupdate', e => {
    if (e.isTrusted === false) return onUntrusted();
    if (!canLook() || !rawEnabled() || !locked() || (e.pointerType && e.pointerType !== 'mouse')) return;
    const dx = e.movementX, dy = e.movementY;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) return;
    const now = performance.now();
    onRaw(now + 250);
    onLockedDelta(dx, dy, now);
  }, { passive: true });
  listen(document, 'mousemove', e => {
    if (e.isTrusted === false) return onUntrusted();
    if (!canLook()) return;
    const captured = locked();
    if (!captured) {
      if (!dragging()) return;
      if (!inside(e)) return onLeave();
    }
    if (Number.isInteger(e.buttons)) controls.reconcileMouseButtons(e.buttons, e);
    const now = performance.now();
    if (!captured) onDrag(e, now);
    else if (now > rawUntil()) onLockedDelta(e.movementX, e.movementY, now);
  });
  listen(document, 'mouseleave', () => onLeave());
  listen(document, 'mouseup', e => {
    if (dragging() && e.isTrusted && !e.buttons && inside(e)) look.confirmInside();
  });
  listen(window, 'mouseout', e => {
    if (!e.relatedTarget && !(e.clientX > 0 && e.clientX < innerWidth - 1 && e.clientY > 0 && e.clientY < innerHeight - 1))
      onLeave();
  });
  listen(window, 'pointercancel', e => { if (e.pointerType === 'mouse') onLeave(); });
  const block = e => { if (locked() || dragging()) e.preventDefault(); };
  const blockAux = e => { if ([1, 3, 4].includes(e.button)) block(e); };
  for (const name of ['contextmenu', 'dragstart', 'selectstart']) listen(document, name, block);
  for (const name of ['auxclick', 'mousedown']) listen(document, name, blockAux, { capture: true });
  listen(window, 'blur', onBlur);
  listen(document, 'visibilitychange', () => document.hidden ? onHidden() : onVisible());
  let orientationTimer;
  listen(window, 'resize', onResize);
  listen(window, 'orientationchange', () => {
    clearTimeout(orientationTimer);
    onResize();
    orientationTimer = setTimeout(onResize, 180);
  });
  return () => {
    clearTimeout(orientationTimer);
    for (const off of remove.splice(0)) off();
  };
}
