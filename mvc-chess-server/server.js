'use strict';
/* Сервер «Шахматы Мультивселенной»: раздаёт игру и ведёт онлайн-комнаты по WebSocket.
   Ходы проверяет тот же движок (engine.js), что и в браузере. Боты и часы работают на сервере,
   поэтому играть можно без хозяина комнаты. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const E = require('./engine.js');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = path.join(__dirname, 'public');
const MODE_N = { duel: 2, ffa3: 3, ffa4: 4, team: 4 };
const CODECH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_ROOMS = 400, MAX_CHAT = 80, GRACE_MS = +process.env.MVC_GRACE_MS || 1500;
const CLOCK_UNIT = +process.env.MVC_CLOCK_MS || 60000;   // 1 «минута» таймера; в тестах можно уменьшить
const now = () => Date.now();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

/* ---------- состояние ---------- */
const rooms = new Map();      // code -> room
const users = new Map();      // uid -> sha256(key)
const conns = new Set();
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

function newRoom(doc, chat) {
  return { doc, chat: chat || [], S: null, conns: new Set(), tBot: 0, tClk: 0, pausedAt: 0, lastSeen: now() };
}
function buildState(room) {
  const d = room.doc;
  if (d.status === 'lobby') { room.S = null; return; }
  const r = E.replay(d.opt, d.moves);
  if (r.bad >= 0) d.moves = d.moves.slice(0, r.bad);
  room.S = r.bad >= 0 ? E.replay(d.opt, d.moves).S : r.S;
  if (room.S.over) d.status = 'over';
}

/* ---------- сохранение (необязательно: на бесплатном хостинге диск может очищаться) ---------- */
let persistT = 0;
function persistSoon() { if (persistT) return; persistT = setTimeout(() => { persistT = 0; persistNow(); }, 3000); }
function persistNow() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const out = { users: [...users.entries()].slice(-20000), rooms: [...rooms.values()].map(r => ({ doc: r.doc, chat: r.chat })) };
    const f = path.join(DATA_DIR, 'state.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(out));
    fs.renameSync(f + '.tmp', f);
  } catch (e) { /* диск недоступен — не страшно */ }
}
function loadState() {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'state.json'), 'utf8'));
    for (const [u, h] of j.users || []) users.set(u, h);
    for (const r of j.rooms || []) {
      if (!r || !r.doc || !r.doc.code) continue;
      const room = newRoom(r.doc, r.chat);
      try { buildState(room); } catch (e) { continue; }
      room.pausedAt = room.doc.status === 'play' ? now() : 0;
      rooms.set(room.doc.code, room);
    }
    log('загружено комнат:', rooms.size);
  } catch (e) { /* первого запуска файла нет */ }
}

/* ---------- отправка ---------- */
function send(c, o) { if (c.ws.readyState === 1) { try { c.ws.send(JSON.stringify(o)); } catch (e) { } } }
function toRoom(room, o, except) { const s = JSON.stringify(o); for (const c of room.conns) if (c !== except && c.ws.readyState === 1) { try { c.ws.send(s); } catch (e) { } } }
function peersOf(room) { const s = new Set(); for (const c of room.conns) if (c.uid) s.add(c.uid); return s; }
function sendPeers(room) { toRoom(room, { t: 'peers', code: room.doc.code, uids: [...peersOf(room)] }); }
function err(c, code, msg) { send(c, { t: 'err', code, msg }); }

let listT = 0;
function listSoon() { if (listT) return; listT = setTimeout(() => { listT = 0; for (const c of conns) if (c.list) send(c, { t: 'list', rows: listFor(c) }); }, 400); }
function row(r) {
  const d = r.doc;
  return { code: d.code, status: d.status, updated: d.updated, opt: { mode: d.opt.mode }, seats: d.seats.map(s => s ? { uid: s.uid, nick: s.nick, bot: !!s.bot } : null) };
}
function listFor(c) {
  const all = [...rooms.values()].sort((a, b) => b.doc.updated - a.doc.updated);
  const out = [];
  for (const r of all) {
    const d = r.doc;
    const mine = d.seats.some(s => s && s.uid === c.uid);
    if ((d.status !== 'over' && out.length < 40) || (mine && d.status !== 'over')) out.push(row(r));
  }
  return out;
}

