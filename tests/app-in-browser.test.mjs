import { test, describe, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startWorld } from './fake-phones.mjs';

let world, opened;
before(async () => { world = await startWorld(); });
after(() => world.stop());
beforeEach(() => { world.store.docs.clear(); world.store.writes.length = 0; world.store.refuse = null; opened = []; });
afterEach(async () => {
  for (const p of opened) {
    assert.deepEqual(p.errors, [], 'no script error');
    assert.deepEqual(p.requests.filter(u => /firestore|identitytoolkit|gstatic/.test(u)), [], 'real Firebase never asked');
    await p.close();
  }
});
const phone = async opts => { const p = await world.phone(opts); opened.push(p); await p.open(); return p; };
const nbsp = s => s.replace(/[\u00a0\u202f]/g, ' ');
const total = async p => nbsp(await p.text('#total'));
const shown = async p => (await p.texts('.log-ov:last-of-type .log-row')).map(nbsp);

describe('list and allowance', () => {
  test('adding from the search and creating an article add up in the total', async () => {
    const p = await phone();
    await p.page.click('#search'); await p.page.keyboard.type('carottes'); await p.page.keyboard.press('Enter');
    assert.equal(await total(p), '1,49 €');
    await p.page.keyboard.type('Kéfir maison'); await p.page.click('.create .pricemini input');
    await p.page.keyboard.type('3,50'); await p.page.keyboard.press('Enter');
    assert.equal(await total(p), '4,99 €');
    await p.chip('Kéfir maison');
    assert.equal(await total(p), '8,49 €');
    assert.equal(nbsp(await p.text('#remainTxt')), 'Reste 16,51 € avant le plafond');
  });
  test('in the shop only the basket counts, and going over the allowance is told', async () => {
    const p = await phone(); p.answer = '10';
    await p.chip('carottes'); await p.chip('deodorant'); await p.chip('lait');
    await p.page.click('#mMagasin'); await p.page.click('#goalBtn');
    assert.equal(await total(p), '0,00 €');
    await p.tapIn('carottes', '.check'); await p.tapIn('deodorant', '.check');
    assert.equal(await total(p), '9,98 €');
    await p.tapIn('lait', '.check');
    assert.equal(nbsp(await p.text('#remainTxt')), 'Dépassement 1,27 €');
    assert.ok(await p.page.$('#total.over'));
  });
  test('kg articles count by 100 g', async () => {
    const p = await phone();
    await p.chip('tomates'); await p.tapIn('tomates', '[data-unit]');
    await p.tapIn('tomates', '.stepper button:last-child');
    assert.equal(await total(p), '9,90 €');
  });
});

