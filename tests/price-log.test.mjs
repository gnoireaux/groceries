// Pure logic of index.html (block between PURE:BEGIN and PURE:END), run in node without a browser.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const block = html.slice(html.indexOf('/* ==== PURE:BEGIN'), html.indexOf('/* ==== PURE:END'));
const { norm, parseNum, giveKeys, mergeLogs, changePrice, applyLogToCatalog, priceDifferences,
  catalogFromRemote, shownChanges, changeRatio, dedupCatalog } = new Function(block +
  '; return {norm,parseNum,giveKeys,mergeLogs,changePrice,applyLogToCatalog,priceDifferences,catalogFromRemote,shownChanges,changeRatio,dedupCatalog};')();

const MIN = 60e3, DAY = 24 * 60 * MIN, T0 = Date.UTC(2026, 9, 1);
const article = (n, p, extra = {}) => ({ id: 1, n, p, note: '', unit: 'pce', uses: 0, last: 0, tier: 'mid', key: norm(n), ...extra });
const typed = (cat, p, when, device = 'phone', unit = cat.unit) => changePrice(cat, p, unit, when, device);

describe('changing a price', () => {
  test('returns an event with old, new, unit, time and device', () => {
    const lait = article('Lait', 1.29);
    assert.deepEqual(typed(lait, 1.39, T0),
      { article: 'lait', name: 'Lait', old: 1.29, new: 1.39, unit: 'pce', when: T0, device: 'phone' });
    assert.equal(lait.p, 1.39);
    assert.equal(lait.priceWhen, T0);
  });
  test('the same price typed again logs nothing', () => assert.equal(typed(article('lait', 1.29), 1.29, T0), null));
  test('the first price has no old price', () => assert.equal(typed(article('sirop', null), 2, T0).old, null));
  test('kg ↔ pièce keeps the old unit and has no percent', () => {
    const e = typed(article('tomates', 3), 3, T0, 'phone', 'kg');
    assert.equal(e.oldUnit, 'pce'); assert.equal(e.unit, 'kg');
    assert.equal(changeRatio(shownChanges([e])[0]), null);
  });
  test('kg ↔ pièce without a price changes the unit and logs nothing', () => {
    const c = article('sirop', null);
    assert.equal(typed(c, null, T0, 'phone', 'kg'), null); assert.equal(c.unit, 'kg');
  });
  test('a late clock still sorts after the price it replaces', () => {
    const lait = article('lait', 1.29); const a = typed(lait, 2, T0 + DAY, 'mac'), b = typed(lait, 3, T0);
    assert.ok(b.when > a.when);
  });
});

describe('what the log shows', () => {
  test('a typo corrected within 10 minutes shows as one change, the raw log keeps both', () => {
    const c = article('lait', 1.29); const log = [typed(c, 139, T0), typed(c, 1.39, T0 + 2 * MIN)];
    const shown = shownChanges(log);
    assert.equal(log.length, 2);
    assert.equal(shown.length, 1); assert.equal(shown[0].old, 1.29); assert.equal(shown[0].new, 1.39);
    assert.ok(Math.abs(changeRatio(shown[0]) - 0.0775) < 1e-3);
  });
  test('a typo put back to the former price shows nothing', () => {
    const c = article('lait', 1.29);
    assert.deepEqual(shownChanges([typed(c, 129, T0), typed(c, 1.29, T0 + MIN)]), []);
  });
  test('an accidental kg tap undone shows nothing', () => {
    const c = article('lait', 1.29);
    assert.deepEqual(shownChanges([typed(c, 1.29, T0, 'phone', 'kg'), typed(c, 1.29, T0 + MIN, 'phone', 'pce')]), []);
  });
  test('changes 11 minutes apart, or from two devices, stay separate, newest first', () => {
    const c = article('lait', 1); const log = [typed(c, 2, T0), typed(c, 3, T0 + 11 * MIN), typed(c, 4, T0 + 12 * MIN, 'mac')];
    assert.deepEqual(shownChanges(log).map(x => x.new), [4, 3, 2]);
  });
  test('folding never alters the stored events', () => {
    const c = article('lait', 1); const log = [typed(c, 2, T0), typed(c, 3, T0 + MIN)], copy = structuredClone(log);
    shownChanges(log); assert.deepEqual(log, copy);
  });
});

