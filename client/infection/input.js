import {
  normalizeAimSettings,
  normalizeMousePrefs,
  mouseRadiansPerCount,
} from '../../shared/cs2-settings.js';
import { preferences } from '../persistence.js';
import { normalizeTouch } from '../../shared/touch-input.js';
const $ = (id) => document.getElementById(id);
export function controls(touch, send, unlock, zoomed) {
  const settings = preferences.readJSON('dust2.cs-settings.v1');
  const aim = normalizeAimSettings(settings);
  const mousePrefs = normalizeMousePrefs(settings);
  const screen = normalizeTouch(preferences.readJSON('dust2.touch.v1'));
  const keys = new Set();
  let stick = { x: 0, y: 0 },
    active = false,
    mouse = false;
  const angles = { yaw: 0, pitch: 0 };
  function turn(x, y, scale) {
    angles.yaw -= x * scale;
    angles.yaw = Math.atan2(Math.sin(angles.yaw), Math.cos(angles.yaw));
    angles.pitch = Math.max(
      -1.48,
      Math.min(1.48, angles.pitch - y * scale * (touch ? 1 : mousePrefs.pitchScale * (aim.invertY ? -1 : 1)))
    );
  }
  function reset() {
    keys.clear();
    mouse = false;
    stick = { x: 0, y: 0 };
    $('knob').style.transform = '';
  }
  function packet() {
    const has = (k) => keys.has(k);
    return {
      ...angles,
      forward: stick.y + has('KeyW') - has('KeyS'),
      right: stick.x + has('KeyD') - has('KeyA'),
      fire: has('primary'),
      alt: has('secondary'),
      skill: has('KeyF'),
      crouch: has('KeyC') || has('ControlLeft'),
      jump: has('Space'),
      throw: has('KeyG'),
      use: has('KeyE'),
      reload: has('KeyR'),
      slot: has('Digit1') ? 0 : has('Digit2') ? 1 : has('Digit3') ? 2 : null,
    };
  }
  function change(key, value) {
    if (!active) return;
    if (value) keys.add(key);
    else keys.delete(key);
    send();
  }
  function lock() {
    unlock();
    if (touch) return;
    try {
      $('world')
        .requestPointerLock()
        ?.catch(() => {
          $('aim').hidden = false;
        });
    } catch {
      $('aim').hidden = false;
    }
  }
  document.addEventListener('pointerlockchange', () => {
    $('aim').hidden = touch || !!document.pointerLockElement;
    if (!document.pointerLockElement) {
      reset();
      send();
    }
  });
  $('aim').onclick = lock;
  document.addEventListener('keydown', (e) => {
    if (
      active &&
      !e.repeat &&
      !e.metaKey &&
      !e.altKey &&
      !e.ctrlKey &&
      /^(Key[WASDFECRG]|Digit[123]|Space|ControlLeft)$/.test(e.code)
    ) {
      e.preventDefault();
      change(e.code, true);
    }
  });
  document.addEventListener('keyup', (e) => change(e.code, false));
  window.addEventListener('blur', () => {
    reset();
    send();
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('mousedown', (e) => {
    if (!active || touch || e.target.closest?.('button,select')) return;
    if (!document.pointerLockElement) {
      mouse = true;
      lock();
      return;
    }
    change(e.button === 2 ? 'secondary' : 'primary', true);
  });
  window.addEventListener('mouseup', (e) => {
    mouse = false;
    if (!touch) change(e.button === 2 ? 'secondary' : 'primary', false);
  });
  window.addEventListener('mousemove', (e) => {
    if (active && !touch && (document.pointerLockElement || mouse))
      turn(
        e.movementX,
        e.movementY,
        mouseRadiansPerCount(
          aim.sensitivity,
          'yaw',
          keys.has('secondary') && zoomed() ? 40 : 90,
          aim.zoomSensitivity
        )
      );
  });
  const drag = (node, down, move, up) => {
    let owner = null,
      x,
      y;
    node.onpointerdown = (e) => {
      if (owner !== null) return;
      unlock();
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      owner = e.pointerId;
      x = e.clientX;
      y = e.clientY;
      down(e);
    };
    node.onpointermove = (e) => {
      if (e.pointerId !== owner) return;
      move(e, e.clientX - x, e.clientY - y);
      x = e.clientX;
      y = e.clientY;
    };
    node.onlostpointercapture =
      node.onpointercancel =
      node.onpointerup =
        (e) => {
          if (e.pointerId === owner) {
            owner = null;
            up();
          }
        };
  };
  function move(e) {
    const b = $('stick').getBoundingClientRect();
    const x = e.clientX - b.left - b.width / 2,
      y = e.clientY - b.top - b.height / 2,
      scale = Math.max(b.width * 0.35, Math.hypot(x, y));
    stick = { x: x / scale, y: -y / scale };
    $('knob').style.transform =
      'translate(' + stick.x * b.width * 0.35 + 'px,' + -stick.y * b.height * 0.35 + 'px)';
  }
  const pan = (_, x, y) =>
    turn(
      x,
      y,
      (screen.sensitivity * (keys.has('secondary') && zoomed() ? 1.7 * screen.zoomSensitivity : 3)) /
        Math.max(innerWidth, innerHeight)
    );
  drag(
    $('look'),
    () => {},
    pan,
    () => {}
  );
  drag($('stick'), move, move, () => {
    stick = { x: 0, y: 0 };
    $('knob').style.transform = '';
    send();
  });
  const labels = {
    fire: 'primary',
    alt: 'secondary',
    skill: 'KeyF',
    jump: 'Space',
    duck: 'KeyC',
    frag: 'KeyG',
    reload: 'KeyR',
    use: 'KeyE',
  };
  for (const [id, key] of Object.entries(labels))
    drag(
      $(id),
      () => change(key, true),
      id === 'fire' || id === 'alt' ? pan : () => {},
      () => change(key, false)
    );
  let cycle;
  drag(
    $('cycle'),
    () => {
      cycle = 'Digit' + (Number($('cycle').dataset.slot) + 1);
      change(cycle, true);
    },
    () => {},
    () => change(cycle, false)
  );
  return {
    angles,
    packet,
    reset,
    start() {
      reset();
      active = true;
      lock();
    },
    stop() {
      reset();
      active = false;
      if (document.pointerLockElement) document.exitPointerLock();
    },
  };
}