describe('price log', () => {
  test('a price changed on the list shows old → new and percent, everywhere', async () => {
    const p = await phone();
    await p.chip('carottes'); await p.setPrice('carottes', '1,64');
    assert.equal(await total(p), '1,64 €');
    await p.openPrices();
    const [line] = await shown(p);
    assert.match(line, /^carottes \d\d:\d\d 1,49 € → 1,64 € \+10,1 %$/);
    await p.page.click('.log-row');
    assert.equal(await p.text('.log-ov:last-of-type .cfg-title'), 'carottes');
    assert.equal(nbsp(await p.text('.log-ov:last-of-type .log-now')), '1,64 €');
    assert.match((await shown(p))[0], /1,49 € → 1,64 € \+10,1 %$/);
    await p.back(); await p.back();
    assert.equal(await p.page.$('.cfg-ov'), null);
  });
  test('config page: price, unit, name, new article, history button', async () => {
    const p = await phone();
    await p.chip('lait'); await p.page.click('#openCfg');
    let row = await p.cfg('lait');
    await (await row.$('.cfg-price')).click(); await p.typeOver('1,35'); await p.page.keyboard.press('Enter');
    await p.clock(60);
    await (await row.$('.cfg-unit')).click();
    await (await row.$('.cfg-name')).click(); await p.typeOver('lait entier'); await p.page.keyboard.press('Enter');
    await (await row.$('.cfg-hist')).click();
    assert.equal(await p.text('.log-ov .cfg-title'), 'lait entier');
    const lines = await shown(p);
    assert.match(lines[0], /1,35 €\/pièce → 1,35 €\/kg$/); assert.match(lines[1], /1,29 € → 1,35 € \+4,7 %$/);
    await p.back();
    await p.page.click('#cfgAdd');
    const fresh = await p.cfg('');
    await (await fresh.$('.cfg-price')).click(); await p.page.keyboard.type('5');
    await (await fresh.$('.cfg-name')).click(); await p.page.keyboard.type('miel'); await p.page.keyboard.press('Enter');
    await p.back();
    assert.equal(await p.price('miel'), 5);
    assert.equal((await p.state()).list[0].n, 'lait entier');
    await p.openPrices();
    assert.match((await shown(p))[0], /^miel .* noté 5,00 €$/);
  });
  test('+ Article puts the cursor in the new article, even with favourites above it', async () => {
    const p = await phone({ offline: true }); await p.chip('lait');
    await p.page.click('#openCfg'); await p.page.click('#cfgAdd'); await p.page.keyboard.type('Kéfir'); await p.page.keyboard.press('Enter'); await p.back();
    assert.ok((await p.state()).catalog.some(c => c.n === 'Kéfir')); assert.equal(await p.price('lait'), 1.29);
  });
  test('a typo corrected at once shows as one change; Escape changes nothing', async () => {
    const p = await phone();
    await p.chip('lait'); await p.setPrice('lait', '139'); await p.setPrice('lait', '1,39');
    await p.tapIn('lait', '[data-price]'); await p.typeOver('77'); await p.page.keyboard.press('Escape');
    assert.equal(await p.price('lait'), 1.39);
    await p.openPrices();
    const lines = await shown(p);
    assert.equal(lines.length, 1); assert.match(lines[0], /1,29 € → 1,39 €/);
    assert.equal((await p.log()).length, 2);
  });
  test('a deleted article keeps its line in the log', async () => {
    const p = await phone();
    await p.chip('lait'); await p.setPrice('lait', '2');
    await p.page.click('#openCfg'); await (await (await p.cfg('lait')).$('.cfg-del')).click(); await p.back();
    await p.openPrices();
    assert.match((await shown(p))[0], /^lait .*article supprimé/);
  });
  test('works without network after the first visit', async () => {
    const p = await phone();
    await p.page.evaluate(() => navigator.serviceWorker.ready); await p.reload();
    world.setServerUp(false);
    try {
      p.goOffline(); await p.reload();
      await p.chip('lait'); await p.setPrice('lait', '2'); await p.reload();
      await p.openPrices();
      assert.match((await shown(p))[0], /1,29 € → 2,00 €/);
    } finally { world.setServerUp(true); }
  });
  test('export then import: log joined, prices replaced and logged', async () => {
    const p = await phone(); const dir = mkdtempSync(join(tmpdir(), 'courses-'));
    await p.chip('lait'); await p.setPrice('lait', '2');
    const cdp = await p.page.createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dir, browserContextId: p.page.browserContext().id });
    await p.page.evaluate(() => [...document.querySelectorAll('.tools button')][0].click()); await p.settle(500);
    const file = join(dir, readdirSync(dir)[0]);
    assert.equal(JSON.parse(readFileSync(file)).priceLog.length, 1);
    await p.clock(60); await p.setPrice('lait', '3');
    const [chooser] = await Promise.all([p.page.waitForFileChooser(), p.page.evaluate(() => [...document.querySelectorAll('.tools button')][1].click())]);
    await chooser.accept([file]); await p.settle(300);
    assert.equal(await p.price('lait'), 2);
    assert.equal((await p.state()).priceLog, undefined);
    assert.deepEqual((await p.log()).map(e => e.new), [2, 3, 2]);
  });
});