describe('two devices offline, then synced', () => {
  test('no event lost, none doubled, same result in both orders', () => {
    const phone = article('lait', 1), mac = article('lait', 1);
    const a = [typed(phone, 2, T0), typed(phone, 3, T0 + DAY)], b = [typed(mac, 4, T0 + DAY / 2, 'mac')];
    const ab = mergeLogs(a, b);
    assert.deepEqual(ab.map(e => e.new), [2, 4, 3]);
    assert.deepEqual(mergeLogs(b, a), ab);
    assert.deepEqual(mergeLogs(ab, ab), ab);
  });
  test('broken entries are dropped instead of breaking the log', () =>
    assert.deepEqual(mergeLogs([null, {}, { article: 'x' }], []), []));
  test('a price typed offline survives the other device\'s older catalogue', () => {
    const both = article('lait', 1), mine = { ...both }; const log = [typed(mine, 2, T0)];
    const { catalog, changed } = catalogFromRemote([mine], [article('lait', 1, { uses: 9 })], [both], log);
    assert.equal(catalog[0].p, 2); assert.equal(catalog[0].uses, 9); assert.equal(changed, true);
  });
  test('a newer price from the other device is kept', () => {
    const both = article('lait', 1), mine = { ...both }, theirs = { ...both }; const log = [typed(mine, 2, T0)];
    typed(theirs, 5, T0 + 1, 'mac');
    const { catalog, changed } = catalogFromRemote([mine], [theirs], [both], log);
    assert.equal(catalog[0].p, 5); assert.equal(changed, false);
  });
  test('name edited here, tier edited there: both kept', () => {
    const both = article('lait', 1);
    const { catalog, changed } = catalogFromRemote([{ ...both, n: 'lait cru' }], [{ ...both, tier: 'fav' }], [both], []);
    assert.equal(catalog[0].n, 'lait cru'); assert.equal(catalog[0].tier, 'fav'); assert.equal(changed, true);
  });
  test('nothing edited here: their catalogue as is, nothing to send back', () => {
    const both = article('lait', 1), theirs = [{ ...both, n: 'lait bio' }, article('riz', 4, { id: 2 })];
    assert.deepEqual(catalogFromRemote([both], theirs, [both], []), { catalog: theirs, changed: false, received: theirs });
  });
  test('an article created offline is kept, and renumbered when its id is taken', () => {
    const both = article('lait', 1);
    const { catalog, changed } = catalogFromRemote([both, article('kéfir', 3, { id: 2 })], [both, article('riz', 4, { id: 2 })], [both], []);
    assert.deepEqual(catalog.map(c => c.n).sort(), ['kéfir', 'lait', 'riz']);
    assert.equal(new Set(catalog.map(c => c.id)).size, 3); assert.equal(changed, true);
  });
  test('an article deleted on either device stays deleted', () => {
    const lait = article('lait', 1), riz = article('riz', 4, { id: 2 });
    const there = catalogFromRemote([lait, riz], [lait], [lait, riz], []);
    assert.deepEqual(there.catalog.map(c => c.n), ['lait']); assert.equal(there.changed, false);
    const here = catalogFromRemote([lait], [lait, riz], [lait, riz], []);
    assert.deepEqual(here.catalog.map(c => c.n), ['lait']); assert.equal(here.changed, true);
  });
  test('an article created on both devices becomes one, with both histories', () => {
    const mine = article('kéfir', null, { key: '#abc' }), theirs = article('kéfir', null);
    const log = mergeLogs([typed(mine, 3, T0)], [typed(theirs, 4, T0 + DAY, 'mac')]);
    const { catalog } = catalogFromRemote([mine], [theirs], [], log);
    assert.equal(catalog.length, 1); assert.deepEqual(catalog[0].oldKeys, ['#abc']); assert.equal(catalog[0].p, 4);
  });
  test('same-name entries merged here are not brought back by the other device', () => {
    const a = article('lait', 1), b = article('Lait', 2, { id: 2, key: 'lait entier' });
    const { catalog: mine } = dedupCatalog({ catalog: [{ ...a }, { ...b }], list: [] });
    assert.equal(catalogFromRemote(mine, [a, b], [a, b], []).catalog.length, 1);
  });
  test('a price taken over by merging same-name entries, never logged, survives the sync', () => {
    const empty = article('lait', null, { id: 2, key: 'lait#2' }), priced = article('lait', 1.29), both = [empty, priced];
    const { catalog: mine } = dedupCatalog({ catalog: structuredClone(both), list: [] });
    const { catalog, changed } = catalogFromRemote(mine, structuredClone(both), both, []);
    assert.deepEqual(catalog.map(c => c.p), [1.29]); assert.equal(changed, true);
  });
  test('kg ↔ pièce changed offline on an article without a price is kept', () => {
    const both = article('sirop', null), mine = { ...both }; typed(mine, null, T0, 'phone', 'kg');
    assert.equal(catalogFromRemote([mine], [{ ...both, uses: 1 }], [both], []).catalog[0].unit, 'kg');
  });
});

