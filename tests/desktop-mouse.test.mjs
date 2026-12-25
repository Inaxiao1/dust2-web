import test from 'node:test';
import assert from 'node:assert/strict';
import { UnlockedMouseLook, bindResumeInput, bindMatchInput, selectResumeDevice } from '../client/desktop-mouse.js';

test('resume preserves WebKit taps, real mouse clicks, pen and keyboard across successive gestures', () => {
  const button = new EventTarget(), seen = [];
  const stop = bindResumeInput(button, type => seen.push(type));
  const fire = (type, pointerType) => button.dispatchEvent(Object.assign(new Event(type), { pointerType }));
  fire('pointerdown', 'touch');
  fire('touchstart');
  fire('click', 'mouse');
  fire('click');
  fire('pointerdown', 'mouse');
  fire('click', 'mouse');
  fire('pointerdown', 'pen');
  fire('click');
  fire('touchstart');
  fire('click');
  fire('pointerdown', 'touch');
  fire('pointercancel');
  fire('click', 'mouse');
  stop();
  fire('click', 'mouse');
  assert.deepEqual(seen, ['touch', '', 'mouse', 'pen', 'touch', 'mouse']);
});

test('free look uses ordinary relative motion and never applies the initial cursor position', () => {
  const look = new UnlockedMouseLook();
  look.move(451, 340, 900, 600);
  assert.deepEqual([look.dx, look.dy], [0, 0]);
  look.move(470, 326, 900, 600);
  assert.deepEqual([look.dx, look.dy], [19, -14]);
  assert.equal(look.edgeDelta(900, 1 / 60), 0);
  look.move(160, 340, 900, 600);
  assert.deepEqual([look.dx, look.dy], [0, 0]);
  look.move(166, 345, 900, 600);
  assert.deepEqual([look.dx, look.dy], [6, 5]);
});

test('a lost exit notice after a fast outward movement is bounded and cleared by the next sample', () => {
  const look = new UnlockedMouseLook();
  for (const [x, y, dx, dy] of [[875, 300, 43, 0], [8, 300, -20, 0], [450, 584, 0, 21], [450, 7, 0, -13]]) {
    look.move(x - dx, y - dy, 900, 600, 80);
    look.move(x, y, 900, 600, 100, 1);
    assert.equal(look.missedExit(440), false);
    assert.equal(look.missedExit(450), true);
    look.move(x - 1, y, 900, 600, 451);
    assert.equal(look.missedExit(5000), false);
  }
  look.move(896, 300, 900, 600, 5600);
  assert.equal(look.missedExit(6400), false);
  assert.equal(look.missedExit(6500), true);
  look.confirmInside();
  assert.equal(look.missedExit(6501), false);
  look.reset();
  assert.equal(look.missedExit(6600), false);
});

test('normal stops, small adjustments, exact screen edges and standalone play never time out', () => {
  const look = new UnlockedMouseLook();
  for (const [from, to] of [[530, 625], [889, 894], [840, 899], [50, 0], [20, 1], [888, 859]]) {
    look.move(from, 300, 900, 600, 50);
    look.move(to, 300, 900, 600, 60);
    assert.equal(look.missedExit(360000), false);
  }
  look.move(880, 320, 900, 600);
  look.move(895, 320, 900, 600);
  assert.equal(look.missedExit(360000), false);
  look.move(420, 40, 900, 600, 400);
  look.move(420, 8, 900, 600, 500);
  assert.equal(look.missedExit(360000), false);
});

test('edge turning is symmetric, increases smoothly, and stops in the middle', () => {
  const look = new UnlockedMouseLook();
  for (const width of [360, 640, 900, 1280, 2560]) {
    const at = x => {
      look.move(x, 130, width, 400);
      return look.edgeDelta(width, 0.01);
    };
    assert.equal(at(0), -6.5);
    assert.equal(at(width - 1), 6.5);
    assert.equal(at(width - 0.1), 6.5);
    for (const inset of [1, 6, 14, 23]) {
      assert.equal(at(inset), -at(width - 1 - inset));
      assert.ok(at(inset) < at(inset + 1));
    }
    assert.equal(at(width / 2), 0);
    assert.equal(at(width * 0.1), 0);
  }
  look.move(854, 10, 900, 600);
  assert.ok(look.edgeDelta(900, 0.01) > 0, 'small iframe has room to start turning before the cursor exits');
});

