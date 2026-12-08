// Guided view in a browser (js/guided.js; Eric, 2026-11-10): the map screen fits one screen with no page scroll, and the
// flow run → results → Explain → changes (sort, pick 1, pick 3, overlap warning) → run → comparison (one change from the
// stored table, three changes live) → back to the map → another fire works with no console errors. The fire pace control
// (SOURCE_NOTES GV21) sits on the fire line without page scroll; each pace runs end to end with its own Explain this.
//
//   python3 tools/serve.py &            # http://127.0.0.1:8766
//   node tests/guided-browser.mjs [device ...] [--quick] [--shots dir]
//
// Devices: Playwright names ('iPhone 13', 'iPhone SE') or 'desktop' (1280×800). Default: all three; the stacked live
// comparison (30 runs) runs on the first device only. --quick skips it. --shots saves screenshots at deviceScaleFactor 2
// (default docs/screens/, which .gitignore leaves out). Needs Playwright with its Chromium (not a repository dependency).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const args = process.argv.slice(2);
const quick = args.includes('--quick');
const shotsAt = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : 'docs/screens';
const names = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--shots');
const DEVICES = names.length ? names : ['iPhone 13', 'iPhone SE', 'desktop'];
const URL = process.env.URL || 'http://127.0.0.1:8766/';
fs.mkdirSync(shotsAt, { recursive: true });

let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