describe('a device still on the version without a log', () => {
  test('its price change is logged on receipt, identically on every receiver', () => {
    const before = article('lait', 1);
    const run = () => priceDifferences([{ ...before }], [article('lait', 2)], T0, 'old-mac');
    assert.deepEqual(run().map(e => [e.old, e.new, e.when, e.device]), [[1, 2, T0, 'old-mac']]);
    assert.equal(mergeLogs(run(), run()).length, 1);
  });
  test('its older price does not undo a price it had not seen', () => {
    const mine = article('lait', 1); const log = [typed(mine, 2, T0)], stale = [article('lait', 1)];
    assert.deepEqual(priceDifferences([mine], stale, T0 + DAY, 'old-mac'), []);
    assert.equal(catalogFromRemote([mine], stale, stale, log).catalog[0].p, 2);
  });
  test('its quick correction is kept, though its catalogue never says when a price was typed', () => {
    const mine = article('lait', 1.29), receive = (p, ts) => {
      const items = [article('lait', p)]; log = mergeLogs(log, priceDifferences([mine], items, ts, 'old-phone', false, log));
      Object.assign(mine, catalogFromRemote([mine], items, [mine], log).catalog[0]);
    };
    let log = [];
    receive(139, T0); receive(1.39, T0 + 2500);
    assert.equal(mine.p, 1.39); assert.deepEqual(log.map(e => [e.old, e.new]), [[1.29, 139], [139, 1.39]]);
  });
  test('its price typed before ours but received after is logged at its time, ours stays', () => {
    const mine = article('lait', 1); let log = [typed(mine, 2, T0 + DAY)];
    const items = [article('lait', 5)];
    log = mergeLogs(log, priceDifferences([mine], items, T0, 'old-phone', false, log));
    assert.equal(catalogFromRemote([mine], items, [mine], log).catalog[0].p, 2);
    assert.deepEqual(log.map(e => e.new), [5, 2]);
  });
  test('a price it changes after having seen ours is kept', () => {
    const mine = article('lait', 1); let log = [typed(mine, 2, T0)];
    const theirs = [{ ...mine, p: 2.5 }];                              // old version keeps unknown fields
    log = mergeLogs(log, priceDifferences([mine], theirs, T0 + DAY, 'old-mac'));
    assert.equal(catalogFromRemote([mine], theirs, [mine], log).catalog[0].p, 2.5);
    assert.deepEqual(log.map(e => e.new), [2, 2.5]);
  });
});