test('edge turning has no yaw limit, scales with time, and caps delayed frames', () => {
  const look = new UnlockedMouseLook();
  look.move(899, 150, 900, 600);
  for (const hz of [30, 60, 120, 240]) {
    let total = 0;
    for (let frame = 0; frame < hz * 10; frame++) total += look.edgeDelta(900, 1 / hz);
    assert.ok(Math.abs(total - 6500) < 1e-7);
  }
  assert.equal(look.edgeDelta(900, 3), 32.5);
  assert.equal(look.edgeDelta(900, -1), 0);
  assert.equal(look.edgeDelta(900, 0), 0);
});

test('exiting any side or losing focus stops rotation and rebases the first returning sample', () => {
  const look = new UnlockedMouseLook();
  for (const [x, y] of [[-1, 80], [900, 80], [894, -1], [894, 600], [NaN, 80]]) {
    look.move(895, 80, 900, 600);
    assert.ok(look.edgeDelta(900, 0.01) > 0);
    look.move(x, y, 900, 600);
    assert.equal(look.outside, true);
    assert.equal(look.edgeDelta(900, 0.01), 0);
    look.move(770, 20, 900, 600);
    assert.equal(look.outside, false);
    assert.deepEqual([look.dx, look.dy], [0, 0]);
  }
  look.move(0, 50, 900, 600);
  look.reset();
  assert.equal(look.edgeDelta(900, 0.01), 0);
  look.move(43, 16, 900, 600);
  assert.deepEqual([look.dx, look.dy], [0, 0]);
});

test('match resume respects forced device type and detects touch or external mouse in auto', () => {
  const touch = {
    enabled:false, settings:{ mode:'auto' },
    enableForTouchInteraction(){ this.enabled=true; },
    disableForMouseInteraction(){ this.enabled=false; },
  };
  const canvas = { requestPointerLock(){} };
  selectResumeDevice(canvas, touch, 'pen');
  assert.equal(touch.enabled,true);
  selectResumeDevice({}, touch, 'mouse');
  assert.equal(touch.enabled,true);
  selectResumeDevice(canvas, touch, 'mouse');
  assert.equal(touch.enabled,false);
  touch.settings.mode='off';
  selectResumeDevice(canvas, touch, 'touch');
  assert.equal(touch.enabled,false);
  touch.settings.mode='on';
  touch.enabled=true;
  selectResumeDevice(canvas, touch, 'mouse');
  assert.equal(touch.enabled,true);
});

