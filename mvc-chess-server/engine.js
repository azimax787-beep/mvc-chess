/* Движок «Шахмат Мультивселенной». Чистый JS без DOM. */
(function (root) {
'use strict';
const PN = 1, KN = 2, BI = 3, RK = 4, QU = 5, KG = 6, CT = 7;
const ty = c => c & 7, ow = c => (c >> 3) & 3, mvd = c => (c >> 5) & 1, qd = c => c >>> 6;
const mk = (t, o, m, q) => t | (o << 3) | (m ? 32 : 0) | ((q || 0) << 6);
const VAL = [0, 1, 3, 3.2, 5, 9, 0, 2.5];

const DIRS = [];
for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) for (let d = -1; d <= 1; d++) {
  const k = (a !== 0) + (b !== 0) + (c !== 0) + (d !== 0);
  if (k) DIRS.push({ v: [a, b, c, d], k, tm: c !== 0 || d !== 0 });
}
const ROOKD = DIRS.filter(d => d.k === 1), BISHD = DIRS.filter(d => d.k === 2), PLANE = DIRS.filter(d => !d.tm);
const KNIGHT = [];
for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
  if (i === j) continue;
  for (const si of [-2, 2]) for (const sj of [-1, 1]) { const v = [0, 0, 0, 0]; v[i] = si; v[j] = sj; KNIGHT.push({ v, tm: v[2] !== 0 || v[3] !== 0 }); }
}

const MODES = {
  duel: { layout: 'duel', players: [0, 1], teams: null },
  ffa3: { layout: 'cross', players: [0, 1, 2], teams: null },
  ffa4: { layout: 'cross', players: [0, 1, 2, 3], teams: null },
  team: { layout: 'cross', players: [0, 1, 2, 3], teams: [0, 1, 0, 1] },
};

