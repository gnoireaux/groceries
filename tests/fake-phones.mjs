// Headless Chrome "phones" running the real index.html against a fake Firestore kept in this process.
// Every host but 127.0.0.1 resolves to nothing, so the real Firebase cannot be reached.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import puppeteer from 'puppeteer-core';

const ROOT = new URL('../', import.meta.url);
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VERSION_WITHOUT_LOG = '0d22dd4';
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript', webmanifest: 'application/json', png: 'image/png' };

export async function startWorld() {
  let serverUp = true;
  const server = http.createServer((req, res) => {
    if (!serverUp) return req.socket.destroy();
    const path = new URL(req.url, 'http://x').pathname;
    try {
      const old = path.startsWith('/old/'), name = path.replace(/^\/(old\/)?/, '') || 'index.html';
      const body = old
        ? execFileSync('git', ['show', `${VERSION_WITHOUT_LOG}:${name}`], { cwd: ROOT })
        : readFileSync(new URL(name, ROOT));
      res.writeHead(200, { 'content-type': TYPES[name.split('.').pop()] || 'text/plain', 'cache-control': 'no-store' });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true,
    args: ['--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });

  // ---- fake Firestore ----
  const docs = new Map(), versions = new Map(), phones = new Set();
  const versionOf = id => versions.get(id) || 0;
  const store = {
    docs, writes: [], refuse: null,
    write(id, data, merge) {
      if (store.refuse === id) return false;
      const next = merge ? { ...docs.get(id) } : {};
      for (const [k, v] of Object.entries(data)) {
        if (v && v.__arrayUnion) {
          const list = [...(next[k] || [])];
          for (const x of v.__arrayUnion) if (!list.some(y => isDeepStrictEqual(x, y))) list.push(x);
          next[k] = list;
        } else next[k] = v;
      }
      docs.set(id, next); versions.set(id, versionOf(id) + 1); store.writes.push({ id, data });
      for (const p of phones) p.emit(id);
      return true;
    },
  };

  // tabOf: a second tab of that phone (same localStorage). sdk:false: the Firebase scripts do not load.
  async function phone({ old = false, offline = false, tabOf = null, sdk = true } = {}) {
    const context = tabOf ? tabOf.page.browserContext() : await browser.createBrowserContext();
    const page = await context.newPage();
    const self = { page, online: !offline, errors: [], requests: [], lag: { up: 0, ack: 0, news: 0 } };   // lag: ms a sent catalogue takes to the store, its answer back, and what the store announces
    page.on('pageerror', e => self.errors.push(e.message));
    page.on('request', r => self.requests.push(r.url()));
    page.on('dialog', d => d.accept(self.answer));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.exposeFunction('__write', (id, data, merge) => store.write(id, data, merge));
    await page.exposeFunction('__commit', async (id, data, seen) => {
      await self.settle(self.lag.up);
      const done = versionOf(id) === seen && store.write(id, data, false);
      await self.settle(self.lag.ack);
      return done;
    });
    await page.exposeFunction('__version', versionOf);
    await page.exposeFunction('__read', id => docs.get(id) ?? null);
    await page.exposeFunction('__online', () => self.online);
    await page.evaluateOnNewDocument(sdk => {
      if (!location.host) return;
      const now = Date.now.bind(Date);
      Date.now = () => now() + Number(localStorage.__clockShift || 0);
      const append = Node.prototype.appendChild;
      Node.prototype.appendChild = function (n) {
        if (n.tagName === 'SCRIPT' && n.src.startsWith('https://www.gstatic.com/firebasejs/')) { setTimeout(() => sdk ? n.onload() : n.onerror(), 0); return n; }
        return append.call(this, n);
      };
      const listeners = [], queue = [];
      const send = (id, data, merge) => window.__write(id, data, merge).then(ok => { if (!ok) throw new Error('permission-denied'); });
      window.__emit = async (id, d) => { d ??= await window.__read(id); for (const l of listeners) if (l.id === id && d) l.cb({ data: () => structuredClone(d), metadata: { fromCache: false } }); };
      window.__goOnline = async () => {
        for (const w of queue.splice(0)) send(...w.args).then(w.ok, w.ko);
        for (const l of listeners) { const d = await window.__read(l.id); l.cb({ data: () => d ?? undefined, metadata: { fromCache: false } }); }
      };
      const doc = id => ({
        id,
        set: (data, o) => { const args = [id, structuredClone(data), !!(o && o.merge)];
          return window.__online().then(on => on ? send(...args) : new Promise((ok, ko) => queue.push({ args, ok, ko }))); },
        onSnapshot: cb => { listeners.push({ id, cb });
          window.__online().then(async on => { const d = on ? await window.__read(id) : null;
            cb({ data: () => d ?? undefined, metadata: { fromCache: !on } }); }); },
      });
      const runTransaction = async fn => {                       // like the real one: fails offline, retried on conflict
        for (let i = 0; i < 5; i++) {
          if (!await window.__online()) throw new Error('unavailable');
          let read, write, version; const result = await fn({
            get: async ref => { version = await window.__version(ref.id); read = await window.__read(ref.id); return { data: () => read ?? undefined }; },
            set: (ref, data) => { write = [ref.id, structuredClone(data)]; } });
          if (!write || await window.__commit(...write, version)) return result;
        }
        throw new Error('aborted');
      };
      const firestore = () => ({ collection: () => ({ doc }), runTransaction });
      firestore.FieldValue = { arrayUnion: (...x) => ({ __arrayUnion: x }) };
      window.firebase = { initializeApp() {}, auth: () => ({ signInAnonymously: async () => {} }), firestore };
    }, sdk);
    self.emit = async id => {
      if (!self.online) return;
      const asSent = self.lag.news ? structuredClone(docs.get(id)) : undefined;             // late, but in order and as it was then
      if (asSent) await self.settle(self.lag.news);
      page.evaluate((id, d) => window.__emit && window.__emit(id, d), id, asSent).catch(() => {});
    };
    phones.add(self);

    Object.assign(self, {
      open: async () => { await page.goto(origin + (old ? '/old/' : '/')); await self.settle(); },
      reload: async () => { await page.reload(); await self.settle(); },
      goOffline: () => { self.online = false; },
      goOnline: async () => { self.online = true; await page.evaluate(() => window.__goOnline()); await self.settle(); },
      settle: (ms = 150) => new Promise(r => setTimeout(r, ms)),
      afterPush: () => self.settle(1600),                       // the app sends the catalogue 1.2 s after a change
      clock: minutes => page.evaluate(m => { localStorage.__clockShift = Number(localStorage.__clockShift || 0) + m * 60e3; }, minutes),
      text: sel => page.$eval(sel, e => e.textContent.replace(/\s+/g, ' ').trim()),
      texts: sel => page.$$eval(sel, es => es.map(e => e.textContent.replace(/\s+/g, ' ').trim())),
      value: sel => page.$eval(sel, e => e.value),
      state: () => page.evaluate(() => JSON.parse(localStorage.courses_v2)),
      log: () => page.evaluate(() => JSON.parse(localStorage.courses_price_log || '[]')),
      price: async name => (await self.state()).catalog.find(c => c.n === name)?.p,
      chip: name => page.evaluate(n => [...document.querySelectorAll('.catchip')].find(c => c.querySelector('.cn').textContent === n).click(), name),
      row: name => page.evaluateHandle(n => [...document.querySelectorAll('.list .row')].find(r => r.querySelector('.t').textContent === n), name).then(h => h.asElement()),
      tapIn: async (name, sel) => { const e = await (await self.row(name)).$(sel); await e.evaluate(x => x.scrollIntoView({ block: 'center' })); await e.click(); },
      typeOver: async text => { await page.keyboard.down('Meta'); await page.keyboard.press('a', { commands: ['SelectAll'] }); await page.keyboard.up('Meta'); await page.keyboard.type(text); },
      setPrice: async (name, text) => { await self.tapIn(name, '[data-price]'); await self.typeOver(text); await page.keyboard.press('Enter'); await self.settle(30); },
      cfg: name => page.evaluateHandle(n => [...document.querySelectorAll('.cfg-row')].find(r => r.querySelector('.cfg-name').value === n), name).then(h => h.asElement()),
      rename: async (name, text) => { await page.evaluate(() => document.querySelector('#openCfg').click()); await (await (await self.cfg(name)).$('.cfg-name')).click(); await self.typeOver(text); await page.keyboard.press('Enter'); await self.back(); },
      create: async (name, price) => { await page.click('#search'); await page.keyboard.type(name); await page.click('.create .pricemini input'); await page.keyboard.type(price); await page.keyboard.press('Enter');
        await page.evaluate(() => { document.activeElement.blur(); document.body.click(); }); },   // closes the search results
      openPrices: async () => { await page.evaluate(() => document.querySelector('#openLog').click()); },
      back: () => page.evaluate(() => [...document.querySelectorAll('.cfg-close')].at(-1).click()),
      close: () => { phones.delete(self); return tabOf ? page.close().catch(() => {}) : context.close(); },
    });
    return self;
  }

  return { store, phone, origin, setServerUp: up => { serverUp = up; },
    stop: async () => {
      const { stdout, stderr } = browser.process();
      await browser.close(); server.closeAllConnections(); server.close();
      stdout?.destroy(); stderr?.destroy();                    // Google's updater, started by Chrome, keeps them open for minutes
    } };
}