function touch(room) { room.doc.updated = now(); room.lastSeen = now(); room.doc.v = (room.doc.v || 0) + 1; }
function changed(room) { touch(room); toRoom(room, { t: 'room', d: room.doc }); listSoon(); persistSoon(); schedule(room); }

/* ---------- игра: ходы, часы, боты ---------- */
function clearTimers(room) { clearTimeout(room.tBot); clearTimeout(room.tClk); room.tBot = room.tClk = 0; }
function schedule(room) {
  clearTimers(room);
  const d = room.doc, S = room.S;
  if (d.status !== 'play' || !S || S.over) return;
  if (room.conns.size === 0) { if (!room.pausedAt) room.pausedAt = now(); return; }
  if (room.pausedAt) { d.turnAt += now() - room.pausedAt; room.pausedAt = 0; }
  const p = S.turn, seat = d.seats[p], ply = d.moves.length;
  if (seat && seat.bot) {
    room.tBot = setTimeout(() => botStep(room, ply), 700 + Math.random() * 800);
  }
  if (d.opt.timer && Array.isArray(d.clocks) && typeof d.clocks[p] === 'number') {
    const rem = d.clocks[p] - (now() - d.turnAt);
    room.tClk = setTimeout(() => clockStep(room, ply, p), Math.max(50, rem + GRACE_MS + 30));
  }
}
function botStep(room, ply) {
  const d = room.doc, S = room.S;
  if (d.status !== 'play' || !S || S.over || d.moves.length !== ply) return;
  const seat = d.seats[S.turn];
  if (!seat || !seat.bot) return;
  let m = null;
  try { m = E.botMove(S); } catch (e) { log('ошибка бота', e && e.message); }
  if (!m) { m = { p: S.turn, x: 'resign' }; }
  const r = applyMove(room, E.slim(m), null, true);
  if (r && r.err) log('бот: ход отклонён', r.err);
}
function clockStep(room, ply, p) {
  const d = room.doc, S = room.S;
  if (d.status !== 'play' || !S || S.over || d.moves.length !== ply || S.turn !== p) return;
  const rem = d.clocks[p] - (now() - d.turnAt);
  if (rem > -GRACE_MS + 20) { room.tClk = setTimeout(() => clockStep(room, ply, p), Math.max(50, rem + GRACE_MS + 30)); return; }
  applyMove(room, { p, x: 'timeout' }, null, true);
}
/* uid — кто прислал; server=true — ход бота или часов */
function applyMove(room, mv, uid, server) {
  const d = room.doc, S = room.S;
  if (d.status !== 'play' || !S || S.over) return { err: 'state' };
  let m = E.match(S, mv);
  if (!m) return { err: 'state' };
  if (!server) {
    const seat = d.seats[m.p];
    if (!seat || seat.bot || seat.uid !== uid || m.x === 'timeout') return { err: 'auth' };
  }
  if (d.opt.timer && Array.isArray(d.clocks)) {
    if (!m.x) {
      const el = now() - d.turnAt;
      if (el > (d.clocks[m.p] || 0) + GRACE_MS) m = { p: m.p, x: 'timeout' };
      else d.clocks[m.p] = Math.max(0, (d.clocks[m.p] || 0) - el);
    } else if (m.x === 'timeout') d.clocks[m.p] = 0;
  }
  const base = d.moves.length;
  room.S = E.play(S, m);
  const sm = E.slim(m);
  d.moves.push(sm);
  if (room.S.over) { d.status = 'over'; clearTimers(room); }
  d.turnAt = now();
  touch(room);
  toRoom(room, { t: 'mv', code: d.code, base, m: sm, clocks: d.clocks, status: d.status, v: d.v });
  listSoon(); persistSoon();
  schedule(room);
  return { ok: true };
}

