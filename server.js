// Mix Zone — онлайн търгове. Node без външни пакети, данни в JSON файл.
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const dataDir = process.env.DATA_DIR || join(fileURLToPath(new URL('.', import.meta.url)), 'data');
const dbFile = join(dataDir, 'db.json');
const port = Number(process.env.PORT || 3000);
const CATEGORIES = ['Дрехи', 'Коли', 'Камиони и техника', 'Дом и мебели', 'Електроника', 'Всичко друго'];

function seed() {
  const now = Date.now(), h = 3600e3, d = 24 * h;
  const lots = [
    ['Палет дамски дрехи — микс, нови с етикет', 'Дрехи', 120, 2 * d + 5 * h, 'София', '👗', 'Около 80 броя: рокли, блузи, панталони. Различни размери. Вземане от склад в София или изпращане с куриер.'],
    ['Мъжки якета — 30 броя, зимни', 'Дрехи', 90, 1 * d + 8 * h, 'Кюстендил', '🧥', 'Зимни якета, размери M–XXL. Подходящи за магазин или онлайн продажба.'],
    ['Детски дрехи — кашон 200 броя', 'Дрехи', 60, 3 * d + 2 * h, 'София', '👕', 'Детски дрехи 2–10 години, микс. Проверени, без дефекти.'],
    ['Лек автомобил — за части или ремонт', 'Коли', 450, 4 * d + 6 * h, 'Кюстендил', '🚗', 'Продава се както е на снимките. Документи налични. Оглед на място след уговорка.'],
    ['Гуми с джанти — комплект 4 броя', 'Коли', 80, 20 * h, 'София', '🛞', 'Комплект гуми с джанти, добър грайфер. Размерът се уточнява при оглед.'],
    ['Диван ъглов — запазен', 'Дом и мебели', 150, 2 * d + 11 * h, 'София', '🛋️', 'Ъглов диван, чист, без скъсвания. Транспорт от купувача.'],
    ['Телевизор 55 инча Smart TV', 'Електроника', 200, 1 * d + 3 * h, 'София', '📺', 'Работи отлично, с дистанционно. Тества се при вземане.'],
    ['Палет стока микс — всичко', 'Всичко друго', 100, 5 * d, 'Склад Холандия / София', '📦', 'Микс палет: дрехи, домакински стоки и дребна техника. Идеален за препродажба.'],
  ].map(([title, category, startPrice, ms, location, emoji, description], i) => ({
    id: 'lot-' + (i + 1), title, category, startPrice, currentPrice: startPrice,
    location, emoji, description, image: '', sellerId: 'mixzone', sellerName: 'Mix Zone',
    endsAt: new Date(now + ms).toISOString(), createdAt: new Date(now).toISOString(),
    bids: [], demo: true,
  }));
  return { users: [], lots, sessions: {} };
}

let db;
async function load() {
  await mkdir(dataDir, { recursive: true });
  if (existsSync(dbFile)) { try { db = JSON.parse(await readFile(dbFile, 'utf8')); } catch { db = seed(); } }
  else db = seed();
  if (!db.users) db.users = []; if (!db.lots) db.lots = []; if (!db.sessions) db.sessions = {};
  await save();
}
let saving = Promise.resolve();
function save() {
  saving = saving.then(async () => {
    const tmp = dbFile + '.tmp';
    await writeFile(tmp, JSON.stringify(db, null, 2));
    await rename(tmp, dbFile);
  }).catch(e => console.error('save', e));
  return saving;
}

const hashPw = (pw, salt = randomBytes(16).toString('hex')) =>
  ({ salt, hash: scryptSync(pw, salt, 64).toString('hex') });