describe('typed text survives a reload', () => {
  test('price on the list: still there, then saved on leaving the field', async () => {
    const p = await phone(); await p.chip('lait');
    await p.tapIn('lait', '[data-price]'); await p.typeOver('4,5'); await p.reload();
    assert.equal(await p.value('.inlineprice input'), '4,5');
    assert.equal(await p.price('lait'), 1.29);
    await p.page.click('.brand'); await p.settle();
    assert.equal(await p.price('lait'), 4.5);
    await p.reload(); assert.equal(await p.page.$('.inlineprice'), null);
  });
  test('quantity', async () => {
    const p = await phone(); await p.chip('lait');
    await p.tapIn('lait', '.q'); await p.typeOver('12'); await p.reload();
    assert.equal(await p.value('input.q'), '12');
    await p.page.keyboard.press('Enter'); assert.equal((await p.state()).list[0].qty, 12);
  });
  test('config page name and price', async () => {
    const p = await phone();
    for (const [field, text, read] of [['.cfg-price', '7,2', c => c.p], ['.cfg-name', 'lait cru', c => c.n]]) {
      await p.page.click('#openCfg');
      await (await (await p.cfg('lait')).$(field)).click(); await p.typeOver(text); await p.reload();
      assert.equal(await p.page.evaluate(() => document.activeElement.value), text);
      await p.back();
      assert.equal(String(read((await p.state()).catalog.find(c => c.key === 'lait'))).replace('.', ','), text);
    }
  });
  test('article being created, with its price', async () => {
    const p = await phone();
    await p.page.click('#search'); await p.page.keyboard.type('Kombucha'); await p.page.click('.create .pricemini input');
    await p.page.keyboard.type('4,2'); await p.reload();
    assert.equal(await p.value('#search'), 'Kombucha'); assert.equal(await p.value('.create .pricemini input'), '4,2');
    await p.page.click('.create .mk'); assert.equal(await p.price('Kombucha'), 4.2);
    await p.reload(); assert.equal(await p.value('#search'), '');
  });
});

