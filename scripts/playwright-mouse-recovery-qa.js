// Use a fresh local page and Toy build. Pass a second loopback origin as
// gameBase to exercise cross-site embedding. No accounts or public matches.
async (page, mode = 'recovery', gameBase = page.url()) => {
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const url = new URL('./play.html?map=de_dust2&offline=1&autostart=1&bots=0&matchMode=deathmatch', gameBase);
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Use a local build');
  assert(['recovery', 'edge'].includes(mode), 'Unknown test mode');
  const edge = mode === 'edge';
  await page.setViewportSize({ width: 1100, height: 680 });
  await page.bringToFront();
  await page.setContent(`<body style="margin:0"><iframe allowfullscreen
    sandbox="allow-scripts allow-same-origin ${edge ? '' : 'allow-pointer-lock'}"
    style="border:0;width:${edge ? 900 : 1100}px;height:680px" src="${url}"></iframe></body>`);
  const frame = page.frames().find(f => f.parentFrame() === page.mainFrame());
  const wait = fn => frame.waitForFunction(fn, null, { timeout: 8000 });
  const state = () => frame.evaluate(() => {
    const s = window.__dust2.getStatus();
    return {
      locked: document.pointerLockElement?.id === 'game-canvas',
      recovering: !document.querySelector('#mouse-recovery').hidden,
      outside: !document.querySelector('#mouse-outside').hidden,
      menu: !document.querySelector('#pause-menu').hidden,
      drag: s.dragMousePlaying, fire: s.inputState.fire, shots: s.shooting.shotId,
      ammo: s.player.ammo, yaw: s.cameraAim.yaw, mouse: s.resources.mouse,
    };
  });
  const turn = (a, b) => Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw)) * 180 / Math.PI;
  const click = id => frame.locator('#' + id).click({ timeout: 5000 });
  const waitLock = () => wait(() => document.pointerLockElement?.id === 'game-canvas');
  const resume = () => click('resume-button');
  await frame.locator('#resume-button').waitFor({ timeout: 30000 });
  await wait(() => window.__dust2?.getStatus().player?.alive);
  await frame.locator('#desktop-auto-fullscreen').setChecked(!edge);
  const before = await state();

  if (edge) {
    await resume();
    await wait(() => !document.querySelector('#pause-menu').hidden || window.__dust2.getStatus().dragMousePlaying);
    if ((await state()).menu) await resume();
    await wait(() => window.__dust2.getStatus().dragMousePlaying);
    await page.mouse.move(450, 340);
    await page.mouse.move(872, 340, { steps: 3 });
    await wait(() => window.__dust2.getStatus().resources.mouse.edgeFrames > 2);
    const right = await state();
    await page.waitForTimeout(980);
    const afterTimeout = await state();
    await page.waitForTimeout(380);
    const stillTurning = await state();
    assert(!stillTurning.outside && !stillTurning.menu, 'Edge parking must not cancel free look');
    assert(turn(right, afterTimeout) < -1 && turn(afterTimeout, stillTurning) < -1,
      'Edge turning stopped after cross-origin suspect timeout');
    await page.mouse.click(960, 340);
    await wait(() => !document.querySelector('#mouse-outside').hidden);
    await page.waitForTimeout(150);
    const away = await state();
    assert(away.drag && !away.menu, 'Outer-page blur must keep free look ready without opening pause menu');
    await page.waitForTimeout(350);
    assert(Math.abs(turn(away, await state())) < .01, 'Still rotating outside iframe');
    await page.mouse.move(745, 340);
    await page.waitForTimeout(150);
    const back = await state();
    assert(!back.outside && Math.abs(turn(away, back)) < .01, 'Re-entry caused a jump');
    await page.mouse.move(4, 340, { steps: 30 });
    await page.waitForTimeout(120);
    const left = await state();
    await page.waitForTimeout(400);
    assert(turn(left, await state()) > 1, 'No continuous turn near left edge');
    await page.mouse.move(450, 340, { steps: 15 });
    await page.mouse.down();
    try {
      await wait(() => window.__dust2.getStatus().inputState.fire);
      await page.mouse.move(960, 340, { steps: 12 });
      await wait(() => !window.__dust2.getStatus().inputState.fire);
    } finally {
      await page.mouse.up();
    }
    await page.mouse.move(450, 340);
    const end = await state();
    assert(!end.fire && !end.recovering && end.drag && !end.locked, 'Unexpected capture or held fire');
    return end.mouse;
  }

  // Model an OS/webview release during the real fullscreen transition.
  await frame.evaluate(() => {
    document.addEventListener('fullscreenchange', () => {
      if (document.fullscreenElement && document.pointerLockElement) document.exitPointerLock();
    }, { once: true });
  });
  await resume();
  await wait(() => document.fullscreenElement && !document.querySelector('#mouse-recovery').hidden);
  const box = await frame.locator('#mouse-recovery').boundingBox();
  assert(box && box.x > 660 && box.x + box.width <= 1100, 'Recovery must stay on the right');
  const lost = await state();
  assert(!lost.menu && !lost.locked && !lost.drag && lost.mouse.losses > 0, 'Missing recovery state');
  await click('mouse-recovery');
  await waitLock();
  await page.waitForTimeout(200);
  const active = await state();
  assert(!active.recovering && !active.fire && active.ammo === before.ammo && active.shots === before.shots,
    'Recovery click fired a weapon or left the button visible');
  await page.mouse.move(550, 340);
  await page.waitForTimeout(150);
  let last = await state(), degrees = 0;
  for (let step = 1; step <= 14; step++) {
    await page.mouse.move(550 + 400 * step, 340, { steps: 12 });
    await page.waitForTimeout(80);
    const next = await state();
    const delta = turn(last, next);
    assert(next.locked && delta < -1, 'Horizontal turning stalled or reversed');
    degrees += delta;
    last = next;
  }
  assert(degrees < -360, 'Could not turn past a full circle');
  // A browser may update pointerLockElement before dispatching the release
  // notification. Opening the next menu must still let go of the new lock.
  await frame.evaluate(() => {
    document.addEventListener('pointerlockchange', e => e.stopImmediatePropagation(), { capture: true, once: true });
  });
  await page.keyboard.press('b');
  await wait(() => !document.querySelector('#buy-menu').hidden && !document.pointerLockElement);
  assert(!(await state()).recovering, 'Button covers buy menu');
  await page.keyboard.press('b');
  await waitLock();
  await page.keyboard.press('y');
  await wait(() => document.querySelector('#game-chat.open') && !document.pointerLockElement);
  await page.keyboard.press('Escape');
  await wait(() => document.pointerLockElement || !document.querySelector('#mouse-recovery').hidden);
  if ((await state()).recovering) await click('mouse-recovery');
  await waitLock();
  await frame.evaluate(() => {
    document.addEventListener('pointerlockchange', e => e.stopImmediatePropagation(), { capture: true, once: true });
    document.exitPointerLock();
  });
  await wait(() => !document.querySelector('#mouse-recovery').hidden);
  await page.mouse.click(510, 340);
  await waitLock();
  await page.waitForTimeout(150);
  const reentered = await state();
  assert(reentered.ammo === before.ammo && !reentered.fire && !reentered.recovering, 'Canvas click fired');
  await page.mouse.move(330, 340, { steps: 12 });
  await page.waitForTimeout(120);
  assert(turn(reentered, await state()) > 1, 'Turning left did not resume');
  await page.keyboard.press('Escape');
  await wait(() => !document.querySelector('#pause-menu').hidden && !document.pointerLockElement);
  assert(!(await state()).recovering, 'Esc should keep pause menu open');
  await resume();
  await waitLock();
  const end = await state();
  assert(!end.fire && end.shots === before.shots, 'Unintended fire during resume');
  return { degrees, ammo: end.ammo, mouse: end.mouse };
}