/* ---------- создание и вход ---------- */
function cleanOpt(o) {
  o = o || {};
  const mode = MODE_N[o.mode] ? o.mode : 'duel';
  const timer = [0, 5, 10, 20].includes(+o.timer) ? +o.timer : 0;
  const maxTL = [2, 4, 8].includes(+o.maxTL) ? +o.maxTL : 4;
  return { mode, timer, maxTL, cats: o.cats !== false, chat: o.chat !== false, seed: crypto.randomBytes(4).readUInt32BE(0) };
}
function newCode() { for (let k = 0; k < 50; k++) { let c = ''; for (let i = 0; i < 5; i++) c += CODECH[crypto.randomInt(CODECH.length)]; if (!rooms.has(c)) return c; } return null; }
function nickOf(s) { return String(s || 'Игрок').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 18) || 'Игрок'; }

function leaveRoom(c) {
  const room = c.room && rooms.get(c.room);
  c.room = null;
  if (!room) return;
  room.conns.delete(c);
  sendPeers(room);
  const uid = c.uid;
  if (room.doc.status === 'lobby' && uid) {
    setTimeout(() => {
      const r = rooms.get(room.doc.code);
      if (!r || r.doc.status !== 'lobby') return;
      if (peersOf(r).has(uid)) return;
      const i = r.doc.seats.findIndex(s => s && !s.bot && s.uid === uid);
      if (i >= 0) { r.doc.seats[i] = null; changed(r); }
    }, 25000);
  }
  if (room.conns.size === 0) { clearTimers(room); if (room.doc.status === 'play') room.pausedAt = room.pausedAt || now(); }
}