describe('sync between two devices (fake Firestore)', () => {
  const pair = async () => { const a = await phone(); await a.settle(300); const b = await phone(); await b.settle(300); return [a, b]; };

  test('a price and its log line reach the other device', async () => {
    const [a, b] = await pair();
    await a.chip('lait'); await b.chip('lait'); await a.setPrice('lait', '1,5'); await a.afterPush();
    assert.equal(await b.price('lait'), 1.5); assert.equal(await total(b), '1,50 €');
    await b.openPrices(); assert.match((await shown(b))[0], /^lait \d\d:\d\d · autre appareil 1,29 € → 1,50 €/);
  });
  test('both offline, both reloaded, then online: no price, article or event lost or doubled', async () => {
    const [a, b] = await pair();
    a.goOffline(); b.goOffline(); await a.reload(); await b.reload();
    await a.chip('lait'); await a.setPrice('lait', '2');
    await a.page.click('#search'); await a.page.keyboard.type('Kéfir'); await a.page.click('.create .pricemini input'); await a.page.keyboard.type('3'); await a.page.keyboard.press('Enter');
    await b.clock(30); await b.chip('riz'); await b.setPrice('riz', '6'); await b.chip('lait'); await b.setPrice('lait', '2,2');
    await b.page.click('#search'); await b.page.keyboard.type('Tofu'); await b.page.click('.create .pricemini input'); await b.page.keyboard.type('4'); await b.page.keyboard.press('Enter');
    await a.reload(); await b.reload();                      // app closed in between: nothing kept in memory
    await a.goOnline(); await a.afterPush(); await b.goOnline(); await b.afterPush(); await a.afterPush();
    for (const p of [a, b]) {
      assert.deepEqual([await p.price('lait'), await p.price('riz'), await p.price('Kéfir'), await p.price('Tofu')], [2.2, 6, 3, 4]);
      assert.deepEqual((await p.log()).map(e => [e.article, e.new]), [['lait', 2], ['kefir', 3], ['riz', 6], ['lait', 2.2], ['tofu', 4]]);
      const { catalog, list } = await p.state();
      assert.equal(new Set(catalog.map(c => c.id)).size, catalog.length, 'no shared id');
      assert.deepEqual(catalog, world.store.docs.get('main').items, 'everything sent');
      for (const l of list) assert.equal(catalog.find(c => c.id === l.catId).n, l.n);
    }
    assert.equal(world.store.docs.get('priceLog').events.length, 5);
  });
  test('data received while a price is being typed waits, then both are kept', async () => {
    const [a, b] = await pair();
    await b.chip('lait'); await b.tapIn('lait', '[data-price]'); await b.typeOver('1,');
    await a.chip('riz'); await a.setPrice('riz', '9'); await a.afterPush();
    assert.equal(await b.value('.inlineprice input'), '1,');
    await b.page.keyboard.type('99'); await b.page.keyboard.press('Enter'); await b.afterPush();
    for (const p of [a, b]) assert.deepEqual([await p.price('lait'), await p.price('riz')], [1.99, 9]);
  });
  test('an article received while a quantity is being typed shows once it is entered, and is never put back over newer data', async () => {
    const [a, b] = await pair(), has = async p => (await p.state()).catalog.map(c => c.n).filter(n => ['Tofu', 'Miel', 'Seitan'].includes(n)).sort().join();
    await a.chip('riz'); await a.chip('lait'); await a.afterPush();
    await a.tapIn('riz', '.stepper .q'); await a.typeOver('2');
    await b.create('Tofu', '2'); await b.afterPush();
    await a.page.keyboard.press('Enter'); await a.settle();
    assert.equal(await has(a), 'Tofu');
    await b.create('Miel', '3'); await b.afterPush();
    await a.tapIn('lait', '.stepper button:last-child'); await a.settle();
    assert.equal(await has(a), 'Miel,Tofu');
    await a.create('Seitan', '4'); await a.afterPush();
    for (const p of [a, b]) assert.equal(await has(p), 'Miel,Seitan,Tofu');
  });
  test('config page left open: a price typed after data came in is saved', async () => {
    const [a, b] = await pair();
    await b.page.click('#openCfg');
    await a.chip('riz'); await a.setPrice('riz', '9'); await a.afterPush();
    await (await (await b.cfg('lait')).$('.cfg-price')).click(); await b.typeOver('1,7'); await b.page.keyboard.press('Enter'); await b.afterPush();
    assert.equal(await b.price('lait'), 1.7); assert.equal(await a.price('lait'), 1.7); assert.equal(await b.price('riz'), 9);
  });
  test('an article added again under an existing name keeps its price, on both devices', async () => {
    const [a, b] = await pair();
    await a.page.click('#openCfg'); await a.page.click('#cfgAdd');
    await (await (await a.cfg('')).$('.cfg-name')).click(); await a.page.keyboard.type('lait'); await a.page.keyboard.press('Enter');
    await a.back(); await a.afterPush();
    await a.reload(); await a.settle(300); await a.afterPush();   // same names are merged at start
    for (const p of [a, b]) assert.deepEqual((await p.state()).catalog.filter(c => c.n === 'lait').map(c => c.p), [1.29]);
  });
  test('name entered twice then the extra article deleted, seen meanwhile by the other device: the article stays', async () => {
    const [a, b] = await pair();
    await a.page.click('#openCfg'); await a.page.click('#cfgAdd'); await a.page.keyboard.type('lait'); await a.page.keyboard.press('Enter'); await a.afterPush();
    b.goOffline();
    await a.page.evaluate(() => [...document.querySelectorAll('.cfg-row')].find(r => r.querySelector('.cfg-name').value === 'lait' && !r.querySelector('.cfg-price').value).querySelector('.cfg-del').click());
    await a.back(); await a.afterPush();
    b.online = true; await b.reload(); await b.settle(300); await b.afterPush();
    for (const p of [a, b]) assert.deepEqual((await p.state()).catalog.filter(c => c.n === 'lait').map(c => c.p), [1.29]);
  });
  test('renamed onto an existing name then back, seen meanwhile by the other device: both articles and prices stay', async () => {
    const [a, b] = await pair();
    await a.rename('riz', 'lait'); await a.afterPush(); b.goOffline();
    await a.page.click('#openCfg');
    await a.page.evaluate(() => [...document.querySelectorAll('.cfg-row')].find(r => r.querySelector('.cfg-name').value === 'lait' && r.querySelector('.cfg-price').value === '4,99').querySelector('.cfg-name').focus());
    await a.typeOver('riz'); await a.page.keyboard.press('Enter'); await a.back(); await a.afterPush();
    b.online = true; await b.reload(); await b.settle(300); await b.afterPush();
    for (const p of [a, b]) assert.deepEqual([await p.price('lait'), await p.price('riz')], [1.29, 4.99]);
  });
  test('slow send: an article corrected while its creation is being sent keeps the correction', async () => {
    const [a, b] = await pair(); a.lag = { up: 3000, ack: 400 };
    await a.create('Kefri', '3'); await a.settle(1500); await a.rename('Kefri', 'Kéfir'); await a.settle(9000);
    for (const p of [a, b]) assert.deepEqual([await p.price('Kéfir'), await p.price('Kefri')], [3, undefined]);
  });
  test('the store announces this device\'s own sends late: an article created meanwhile stays', async () => {
    const [a, b] = await pair(); a.lag = { up: 0, ack: 0, news: 2500 };
    await a.create('Tofu', '2'); await a.settle(1500); await a.create('Kéfir', '3'); await a.settle(4500);
    await a.create('Miso', '4'); await a.settle(4500);
    for (const p of [a, b]) assert.deepEqual([await p.price('Tofu'), await p.price('Kéfir'), await p.price('Miso')], [2, 3, 4]);
  });
  test('renamed offline, then a new article under the freed name: two articles, two prices', async () => {
    const [a, b] = await pair();
    a.goOffline(); await a.reload();
    await a.rename('riz', 'riz rond'); await a.create('riz', '2,2');
    await a.goOnline(); await a.afterPush(); await a.afterPush();
    for (const p of [a, b]) assert.deepEqual([await p.price('riz rond'), await p.price('riz')], [4.99, 2.2]);
  });
  test('a second tab that never synced saves its older catalogue: nothing is deleted anywhere', async () => {
    const [mac, b] = await pair();
    const tab = await phone({ tabOf: mac, sdk: false });
    await b.create('Kéfir', '3'); await b.rename('riz', 'riz rond'); await b.afterPush();
    assert.equal(await mac.price('Kéfir'), 3);
    await tab.chip('lait');
    await mac.reload(); await mac.settle(300); await mac.afterPush();
    for (const p of [mac, b]) assert.deepEqual([await p.price('Kéfir'), await p.price('riz rond')], [3, 4.99]);
  });
  test('starting without network never sends this device\'s catalogue as if the store were empty', async () => {
    const [a, b] = await pair();
    b.goOffline(); await b.reload();
    await a.chip('riz'); await a.afterPush();
    const sent = world.store.docs.get('main').updatedAt;
    await b.goOnline(); await b.afterPush();
    assert.equal(world.store.docs.get('main').updatedAt, sent);
  });
  test('app left open through a network cut: neither device erases the other\'s work', async () => {
    const [a, b] = await pair();
    a.goOffline();
    await a.chip('lait'); await a.setPrice('lait', '2');
    await a.page.click('#openCfg'); await (await (await a.cfg('riz')).$('.cfg-name')).click(); await a.typeOver('riz rond'); await a.page.keyboard.press('Enter'); await a.back();
    await a.afterPush();                                      // its send fails here
    await b.page.click('#search'); await b.page.keyboard.type('Tofu'); await b.page.click('.create .pricemini input'); await b.page.keyboard.type('4'); await b.page.keyboard.press('Enter');
    await b.afterPush(); await a.goOnline(); await a.afterPush(); await a.afterPush();
    for (const p of [a, b]) assert.deepEqual([await p.price('lait'), await p.price('Tofu'), await p.price('riz rond')], [2, 4, 4.99]);
  });
  test('network cut with nothing new on the other side: sent by itself within 20 s', async () => {
    const [a, b] = await pair();
    a.goOffline(); await a.chip('lait'); await a.setPrice('lait', '2'); await a.afterPush();
    await a.goOnline(); await a.settle(21000);
    assert.equal(await b.price('lait'), 2);
  });
  test('both send at the same moment: both kept', async () => {
    const [a, b] = await pair();
    await Promise.all([a.chip('lait'), b.chip('riz')]);
    await a.afterPush(); await b.afterPush(); await a.afterPush();
    for (const p of [a, b]) { const c = (await p.state()).catalog; assert.deepEqual(['lait', 'riz'].map(n => c.find(x => x.n === n).uses), [1, 1]); }
  });
  test('log refused by the server: tried once, prices still sync', async () => {
    const [a, b] = await pair(); world.store.refuse = 'priceLog';
    await a.chip('lait'); await a.setPrice('lait', '1,5'); await a.setPrice('lait', '1,6'); await a.afterPush();
    assert.equal(await b.price('lait'), 1.6); assert.equal((await a.log()).length, 2);
    world.store.refuse = null; await a.reload(); await a.settle(300);
    assert.equal(world.store.docs.get('priceLog').events.length, 2);
  });
});

