import assert from 'node:assert/strict';
export async function test(base, require) {
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({ executablePath: process.env.OPS_CHROME || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 820 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const url = route.request().url();
      if (
        url.startsWith('file:') ||
        url.startsWith(base + '/api/operations/') ||
        url === base + '/api/login' || url === base+'/api/users' || url===base+'/api/tasks' || url===base+'/api/web/repairs' ||
        url === base + '/api/session/logout'
      )
        return route.continue();
      return route.abort();
    });
    await page.addInitScript((url) => (window.DISPATCH_API_BASE = url), base);
    page.setDefaultTimeout(4500);
    await page.goto(new URL('../site/index.html', import.meta.url).href);
    await page.locator('[data-view=operations]').click();
    await page.route('**/api/operations/sites', route => route.fulfill({status:404, headers:{'Access-Control-Allow-Origin':'*'}, json:{}}), {times:1});
    await page.fill('.ops [name=account]', '101');
    await page.fill('.ops [name=password]', 'test');
    await page.getByText('進入管理').click();
    await page.getByText(/本機 API 尚未提供營運管理/).waitFor();
    await page.fill('.ops [name=account]', '101');
    await page.fill('.ops [name=password]', 'test');
    await page.getByText('進入管理').click();
    await page.locator('[data-history]').first().waitFor().catch(async error=>{console.error(errors,(await page.locator('.ops').innerText()).slice(-320));throw error;});
    assert.doesNotMatch(await page.locator('#ops-result').innerText(), /到場/);
    assert.match(await page.locator('#ops-result').innerText(), /烽火台燈號持續/);
    const current=await page.inputValue('.ops [name=month]');
    assert.match(current,/^\d{4}-\d{2}$/);
    await page.fill('.ops [name=month]','1970-01');
    await page.locator('[data-history]').first().waitFor();
    await page.fill('.ops [name=month]',current);
    await page.locator('[data-history]').first().waitFor();
    await page.selectOption('.ops [name=kind]', 'partner');
    await page.getByText('查詢', {exact:true}).click();
    await page.locator('[data-history]').first().waitFor();
    assert.doesNotMatch(await page.locator('#ops-result').innerText(), /燈號|烽火台/);
    await page.selectOption('.ops [name=kind]', 'repair');
    await page.getByText('查詢', {exact:true}).click();
    await page.locator('[data-history]').first().waitFor();
    assert.match(await page.locator('#ops-result').innerText(), /淨工時/);
    const first = page.locator('tr').filter({ hasText: '漏水' }).first();
    await first.getByText('歷程').click();
    await page.locator('#ops-detail h3').waitFor();
    for (const id of ['postings', 'links', 'sops', 'spaces', 'floors', 'facilities']) {
      await page.locator('[data-tab=' + id + ']').click();
      await page.locator('.ops form button').first().waitFor();
    }
    await page.locator('[data-row]').first().click();
    await page.fill('.ops [name=short_name]', '測試簡稱');
    await page.locator('.ops form button').first().click();
    await page.locator('#ops-cancel').waitFor({ state: 'detached' });
    await page.locator('[data-row]').first().click();
    assert.equal(await page.inputValue('.ops [name=short_name]'), '測試簡稱');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('[data-tab=report]').click();
    await page.locator('[data-history]').first().waitFor();
    const overflow = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    console.log('Web 1366 and 390px', overflow, errors);
    await page.locator('#ops-out').click();
    await page.fill('.ops [name=account]', '103');
    await page.fill('.ops [name=password]', 'test');
    await page.getByText('進入管理').click();
    await page.locator('[data-history]').first().waitFor();
    assert.equal(await page.locator('[data-tab]').count(), 1);
    await page.locator('[data-history]').first().click();
    await page.locator('#ops-detail h3').waitFor();

    await page.setViewportSize({width:1366,height:820});
    await page.locator('[data-view=workorders]').first().click();
    await page.locator('#wo-new').click();
    await page.selectOption('#m-site',{index:1});
    await page.fill('#m-title','瀏覽器測試叫修');
    await page.selectOption('#m-cat','機電類');
    await page.selectOption('#m-assignee',{index:1});
    await page.selectOption('#m-item','插座');
    await page.fill('#m-desc','燈具維修');
    await page.locator('#m-submit').click();
    await page.getByText(/瀏覽器測試叫修.*待接取/).first().waitFor();
    assert.deepEqual(errors, []);
    assert.ok(overflow[0] <= overflow[1] + 1);
  } finally {
    await browser.close();
  }
}