describe('rename and merge of articles', () => {
  test('a rename keeps the history', () => {
    const c = article('lait', 1); const log = [typed(c, 2, T0)];
    c.n = 'lait demi-écrémé'; giveKeys([c]);
    log.push(typed(c, 3, T0 + DAY));
    assert.deepEqual(new Set(log.map(e => e.article)), new Set(['lait']));
  });
  test('a new article under a freed name gets its own history', () => {
    const cat = [article('lait demi', 1, { key: 'lait' }), { id: 8, n: 'lait', p: 1, unit: 'pce' }];
    giveKeys(cat); assert.equal(cat[1].key, 'lait#8');
  });
  test('two devices give the same keys without syncing', () => {
    const a = [{ id: 1, n: 'Purée' }], b = [{ id: 7, n: 'puree ' }]; giveKeys(a); giveKeys(b);
    assert.equal(a[0].key, b[0].key);
  });
  test('merging same-name entries keeps the last typed price, with its unit, and both histories', () => {
    const a = article('lait', 1), b = article('Lait', 1, { id: 2, key: 'lait entier' });
    typed(a, 2, T0); typed(b, 9, T0 + DAY, 'phone', 'kg');
    const [m] = dedupCatalog({ catalog: [a, b], list: [] }).catalog;
    assert.equal(m.p, 9); assert.equal(m.unit, 'kg'); assert.deepEqual([m.key, ...m.oldKeys], ['lait', 'lait entier']);
  });
  test('merging never drops the only price', () => {
    const a = article('lait', 1.29), b = article('Lait', 5, { id: 2, key: 'x' }); typed(b, null, T0);
    assert.equal(dedupCatalog({ catalog: [a, b], list: [] }).catalog[0].p, 1.29);
  });
});

describe('merging same-name entries without any log (state saved by former versions)', () => {
  test('uses, last use, price, note, tier and list lines are merged', () => {
    const j = dedupCatalog({
      catalog: [{ id: 1, n: 'Lait', p: null, note: '', unit: 'pce', uses: 2, last: 100, tier: 'low' },
        { id: 5, n: 'lait', p: 1.29, note: 'demi', unit: 'kg', uses: 3, last: 300, tier: 'fav' }],
      list: [{ id: 20, catId: 1, qty: 1, checked: false }, { id: 21, catId: 5, qty: 2, checked: true }] });
    assert.deepEqual(j.catalog, [{ id: 1, n: 'Lait', p: 1.29, note: 'demi', unit: 'kg', uses: 5, last: 300, tier: 'fav' }]);
    assert.deepEqual(j.list, [{ id: 20, catId: 1, qty: 3, checked: true }]);
  });
});

test('parseNum reads French and dotted prices, null for no number', () => {
  assert.deepEqual(['1,29', '1.29', '2,79 €', '', 'abc'].map(parseNum), [1.29, 1.29, 2.79, null, null]);
});

test('5 years of heavy use: size, against the 1 MiB limit of a Firestore document', t => {
  const log = [];                                    // 70 articles, each price typed 8 times a year for 5 years
  for (let i = 0; i < 70 * 8 * 5; i++) {
    const c = article('article numéro ' + (i % 70), 1 + i / 100);
    log.push(typed(c, 2 + i / 100, T0 + i * 5e6, 'abcdefghijk12345678'));
  }
  const bytes = Buffer.byteLength(JSON.stringify(log));
  t.diagnostic(`${log.length} events, ${Math.round(bytes / 1024)} KiB as JSON`);
  assert.ok(bytes < 600 * 1024);
  const cat = Array.from({ length: 70 }, (_, i) => article('article numéro ' + i, 1));
  const t0 = performance.now(); mergeLogs(log, []); shownChanges(log); applyLogToCatalog(cat, log);
  t.diagnostic(`merge + display + apply: ${(performance.now() - t0).toFixed(1)} ms`);
});