function newGame(opt) {
  const m = MODES[opt.mode] || MODES.duel;
  const duel = m.layout === 'duel';
  const W = duel ? 8 : 14, H = W;
  const valid = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    valid[y * W + x] = duel ? 1 : (((x < 3 || x > 10) && (y < 3 || y > 10)) ? 0 : 1);
  const fwd = duel ? [[0, -1], [0, 1]] : [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const cfg = { mode: opt.mode || 'duel', layout: m.layout, W, H, players: m.players.slice(), teams: m.teams, fwd,
    maxTL: Math.max(1, opt.maxTL || 4), cats: opt.cats !== false, seed: (opt.seed >>> 0) || 12345 };
  const b = new Int32Array(W * H);
  const put = (x, y, t, o) => { b[y * W + x] = mk(t, o, 0, 0); };
  const A = [RK, KN, BI, QU, KG, BI, KN, RK], Bk = [RK, KN, BI, KG, QU, BI, KN, RK];
  if (duel) {
    for (let x = 0; x < 8; x++) { put(x, 7, A[x], 0); put(x, 6, PN, 0); put(x, 0, A[x], 1); put(x, 1, PN, 1); }
    if (cfg.cats) { put(2, 6, CT, 0); put(2, 1, CT, 1); }
  } else {
    const P = m.players;
    for (let i = 0; i < 8; i++) {
      if (P.includes(0)) { put(3 + i, 13, A[i], 0); put(3 + i, 12, PN, 0); }
      if (P.includes(2)) { put(3 + i, 0, Bk[i], 2); put(3 + i, 1, PN, 2); }
      if (P.includes(1)) { put(0, 3 + i, A[i], 1); put(1, 3 + i, PN, 1); }
      if (P.includes(3)) { put(13, 3 + i, Bk[i], 3); put(12, 3 + i, PN, 3); }
    }
    if (cfg.cats) {
      if (P.includes(0)) put(5, 12, CT, 0);
      if (P.includes(2)) put(8, 1, CT, 2);
      if (P.includes(1)) put(1, 8, CT, 1);
      if (P.includes(3)) put(12, 5, CT, 3);
    }
  }
  const alive = [false, false, false, false];
  for (const p of m.players) alive[p] = true;
  return { cfg, valid, tls: [{ start: 0, parent: null, b: [b], by: -1 }], turn: m.players[0], alive, out: {}, ply: 0, over: null, check: false, last: null };
}

/* --- доступ --- */
function bAt(S, l, t) { const tl = S.tls[l]; if (!tl) return null; const i = t - tl.start; return (i >= 0 && i < tl.b.length) ? tl.b[i] : null; }
function headT(S, l) { const tl = S.tls[l]; return tl.start + tl.b.length - 1; }
function inb(S, x, y) { const W = S.cfg.W; return x >= 0 && y >= 0 && x < W && y < S.cfg.H && S.valid[y * W + x] === 1; }
function teammate(S, p, o) { return !!S.cfg.teams && S.cfg.teams[o] === S.cfg.teams[p]; }
function enemyActive(S, p, o) { return o !== p && S.alive[o] && !teammate(S, p, o); }
/* 0 пусто, 1 взятие, -1 нельзя */
function landing(S, p, c) {
  if (!c) return 0; const o = ow(c);
  if (o === p || teammate(S, p, o)) return -1;
  if (ty(c) === KG && S.alive[o]) return -1;
  return 1;
}

/* --- атаки (только фигуры на последних кадрах) --- */
function attacked(S, l, t, x, y, p) {
  const W = S.cfg.W;
  for (const D of DIRS) {
    const v = D.v;
    for (let s = 1; ; s++) {
      const x2 = x + v[0] * s, y2 = y + v[1] * s;
      if (!inb(S, x2, y2)) break;
      const l2 = l + v[3] * s, t2 = t + v[2] * s;
      const b = bAt(S, l2, t2); if (!b) break;
      const c = b[y2 * W + x2]; if (!c) continue;
      const o = ow(c), T = ty(c);
      if (enemyActive(S, p, o) && t2 === headT(S, l2) && !(T === CT && qd(c) > 0)) {
        if (T === QU) return true;
        if (T === RK && D.k === 1) return true;
        if (T === BI && D.k === 2) return true;
        if (s === 1 && (T === KG || T === CT)) return true;
      }
      break;
    }
  }
  for (const K of KNIGHT) {
    const v = K.v, x2 = x + v[0], y2 = y + v[1];
    if (!inb(S, x2, y2)) continue;
    const l2 = l + v[3], t2 = t + v[2];
    const b = bAt(S, l2, t2); if (!b) continue;
    const c = b[y2 * W + x2];
    if (c && ty(c) === KN && enemyActive(S, p, ow(c)) && t2 === headT(S, l2)) return true;
  }
  const b = bAt(S, l, t);
  for (const o of S.cfg.players) {
    if (!enemyActive(S, p, o)) continue;
    const f = S.cfg.fwd[o], px = f[1] !== 0 ? 1 : 0, py = f[0] !== 0 ? 1 : 0;
    for (const sg of [-1, 1]) {
      const x2 = x - f[0] + px * sg, y2 = y - f[1] + py * sg;
      if (!inb(S, x2, y2)) continue;
      const c = b[y2 * W + x2];
      if (c && ty(c) === PN && ow(c) === o) return true;
    }
  }
  return false;
}
function checkList(S, p, first) {
  const res = [], W = S.cfg.W, N = W * S.cfg.H;
  for (let l = 0; l < S.tls.length; l++) {
    const t = headT(S, l), b = bAt(S, l, t);
    for (let i = 0; i < N; i++) {
      const c = b[i];
      if (c && ty(c) === KG && ow(c) === p && attacked(S, l, t, i % W, (i / W) | 0, p)) {
        res.push([l, t, i % W, (i / W) | 0]);
        if (first) return res;
      }
    }
  }
  return res;
}
const inCheck = (S, p) => checkList(S, p, true).length > 0;

/* --- генерация ходов --- */
function genFrom(S, l, t, x, y, out, wantSplits) {
  out = out || [];
  const b = bAt(S, l, t); if (!b) return out;
  const W = S.cfg.W, c = b[y * W + x]; if (!c) return out;
  const p = ow(c), T = ty(c);
  if (!S.alive[p]) return out;
  const head = t === headT(S, l), canBr = S.tls.length < S.cfg.maxTL;
  if (!head && !canBr) return out;
  const f = [l, t, x, y];
  const add = (l2, t2, x2, y2, ex) => { const m = { p, f, to: [l2, t2, x2, y2] }; if (ex) Object.assign(m, ex); out.push(m); };
  const slide = (dirs, max) => {
    for (const D of dirs) {
      if (D.tm && !head) continue;
      const v = D.v, same = !D.tm;
      for (let s = 1; s <= max; s++) {
        const x2 = x + v[0] * s, y2 = y + v[1] * s;
        if (!inb(S, x2, y2)) break;
        const l2 = l + v[3] * s, t2 = t + v[2] * s;
        const b2 = same ? b : bAt(S, l2, t2); if (!b2) break;
        const lr = landing(S, p, b2[y2 * W + x2]);
        if (lr < 0) break;
        if (same || canBr || t2 === headT(S, l2)) add(l2, t2, x2, y2);
        if (lr === 1) break;
      }
    }
  };
  if (T === RK) slide(ROOKD, 99);
  else if (T === BI) slide(BISHD, 99);
  else if (T === QU) slide(DIRS, 99);
  else if (T === KN) {
    for (const K of KNIGHT) {
      if (K.tm && !head) continue;
      const v = K.v, x2 = x + v[0], y2 = y + v[1];
      if (!inb(S, x2, y2)) continue;
      const l2 = l + v[3], t2 = t + v[2];
      const b2 = K.tm ? bAt(S, l2, t2) : b; if (!b2) continue;
      if (landing(S, p, b2[y2 * W + x2]) < 0) continue;
      if (!K.tm || canBr || t2 === headT(S, l2)) add(l2, t2, x2, y2);
    }
  } else if (T === PN) {
    const fx = S.cfg.fwd[p][0], fy = S.cfg.fwd[p][1], px = fy !== 0 ? 1 : 0, py = fx !== 0 ? 1 : 0;
    const addP = (x2, y2) => { if (!inb(S, x2 + fx, y2 + fy)) { for (const pr of [QU, RK, BI, KN]) add(l, t, x2, y2, { pr }); } else add(l, t, x2, y2); };
    const x1 = x + fx, y1 = y + fy;
    if (inb(S, x1, y1) && !b[y1 * W + x1]) {
      addP(x1, y1);
      const x2 = x1 + fx, y2 = y1 + fy;
      if (!mvd(c) && inb(S, x2, y2) && !b[y2 * W + x2]) addP(x2, y2);
    }
    for (const sg of [-1, 1]) {
      const cx = x1 + px * sg, cy = y1 + py * sg;
      if (!inb(S, cx, cy)) continue;
      const c2 = b[cy * W + cx];
      if (c2 && landing(S, p, c2) === 1) addP(cx, cy);
    }
  } else if (T === KG) {
    slide(DIRS, 1);
    if (head && !mvd(c)) {
      const fx = S.cfg.fwd[p][0], fy = S.cfg.fwd[p][1], ax = fx === 0 ? 1 : 0, ay = fy === 0 ? 1 : 0;
      for (const s of [-1, 1]) {
        let k = 1, found = false;
        for (; ; k++) {
          const xx = x + ax * s * k, yy = y + ay * s * k;
          if (!inb(S, xx, yy)) break;
          const cc = b[yy * W + xx];
          if (cc) { found = ty(cc) === RK && ow(cc) === p && !mvd(cc); break; }
        }
        if (!found || k < 3) continue;
        if (attacked(S, l, t, x, y, p) || attacked(S, l, t, x + ax * s, y + ay * s, p)) continue;
        add(l, t, x + 2 * ax * s, y + 2 * ay * s, { cs: 1 });
      }
    }
  } else if (T === CT) {
    if (qd(c) > 0) {
      for (const D of PLANE) {
        const x2 = x + D.v[0], y2 = y + D.v[1];
        if (!inb(S, x2, y2)) continue;
        if (landing(S, p, b[y2 * W + x2]) >= 0) add(l, t, x2, y2);
      }
    } else {
      slide(DIRS, 1);
      if (wantSplits) {
        const nb = [];
        for (const D of PLANE) { const x2 = x + D.v[0], y2 = y + D.v[1]; if (inb(S, x2, y2) && !b[y2 * W + x2]) nb.push([x2, y2]); }
        for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) add(l, t, nb[i][0], nb[i][1], { s2: nb[j] });
      }
    }
  }
  return out;
}

