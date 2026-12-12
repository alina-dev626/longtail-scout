const { chromium } = require('/home/hatch/workspace/arbiter-binbuddy/node_modules/playwright-core');
const BASE = process.argv[2] || 'http://127.0.0.1:8139';
let pass=0, fail=0;
const check=(n,c,x='')=>{ if(c){pass++;console.log('  ok  '+n)} else {fail++;console.log('FAIL  '+n+' '+x)} };
(async()=>{
  const browser = await chromium.launch({ executablePath: process.env.HOME+'/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome', args:['--no-sandbox'] });
  const page = await browser.newPage({ viewport:{width:1280,height:900} });
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('console',m=>{ if(m.type()==='error') errors.push(m.text()); });
  await page.goto(BASE, {waitUntil:'networkidle', timeout:30000}).catch(()=>{});
  await page.waitForTimeout(1500);
  check('title', (await page.title()).includes('Longtail Scout'));
  const cards = await page.locator('.pool').count();
  check('demo pools render (>=5 cards)', cards>=5, 'cards='+cards);
  check('agent brief present', (await page.locator('#brief').innerText()).includes('Agent brief'));
  check('attribution present', (await page.locator('body').innerText()).includes('Data by CoinGecko API'));
  check('demo mode status', (await page.locator('#status').innerText()).includes('Demo Mode'));
  await page.screenshot({path:'docs/screenshot-desktop.png', fullPage:false});
  // search filter -> empty state
  await page.fill('#search','zzz-no-such-token');
  await page.waitForTimeout(300);
  check('empty state shows', await page.locator('#empty').isVisible());
  await page.fill('#search','');
  await page.waitForTimeout(300);
  // watchlist toggle
  await page.locator('.watch-btn').first().click();
  await page.waitForTimeout(300);
  check('watchlist count updates', (await page.locator('#watchCount').innerText()).includes('1'));
  // watchlist survives tab switch (cached pool object, not last-scan filter)
  await page.locator('.tab[data-mode="new"]').click();
  await page.waitForTimeout(600);
  await page.locator('.tab[data-mode="watchlist"]').click();
  await page.waitForTimeout(600);
  check('watchlist pool still shown after tab switch', (await page.locator('.pool').count())>=1, 'cards='+(await page.locator('.pool').count()));
  await page.locator('.tab[data-mode="trending"]').click();
  await page.waitForTimeout(600);
  // open drawer + Solana verification (public RPC)
  await page.locator('.open-btn').first().click();
  await page.waitForTimeout(6000);
  const drawer = await page.locator('#drawerBody').innerText();
  check('drawer score breakdown', /breakdown/i.test(drawer));
  check('drawer Solana verification resolved', /mint authority|verification failed/.test(drawer), drawer.slice(-300));
  check('report textarea filled', (await page.locator('#reportBox').inputValue()).includes('Longtail Scout report'));
  await page.screenshot({path:'docs/screenshot-drawer.png'});
  await page.keyboard.press('Escape');
  check('drawer closes on Escape', await page.locator('#drawer').isHidden());
  // wrong key -> clear error, app survives
  await page.fill('#apiKey','definitely-wrong-key');
  await page.click('#saveKey');
  await page.waitForTimeout(6000);
  const status = await page.locator('#status').innerText();
  check('wrong key shows clear error', /rejected|HTTP|429|timed out|Could not reach/i.test(status), status);
  check('cards survive wrong key (demo fallback)', (await page.locator('.pool').count())>=1);
  // clear key -> back to demo
  await page.fill('#apiKey','');
  await page.click('#saveKey');
  await page.waitForTimeout(800);
  check('clearing key returns to demo', (await page.locator('#status').innerText()).includes('Demo Mode'));
  // saved key type restored on reload (Demo key must not re-save as Pro)
  await page.evaluate(()=>localStorage.setItem('ls_cg_key_type','demo'));
  await page.reload({waitUntil:'networkidle', timeout:30000}).catch(()=>{});
  await page.waitForTimeout(1200);
  check('key type dropdown restores saved demo', (await page.locator('#keyType').inputValue())==='demo');
  await page.evaluate(()=>localStorage.removeItem('ls_cg_key_type'));
  // mobile width
  await page.setViewportSize({width:390,height:844});
  await page.waitForTimeout(600);
  const overflow = await page.evaluate(()=>document.documentElement.scrollWidth - document.documentElement.clientWidth);
  check('no horizontal overflow at 390px', overflow<=1, 'overflow='+overflow);
  await page.screenshot({path:'docs/screenshot-mobile.png'});
  check('no page errors', errors.filter(e=>!e.includes('ERR_TUNNEL')).length===0, errors.join(' | ').slice(0,300));
  await browser.close();
  console.log('\n'+pass+' passed, '+fail+' failed');
  process.exit(fail?1:0);
})().catch(e=>{ console.error(e); process.exit(1); });