const H = {
  hello(c, m) {
    const uid = String(m.uid || ''), key = String(m.key || '');
    if (!/^[A-Za-z0-9_-]{6,40}$/.test(uid) || key.length < 16 || key.length > 100) return err(c, 'bad', 'Неверный вход');
    const h = sha(key);
    if (users.has(uid) && users.get(uid) !== h) return send(c, { t: 'badid' });
    if (!users.has(uid)) { if (users.size > 50000) return err(c, 'full', 'Сервер переполнен'); users.set(uid, h); persistSoon(); }
    c.uid = uid; c.nick = nickOf(m.nick);
    send(c, { t: 'hello', uid, ts: now() });
  },
  ping(c) { send(c, { t: 'pong' }); },
  list(c) { c.list = true; send(c, { t: 'list', rows: listFor(c) }); },
  nick(c, m) {
    c.nick = nickOf(m.nick);
    const room = c.room && rooms.get(c.room);
    if (room && room.doc.status === 'lobby') { let ch = false; for (const s of room.doc.seats) if (s && !s.bot && s.uid === c.uid && s.nick !== c.nick) { s.nick = c.nick; ch = true; } if (ch) changed(room); }
  },
  create(c, m) {
    if (rooms.size >= MAX_ROOMS) return err(c, 'full', 'Слишком много комнат, попробуй позже');
    let mine = 0; for (const r of rooms.values()) if (r.doc.host === c.uid && r.doc.status !== 'over') mine++;
    if (mine >= 5) return err(c, 'full', 'У тебя уже 5 открытых комнат — закончи или подожди, пока они закроются');
    const code = newCode(); if (!code) return err(c, 'full', 'Не удалось создать комнату');
    const opt = cleanOpt(m.opt), n = MODE_N[opt.mode];
    const seats = []; for (let i = 0; i < n; i++) seats.push(null);
    seats[0] = { uid: c.uid, nick: nickOf(m.nick || c.nick), bot: false };
    const doc = { code, created: now(), updated: now(), host: c.uid, status: 'lobby', opt, seats, moves: [], clocks: [], v: 1, turnAt: 0 };
    rooms.set(code, newRoom(doc));
    send(c, { t: 'created', code });
    listSoon(); persistSoon();
  },
  open(c, m) {
    const code = String(m.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const room = rooms.get(code);
    if (!room) return send(c, { t: 'nf', code });
    if (c.room && c.room !== code) leaveRoom(c);
    c.room = code; room.conns.add(c); room.lastSeen = now();
    if (room.pausedAt && room.doc.status === 'play') { room.doc.turnAt += now() - room.pausedAt; room.pausedAt = 0; }
    send(c, { t: 'room', d: room.doc });
    send(c, { t: 'chatlog', msgs: room.chat });
    sendPeers(room);
    schedule(room);
  },
  leave(c) { leaveRoom(c); },
  seat(c, m) {
    const room = need(c, 'lobby'); if (!room) return;
    const i = m.i | 0, seats = room.doc.seats;
    if (i < 0 || i >= seats.length) return;
    if (seats[i]) return err(c, 'state', 'Место уже занято');
    for (let k = 0; k < seats.length; k++) if (seats[k] && !seats[k].bot && seats[k].uid === c.uid) seats[k] = null;
    seats[i] = { uid: c.uid, nick: nickOf(m.nick || c.nick), bot: false };
    changed(room);
  },
  unseat(c, m) {
    const room = need(c, 'lobby'); if (!room) return;
    const i = m.i | 0, s = room.doc.seats[i];
    if (!s || !(s.bot || s.uid === c.uid)) return;
    room.doc.seats[i] = null; changed(room);
  },
  addbot(c, m) {
    const room = need(c, 'lobby'); if (!room) return;
    const i = m.i | 0, d = room.doc;
    if (!seated(d, c.uid)) return err(c, 'auth', 'Сначала сядь за стол');
    if (i < 0 || i >= d.seats.length || d.seats[i]) return err(c, 'state', 'Место уже занято');
    d.seats[i] = { uid: null, nick: '', bot: true }; changed(room);
  },
  start(c) {
    const room = need(c, 'lobby'); if (!room) return;
    const d = room.doc;
    if (!seated(d, c.uid)) return err(c, 'auth', 'Начать может только сидящий за столом');
    if (d.seats.some(s => !s)) return err(c, 'state', 'Заняты не все места');
    d.status = 'play'; d.moves = []; d.started = now(); d.turnAt = now();
    d.clocks = d.opt.timer ? d.seats.map(() => d.opt.timer * CLOCK_UNIT) : [];
    room.S = E.newGame(d.opt); room.pausedAt = 0;
    changed(room);
  },
  move(c, m) {
    const room = c.room && rooms.get(c.room);
    if (!room) return err(c, 'state', 'Ты не в комнате');
    const d = room.doc;
    if ((m.base | 0) !== d.moves.length) return err(c, 'state', 'Ход не прошёл — кто-то успел раньше. Синхронизирую…');
    const r = applyMove(room, m.m, c.uid, false);
    if (r.err === 'auth') err(c, 'auth', 'Сейчас не твой ход или это не твоя фигура');
    else if (r.err) err(c, 'state', 'Ход не прошёл. Синхронизирую…');
  },
  setbot(c, m) {
    const room = c.room && rooms.get(c.room);
    if (!room || room.doc.status !== 'play') return;
    const d = room.doc, p = m.p | 0, s = d.seats[p];
    if (!s || !room.S || room.S.over) return;
    if (m.on) {
      if (s.bot) return;
      const own = s.uid === c.uid;
      if (!own && (!seated(d, c.uid) || peersOf(room).has(s.uid))) return err(c, 'state', 'Игрок сейчас в сети');
      d.seats[p] = Object.assign({}, s, { bot: true });
    } else {
      if (!s.bot || s.uid !== c.uid) return;
      d.seats[p] = Object.assign({}, s, { bot: false });
    }
    changed(room);
  },
  chat(c, m) {
    const room = c.room && rooms.get(c.room);
    if (!room || !room.doc.opt.chat) return;
    const t = String(m.txt || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300);
    if (!t) return;
    if (now() - (c.lastChat || 0) < 400) return;
    c.lastChat = now();
    const s = room.doc.seats.findIndex(x => x && !x.bot && x.uid === c.uid);
    const msg = { u: c.uid, n: nickOf(c.nick), s, t, ts: now() };
    room.chat.push(msg); if (room.chat.length > MAX_CHAT) room.chat.shift();
    room.lastSeen = now();
    toRoom(room, { t: 'chat', msg }); persistSoon();
  },
};
function need(c, status) {
  const room = c.room && rooms.get(c.room);
  if (!room) { err(c, 'state', 'Ты не в комнате'); return null; }
  if (room.doc.status !== status) { err(c, 'state', 'Сейчас так нельзя'); return null; }
  return room;
}
function seated(d, uid) { return d.seats.some(s => s && !s.bot && s.uid === uid); }

/* ---------- HTTP: раздаём игру ---------- */
const FILES = {};
function loadFiles() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
  let names = [];
  try { names = fs.readdirSync(PUB); } catch (e) { }
  for (const n of names) {
    const buf = fs.readFileSync(path.join(PUB, n)), ext = path.extname(n);
    const f = { type: types[ext] || 'application/octet-stream', raw: buf, gz: /^(\.html|\.js|\.webmanifest|\.svg)$/.test(ext) ? zlib.gzipSync(buf, { level: 9 }) : null, etag: '"' + sha(buf).slice(0, 16) + '"' };
    FILES['/' + n] = f;
    if (n === 'index.html') FILES['/'] = f;
  }
}
const server = http.createServer((req, res) => {
  const url = (req.url || '/').split('?')[0];
  const hdr = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
  if (url === '/health') { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, hdr)); return res.end(JSON.stringify({ ok: true, rooms: rooms.size, conns: conns.size })); }
  const f = FILES[url];
  if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, Object.assign({ 'Content-Type': 'text/plain; charset=utf-8' }, hdr)); return res.end('Не найдено'); }
  const h = Object.assign({ 'Content-Type': f.type, ETag: f.etag, 'Cache-Control': url === '/' || url === '/index.html' || url === '/sw.js' ? 'no-cache' : 'public, max-age=86400' }, hdr);
  if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, h); return res.end(); }
  const gz = f.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  if (gz) h['Content-Encoding'] = 'gzip';
  const body = gz ? f.gz : f.raw;
  h['Content-Length'] = body.length;
  res.writeHead(200, h);
  res.end(req.method === 'HEAD' ? undefined : body);
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false });
const perIp = new Map();
wss.on('connection', (ws, req) => {
  const ip = String((req.headers['x-forwarded-for'] || req.socket.remoteAddress || '')).split(',')[0].trim();
  const n = (perIp.get(ip) || 0) + 1;
  if (n > 30) { ws.close(1013, 'too many'); return; }
  perIp.set(ip, n);
  const c = { ws, ip, uid: null, nick: '', room: null, list: false, tokens: 40, tAt: now(), alive: true, lastChat: 0 };
  conns.add(c);
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', data => {
    const t = now(); c.tokens = Math.min(40, c.tokens + (t - c.tAt) / 100); c.tAt = t;   // 10 сообщений в секунду
    if (--c.tokens < 0) { if (c.tokens < -40) ws.close(1008, 'rate'); return; }
    let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t !== 'hello' && m.t !== 'ping' && !c.uid) return;
    const fn = H[m.t]; if (!fn || !Object.prototype.hasOwnProperty.call(H, m.t)) return;
    try { fn(c, m); } catch (e) { log('ошибка обработчика', m.t, e && e.stack || e); }
  });
  ws.on('close', () => {
    conns.delete(c); perIp.set(ip, Math.max(0, (perIp.get(ip) || 1) - 1));
    try { leaveRoom(c); } catch (e) { }
  });
  ws.on('error', () => { });
});
setInterval(() => { for (const c of conns) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; try { c.ws.ping(); } catch (e) { } } }, 30000);

/* уборка старых комнат */
setInterval(() => {
  const t = now();
  for (const [code, r] of rooms) {
    if (r.conns.size > 0) continue;
    const idle = t - Math.max(r.doc.updated || 0, r.lastSeen || 0), s = r.doc.status;
    if ((s === 'lobby' && idle > 30 * 60e3) || (s === 'over' && idle > 2 * 3600e3) || (s === 'play' && idle > 48 * 3600e3)) { clearTimers(r); rooms.delete(code); }
  }
  listSoon(); persistSoon();
}, 60000);

process.on('SIGTERM', () => { persistNow(); process.exit(0); });
process.on('SIGINT', () => { persistNow(); process.exit(0); });
process.on('uncaughtException', e => log('необработанная ошибка', e && e.stack || e));

loadFiles(); loadState();
for (const r of rooms.values()) if (r.doc.status === 'play') r.lastSeen = now();
server.listen(PORT, () => log('сервер запущен на порту', PORT));