/* --- случайность (одинаковая у всех клиентов) --- */
function rolls(S) {
  let h = (S.cfg.seed ^ Math.imul(S.ply + 1, 0x9E3779B1)) >>> 0;
  const r = () => { h = (h + 0x6D2B79F5) >>> 0; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return [r(), r()];
}

function freeQ(nb) { let m = 0; for (let i = 0; i < nb.length; i++) if (nb[i] && ty(nb[i]) === CT) m = Math.max(m, qd(nb[i])); return m + 1; }
function ghostsOp(nb, q, o, except, collapse) {
  for (let i = 0; i < nb.length; i++) {
    const c = nb[i];
    if (i !== except && c && ty(c) === CT && ow(c) === o && qd(c) === q) nb[i] = collapse ? (c & 63) : 0;
  }
}
function isRandom(S, mv) {
  if (mv.s2) return false;
  const W = S.cfg.W, sc = bAt(S, mv.f[0], mv.f[1])[mv.f[3] * W + mv.f[2]];
  const tc = bAt(S, mv.to[0], mv.to[1])[mv.to[3] * W + mv.to[2]];
  return (ty(sc) === CT && qd(sc) > 0 && tc !== 0) || (tc !== 0 && ty(tc) === CT && qd(tc) > 0);
}

/* --- применение хода (без смены очереди) --- */
function apply(S, mv, rr) {
  rr = rr || rolls(S);
  const W = S.cfg.W;
  const ns = Object.assign({}, S);
  ns.tls = S.tls.slice(); ns.alive = S.alive.slice(); ns.out = Object.assign({}, S.out);
  const [l1, t1, x1, y1] = mv.f, [l2, t2, x2, y2] = mv.to;
  const i1 = y1 * W + x1, i2 = y2 * W + x2;
  const sb = bAt(S, l1, t1), c = sb[i1], p = ow(c);
  const head1 = t1 === headT(S, l1), same = l1 === l2 && t1 === t2;
  const ev = { mv, piece: c, cap: 0, branch: -1, branch2: -1, q: null, cs: 0, promo: 0 };
  const nb1 = sb.slice(), nb2 = same ? nb1 : bAt(S, l2, t2).slice();
  const dstHead = same ? head1 : t2 === headT(S, l2);
  if (mv.s2) {
    const q = freeQ(nb1);
    nb1[i1] = 0;
    nb1[i2] = mk(CT, p, 1, q);
    nb1[mv.s2[1] * W + mv.s2[0]] = mk(CT, p, 1, q);
    ev.q = 'split';
  } else {
    nb1[i1] = 0;
    let piece = c | 32;
    const tgt = nb2[i2];
    let ri = 0;
    if (ty(c) === CT && qd(c) > 0 && tgt) {
      const real = rr[ri++] < 0.5;
      if (real) { ghostsOp(nb1, qd(c), p, -1, false); piece = piece & 63; ev.q = 'real'; }
      else { ghostsOp(nb1, qd(c), p, -1, true); piece = 0; ev.q = 'fake'; }
    }
    if (piece) {
      if (tgt) {
        if (ty(tgt) === CT && qd(tgt) > 0) {
          const real = rr[ri++] < 0.5;
          if (real) { ghostsOp(nb2, qd(tgt), ow(tgt), i2, false); ev.cap = tgt & 63; ev.tq = 'real'; }
          else { ghostsOp(nb2, qd(tgt), ow(tgt), i2, true); ev.tq = 'fake'; }
        } else ev.cap = tgt;
      }
      if (mv.pr) { piece = mk(mv.pr, p, 1, 0); ev.promo = mv.pr; }
      nb2[i2] = piece;
      if (ty(c) === KG && same && Math.abs(x2 - x1) + Math.abs(y2 - y1) === 2 && (x1 === x2 || y1 === y2)) {
        const sx = Math.sign(x2 - x1), sy = Math.sign(y2 - y1);
        let xx = x2 + sx, yy = y2 + sy;
        while (inb(S, xx, yy) && !nb2[yy * W + xx]) { xx += sx; yy += sy; }
        const ri2 = yy * W + xx, rc = nb2[ri2];
        nb2[ri2] = 0; nb2[(y1 + sy) * W + (x1 + sx)] = rc | 32;
        ev.cs = 1;
      }
    }
  }
  const append = (l, nb) => { const o = ns.tls[l]; ns.tls[l] = { start: o.start, parent: o.parent, by: o.by, b: o.b.concat([nb]) }; };
  const branch = (l, t, nb) => { ns.tls.push({ start: t + 1, parent: [l, t], by: p, b: [nb] }); return ns.tls.length - 1; };
  if (same) { if (head1) append(l1, nb1); else ev.branch = branch(l1, t1, nb1); }
  else { append(l1, nb1); if (dstHead) append(l2, nb2); else ev.branch = branch(l2, t2, nb2); }
  ns.last = ev;
  return ns;
}

const OUTS1 = [null], OUTS4 = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]];
function isLegal(S, mv) {
  const outs = isRandom(S, mv) ? OUTS4 : OUTS1;
  for (const rr of outs) { const ns = apply(S, mv, rr || [0.5, 0.5]); if (inCheck(ns, mv.p)) return false; }
  return true;
}
function legalFrom(S, l, t, x, y, splits) { return genFrom(S, l, t, x, y, [], splits).filter(m => isLegal(S, m)); }