describe('with a device still on the version without a log', () => {
  test('prices go both ways, its changes are logged here, nothing is undone', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    await p.chip('lait'); await p.setPrice('lait', '1,5'); await p.afterPush();
    assert.equal(await old.price('lait'), 1.5);
    for (const [text, value] of [['1,8', 1.8], ['1,9', 1.9]]) {
      if (value === 1.8) await old.chip('lait');
      await old.setPrice('lait', text); await old.afterPush(); await p.afterPush();
      assert.equal(await p.price('lait'), value); assert.equal(await old.price('lait'), value);
    }
    assert.deepEqual((await p.log()).map(e => [e.old, e.new]), [[1.29, 1.5], [1.5, 1.8], [1.8, 1.9]]);
  });
  test('it was offline and sends its old catalogue: articles, names and prices made meanwhile stay', async () => {
    const p = await phone(); await p.settle(300); await p.chip('pommes'); await p.afterPush();
    const old = await phone({ old: true }); await old.settle(300); await old.chip('lait'); await old.afterPush();
    old.goOffline();
    await p.create('Kéfir', '3'); await p.rename('riz', 'riz rond'); await p.setPrice('pommes', '5'); await p.afterPush();
    await old.setPrice('lait', '1,5'); await old.afterPush();
    await old.goOnline(); await p.afterPush(); await p.afterPush();
    for (const x of [p, old]) assert.deepEqual([await x.price('Kéfir'), await x.price('riz rond'), await x.price('pommes'), await x.price('lait')], [3, 4.99, 5, 1.5]);
  });
  test('it renames an article before this version ever sent anything: still one article', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    await old.rename('riz', 'riz rond'); await old.afterPush(); await p.afterPush();
    assert.deepEqual((await p.state()).catalog.filter(c => c.n.startsWith('riz')).map(c => c.n), ['riz rond']);
  });
  test('it types a price later than one typed here offline: the later one wins, both are logged', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    p.goOffline(); await p.chip('lait'); await p.setPrice('lait', '2');
    await old.clock(60); await old.chip('lait'); await old.setPrice('lait', '3'); await old.afterPush();
    await p.goOnline(); await p.afterPush();
    for (const x of [p, old]) assert.equal(await x.price('lait'), 3);
    assert.deepEqual((await p.log()).map(e => e.new), [2, 3]);
  });
  test('receiving its price sends nothing back: what is being typed there stays', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    await old.chip('lait'); await old.chip('riz'); await old.afterPush();
    await old.setPrice('lait', '1,8'); await old.tapIn('riz', '[data-price]'); await old.typeOver('1');
    await old.settle(3500);                                    // its send, then ours if there were one
    await old.page.keyboard.type('2,5'); await old.page.keyboard.press('Enter'); await old.afterPush();
    for (const x of [p, old]) assert.deepEqual([await x.price('lait'), await x.price('riz')], [1.8, 12.5]);
  });
  test('update after offline use of it: created article kept, replaced price in the log', async () => {
    const other = await phone({ old: true }); await other.settle(300);
    const old = await phone({ old: true, offline: true });
    await old.chip('lait'); await old.setPrice('lait', '1,5'); await old.create('Tofu', '4');
    const saved = await old.page.evaluate(() => localStorage.courses_v2);
    const p = await phone({ offline: true });
    await p.page.evaluate(s => { localStorage.clear(); localStorage.courses_v2 = s; }, saved);
    p.online = true; await p.reload(); await p.settle(300); await p.afterPush();
    assert.equal(await p.price('Tofu'), 4); assert.equal(await other.price('Tofu'), 4);
    assert.deepEqual((await p.log()).map(e => [e.article, e.old, e.new]), [['lait', 1.5, 1.29]]);
  });
  test('a price or unit typed there by mistake, sent, then put back: stays put back', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    await old.chip('lait'); await old.chip('tomates'); await old.afterPush();
    await old.setPrice('lait', '12,9'); await old.tapIn('tomates', '[data-unit]'); await old.afterPush();
    await old.setPrice('lait', '1,29'); await old.tapIn('tomates', '[data-unit]'); await old.afterPush();
    await p.chip('riz'); await p.afterPush();
    for (const x of [p, old]) {
      assert.equal(await x.price('lait'), 1.29);
      assert.equal((await x.state()).catalog.find(c => c.n === 'tomates').unit, 'pce');
    }
  });
  test('a price typed there over a logged one stays when a third device opens', async () => {
    const p = await phone(); await p.settle(300);
    const old = await phone({ old: true }); await old.settle(300);
    await p.chip('lait'); await p.setPrice('lait', '2'); await p.afterPush(); p.goOffline();
    await old.chip('lait'); await old.setPrice('lait', '3'); await old.afterPush();
    const third = await phone(); await third.settle(300); await third.afterPush();
    for (const x of [third, old]) assert.equal(await x.price('lait'), 3);
  });
  test('update after a price typed offline over a logged one: the replaced price is in the log', async () => {
    const p = await phone(); await p.settle(300);
    const old = await phone({ old: true }); await old.settle(300);
    await p.chip('lait'); await p.setPrice('lait', '2'); await p.afterPush();
    old.goOffline(); await old.chip('lait'); await old.setPrice('lait', '3');
    old.online = true; await old.page.goto(world.origin + '/'); await old.settle(300); await old.afterPush();
    for (const x of [p, old]) assert.deepEqual((await x.log()).map(e => [e.old, e.new]), [[1.29, 2], [3, 2]]);
  });
  test('it was offline since before this version: a renamed article and the new one under its freed name both stay', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    old.goOffline(); await old.chip('lait'); await old.setPrice('lait', '1,5');
    await p.rename('riz', 'riz rond'); await p.create('riz', '2,2'); await p.afterPush();
    await old.goOnline(); await old.afterPush(); await p.afterPush();
    for (const x of [p, old]) assert.deepEqual([await x.price('riz rond'), await x.price('riz'), await x.price('lait')], [4.99, 2.2, 1.5]);
  });
  test('it numbered an article like one created here without a price: both stay', async () => {
    const old = await phone({ old: true }); await old.settle(300);
    const p = await phone(); await p.settle(300);
    old.goOffline(); await old.create('Tofu', '4'); await p.create('Kéfir', ''); await p.afterPush();
    const id = async (x, n) => (await x.state()).catalog.find(c => c.n === n)?.id;
    assert.equal(await id(old, 'Tofu'), await id(p, 'Kéfir'));  // the situation tested
    await old.goOnline(); await old.afterPush(); await p.afterPush();
    for (const x of [p, old]) assert.ok(await id(x, 'Tofu') && await id(x, 'Kéfir'));
  });
  test('an article it holds twice, once without a price, keeps its price through the update', async () => {
    const old = await phone({ old: true }), other = await phone({ old: true }); await old.settle(300);
    await old.rename('riz', 'lait'); await old.page.click('#openCfg');
    await old.page.evaluate(() => { const i = [...document.querySelectorAll('.cfg-row')].find(r => r.querySelector('.cfg-name').value === 'lait' && r.querySelector('.cfg-price').value !== '1,29').querySelector('.cfg-price'); i.focus(); i.select(); });
    await old.page.keyboard.press('Backspace'); await old.page.keyboard.press('Enter'); await old.back(); await old.afterPush();
    assert.deepEqual((await other.state()).catalog.filter(c => c.n === 'lait').map(c => c.p).sort(), [1.29, null]);   // the situation tested
    for (const x of [old, other]) { await x.page.goto(world.origin + '/'); await x.settle(300); await x.afterPush(); }
    await old.reload(); await old.settle(300); await old.afterPush();
    for (const x of [old, other]) assert.deepEqual([(await x.state()).catalog.filter(c => c.n === 'lait').map(c => c.p), await x.log()], [[1.29], []]);
  });
  test('it entered a name twice, and the app is closed before its merge is sent: the price stays', async () => {
    const p = await phone(); await p.settle(300); await p.chip('riz'); await p.afterPush();
    const old = await phone({ old: true }); await old.settle(300); p.online = false;
    await old.page.click('#openCfg'); await old.page.click('#cfgAdd');
    await (await (await old.cfg('')).$('.cfg-name')).click(); await old.page.keyboard.type('lait'); await old.page.keyboard.press('Enter'); await old.back(); await old.afterPush();
    assert.equal(world.store.docs.get('main').items.filter(c => c.n === 'lait').length, 2);   // the situation tested
    p.online = true; await p.reload(); await p.settle(300);
    await p.reload(); await p.settle(300); await p.afterPush();
    assert.deepEqual([(await p.state()).catalog.filter(c => c.n === 'lait').map(c => c.p), await p.log()], [[1.29], []]);
  });
  test('update after a price typed offline, changed meanwhile on an updated device: the replaced price is in the log', async () => {
    const old = await phone({ old: true }); await old.settle(300); old.goOffline(); await old.chip('lait'); await old.setPrice('lait', '1,5');
    const p = await phone(); await p.settle(300); await p.chip('lait'); await p.setPrice('lait', '2'); await p.afterPush();
    old.online = true; await old.page.goto(world.origin + '/'); await old.settle(300); await old.afterPush();
    for (const x of [p, old]) { assert.equal(await x.price('lait'), 2); assert.deepEqual((await x.log()).map(e => [e.old, e.new]), [[1.29, 2], [1.5, 2]]); }
  });
  test('two articles it numbered alike are told apart after the update', async () => {
    const a = await phone({ old: true }), b = await phone({ old: true }); await a.settle(300);
    await a.create('Kéfir', '3'); await a.afterPush(); await b.create('Tofu', '4'); await b.afterPush();
    const ids = (await a.state()).catalog.filter(c => ['Kéfir', 'Tofu'].includes(c.n)).map(c => c.id);
    assert.equal(ids[0], ids[1]);                              // the situation tested
    await a.page.goto(world.origin + '/'); await a.settle(300);
    await a.setPrice('Kéfir', '9'); await a.page.click('#openCfg'); await (await (await a.cfg('Tofu')).$('.cfg-del')).click(); await a.back();
    await a.afterPush();
    const later = await phone(); await later.settle(300);
    for (const x of [a, later]) assert.deepEqual([await x.price('Kéfir'), await x.price('Tofu')], [9, undefined]);
  });
  test('a first visit takes the store as it is: no example article added, nothing logged', async () => {
    const a = await phone(); await a.settle(300);
    await a.page.click('#openCfg'); await (await (await a.cfg('PQ')).$('.cfg-del')).click(); await a.back();
    await a.chip('lait'); await a.setPrice('lait', '2'); await a.afterPush();
    const p = await phone(); await p.settle(300); await p.afterPush();
    assert.equal(await p.price('PQ'), undefined); assert.equal(await p.price('lait'), 2);
    assert.equal((await p.log()).length, 1);
  });
  test('state saved by it opens here unchanged, and it opens state saved here', async () => {
    const p = await phone(); await p.chip('lait'); await p.setPrice('lait', '2');
    const saved = await p.page.evaluate(() => localStorage.courses_v2);
    const old = await phone({ old: true, offline: true });
    await old.page.evaluate(s => { localStorage.courses_v2 = s; }, saved); await old.reload();
    assert.equal(await total(old), '2,00 €');
    await old.setPrice('lait', '3');
    const back = await phone({ offline: true });
    await back.page.evaluate(s => { localStorage.courses_v2 = s; }, await old.page.evaluate(() => localStorage.courses_v2)); await back.reload();
    assert.equal(await total(back), '3,00 €');
  });
});