function checkPw(pw, u) {
  const h = scryptSync(pw, u.salt, 64);
  return timingSafeEqual(h, Buffer.from(u.hash, 'hex'));
}
const publicUser = u => u && ({ id: u.id, name: u.name, email: u.email, phone: u.phone || '' });
function lotView(l, user) {
  const ended = Date.now() > Date.parse(l.endsAt);
  const top = l.bids[l.bids.length - 1];
  return {
    id: l.id, title: l.title, category: l.category, description: l.description,
    location: l.location, emoji: l.emoji || '📦', image: l.image || '',
    startPrice: l.startPrice, currentPrice: l.currentPrice,
    minBid: ended ? null : (l.bids.length ? l.currentPrice + Math.max(1, Math.round(l.currentPrice * 0.05)) : l.startPrice),
    bidsCount: l.bids.length, endsAt: l.endsAt, createdAt: l.createdAt,
    sellerName: l.sellerName, demo: !!l.demo, ended,
    winner: ended && top ? top.bidderName : null,
    youAreTop: !!(user && top && top.bidderId === user.id),
    bids: l.bids.slice(-20).reverse().map(b => ({ amount: b.amount, at: b.at, bidder: b.bidderName })),
  };
}

function send(res, code, obj, headers = {}) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj));
}
async function body(req) {
  let s = ''; for await (const c of req) { s += c; if (s.length > 1e6) throw new Error('too big'); }
  return s ? JSON.parse(s) : {};
}
function sessionUser(req) {
  const m = (req.headers.cookie || '').match(/mz_session=([a-f0-9]+)/);
  if (!m) return null;
  const uid = db.sessions[m[1]];
  return db.users.find(u => u.id === uid) || null;
}
const cookie = (v, max = 60 * 60 * 24 * 30) =>
  `mz_session=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${max}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;

const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname, user = sessionUser(req);

    if (p === '/api/state') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const cat = url.searchParams.get('cat') || '';
      let lots = db.lots.filter(l =>
        (!cat || l.category === cat) &&
        (!q || (l.title + ' ' + l.description + ' ' + l.location).toLowerCase().includes(q)));
      lots.sort((a, b) => Date.parse(a.endsAt) - Date.parse(b.endsAt));
      return send(res, 200, { user: publicUser(user), categories: CATEGORIES, lots: lots.map(l => lotView(l, user)) });
    }
    if (p === '/api/register' && req.method === 'POST') {
      const { name, email, phone, password } = await body(req);
      if (!name?.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email || '') || !password || password.length < 6)
        return send(res, 400, { error: 'Попълни име, валиден имейл и парола поне 6 знака.' });
      if (db.users.some(u => u.email === email.toLowerCase()))
        return send(res, 409, { error: 'Този имейл вече е регистриран. Влез с паролата си.' });
      const { salt, hash } = hashPw(password);
      const u = { id: randomUUID(), name: name.trim(), email: email.toLowerCase(), phone: (phone || '').trim(), salt, hash, createdAt: new Date().toISOString() };
      db.users.push(u);
      const token = randomBytes(32).toString('hex'); db.sessions[token] = u.id; await save();
      return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': cookie(token) });
    }
    if (p === '/api/login' && req.method === 'POST') {
      const { email, password } = await body(req);
      const u = db.users.find(x => x.email === (email || '').toLowerCase());
      if (!u || !checkPw(password || '', u)) return send(res, 401, { error: 'Грешен имейл или парола.' });
      const token = randomBytes(32).toString('hex'); db.sessions[token] = u.id; await save();
      return send(res, 200, { user: publicUser(u) }, { 'Set-Cookie': cookie(token) });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const m = (req.headers.cookie || '').match(/mz_session=([a-f0-9]+)/);
      if (m) delete db.sessions[m[1]]; await save();
      return send(res, 200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
    }
    if (p === '/api/my' ) {
      if (!user) return send(res, 401, { error: 'Влез в профила си.' });
      const myBids = db.lots.filter(l => l.bids.some(b => b.bidderId === user.id)).map(l => lotView(l, user));
      const myLots = db.lots.filter(l => l.sellerId === user.id).map(l => lotView(l, user));
      return send(res, 200, { myBids, myLots });
    }
    const bidM = p.match(/^\/api\/lots\/([^/]+)\/bid$/);
    if (bidM && req.method === 'POST') {
      if (!user) return send(res, 401, { error: 'Регистрирай се или влез, за да наддаваш.' });
      const lot = db.lots.find(l => l.id === bidM[1]);
      if (!lot) return send(res, 404, { error: 'Лотът не е намерен.' });
      if (Date.now() > Date.parse(lot.endsAt)) return send(res, 400, { error: 'Търгът е приключил.' });
      if (lot.sellerId === user.id) return send(res, 400, { error: 'Не можеш да наддаваш за собствен лот.' });
      const { amount } = await body(req);
      const amt = Number(amount);
      const min = lot.bids.length ? lot.currentPrice + Math.max(1, Math.round(lot.currentPrice * 0.05)) : lot.startPrice;
      if (!Number.isFinite(amt) || amt < min) return send(res, 400, { error: `Минималната оферта е ${min} €.` });
      lot.currentPrice = amt;
      lot.bids.push({ bidderId: user.id, bidderName: user.name.split(' ')[0], amount: amt, at: new Date().toISOString() });
      // Anti-sniping: bid in last 2 minutes extends by 2 minutes.
      if (Date.parse(lot.endsAt) - Date.now() < 2 * 60e3)
        lot.endsAt = new Date(Date.now() + 2 * 60e3).toISOString();
      await save();
      return send(res, 200, { lot: lotView(lot, user) });
    }
    if (p === '/api/lots' && req.method === 'POST') {
      if (!user) return send(res, 401, { error: 'Регистрирай се или влез, за да продаваш.' });
      const { title, category, startPrice, days, location, description, image } = await body(req);
      const price = Number(startPrice), d = Math.min(14, Math.max(1, Number(days) || 3));
      if (!title?.trim() || !CATEGORIES.includes(category) || !Number.isFinite(price) || price < 1)
        return send(res, 400, { error: 'Попълни заглавие, категория и начална цена.' });
      if (image && !/^https:\/\//.test(image)) return send(res, 400, { error: 'Снимката трябва да е https линк.' });
      const lot = {
        id: randomUUID(), title: title.trim().slice(0, 120), category,
        startPrice: price, currentPrice: price, location: (location || '').trim().slice(0, 80) || 'България',
        emoji: { 'Дрехи': '👗', 'Коли': '🚗', 'Камиони и техника': '🚚', 'Дом и мебели': '🛋️', 'Електроника': '📺', 'Всичко друго': '📦' }[category],
        description: (description || '').trim().slice(0, 2000), image: image || '',
        sellerId: user.id, sellerName: user.name, endsAt: new Date(Date.now() + d * 86400e3).toISOString(),
        createdAt: new Date().toISOString(), bids: [],
      };
      db.lots.push(lot); await save();
      return send(res, 200, { lot: lotView(lot, user) });
    }
    const delM = p.match(/^\/api\/lots\/([^/]+)$/);
    if (delM && req.method === 'DELETE') {
      if (!user) return send(res, 401, { error: 'Влез в профила си.' });
      const i = db.lots.findIndex(l => l.id === delM[1] && l.sellerId === user.id);
      if (i < 0) return send(res, 404, { error: 'Лотът не е намерен.' });
      if (db.lots[i].bids.length) return send(res, 400, { error: 'Има оферти — лотът не може да се изтрие.' });
      db.lots.splice(i, 1); await save();
      return send(res, 200, { ok: true });
    }
    if (p.startsWith('/api/')) return send(res, 404, { error: 'Не е намерено.' });

    let path = p === '/' ? '/index.html' : decodeURIComponent(p);
    const file = normalize(join(root, path));
    if (!file.startsWith(root)) throw new Error('bad path');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': extname(file) === '.html' ? 'no-cache' : 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (e) {
    if (req.url.startsWith('/api/')) return send(res, 500, { error: 'Грешка. Опитай пак.' });
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404');
  }
});

await load();
server.listen(port, () => console.log(`Mix Zone: http://localhost:${port}`));