function eachPiece(S, p, headsOnly, fn) {
  const W = S.cfg.W, N = W * S.cfg.H;
  for (let l = 0; l < S.tls.length; l++) {
    const tl = S.tls[l], h = headT(S, l);
    for (let t = h; t >= tl.start; t--) {
      if (headsOnly && t !== h) break;
      const b = bAt(S, l, t);
      for (let i = 0; i < N; i++) { const c = b[i]; if (c && ow(c) === p) if (fn(l, t, i % W, (i / W) | 0, c) === false) return false; }
    }
  }
  return true;
}
function allLegal(S, p, opts) {
  opts = opts || {};
  const res = [];
  eachPiece(S, p, !opts.past, (l, t, x, y) => {
    if (opts.past && t !== headT(S, l) && opts.pastDepth != null && headT(S, l) - t > opts.pastDepth) return;
    for (const m of genFrom(S, l, t, x, y, [], opts.splits !== false)) if (isLegal(S, m)) res.push(m);
  });
  return res;
}
function hasLegal(S, p, chk) {
  let found = false;
  eachPiece(S, p, true, (l, t, x, y) => {
    for (const m of genFrom(S, l, t, x, y, [], true)) if (isLegal(S, m)) { found = true; return false; }
  });
  if (found || chk || S.tls.length >= S.cfg.maxTL) return found;
  eachPiece(S, p, false, (l, t, x, y) => {
    if (t === headT(S, l)) return;
    for (const m of genFrom(S, l, t, x, y, [], true)) if (isLegal(S, m)) { found = true; return false; }
  });
  return found;
}