const browser = await chromium.launch();
for (const [di, name] of DEVICES.entries()) {
  const dev = name === 'desktop' ? { viewport: { width: 1280, height: 800 } } : devices[name];
  const ctx = await browser.newContext({ ...dev, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  const errors = [];
  p.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', e => errors.push(String(e)));
  const tag = name.replace(/\s+/g, '-').toLowerCase();
  const shot = async (step, opts = {}) => p.screenshot({ path: `${shotsAt}/${tag}-${step}.png`, ...opts });
  const noScroll = async what => {
    const d = await p.evaluate(() => ({ sh: document.documentElement.scrollHeight, ch: document.documentElement.clientHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    check(d.sh <= d.ch && d.sw <= d.cw, `${name}: no page scroll ${what} (${d.sw}×${d.sh} in ${d.cw}×${d.ch})`);
  };
  const panelHeight = async what => {
    const h = await p.evaluate(() => ({ sh: document.getElementById('g-panel').scrollHeight, ch: document.getElementById('g-panel').clientHeight }));
    console.log(`     ${name}: ${what} is ${h.sh} px tall in a ${h.ch} px view (${(h.sh / h.ch).toFixed(2)} screens)`);
    return h;
  };
  const visible = sel => p.locator(sel).isVisible();
  // Explain this pop-ups fold their detail under "Details" (SOURCE_NOTES GV41): open it before reading the text.
  const gxText = async () => { await p.evaluate(() => document.querySelectorAll('#modal details').forEach(d => { d.open = true; })); return p.locator('#modal .gx').innerText(); };
  const waitRunEnd = () => p.waitForSelector('#g-after:not([hidden])', { timeout: 180000 });

  console.log(`\n== ${name}`);
  await p.goto(URL);
  await p.waitForSelector('#loading', { state: 'detached', timeout: 120000 });
  await p.evaluate(() => { try { localStorage.clear(); } catch {} });
  await p.reload();
  await p.waitForSelector('#loading', { state: 'detached', timeout: 120000 });
  await p.waitForTimeout(500);
  // How to use opens by itself on the first visit only (SOURCE_NOTES GV41).
  check(await p.locator('#modal[open] .intro').isVisible(), `${name}: How to use opens on the first visit`);
  await p.click('#intro-ok');
  await p.reload(); await p.waitForSelector('#loading', { state: 'detached', timeout: 120000 }); await p.waitForTimeout(400);
  check(!(await p.locator('#modal[open]').count()), `${name}: How to use does not open again`);
  check(await visible('#g-what') && /^How a wildfire could spread on Berkeley's streets/.test(await p.locator('#g-what').innerText()), `${name}: one plain line on the first screen says what this is`);
  check(await p.evaluate(() => document.body.classList.contains('simple')), `${name}: opens in Guided view`);
  check(await visible('#g-run') && !(await visible('#g-chips')) && !(await visible('#g-after')), `${name}: map screen shows Run simulation only`);
  // Status and official alerts link under the title; the status also tops the menu (Eric, 2026-11-23; SOURCE_NOTES GV15, GV16).
  check(await visible('#g-status') && /Pending Berkeley Fire Department review/.test(await p.locator('#g-status').innerText()) && /everbridge\.net\/sign-up/.test(await p.locator('#g-status a').getAttribute('href')), `${name}: status and AC Alert link on the map screen`);
  await p.click('#g-info'); check(/Status: pending Berkeley Fire Department review/.test(await p.locator('#g-menu').innerText()), `${name}: status line in the menu`);
  // What you can do now (MASTER, 2026-11-24; SOURCE_NOTES FL7): AC Alert and the City's evacuation page in the menu.
  check(/What you can do now/.test(await p.locator('#g-menu').innerText()) && await p.locator('#g-menu a[href*="everbridge.net/sign-up"]').count() === 1 && await p.locator('#g-menu a[href*="fire-weather-and-evacuation"]').count() === 1, `${name}: the menu lists what you can do now`);
  // The Guided/Expert switch lives in this menu; on a phone it says Expert view is best on a larger screen (SOURCE_NOTES GV29).
  { const t = (await p.locator('[data-menu="expert"]').innerText()).trim(), phone = (dev.viewport?.width ?? 1280) <= 760;
    check(t === (phone ? 'Expert view (best on a larger screen)' : 'Expert view'), `${name}: menu item "${t}"`); }
  await p.click('#g-info');
  await noScroll('at load'); await shot('01-map');
  // Fire pace on the fire line: all four buttons (the Camp Fire pace since 2026-12-07, FP12) and the ⓘ inside the screen; 1923 pace by default (GV21).
  const pace = await p.evaluate(() => { const w = document.documentElement.clientWidth, bs = [...document.querySelectorAll('#g-pace button')], lab = document.querySelector('#g-pace .g-pace-l').getBoundingClientRect();
    return { inside: lab.left >= 0 && bs.every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= w && r.width > 0; }), labels: bs.map(b => b.textContent).join('|'), on: document.querySelector('#g-pace [aria-pressed="true"]')?.textContent,
      line: Math.round(document.getElementById('g-fireline').getBoundingClientRect().height), map: Math.round(document.getElementById('map').getBoundingClientRect().height) }; });
  check(pace.inside && pace.labels === 'Slower|1923 pace|1991 pace|Camp Fire pace|ⓘ' && pace.on === '1923 pace', `${name}: fire pace control on the fire line, inside the screen, 1923 pace by default (fire line ${pace.line} px, map ${pace.map} px)`);
  for (const [sev, word] of [['low', 'Slower'], ['central', '1923 pace'], ['high', '1991 pace'], ['camp', 'Camp Fire pace']]) {
    await p.click('[data-pace-explain]');
    if (sev !== 'central') await p.click(`#modal [data-pace-other="${sev}"]`);
    const t = await gxText();
    check(new RegExp(`Fire pace: ${word}`).test(t) && /model rule/.test(t) && (sev !== 'central' || /S11/.test(t)) && (sev !== 'high' || /FV17/.test(t)) && (sev !== 'camp' || /FP11/.test(t)) && (sev !== 'low' || /a slower case, not a floor/.test(t)), `${name}: ${word} has its own Explain this`);
    await p.locator('#modal .close').click();
  }

  // Run. Auto-zoom (MASTER, 2026-11-23; SOURCE_NOTES GV18): while the run plays the view only widens.
  // Before a run the map shows the whole city (FL4); Run frames the fire's starts, then the follow only widens.
  const v0 = await p.evaluate(() => JSON.parse(document.getElementById('map').dataset.view));
  check(v0[0] <= 1600 && v0[1] <= 1300 && v0[2] >= 10200 && v0[3] >= 7500, `${name}: before a run the map shows the whole city (${v0.slice(0, 4).map(Math.round).join(', ')})`);
  check(/^At this pace, embers reach streets in Berkeley's flats in (the |every )/.test(await p.locator('#g-flats').innerText()), `${name}: the line under the fire picker names the fires reaching the flats`);
  await p.click('#g-run'); await p.waitForTimeout(700); // the eased zoom to the fire (0.5 s)
  await p.evaluate(() => { const c = document.getElementById('map'); window.__views = []; window.__vt = setInterval(() => { if (document.getElementById('g-after').hidden) window.__views.push(JSON.parse(c.dataset.view)); }, 100); });
  await p.waitForTimeout(1800);
  check(await visible('#clock'), `${name}: clock over the map while running`);
  check(await visible('#g-caption') && (await p.locator('#g-caption').innerText()) === 'Blue: cars backed up', `${name}: caption "Blue: cars backed up" while running`);
  // The color word in the caption names the color the map key draws for backups (round 2 via MASTER, 2026-11-24; GV43).
  const keyWasOpen = await p.locator('#legend .key-toggle[aria-expanded="true"]').count();
  if (!keyWasOpen) await p.click('#legend .key-toggle');
  const capKey = await p.evaluate(() => {
    const word = document.getElementById('g-caption').innerText.split(':')[0].toLowerCase();
    const sw = [...document.querySelectorAll('#legend .sw, #legend i, #legend span')].find(x => /Cars backed up/.test(x.parentElement?.textContent || '') && getComputedStyle(x).backgroundColor !== 'rgba(0, 0, 0, 0)');
    const m = sw && getComputedStyle(sw).backgroundColor.match(/\d+/g).map(Number);
    const hue = !m ? '' : m[2] > m[0] && m[2] > m[1] ? 'blue' : m[0] > m[1] && m[0] > m[2] ? 'red' : 'other';
    return { word, hue };
  });
  if (!keyWasOpen) { await p.click('#legend .key-toggle'); await p.evaluate(() => { try { localStorage.removeItem('bhe-key'); } catch {} }); }
  check(capKey.word === capKey.hue, `${name}: the caption's color word matches the key's backup swatch (${capKey.word} vs ${capKey.hue})`);
  await noScroll('while running');
  await shot('02-running');
  await waitRunEnd();
  const views = await p.evaluate(() => { clearInterval(window.__vt); return window.__views; });
  const narrowed = views.findIndex((v, i) => i && !(v[0] <= views[i - 1][0] + 1 && v[1] <= views[i - 1][1] + 1 && v[2] >= views[i - 1][2] - 1 && v[3] >= views[i - 1][3] - 1));
  const widened = views.length > 1 && views.at(-1)[2] - views.at(-1)[0] > views[0][2] - views[0][0] + 1;
  check(views.length > 10 && narrowed < 0 && widened, `${name}: during the run the view only widens (${views.length} samples, ${Math.round(views[0][2] - views[0][0])} m → ${Math.round(views.at(-1)[2] - views.at(-1)[0])} m across${narrowed >= 0 ? `, narrowed at sample ${narrowed}` : ''})`);
  check(await visible('#g-chips') && await visible('#g-explore') && await visible('#g-again') && !(await visible('#g-run')), `${name}: after the run, chips, Explore results and Run again`);
  await noScroll('after a run'); await shot('03-after-run-fire');
  // Each map view's caption states its finding and has an Explain this (Eric, 2026-11-24; SOURCE_NOTES GV42). The key
  // does not open by itself when a run ends; it opens the first time each chip is chosen, and on a phone it sits below
  // the chip row (reviewer subagents round 2 via MASTER, 2026-11-24; GV43).
  const rect = sel => p.evaluate(s => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { l: r.left, r: r.right, t: r.top, b: r.bottom }; }, sel);
  const apart = (a, b) => !a || !b || a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t;
  check(/Embers reached the dark streets in every run.*[\d,]+ people were not yet out/.test(await p.locator('#g-caption').innerText()) && await p.locator('#g-caption [data-cap-explain="ember"]').isVisible(), `${name}: the fire view's caption states its finding, with Explain this`);
  const keyAtEnd = await p.locator('#legend .key-toggle').getAttribute('aria-expanded');
  check(name === 'desktop' ? keyAtEnd === 'true' : keyAtEnd === 'false', `${name}: the key ${name === 'desktop' ? 'stays open (desktop default)' : 'does not open by itself'} when the run ends`);
  await p.click('[data-chip="ways"]'); await p.waitForTimeout(250);
  check((await p.locator('#legend .key-toggle').getAttribute('aria-expanded')) === 'true' && apart(await rect('#g-chips'), await rect('#legend')), `${name}: choosing Ways out opens the key, clear of the chip row`);
  check(/Red: one-way-out streets the fire front reached in every run\. [\d,]+ hill residents/.test(await p.locator('#g-caption').innerText()), `${name}: the ways-out caption states its finding`);
  await p.click('[data-chip="engine"]'); await p.waitForTimeout(250);
  const engCap = await p.locator('#g-caption').innerText(), engKey = await p.locator('#legend').innerText();
  check(/Red: hill streets no engine reaches within 5 minutes, mostly because parked cars narrow them \([\d,]+ residents\)/.test(engCap), `${name}: the engine caption states its finding (${engCap.replace(/\s*Explain this$/, '')})`);
  check((await p.locator('#legend .key-toggle').getAttribute('aria-expanded')) === 'true' && /Yes, within 5 min/.test(engKey) && /No, over 5 min/.test(engKey) && /No engine route at all/.test(engKey) && /Fire station/.test(engKey) && !/5–8 min/.test(engKey) && (await p.locator('#legend svg.swl').count()) === 3, `${name}: the engine key has two classes, the no-route pattern and the fire station, and opened by itself`);
  await p.click('#g-caption [data-cap-explain]');
  check(/On the map/.test(await gxText()) && /5–8 minutes away/.test(await gxText()), `${name}: the engine caption's Explain this carries the 5–8 minute detail`);
  await p.locator('#modal .close').click();
  await p.click('[data-chip="fire"]'); await p.waitForTimeout(200);
  const keyOpen = async () => { const t = p.locator('#legend .key-toggle'); if (await t.count() && /▸/.test(await t.innerText())) { await t.click(); await p.waitForTimeout(150); return true; } return false; };
  const opened = await keyOpen();
  check(/in 5 runs at 1923 pace/.test(await p.locator('#legend').textContent()), `${name}: map key names the pace`);
  if (opened) { await p.locator('#legend .key-toggle').click(); await p.waitForTimeout(150); }
  await p.click('[data-chip="ways"]'); await p.waitForTimeout(300); await shot('04-chip-ways');
  await p.click('[data-chip="engine"]'); await p.waitForTimeout(300); await shot('05-chip-engine');
  await p.click('[data-chip="fire"]'); await p.waitForTimeout(300);
  // The key opened by itself; close it so the taps reach the map (on a phone it covers part of the map).
  if ((await p.locator('#legend .key-toggle').getAttribute('aria-expanded')) === 'true') await p.click('#legend .key-toggle');
  // Tap a hill street: the first map point that opens the street card.
  const box = await p.locator('#map').boundingBox();
  let sheet = false;
  for (const [fx, fy] of [[0.6, 0.45], [0.55, 0.5], [0.65, 0.4], [0.5, 0.55], [0.7, 0.5], [0.45, 0.45]]) {
    await p.mouse.click(box.x + fx * box.width, box.y + fy * box.height);
    await p.waitForTimeout(200);
    if (await visible('#g-sheet')) { sheet = true; break; }
  }
  check(sheet, `${name}: tapping a street opens its card`);
  if (sheet) {
    await p.locator('#g-sheet .g-src summary').click();
    const src = await p.locator('#g-sheet').innerText();
    check(/model rule/.test(src) && (!/ft of pavement/.test(src) || /(sourced|derived|assumption)/.test(src) && /synthetic/.test(src)), `${name}: the street card gives each figure's provenance`);
    await shot('06-street-card'); await p.click('#g-sheet .g-x');
  }
  // Find my street (SOURCE_NOTES GV41): the search finds Panoramic Way and Telegraph Av; after a run it opens the
  // street card, which names the evacuation zone, links the City's page, rounds residents and clears Explore results.
  await p.click('#g-find-btn');
  check(await p.locator('#g-find-in').isVisible() && await p.locator('#g-find-in').evaluate(e => document.activeElement === e), `${name}: the street search opens with focus in its box`);
  await p.keyboard.type('panoramic way');
  check((await p.locator('#g-find-list [role="option"]').first().innerText()) === 'Panoramic Wy', `${name}: search lists Panoramic Wy for "panoramic way"`);
  await p.keyboard.press('Enter'); await p.waitForTimeout(900);
  const findCap = await p.locator('#g-caption').innerText();
  check(/^Embers reached \d+ of \d+ blocks? of Panoramic Wy in at least one run at this pace Explain this$/.test(findCap) && await visible('#g-sheet'), `${name}: choosing Panoramic Wy frames it, counts its blocks embers reached and opens its card (${findCap})`);
  const card = await p.locator('#g-sheet').innerText();
  check(apart(await rect('#g-sheet'), await rect('#legend')), `${name}: the street card does not cover the key`);
  // The count's provenance: in the card's sources and behind the caption's Explain this (Codex review of PR #104).
  check(/Blocks embers reached model rule/.test(await p.locator('#g-sheet .g-src').textContent()), `${name}: the card's sources give the block count's category`);
  await p.evaluate(() => document.querySelector('#g-caption [data-find-explain]').click());
  const fx = await gxText();
  check(/blocks of Panoramic Wy/.test(fx) && /model rule/.test(fx) && /spread-access\.json/.test(fx) && /no other named street/.test(fx), `${name}: the searched street's count has an Explain this with its category, runs and block rule`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  check(/^Embers reached \d+ of \d+ blocks? of this street in at least one run at this pace\. This card: the block (from .+ to .+|near .+|nearest the middle)\. Tap your own block on the map\.$/m.test(card), `${name}: the card counts the street's blocks embers reached, names the block it shows and asks for the reader's own`);
  check(/Evacuation zone [A-Z]{3}-\d{3}/.test(card) && await p.locator('#g-sheet a[href*="fire-weather-and-evacuation"]').count() === 1, `${name}: the card shows the street's evacuation zone and the City's lookup (${(card.match(/Evacuation zone \S+/) || [''])[0]})`);
  check(!/\d\.\d modeled resident/.test(card), `${name}: modeled residents in whole people`);
  const clear = await p.evaluate(() => { const a = document.getElementById('g-explore').getBoundingClientRect(), b = document.getElementById('g-again').getBoundingClientRect(), s = document.getElementById('g-sheet').getBoundingClientRect(); return s.bottom <= Math.min(a.top, b.top) + 0.5; });
  check(clear, `${name}: the street card sits above Explore results and Run again`);
  await noScroll('with the street card open'); await shot('06b-find-panoramic');
  await p.click('#g-find-btn'); await p.keyboard.type('telegraph av');
  await p.locator('#g-find-list [role="option"]', { hasText: 'Telegraph Av' }).first().click(); await p.waitForTimeout(900);
  check(/ of Telegraph Av in at least one run/.test(await p.locator('#g-caption').innerText()) && /Telegraph Av/.test(await p.locator('#g-sheet').innerText()), `${name}: search finds Telegraph Av and opens its card`);
  // From Results the search returns to the map so the box can be used (Codex, PR #101).
  await p.click('#g-explore'); await p.click('#g-find-btn');
  check(!(await visible('#g-panel')) && await p.locator('#g-find-in').isVisible(), `${name}: opening the search from Results goes back to the map`);
  await p.keyboard.press('Escape');
  await p.click('#g-find-btn'); await p.keyboard.type('zzqq');
  check(/No street by that name/.test(await p.locator('#g-find-list').innerText()), `${name}: an unknown name says so`);
  await p.keyboard.press('Escape');
  check(!(await visible('#g-find')), `${name}: Escape closes the search`);
  await p.click('#g-sheet .g-x'); await p.click('[data-chip="fire"]'); await p.waitForTimeout(200);

  // Results
  await p.click('#g-explore');
  // One people card for embers and the fire front since 2026-11-24 (MASTER; SOURCE_NOTES FL2): five cards.
  check(await visible('#g-panel') && (await p.locator('.rc').count()) === 5, `${name}: results view with 5 cards`);
  const order = await p.locator('.rc .rc-l').allTextContents();
  check(/fire or its embers/.test(order[0]) && /engine/.test(order[1]) && /one way out/.test(order[2]) && /no open route/.test(order[3]) && /buildings lost in the hill fire zones \(not computed in the flats\)/.test(order[4]), `${name}: results in the agreed order`);
  // Under the people card: the front's share, where they live, who may need help; under buildings, the flats (FL1–FL3, FL6).
  const px = await p.locator('#g-panel .rc').first().locator('.rc-x').allTextContents();
  check(px.length === 4 && /^Fire front reached [\d,]+ · embers only [\d,]+$/.test(px[0]) && /^In hill fire zones [\d,]+ · flats [\d,]+( · most from other cities or on the road)?$/.test(px[1]) && /^[\d,]+–[\d,]+ may need a wheelchair van or ambulance/.test(px[2]) && /^Orders: a pre-set region that does not grow with the fire$/.test(px[3]), `${name}: people card lines (${px.join(' | ')})`);
  check(/^Flats: the front reached (streets where [\d,]+ people live, whether or not they had left|no street in a typical run)$/.test(await p.locator('#g-panel .rc').nth(4).locator('.rc-x').innerText()), `${name}: buildings card says what the front reached in the flats`);
  await noScroll('on results'); const hr = await panelHeight('Results view');
  await shot('07-results');
  // The four-way split under the people card (GV13); the fire front's split is in its Explain this (FL2).
  const splits = await p.locator('#g-panel .rc .sp').count(), keys = await p.locator('#g-panel .rc .sp-key span').count();
  check(splits === 1 && keys === 4, `${name}: the people card splits four ways (${splits} split, ${keys} parts)`);
  await p.click('[data-explain="ember"]');
  const pex = await gxText();
  check(/When the fire front itself arrived/.test(pex) && /Who they are, fire front/.test(pex) && /Where they live/.test(pex) && /Who may need help/.test(pex) && /Leaving on foot is not modeled/.test(pex), `${name}: the people card's Explain this covers the front, where they live, who may need help and walking`);
  await p.locator('#modal .close').click();
  // No part's label is cut off (MASTER, 2026-11-23: truncated at 320 px on iPhone SE).
  const cut = await p.locator('#g-panel .sp-key span').evaluateAll(ss => ss.filter(s => s.scrollWidth > s.clientWidth + 1 || getComputedStyle(s).textOverflow === 'ellipsis').map(s => s.textContent));
  check(!cut.length, `${name}: the four-part key shows every label in full${cut.length ? ` (cut: ${cut.join('; ')})` : ''}`);
  // Plain-language labels (GV12): none of the old three words in Guided view's results.
  const chips = await p.locator('#g-panel .rc .robust').allTextContents();
  check(chips.length === 5 && chips.every(t => /nearly every run|Depends on the night parking rule|Varies from run to run|Same in every run|None in nearly/.test(t)) && !chips.some(t => /^(Consistent|Sensitive|Mixed)$/.test(t) || /fire strength/.test(t)), `${name}: plain labels on results, none by fire strength within one pace (${chips.join(' | ')})`);
  // Status quo, the pace and the other paces' medians (GV21, GV22).
  const rtext = await p.locator('#g-panel').innerText();
  check(/Status quo ⓘ, median of 5 runs at 1923 pace/.test(rtext) && !/today's plan/i.test(rtext), `${name}: results say "Status quo", 5 runs at 1923 pace`);
  const plines = await p.locator('#g-panel .rc-p').allTextContents();
  check(plines.length === 4 && plines.every(t => /^(Slower: .+ · 1991 pace: .+ · Camp Fire pace: .+|The same at every fire pace)$/.test(t)), `${name}: each result gives the other paces' medians (${plines.join(' | ')})`);
  await p.click('#g-panel [data-sq]');
  const sqt = await gxText();
  check(/10 minutes after the fire starts/.test(sqt) && /no new roads or rules/.test(sqt) && /assumption/.test(sqt), `${name}: Status quo has its Explain this`);
  await p.locator('#modal .close').click();
  // Where traffic backed up (SOURCE_NOTES GV25): one compact card after the six result cards: top 3 streets, then 2 more,
  // then all; the flats line; Explain this. Heights collapsed and expanded (MASTER, 2026-11-23).
  const bk = await p.locator('#g-panel .bk').innerText().catch(() => '');
  check(/Where traffic backed up in these runs/.test(bk) && (await p.locator('#g-panel .bk-row').count()) === 3 && /flats/.test(bk) && /Show 2 more/.test(bk) && /person-hours/.test(bk), `${name}: backups card after the results, 3 streets, Show 2 more, flats line`);
  const bkH = async () => p.evaluate(() => Math.round(document.querySelector('#g-panel .bk').getBoundingClientRect().height));
  const h3 = await bkH(), panelH = await p.evaluate(() => document.getElementById('g-panel').clientHeight);
  await p.click('#g-panel [data-explain-backups]');
  const bkx = await gxText();
  check(/What it counts/.test(bkx) && /synthetic/.test(bkx) && /model rule/.test(bkx) && /assumption/.test(bkx) && /Limits/.test(bkx), `${name}: backups Explain this gives what it counts, provenance and limits`);
  await p.locator('#modal .close').click();
  await p.click('#g-panel [data-bk-more]'); const n5 = await p.locator('#g-panel .bk-row').count(), h5 = await bkH();
  await p.click('#g-panel [data-bk-more]'); const nAll = await p.locator('#g-panel .bk-row').count(), hAll = await bkH();
  check(n5 === 5 && nAll > 5, `${name}: Show 2 more lists 5 streets, Show all lists ${nAll}`);
  console.log(`     ${name}: backups card ${h3} px collapsed (${(h3 / panelH).toFixed(2)} screens), ${h5} px with 5, ${hAll} px with all ${nAll}`);
  await p.click('#g-panel [data-bk-more]');
  check((await p.locator('#g-panel .bk-row').count()) === 3, `${name}: Show fewer goes back to 3`);
  const firstStreet = (await p.locator('#g-panel .bk-row b').first().innerText()).trim();
  await p.locator('#g-panel .bk-row').first().click(); await p.waitForTimeout(800);
  check(!(await visible('#g-panel')) && (await p.locator('#g-caption').innerText()).startsWith(firstStreet), `${name}: tapping ${firstStreet} goes to the map, captioned and highlighted`);
  await noScroll('on a backup street'); await shot('07b-backup-street');
  await p.click('[data-chip="ways"]'); await p.waitForTimeout(200);
  check(/one-way-out streets the fire front reached/.test(await p.locator('#g-caption').innerText()), `${name}: a map chip clears the backup street's caption and highlight`);
  await p.click('[data-chip="fire"]'); await p.waitForTimeout(200);
  await p.click('#g-explore');
  await p.locator('[data-explain="ember"]').click();
  check(/Ember Threat Zones/.test(await gxText()) && await p.locator('#modal .gx a[href*="3c5e1686ebc543ffbdd1eb8698b51fe2"]').count() === 1, `${name}: embers Explain this notes the County's ember map`);
  check(await p.locator('#modal[open] .gx').isVisible(), `${name}: Explain this opens a pop-up`);
  const ex = await gxText();
  check(/What it counts/.test(ex) && /runs behind it/.test(ex) && /synthetic/.test(ex) && /Limits/.test(ex) && /run you watched/.test(ex), `${name}: the pop-up gives counts, runs, provenance, limits and the watched run`);
  await shot('08-explain');
  await p.locator('#modal .close').click();

  // Changes
  await p.click('[data-go="changes"] >> nth=0');
  const heads = await p.locator('h3.cg').allTextContents();
  check(heads[0]?.startsWith('Fewer people') && heads.includes('Other changes'), `${name}: changes grouped by result (${heads.join(' | ')})`);
  await p.click('[data-about-gains]');
  check(/Where it comes from/.test(await gxText()), `${name}: About these gains gives provenance`);
  await p.locator('#modal .close').click();
  // Top 3 per group, the rest behind "Show N more".
  const perGroup = await p.locator('#g-panel').evaluate(P => [...P.querySelectorAll('h3.cg')].filter(h => !h.closest('details')).map(h => { let n = 0; for (let e = h.nextElementSibling; e && !e.matches('h3, details'); e = e.nextElementSibling) if (e.matches('.cr')) n++; return n; }));
  const phone = name !== 'desktop';
  check(perGroup.every(n => n <= (phone ? 2 : 3)), `${name}: at most ${phone ? 2 : 3} changes per group before Show more (${perGroup.join(', ')})`);
  // The Extreme Fire Weather change's shorter row name (Eric, 2026-11-23, cosmetic fixes; SOURCE_NOTES GV26).
  check(/Leave on Extreme Fire Weather \(10 zones\)/.test(await p.locator('#g-panel').innerText()), `${name}: Extreme Fire Weather row uses its short name`);
  await noScroll('on changes'); const hc = await panelHeight('Changes view');
  await shot('09-changes');
  const before = await p.locator('.cr').count();
  await p.locator('[data-more]').first().click();
  check((await p.locator('.cr').count()) > before && /Show fewer/.test(await p.locator('[data-more]').first().innerText()), `${name}: Show more lists the rest of a group`);
  await p.locator('[data-more]').first().click();
  const order2 = async () => (await p.locator('[data-pick]').evaluateAll(bs => bs.map(b => b.dataset.pick))).join(',');
  const byBenefit = await order2();
  await p.click('[data-sort="cost"]');
  const byCost = await order2();
  check(byBenefit !== byCost, `${name}: cost sort reorders the rows`);
  await shot('10-changes-by-cost');
  await p.click('[data-sort="benefit"]');

  // One change: from the stored table
  await p.click('[data-pick="parkingOneSide"] >> nth=0');
  check((await p.locator('.pickrow span').innerText()).startsWith('1 change'), `${name}: pick 1`);
  await shot('11-pick-1');
  await p.click('[data-runpicks]');
  await waitRunEnd();
  check(await visible('#g-tag'), `${name}: the map says it shows changes`);
  await noScroll('after a run with a change'); await shot('12-run-with-change');
  // With a change applied, the map captions give the "with changes" figure (Codex, PR #101).
  await p.click('[data-chip="engine"]'); await p.waitForTimeout(250);
  const engWith = await p.locator('#g-caption').innerText();
  check(/\([\d,]+ residents with your changes\)/.test(engWith) && !engCap.includes(engWith.match(/\(([\d,]+) residents/)?.[1] + ' residents)'), `${name}: with one-side parking the engine caption gives the figure with the change (${engWith.match(/\(([^)]*)\)/)?.[1]})`);
  await p.click('#g-caption [data-cap-explain]');
  const cmpH = await p.locator('#modal .gx h2').innerText();
  check(cmpH.includes(engWith.match(/\(([\d,]+) residents/)?.[1]) && /→/.test(cmpH), `${name}: its Explain this opens the comparison (${cmpH})`);
  await p.locator('#modal .close').click();
  await p.click('[data-chip="fire"]'); await p.waitForTimeout(200);
  await p.click('#g-explore');
  const cmp1 = await p.locator('.rc.cmp').count();
  const diff1 = await p.locator('.rc.cmp').nth(1).locator('.cmpgrid b').nth(2).innerText();
  check(cmp1 === 5 && /^−/.test(diff1) && /^Fire front reached [\d,—]+ → [\d,—]+$/.test(await p.locator('.rc.cmp').first().locator('.rc-x').innerText()), `${name}: one-change comparison from the table, engine row ${diff1}, the front as a line in the people card`);
  const heads3 = await p.locator('.rc.cmp').first().locator('.cmpgrid small').allTextContents();
  check(heads3.join('|') === 'Status quo|With changes|Median change' && (await p.locator('.rc.cmp .rc-p').count()) === 0, `${name}: comparison columns ${heads3.join(' / ')}, no other-paces line`);
  // Difference colors: improvement green, worse amber, no change gray.
  const cls = await p.locator('.rc.cmp .cmpgrid div:nth-child(3) b').evaluateAll(bs => bs.map(b => [b.textContent, b.className]));
  check(cls.every(([t, c]) => t === 'No change' ? c === 'same' : t.startsWith('−') ? c === 'good' : t.startsWith('+') ? c === 'worse' : true), `${name}: difference colors (${cls.map(([t, c]) => `${t}:${c}`).join(' ')})`);
  const hcmp = await panelHeight('Comparison (one change)');
  await shot('13-compare-1');
  for (const id of ['ember', 'engine', 'oneWay', 'cutOff']) {
    await p.locator(`[data-explain-cmp="${id}"]`).click();
    const t = await gxText();
    check(/Where it comes from/.test(t) && /(synthetic|derived)/.test(t), `${name}: comparison Explain this for ${id} gives provenance`);
    if (id === 'engine') await shot('14-explain-compare');
    await p.locator('#modal .close').click();
  }

  // Three changes: conflict, overlap warning, live comparison
  await p.click('[data-go="changes"] >> nth=0');
  for (const b of await p.locator('[data-more]').all()) await b.click(); // every group open, so the picks below are listed
  await p.click('[data-pick="parkingOneSide"] >> nth=0'); // unpick
  await p.click('[data-pick="redCurbFoot"] >> nth=0');
  check(await p.locator('[data-pick="widen-WP-001"]').first().isDisabled(), `${name}: widening the red-curbed block is blocked (same block)`);
  await p.click('[data-pick="link-AC-160-N3"] >> nth=0');
  await p.click('[data-pick="leaveEarly"] >> nth=0');
  check((await p.locator('.pickrow span').innerText()).startsWith('3 changes'), `${name}: pick 3`);
  check(await p.locator('[data-pick="parkingOneSide"]').first().isDisabled(), `${name}: a fourth pick is blocked`);
  const warn = await p.locator('.pickbar .cr-w').allTextContents();
  check(warn.some(w => /Panoramic/.test(w)), `${name}: overlap warning on the same street (${warn[0] || 'none'})`);
  await shot('15-pick-3');
  await p.locator('[data-cost="redCurbFoot"]').first().click();
  const costText = await gxText();
  check(/Where it comes from/.test(costText) && /derived/.test(costText) && /Source/.test(costText), `${name}: the cost opens its provenance`);
  await shot('15b-cost'); await p.locator('#modal .close').click();
  if (di === 0 && !quick) {
    await p.click('[data-runpicks]');
    await waitRunEnd();
    await p.click('#g-explore');
    check(await p.locator('.gprog').isVisible().catch(() => false) || (await p.locator('.rc.cmp .cmpgrid b').first().innerText()) !== '…', `${name}: live comparison shows progress`);
    await shot('16-compare-3-running');
    await p.waitForFunction(() => !document.querySelector('.gprog'), null, { timeout: 900000 });
    const vals = await p.locator('.rc.cmp .cmpgrid b').allTextContents();
    check(!vals.includes('…'), `${name}: live comparison of three changes finished`);
    await panelHeight('Comparison (three changes)');
    await shot('17-compare-3');
  }
  await p.click('[data-go="map"] >> nth=-1');
  check(!(await visible('#g-panel')), `${name}: back to the map`);

  // Another fire
  await p.selectOption('#g-fire', 'panoramic');
  await p.waitForTimeout(500);
  check(await visible('#g-run') && !(await visible('#g-tag')), `${name}: a new fire resets to the status quo`);
  await noScroll('after a fire change'); await shot('18-fire-change');
  // P19: decide faster is withheld on the north hills and cannot be picked there.
  await p.selectOption('#g-fire', 'northHills'); await p.waitForTimeout(300);
  await p.click('#g-run'); await waitRunEnd(); await p.click('#g-explore'); await p.click('[data-go="changes"] >> nth=0');
  await p.locator('details.cg-none summary').click();
  check(await p.locator('[data-pick="orderSooner"]').first().isDisabled(), `${name}: decide faster cannot be picked on the north hills`);
  await shot('19-north-withheld');
  await p.click('[data-go="map"] >> nth=0');
  // The west-wind fire (SOURCE_NOTES FF24): runs, shows five result cards and its changes; decide faster is withheld (P19).
  await p.selectOption('#g-fire', 'westWind'); await p.waitForTimeout(300);
  // The map frames the chosen fire: every start lies inside the map, clear of its edges (MASTER, 2026-11-13).
  const framed = await p.evaluate(() => { const c = document.getElementById('map'), r = c.getBoundingClientRect(), s = JSON.parse(c.dataset.starts || '[]');
    return { n: s.length, ok: s.every(([x, y]) => x >= 20 && y >= 20 && x <= r.width - 20 && y <= r.height - 20), s, w: Math.round(r.width), h: Math.round(r.height) }; });
  const view = await p.evaluate(() => JSON.parse(document.getElementById('map').dataset.view || 'null'));
  // On the grid in each direction, or, where the view is larger than the grid (the whole city on a portrait phone before
  // a run, FL4), centered on it.
  const onGrid = (lo, hi, max) => (lo >= -1 && (hi <= max + 1 || lo <= 1)) || (hi - lo >= max && Math.abs(lo + hi - max) <= 2);
  check(view && onGrid(view[0], view[2], view[4]) && onGrid(view[1], view[3], view[5]), `${name}: framed view stays on the terrain grid (${JSON.stringify(view)})`);
  check(framed.n > 0 && framed.ok, `${name}: west-wind fire's start inside the map (${JSON.stringify(framed.s)} in ${framed.w}×${framed.h})`);
  // A drag stops the follow for the run and shows Fit; Fit brings the starts back into view and follows again.
  await p.click('#g-run'); await p.waitForTimeout(1500);
  const mb = await p.locator("#map").boundingBox(), mx = mb.x + mb.width / 2, my = mb.y + mb.height / 2;
  await p.mouse.move(mx, my); await p.mouse.down(); await p.mouse.move(mx + 120, my + 90, { steps: 6 }); await p.mouse.up();
  const dataset = () => p.evaluate(() => { const c = document.getElementById('map'); return { view: c.dataset.view, follow: c.dataset.follow, starts: JSON.parse(c.dataset.starts || '[]'), w: c.clientWidth, h: c.clientHeight }; });
  const panned = await dataset(); await p.waitForTimeout(3000); const later = await dataset();
  check(panned.follow === 'false' && await visible('#g-fit'), `${name}: a drag stops auto-follow and shows Fit`);
  // The view still reads as dragged (the map redraws, but the guided view no longer moves it).
  const mapView = () => p.evaluate(() => { const c = document.getElementById('map'); return c.dataset.view; });
  check(later.follow === 'false' && (await mapView()) === panned.view, `${name}: after a drag the view stays where the user put it`);
  await p.click('#g-fit'); await p.waitForTimeout(900);
  const fitted = await dataset();
  check(fitted.follow === 'true' && !(await visible('#g-fit')) && fitted.starts.every(([x, y]) => x >= 0 && y >= 0 && x <= fitted.w && y <= fitted.h), `${name}: Fit restores the follow with the start in view`);
  await noScroll('after Fit');
  // The follow stays on the fire: ordered zones count only within 1 km of it, so the view never widens to the city (Eric, 2026-11-23).
  // Measured on the view's shorter side, the one the followed extent fills: the longer side is set by the screen's shape
  // (on a 1280×800 desktop a 5.9 km tall view is 10.7 km wide).
  await p.evaluate(() => { const c = document.getElementById('map'); window.__ww = 0; window.__wt = setInterval(() => { if (document.getElementById('g-after').hidden) { const v = JSON.parse(c.dataset.view); window.__ww = Math.max(window.__ww, Math.min(v[2] - v[0], v[3] - v[1])); } }, 100); });
  await waitRunEnd();
  const wwMax = await p.evaluate(() => { clearInterval(window.__wt); return Math.round(window.__ww); });
  check(wwMax > 0 && wwMax <= 7000, `${name}: west-wind follow stays near the fire (shorter side of the view at most ${wwMax} m, limit 7,000)`);
  await p.click('#g-explore');
  const wwt = await p.locator('#g-panel').innerText();
  check((await p.locator('.rc').count()) === 5 && /West wind, Claremont Canyon/.test(wwt) && /6 of the 15 major Oakland–Berkeley hills fires since 1923 burned in a west wind/.test(wwt), `${name}: west-wind fire results, 5 cards, led by the record (FL5)`);
  await p.click('[data-explain-west]');
  const wx = await gxText();
  check(/Hills Emergency Forum/.test(wx) && /sourced/.test(wx) && /model rule/.test(wx), `${name}: the west-wind note's Explain this gives its sources and categories`);
  await p.locator('#modal .close').click();
  await noScroll('on west-wind results'); await shot('20-west-results');
  await p.click('[data-go="changes"] >> nth=0');
  await p.locator('details.cg-none summary').click();
  check(await p.locator('[data-pick="orderSooner"]').first().isDisabled(), `${name}: decide faster cannot be picked on the west-wind fire`);
  await shot('21-west-changes');
  await p.click('[data-go="map"] >> nth=0');
  // Home hardening and Zone 0 (SOURCE_NOTES PH32): listed under "Fewer buildings lost" (the blocks-against-scattered
  // comparison is checked on the table in tests/guided.mjs).
  await p.selectOption('#g-fire', 'eastWind'); await p.waitForTimeout(300);
  await p.click('#g-run'); await waitRunEnd(); await p.click('#g-explore'); await p.click('[data-go="changes"] >> nth=0');
  check(await p.locator('h3.cg', { hasText: 'Fewer buildings lost' }).isVisible() && /Harden homes|Zone 0 around homes/.test(await p.locator('#g-panel').innerText()), `${name}: hardening and Zone 0 listed under fewer buildings lost`);
  // No change name runs under its cost label (MASTER, 2026-11-13: "Buy out the top-ranked blocks, about$99M–$232M").
  await p.locator('details.cg-none summary').click().catch(() => {});
  const overlaps = await p.evaluate(() => [...document.querySelectorAll('#g-panel .cr')].filter(r => {
    const c = r.querySelector('.cr-c')?.getBoundingClientRect(), b = r.querySelector('.cr-t b'); if (!c || !b || !c.width) return false;
    const rg = document.createRange(); rg.selectNodeContents(b);
    return [...rg.getClientRects()].some(t => t.right > c.left + 1 && t.left < c.right - 1 && t.bottom > c.top + 1 && t.top < c.bottom - 1);
  }).map(r => r.querySelector('.cr-t b').textContent));
  check(!overlaps.length, `${name}: no change name overlaps its cost${overlaps.length ? `: ${overlaps.join('; ')}` : ''}`);
  await shot('23-homes-group');
  await p.click('[data-go="map"] >> nth=0');
  // The earthquake fire (SOURCE_NOTES FF27): runs; single ways out shows "Not computed" (the fault closes streets).
  await p.selectOption('#g-fire', 'quake'); await p.waitForTimeout(300);
  await p.click('#g-run'); await waitRunEnd(); await p.click('#g-explore');
  const qn = await p.locator('.rc .rc-n').allTextContents();
  check(qn.length === 5 && qn[2] === 'Not computed' && qn.filter(t => t === 'Not computed').length === 1, `${name}: earthquake results, single ways out not computed (${qn.join(' | ')})`);
  // The buildings card leads with structures reached citywide, the hill-zone loss second (SOURCE_NOTES FW19).
  const qh = await p.locator('#rc-h-homes').locator('..').innerText();
  check(/structures in Berkeley the fire front reached \(range [\d,]+–[\d,]+\)/.test(qh) && /Lost in the hill fire zones: [\d,]+/.test(qh), `${name}: earthquake buildings card leads with structures reached citywide, hill-zone loss second`);
  await panelHeight('Earthquake Results view');
  await p.locator('[data-explain="homes"]').click();
  check(/Citywide/.test(await gxText()), `${name}: earthquake buildings Explain this gives the citywide count`);
  await p.locator('#modal .close').click();
  await p.locator('[data-explain="ember"]').click();
  check(/with that threshold at a tenth or at half, the embers-only median runs [\d,]+–[\d,]+/.test(await gxText()), `${name}: the people card's Details give the embers-only range by ember threshold (FW20)`);
  await p.locator('#modal .close').click();
  await p.locator('[data-explain="oneWay"]').click();
  check(/Hayward Fault/.test(await gxText()), `${name}: earthquake, Explain this says why single ways out is not computed`);
  await shot('22-quake-results');
  await p.locator('#modal .close').click();
  await p.click('[data-go="map"] >> nth=-1');

  // Each pace end to end (GV21): the earthquake at 1991 pace, then the east-wind fire at Slower; the figures change
  // with the pace, the map key and results name it, and the map screen still fits.
  const paceRun = async (fire, sev, word) => {
    await p.selectOption('#g-fire', fire); await p.waitForTimeout(300);
    await p.click(`[data-pace="${sev}"]`); await p.waitForTimeout(300);
    check((await p.locator('#g-pace [aria-pressed="true"]').innerText()) === word, `${name}: ${word} chosen`);
    await noScroll(`at ${word}`);
    await p.click('#g-run'); await waitRunEnd();
    await p.click('#g-explore');
    const t = await p.locator('#g-panel').innerText(), vals = await p.locator('.rc .rc-n').allTextContents();
    check(new RegExp(`median of 5 runs at ${word}`).test(t) && vals.length === 5, `${name}: ${fire} at ${word}, results (${vals.join(' | ')})`);
    await p.locator('[data-explain="ember"]').click();
    check(new RegExp(`\\(${word}, seed 1\\)`).test(await gxText()), `${name}: ${fire} at ${word}, the watched run is at that pace`);
    await p.locator('#modal .close').click();
    await p.click('[data-go="changes"] >> nth=0');
    check(new RegExp(`${word} · pick up to 3`).test(await p.locator('#g-panel .gv-head').innerText()), `${name}: ${fire} at ${word}, changes`);
    await p.click('[data-go="map"] >> nth=0');
    return vals;
  };
  // The earthquake fire names its paces Slower, HayWired pace and Faster (js/guided-data.js QUAKE_PACES; SOURCE_NOTES FW14).
  const q3 = await paceRun('quake', 'high', 'Faster');
  // The earthquake's backups move from run to run, so one line replaces the list (Eric, 2026-11-23, option a; GV25).
  await p.click('#g-explore');
  check((await p.locator('#g-panel .bk-row').count()) === 0 && /No street backed up in nearly every run of this fire at this pace; backups moved from run to run\./.test(await p.locator('#g-panel .bk').innerText()), `${name}: earthquake at Faster, one line instead of the backups list`);
  await p.click('[data-go="map"] >> nth=0');
  // Changing the pace on Results starts a new run: the pop-up no longer reports "the run you watched" (Codex, PR #93).
  await p.click('#g-explore'); await p.click('[data-pace="central"]'); await p.waitForTimeout(300);
  await p.locator('[data-explain="ember"]').click();
  check(!/run you watched/.test(await gxText()), `${name}: after a pace change on Results, no watched-run figure until the new run ends`);
  await p.locator('#modal .close').click(); await p.click('[data-go="map"] >> nth=0');
  await shot('24-quake-1991');
  const e1 = await paceRun('eastWind', 'low', 'Slower');
  await shot('25-east-slower');
  check(q3[0] !== e1[0], `${name}: figures follow the fire and pace`);
  // A pace change on Results starts a new run; tapping a backup street still frames, highlights and captions it (Codex, PR #94).
  await p.click('#g-explore'); await p.click('[data-pace="central"]'); await p.waitForTimeout(300);
  const st2 = (await p.locator('#g-panel .bk-row b').first().innerText()).trim();
  await p.locator('#g-panel .bk-row').first().click(); await p.waitForTimeout(800);
  check((await p.locator('#g-caption').innerText()).startsWith(st2) && await visible('#g-caption'), `${name}: before the new run ends, tapping ${st2} still captions and highlights it`);

  check(!errors.length, `${name}: no console errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);
  console.log(`     heights: results ${hr.sh}/${hr.ch}, changes ${hc.sh}/${hc.ch}, comparison ${hcmp.sh}/${hcmp.ch}`);
  await ctx.close();
}
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