test('a tap is not slower with 5 years of log', async t => {
  const p = await phone({ offline: true });
  const tapTime = () => p.page.evaluate(() => {
    const times = []; for (let i = 0; i < 60; i++) { const t = performance.now(); document.querySelector('.catchip').click(); times.push(performance.now() - t); }
    return times.sort((a, b) => a - b)[30];
  });
  const empty = await tapTime();
  await p.page.evaluate(() => {
    const names = JSON.parse(localStorage.courses_v2).catalog.map(c => c.key), log = [];
    for (let i = 0; i < 2800; i++) log.push({ article: names[i % names.length], name: names[i % names.length], old: 1, new: 1 + i / 1000, unit: 'pce', when: Date.now() - (2800 - i) * 5e7, device: 'x' });
    localStorage.courses_price_log = JSON.stringify(log);
  });
  await p.reload();
  const full = await tapTime();
  const open = await p.page.evaluate(() => { const t = performance.now(); document.querySelector('#openLog').click(); document.body.offsetHeight; return performance.now() - t; });
  t.diagnostic(`median tap ${empty.toFixed(1)} ms with no log, ${full.toFixed(1)} ms with 2800 events; log page opens in ${open.toFixed(0)} ms`);
  assert.ok(full < empty * 1.5 + 2);
});