function nextP(S, p) {
  const P = S.cfg.players; let i = P.indexOf(p);
  for (let k = 0; k < P.length; k++) { i = (i + 1) % P.length; if (S.alive[P[i]]) return P[i]; }
  return p;
}
function aliveList(S) { return S.cfg.players.filter(p => S.alive[p]); }
function eliminate(S, p, why) {
  if (!S.alive[p]) return;
  S.alive[p] = false; S.out[p] = why;
  (S.events = S.events || []).push({ type: 'out', p, why });
  if (S.cfg.teams) {
    const tm = S.cfg.teams[p];
    S.over = { win: S.cfg.players.filter(q => S.cfg.teams[q] !== tm), why };
    return;
  }
  const al = aliveList(S);
  if (al.length === 1) S.over = { win: al, why };
  else if (al.length === 0) S.over = { draw: true, why };
  if (!S.over && S.turn === p) S.turn = nextP(S, p);
}
function settle(S) {
  let skips = 0, guard = 0;
  while (!S.over && guard++ < 12) {
    if (S.ply >= 1500) { S.over = { draw: true, why: 'limit' }; break; }
    const p = S.turn, chk = inCheck(S, p);
    S.check = chk;
    if (hasLegal(S, p, chk)) return S;
    if (chk) { eliminate(S, p, 'mate'); continue; }
    const n = aliveList(S).length;
    if (!S.cfg.teams && n <= 2) { S.over = { draw: true, why: 'stalemate' }; break; }
    (S.events = S.events || []).push({ type: 'skip', p });
    if (++skips >= n) { S.over = { draw: true, why: 'stalemate' }; break; }
    S.turn = nextP(S, p);
  }
  return S;
}
/* Сыграть ход (обычный или особый: {p, x:'resign'|'timeout'}) */
function play(S, mv) {
  let ns;
  if (mv.x) {
    ns = Object.assign({}, S); ns.alive = S.alive.slice(); ns.out = Object.assign({}, S.out); ns.last = { special: mv.x, p: mv.p };
    ns.events = [];
    ns.ply = S.ply + 1;
    eliminate(ns, mv.p, mv.x);
  } else {
    ns = apply(S, mv, rolls(S));
    ns.events = [];
    ns.ply = S.ply + 1; ns.turn = nextP(ns, mv.p);
  }
  return settle(ns);
}
/* Найти легальный ход, совпадающий с присланным (для проверки онлайн-ходов) */
function match(S, mv) {
  if (!mv || S.over) return null;
  if (mv.x) return (mv.x === 'resign' || mv.x === 'timeout') && S.alive[mv.p] ? { p: mv.p, x: mv.x } : null;
  if (mv.p !== S.turn || !Array.isArray(mv.f) || !Array.isArray(mv.to)) return null;
  const [l, t, x, y] = mv.f;
  const b = bAt(S, l, t); if (!b || !inb(S, x, y)) return null;
  const c = b[y * S.cfg.W + x]; if (!c || ow(c) !== mv.p) return null;
  const cand = genFrom(S, l, t, x, y, [], true);
  for (const m of cand) {
    if (m.to[0] !== mv.to[0] || m.to[1] !== mv.to[1] || m.to[2] !== mv.to[2] || m.to[3] !== mv.to[3]) continue;
    if ((m.pr || 0) !== (mv.pr || 0)) continue;
    const a = m.s2, bb = mv.s2;
    if (!!a !== !!bb) continue;
    if (a && !((a[0] === bb[0] && a[1] === bb[1]))) continue;
    if (isLegal(S, m)) return m;
  }
  /* раздвоение может прийти с переставленными клетками */
  if (mv.s2) {
    for (const m of cand) if (m.s2 && m.to[2] === mv.s2[0] && m.to[3] === mv.s2[1] && m.s2[0] === mv.to[2] && m.s2[1] === mv.to[3] && isLegal(S, m)) return m;
  }
  return null;
}
function slim(mv) { const o = { p: mv.p }; if (mv.x) { o.x = mv.x; return o; } o.f = mv.f.slice(); o.to = mv.to.slice(); if (mv.pr) o.pr = mv.pr; if (mv.s2) o.s2 = mv.s2.slice(); return o; }
/* Переиграть партию по списку ходов; останавливается на первом недопустимом */
function replay(opt, moves) {
  let S = newGame(opt), bad = -1;
  for (let i = 0; i < moves.length; i++) {
    const m = match(S, moves[i]);
    if (!m) { bad = i; break; }
    S = play(S, m);
  }
  return { S, bad };
}

