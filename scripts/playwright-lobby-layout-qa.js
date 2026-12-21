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