test('match input shares raw deduplication, frame exits, focus and cancellation across modes', async t => {
  const win = new EventTarget(), canvas = new EventTarget();
  // A fake browser event target allows testing trusted events without overriding Event.isTrusted.
  class Browser {
    listeners = new Map();
    addEventListener(name,fn){ this.listeners.set(name,fn); }
    removeEventListener(name,fn){ if(this.listeners.get(name)===fn)this.listeners.delete(name); }
    fire(name,event={}){ this.listeners.get(name)?.({isTrusted:true,...event}); }
  }
  const surface = new Browser();
  for (const [name, value] of Object.entries({document:surface,window:win,innerWidth:800,innerHeight:450})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,name,previous):delete globalThis[name]);
  }
  let until = -Infinity;
  const log = [];
  const note = key => () => log.push(key);
  const unbind = bindMatchInput({
    canvas, controls:{reconcileMouseButtons:note('buttons')}, look:{confirmInside:note('confirm')},
    onLockChange:note('lock'), onUntrusted:note('untrusted'), onBlur:note('blur'),
    onHidden:note('hidden'), onVisible:note('visible'), onResize:note('resize'),
    onMouseDown:note('down'), onLeave:note('leave'), onDrag:note('drag'), dragging:()=>true,
    onLockedDelta:note('delta'), rawEnabled:()=>true, onRaw:value=>{until=value;}, rawUntil:()=>until,
  });
  surface.pointerLockElement=canvas;
  surface.fire('webkitpointerlockchange');
  const sample={pointerType:'mouse',movementX:12,movementY:0,buttons:0,clientX:23,clientY:20};
  surface.fire('pointerrawupdate',sample);
  surface.fire('mousemove',sample);
  assert.deepEqual(log.splice(0),['lock','delta','buttons']);
  surface.fire('mousemove',{...sample,isTrusted:false});
  surface.pointerLockElement=null;
  surface.fire('mousemove',sample);
  surface.fire('mouseup',sample);
  surface.fire('mousemove',{...sample,clientX:800});
  win.dispatchEvent(Object.assign(new Event('mouseout'),{relatedTarget:null,clientX:400,clientY:220}));
  win.dispatchEvent(Object.assign(new Event('mouseout'),{relatedTarget:null,clientX:799.5,clientY:449.5}));
  win.dispatchEvent(Object.assign(new Event('mouseout'),{relatedTarget:null,clientX:800,clientY:220}));
  win.dispatchEvent(Object.assign(new Event('pointercancel'),{pointerType:'touch'}));
  win.dispatchEvent(Object.assign(new Event('pointercancel'),{pointerType:'mouse'}));
  assert.deepEqual(log.splice(0),['untrusted','buttons','drag','confirm','leave','leave','leave']);
  win.dispatchEvent(new Event('blur'));
  surface.hidden=true;
  surface.fire('visibilitychange');
  surface.hidden=false;
  surface.fire('visibilitychange');
  win.dispatchEvent(new Event('orientationchange'));
  unbind();
  unbind();
  win.dispatchEvent(new Event('blur'));
  canvas.dispatchEvent(new Event('mousedown'));
  await new Promise(resolve=>setTimeout(resolve,210));
  assert.equal(surface.listeners.size,0);
  assert.deepEqual(log,['blur','hidden','visible','resize']);
});

test('a suspected exit without a leave notice keeps edge turning and rebases the next sample', () => {
  const look = new UnlockedMouseLook();
  // Fast flick that stops inside the right edge band of a cross-origin frame.
  look.move(450, 300, 900, 600, 100);
  look.move(870, 300, 900, 600, 120);
  assert.equal(look.missedExit(1000), false);
  assert.equal(look.missedExit(1020), true);
  assert.equal(look.settleSuspectExit(), true);
  assert.equal(look.missedExit(5000), false, 'settled suspicion must not fire again');
  assert.equal(look.settleSuspectExit(), false);
  assert.equal(look.outside, false, 'a suspected exit must not mark the cursor as outside');
  assert.ok(look.edgeDelta(900, 0.01) > 0, 'edge turning continues while the cursor rests near the edge');
  // Small movement afterwards is rebased, so a return from outside never flicks.
  look.move(860, 300, 900, 600, 5100);
  assert.deepEqual([look.dx, look.dy], [0, 0]);
  look.move(850, 300, 900, 600, 5120);
  assert.deepEqual([look.dx, look.dy], [-10, 0]);
  // A real leave notice still marks the cursor outside and stops edge turning.
  look.move(880, 300, 900, 600, 5200);
  look.reset(true);
  assert.equal(look.outside, true);
  assert.equal(look.edgeDelta(900, 0.01), 0);
  look.move(870, 300, 900, 600, 5300);
  assert.deepEqual([look.dx, look.dy], [0, 0]);
  look.settleSuspectExit();
  look.reset();
  look.move(450, 300, 900, 600, 5400);
  look.move(470, 300, 900, 600, 5420);
  assert.deepEqual([look.dx, look.dy], [20, 0], 'reset clears a pending rebase');
});
