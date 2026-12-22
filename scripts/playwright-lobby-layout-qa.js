// Run against a local /perf/ lobby in a fresh Playwright context.
// The same page is resized between checks to catch stale dimensions after rotation.
async (page) => {
  const original = page.viewportSize();
  const sizes = [
    [320,568], [568,320], [360,640], [640,360], [375,667], [667,375],
    [390,844], [844,390], [412,915], [915,412], [740,360], [800,360],
    [896,414], [812,501], [854,540], [768,1024], [1024,768], [1366,768], [1920,1080],
    // Tablet portrait/landscape pairs and narrow multitasking windows.
    [744,1133], [1133,744], [768,1024], [1024,768], [810,1080], [1080,810],
    [820,1180], [1180,820], [834,1112], [1112,834], [834,1194], [1194,834],
    [1024,1366], [1366,1024], [1032,1376], [1376,1032],
    [375,1024], [507,1024], [678,1024], [980,1250], [960,640],
  ];
  const problems = [];
  async function checkLandscapeNav() {
    const insets = await page.addStyleTag({content: ':root {}'});
    try {
      // Keep the same document when switching sides to expose stale scroll offsets.
      for (const [width,height,left,right] of [
        [812,375,44,44], [844,390,47,47], [852,393,59,59], [874,402,62,62],
        [932,430,59,59], [800,360,34,0], [800,360,0,34], [1180,820,0,0],
      ]) {
        await page.setViewportSize({width,height});
        const failures = await insets.evaluate(async (style, [left,right]) => {
          style.textContent = `:root { --toy-safe-left:${left}px!important; --toy-safe-right:${right}px!important; }`;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const nav = document.querySelector('.lobby-topnav');
          const bounds = nav.getBoundingClientRect();
          const issues = [];
          if (!nav.querySelector('[data-hub="settings"]')) issues.push('missing settings');
          if (nav.scrollWidth > nav.clientWidth + 1) issues.push('horizontal scroll');
          for (const el of document.querySelectorAll('.lobby-topnav button, #reportNavBtn, #mailNavBtn, #toyPlayerAvatar, #toyAuthBtn:not([hidden])')) {
            const r = el.getBoundingClientRect();
            const clipped = nav.contains(el) && (r.left < bounds.left - 1 || r.right > bounds.right + 1);
            if (clipped || r.left < left - 1 || r.right > innerWidth - right + 1 ||
                !el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2))) {
              issues.push(el.id || el.dataset.hub || el.textContent.trim());
            }
          }
          return issues;
        }, [left,right]);
        if (failures.length) problems.push(['landscape navigation',width,height,left,right,failures]);
      }
    } finally {
      await insets.evaluate(el => el.remove());
    }
  }
  async function checkLandscapeSettings() {
    await page.locator('.lobby-topbar [data-hub="settings"]').click();
    await page.locator('#settings-menu .config-card').waitFor();
    const insets = await page.addStyleTag({content: ':root {}'});
    try {
      // The host can resize the safe area without changing the viewport or the nav content.
      for (const [width,height,top,side,bottom] of [
        [912,420,54,68,20], [912,420,0,68,20], [912,420,54,68,20],
        [852,393,54,59,21], [812,375,54,50,21], [667,375,0,0,0], [568,320,0,0,0],
      ]) {
        await page.setViewportSize({width,height});
        const failures = await insets.evaluate(async (style, [top,side,bottom]) => {
          style.textContent = `:root { --toy-safe-top:${top}px!important; --toy-safe-bottom:${bottom}px!important;
            --toy-safe-left:${side}px!important; --toy-safe-right:${side}px!important; }`;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const menu = document.querySelector('#settings-menu');
          const bar = document.querySelector('.lobby-topbar').getBoundingClientRect();
          const scroll = menu.querySelector('.config-scroll');
          const bounds = scroll.getBoundingClientRect();
          const issues = [];
          if (Math.abs(menu.getBoundingClientRect().top - bar.bottom) > 1) issues.push('gap below nav');
          if (scroll.scrollWidth > scroll.clientWidth + 1) issues.push('horizontal overflow');
          const buttons = menu.querySelectorAll('#cs-device-type-row .tac-opt, #cs-orientation-row:not([hidden]) .tac-opt');
          if (!buttons.length) issues.push('missing device controls');
          for (const button of buttons) {
            const r = button.getBoundingClientRect();
            if (r.top < bounds.top - 1 || r.bottom > Math.min(innerHeight - bottom, bounds.bottom) + 1 ||
                r.left < side - 1 || r.right > innerWidth - side + 1 ||
                !button.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2))) {
              issues.push(button.textContent.trim());
            }
          }
          return issues;
        }, [top,side,bottom]);
        if (failures.length) problems.push(['landscape settings',width,height,top,failures]);
      }
      const panel = page.locator('#settings-menu .config-scroll');
      const scrolled = await panel.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop > 1;
      });
      if (!scrolled) problems.push(['settings panel did not scroll']);
      await page.locator('#settings-menu [data-tab="mouse"]').click();
      if (await panel.evaluate(el => el.scrollTop > 1)) problems.push(['settings tab retained scroll offset']);
    } finally {
      await insets.evaluate(el => el.remove());
      await page.locator('#close-settings').click();
    }
  }
  async function check(name, selectors, minimums = {}) {
    for (const [width,height] of sizes) {
      await page.setViewportSize({ width, height });
      const failures = await page.evaluate(async ({selectors,minimums}) => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const issues = [];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          const r = el?.getBoundingClientRect();
          if (!r || !r.width || !r.height || r.left < -1 || r.top < -1 ||
              r.bottom > innerHeight + 1 || r.right > innerWidth + 1 ||
              !el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2))) {
            issues.push(sel);
          }
        }
        for (const [sel, minHeight] of Object.entries(minimums)) {
          if ((document.querySelector(sel)?.clientHeight ?? 0) < minHeight) issues.push(sel);
        }
        return issues;
      }, {selectors,minimums});
      if (failures.length) problems.push([name,width,height,failures]);
    }
  }
  const style = await page.addStyleTag({content:'*{animation:none!important;transition:none!important}'});
  try {
    await page.locator('.stage-map-tile.active').waitFor();
    await checkLandscapeNav();
    await checkLandscapeSettings();
    await check('home', ['#quickJoinBtn','#reportNavBtn','#mailNavBtn','#progNavTab'], {'.directory-list':80});
    await page.locator('#mailNavBtn').click();
    await page.locator('.mail-reader-pane').waitFor();
    await check('mail', ['.mail-close'], {'.mail-reader-pane':90});
    await page.locator('#casesNavTab').click();
    await page.locator('.case-inv-slot:not(.is-unowned)').first().click();
    await page.locator('[data-action-open]').waitFor();
    await check('case', ['[data-action-open]','[data-opener-close]','[data-qty-inc]'], {'.case-opener-body':90});
    await page.locator('[data-opener-close]').click();
    await page.locator('[data-tab-home]').click();
    if (problems.length) throw Error(JSON.stringify(problems));
    return { viewportCount:sizes.length };
  } finally {
    if (original) await page.setViewportSize(original);
    await style.evaluate(el => el.remove());
  }
}