/* --- бот --- */
function botMove(S, rnd) {
  rnd = rnd || Math.random;
  const p = S.turn, W = S.cfg.W;
  let moves = allLegal(S, p, { splits: true });
  if (S.tls.length < S.cfg.maxTL && rnd() < 0.35) {
    const past = [];
    eachPiece(S, p, false, (l, t, x, y) => {
      const h = headT(S, l);
      if (t === h || h - t > 6) return;
      for (const m of genFrom(S, l, t, x, y, [], false)) past.push(m);
    });
    for (let i = 0; i < 25 && past.length; i++) {
      const m = past.splice((rnd() * past.length) | 0, 1)[0];
      if (isLegal(S, m)) moves.push(m);
    }
  }
  if (!moves.length) return null;
  if (moves.length > 400) { for (let i = moves.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [moves[i], moves[j]] = [moves[j], moves[i]]; } moves = moves.slice(0, 400); }
  let best = null, bs = -1e9;
  for (const m of moves) {
    const src = bAt(S, m.f[0], m.f[1])[m.f[3] * W + m.f[2]];
    const tgt = bAt(S, m.to[0], m.to[1])[m.to[3] * W + m.to[2]];
    let sc = rnd() * 0.35;
    if (tgt) sc += VAL[ty(tgt)] * ((ty(tgt) === CT && qd(tgt) > 0) ? 0.5 : 1) * ((ty(src) === CT && qd(src) > 0) ? 0.5 : 1);
    if (m.pr) sc += VAL[m.pr] - 1;
    if (m.s2) sc -= 0.25;
    if (m.cs) sc += 0.6;
    const ns = apply(S, m, [0.4, 0.4]);
    const ev = ns.last;
    let dl = m.to[0], dt = m.to[1];
    if (ev.branch >= 0) { dl = ev.branch; dt = ns.tls[dl].start; sc -= 0.6; }
    else dt = headT(ns, dl);
    if (!m.s2 && ty(src) !== KG) {
      const mover = m.pr || ty(src);
      if (attacked(ns, dl, dt, m.to[2], m.to[3], p)) sc -= VAL[mover] * 0.9;
    }
    if (ty(src) === PN) sc += 0.08;
    for (const o of S.cfg.players) if (enemyActive(S, p, o) && inCheck(ns, o)) { sc += 0.7; break; }
    if (sc > bs) { bs = sc; best = m; }
  }
  return best;
}

function key(S) {
  let s = S.turn + '|' + S.alive.join(',') + '|';
  for (const tl of S.tls) { s += tl.start + ':' + (tl.parent ? tl.parent.join('.') : '-') + ':'; for (const b of tl.b) s += Array.prototype.join.call(b, ',') + ';'; s += '/'; }
  return s;
}

const API = { PN, KN, BI, RK, QU, KG, CT, VAL, ty, ow, mvd, qd, mk, MODES, newGame, bAt, headT, inb, attacked, checkList, inCheck,
  genFrom, legalFrom, allLegal, hasLegal, isLegal, isRandom, apply, play, match, replay, slim, rolls, botMove, key, nextP, aliveList, teammate, enemyActive };
if (typeof module !== 'undefined' && module.exports) module.exports = API; else root.MVC = API;
})(typeof window !== 'undefined' ? window : globalThis);
