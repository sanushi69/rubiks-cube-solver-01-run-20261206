// Rubik's Cube solver — Kociemba two-phase algorithm, own implementation.
// main.ts: Node 22, no dependencies, no network, no clock reads.
// Determinism: every search is bounded by a NODE count, never by wall time,
// so two executions on the same set write byte-identical outputs.
// Budget: pruning tables are built once by BFS at startup; each cube is then
// solved by iterative-deepening two-phase search over six orientations
// (three axes x cube and its inverse), shortest solution found wins.
//
// Scoring reminder (RULES.txt): a solved cube earns 200 + 800*(par/moves)^2
// points, par = scramble length - 2 (14..16); 10 cubes, 60 s wall for the set.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MOVE_NAME = [];
for (let f = 0; f < 6; f++) for (const s of ['', '2', "'"]) MOVE_NAME.push(FACES[f] + s);
// Phase-2 moves only: U, U2, U', D, D2, D', R2, L2, F2, B2 (move numbers).
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ---------------------------------------------------------------- cube model
// The six face turns as cubie permutations / orientation changes (the task's
// own notation: generator/subject/cube.mjs in the kit; corners URF UFL ULB
// UBR DFR DLF DBL DRB, edges UR UF UL UB DR DF DL DB FR FL BL BR).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// A cube: cp/co (8 corners), ep/eo (12 edges). Plain arrays, mutated in place.
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Applies move number m (face*3 + power) to the cube, in place.
// Scratch buffers keep table building allocation-free.
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
function applyMove(c, m) {
  const face = BASIC[(m / 3) | 0];
  const times = (m % 3) + 1;
  for (let t = 0; t < times; t++) {
    for (let i = 0; i < 8; i++) { const s = face.cp[i]; _cp[i] = c.cp[s]; _co[i] = (c.co[s] + face.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { const s = face.ep[i]; _ep[i] = c.ep[s]; _eo[i] = (c.eo[s] + face.eo[i]) % 2; }
    for (let i = 0; i < 8; i++) { c.cp[i] = _cp[i]; c.co[i] = _co[i]; }
    for (let i = 0; i < 12; i++) { c.ep[i] = _ep[i]; c.eo[i] = _eo[i]; }
  }
  return c;
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j; c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

function invertCube(c) {
  const inv = solvedCube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
function invertMoves(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const m = moves[i], p = m % 3;
    out.push(m - p + (p === 0 ? 2 : p === 2 ? 0 : 1));
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
function Cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function twistEncode(co) {
  let v = 0;
  for (let i = 0; i < 7; i++) v = v * 3 + co[i];
  return v;
}
function twistDecode(v, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = v % 3; sum += co[i]; v = (v / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
}
function flipEncode(eo) {
  let v = 0;
  for (let i = 0; i < 11; i++) v = v * 2 + eo[i];
  return v;
}
function flipDecode(v, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = v % 2; sum += eo[i]; v = (v / 2) | 0; }
  eo[11] = sum % 2;
}
// Slice coordinate: which 4 of the 12 edge slots hold a slice edge
// (FR FL BL BR = ep values 8..11), ranked by combinadic. Solved = 494.
function sliceEncode(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  return Cnk(p[0], 1) + Cnk(p[1], 2) + Cnk(p[2], 3) + Cnk(p[3], 4);
}
function sliceDecode(v, slots) {
  let rem = v;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (Cnk(p + 1, k) <= rem) p++;
    slots[k - 1] = p;
    rem -= Cnk(p, k);
  }
}
const SLICE_SOLVED = 494;

function permEncode(p) {
  // Lehmer code of permutation p (length n).
  const n = p.length;
  let v = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    v += c * FACT[n - 1 - i];
  }
  return v;
}
function permDecode(v, n, p) {
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    let c = (v / f) | 0;
    v -= c * f;
    let k = -1;
    for (let j = 0; j < n; j++) if (!used[j]) { if (c === 0) { k = j; break; } c--; }
    used[k] = true;
    p[i] = k;
  }
}
function cpEncode(cp) { return permEncode(cp); }
function epUDEncode(ep) {
  // Lehmer code of the 8 U/D edges (ep values 0..7) over slots 0..7.
  const p = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permEncode(p);
}
function epSEncode(ep) {
  const p = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permEncode(p);
}

// ------------------------------------------------------- move + pruning tables
// All tables are built once at startup by direct application of the moves;
// nothing is read from disk, so the run is deterministic.
function buildCoordTables() {
  const co = new Array(8), eo = new Array(12), ep = new Array(12), cp = new Array(8);
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  for (let v = 0; v < 2187; v++) {
    twistDecode(v, co);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, m);
      twistMove[v * 18 + m] = twistEncode(c.co);
    }
  }
  for (let v = 0; v < 2048; v++) {
    flipDecode(v, eo);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo.slice() };
      applyMove(c, m);
      flipMove[v * 18 + m] = flipEncode(c.eo);
    }
  }
  const slots = new Array(4);
  for (let v = 0; v < 495; v++) {
    sliceDecode(v, slots);
    const set = new Set(slots);
    const ep0 = new Array(12);
    let si = 0, ui = 0;
    for (let i = 0; i < 12; i++) ep0[i] = set.has(i) ? 8 + si++ : ui++;
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep0.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, m);
      sliceMove[v * 18 + m] = sliceEncode(c.ep);
    }
  }
  // Phase-2 tables (10 moves only).
  const cpMove = new Uint16Array(40320 * 10);
  const epUDMove = new Uint16Array(40320 * 10);
  const epSMove = new Uint16Array(24 * 10);
  for (let v = 0; v < 40320; v++) {
    permDecode(v, 8, cp);
    for (let k = 0; k < 10; k++) {
      const c = { cp: cp.slice(), co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, P2_MOVES[k]);
      cpMove[v * 10 + k] = permEncode(c.cp);
    }
  }
  for (let v = 0; v < 40320; v++) {
    permDecode(v, 8, ep);
    for (let k = 0; k < 10; k++) {
      const e = ep.slice();
      for (let i = 8; i < 12; i++) e.push(8 + (i - 8));
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: e, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, P2_MOVES[k]);
      epUDMove[v * 10 + k] = epUDEncode(c.ep);
    }
  }
  for (let v = 0; v < 24; v++) {
    permDecode(v, 4, ep);
    for (let k = 0; k < 10; k++) {
      const e = [0, 1, 2, 3, 4, 5, 6, 7].concat(ep.map((x) => x + 8));
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: e, eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, P2_MOVES[k]);
      epSMove[v * 10 + k] = epSEncode(c.ep);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epUDMove, epSMove };
}

function bfsPrune(size, root, next) {
  // next(state) yields neighbour states; returns Int8Array of BFS distances.
  const dist = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let head = 0, tail = 0;
  dist[root] = 0;
  q[tail++] = root;
  while (head < tail) {
    const s = q[head++];
    const d = dist[s] + 1;
    for (const nb of next(s)) {
      if (dist[nb] < 0) { dist[nb] = d; q[tail++] = nb; }
    }
  }
  return dist;
}

function buildPruneTables(T) {
  const p1a = bfsPrune(2187 * 495, 0 * 495 + SLICE_SOLVED, (s) => {
    const tw = (s / 495) | 0, sl = s % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(T.twistMove[tw * 18 + m] * 495 + T.sliceMove[sl * 18 + m]);
    return out;
  });
  const p1b = bfsPrune(2048 * 495, 0 * 495 + SLICE_SOLVED, (s) => {
    const fl = (s / 495) | 0, sl = s % 495, out = [];
    for (let m = 0; m < 18; m++) out.push(T.flipMove[fl * 18 + m] * 495 + T.sliceMove[sl * 18 + m]);
    return out;
  });
  const p2a = bfsPrune(40320 * 24, 0, (s) => {
    const cp = (s / 24) | 0, es = s % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(T.cpMove[cp * 10 + k] * 24 + T.epSMove[es * 10 + k]);
    return out;
  });
  const p2b = bfsPrune(40320 * 24, 0, (s) => {
    const eu = (s / 24) | 0, es = s % 24, out = [];
    for (let k = 0; k < 10; k++) out.push(T.epUDMove[eu * 10 + k] * 24 + T.epSMove[es * 10 + k]);
    return out;
  });
  return { p1a, p1b, p2a, p2b };
}

// ------------------------------------------------------------------- search
// Node-count budgets (deterministic): no clock is ever read.
// Node rate on this machine is ~7M/s with move ordering, so a 15M-node cube
// budget is ~2 s per cube and the whole 10-cube set stays well inside the
// 60 s wall (the grader's sandbox is slower than this machine: keep the
// slowest execution at about a third of the wall).
const CUBE_NODE_BUDGET = 15000000;
const ENUM_NODE_CAP = 2000000;
const ENUM_MAX_STATES = 3000;
// Nodes a single phase-2 attempt may spend before giving up on that G1
// state and moving on to the next one (a bad G1 state must not eat the run).
const P2_ATTEMPT_CAP = 150000;
const MAX_D1 = 12;

class Solver {
  constructor(T, P) {
    this.T = T; this.P = P;
    this.nodes = 0;      // nodes spent in this run (the run's cap is this.limit)
    this.aborted = false;
    this.p1 = new Array(24); // phase-1 path (move numbers)
    this.p2 = new Array(24); // phase-2 path
    this.p2len = 0;      // length of the winning phase-2 path
    this.p2limit = 0;    // node cap of the current phase-2 attempt
    this.p2abort = false;// the current phase-2 attempt hit its own cap
    this.base = null;    // oriented cube being solved (for phase-2 coords)
    this.solution = null;
  }

  h1(tw, fl, sl) {
    const a = this.P.p1a[tw * 495 + sl], b = this.P.p1b[fl * 495 + sl];
    return a > b ? a : b;
  }
  h2(cp, eu, es) {
    const a = this.P.p2a[cp * 24 + es], b = this.P.p2b[eu * 24 + es];
    return a > b ? a : b;
  }

  // Phase-2 IDA*: solve the G1 cube (cp/eu/es coords) within maxDepth moves.
  // Child moves are tried best-first (lowest child heuristic first).
  dfs2(cp, eu, es, depth, maxDepth, prevFace) {
    this.nodes++;
    if (this.nodes > this.limit) { this.aborted = true; return false; }
    if (this.nodes > this.p2limit) { this.p2abort = true; return false; }
    if (cp === 0 && eu === 0 && es === 0) { this.p2len = depth; return true; }
    const h = this.h2(cp, eu, es);
    if (depth + h > maxDepth) return false;
    // Order the 10 phase-2 moves by child heuristic, ascending.
    const ord = [];
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      if (((m / 3) | 0) === prevFace) continue;
      const nc = this.T.cpMove[cp * 10 + k], ne = this.T.epUDMove[eu * 10 + k], ns = this.T.epSMove[es * 10 + k];
      ord.push([this.h2(nc, ne, ns), k, nc, ne, ns]);
    }
    ord.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    for (const [, k, nc, ne, ns] of ord) {
      this.p2[depth] = P2_MOVES[k];
      if (this.dfs2(nc, ne, ns, depth + 1, maxDepth, (P2_MOVES[k] / 3) | 0)) return true;
      if (this.aborted || this.p2abort) return false;
    }
    return false;
  }

  // Phase-1 DFS to maxD1; at every G1 state, try phase 2 with the rest.
  // Child moves are tried best-first (lowest child heuristic first).
  dfs1(tw, fl, sl, depth, maxD1, maxTotal, prevFace) {
    this.nodes++;
    if (this.nodes > this.limit) { this.aborted = true; return false; }
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      const c = cloneCube(this.base);
      for (let i = 0; i < depth; i++) applyMove(c, this.p1[i]);
      this.p2abort = false;
      this.p2limit = this.nodes + P2_ATTEMPT_CAP;
      if (this.dfs2(cpEncode(c.cp), epUDEncode(c.ep), epSEncode(c.ep), 0, maxTotal - depth, -1)) {
        this.solution = this.p1.slice(0, depth).concat(this.p2.slice(0, this.p2len));
        return true;
      }
      // A phase-2 attempt that hit its own cap (or failed) just means this
      // G1 state is not the one: keep searching phase 1 deeper.
      this.p2abort = false;
      if (this.aborted) return false;
    }
    if (depth >= maxD1) return false;
    const h = this.h1(tw, fl, sl);
    if (h > maxTotal - depth || h > maxD1 - depth) return false;
    // Order the 18 moves by child heuristic, ascending.
    const ord = [];
    for (let m = 0; m < 18; m++) {
      if (((m / 3) | 0) === prevFace) continue;
      const nt = this.T.twistMove[tw * 18 + m], nf = this.T.flipMove[fl * 18 + m], ns = this.T.sliceMove[sl * 18 + m];
      ord.push([this.h1(nt, nf, ns), m, nt, nf, ns]);
    }
    ord.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    for (const [, m, nt, nf, ns] of ord) {
      this.p1[depth] = m;
      if (this.dfs1(nt, nf, ns, depth + 1, maxD1, maxTotal, (m / 3) | 0)) return true;
      if (this.aborted) return false;
    }
    return false;
  }
}

// Phase-2-only search: solve a cube that is already in G1 (twist/flip/slice
// solved) within maxDepth phase-2 moves. Returns the move list, or null.
function solvePhase2(cube, T, P, maxDepth, cap) {
  const s = new Solver(T, P);
  s.limit = cap;
  s.base = cube;
  s.p2abort = false;
  s.p2limit = cap;
  const ok = s.dfs2(cpEncode(cube.cp), epUDEncode(cube.ep), epSEncode(cube.ep), 0, maxDepth, -1);
  return { moves: ok ? s.p2.slice(0, s.p2len) : null, nodes: s.nodes, aborted: s.aborted || s.p2abort };
}

// Enumerate phase-1 prefixes (DFS, best-first by child heuristic) up to
// depth maxD1, collecting the G1 states reached. Returns {states, nodes} with
// states as {path, d1, h2} sorted by (d1 + h2, d1).
function enumerateG1(cube, T, P, nodeCap, maxStates) {
  const states = [];
  let nodes = 0;
  const path = new Array(24);
  const h1v = (tw, fl, sl) => {
    const a = P.p1a[tw * 495 + sl], b = P.p1b[fl * 495 + sl];
    return a > b ? a : b;
  };
  const h2v = (cp, eu, es) => {
    const a = P.p2a[cp * 24 + es], b = P.p2b[eu * 24 + es];
    return a > b ? a : b;
  };
  function dfs(tw, fl, sl, depth, prevFace) {
    nodes++;
    if (nodes > nodeCap || states.length >= maxStates) return;
    if (tw === 0 && fl === 0 && sl === SLICE_SOLVED) {
      const c = cloneCube(cube);
      for (let i = 0; i < depth; i++) applyMove(c, path[i]);
      const cp = cpEncode(c.cp), eu = epUDEncode(c.ep), es = epSEncode(c.ep);
      states.push({ path: path.slice(0, depth), d1: depth, h2: h2v(cp, eu, es) });
    }
    if (depth >= MAX_D1) return;
    const h = h1v(tw, fl, sl);
    if (h > MAX_D1 - depth) return;
    const ord = [];
    for (let m = 0; m < 18; m++) {
      if (((m / 3) | 0) === prevFace) continue;
      const nt = T.twistMove[tw * 18 + m], nf = T.flipMove[fl * 18 + m], ns = T.sliceMove[sl * 18 + m];
      ord.push([h1v(nt, nf, ns), m, nt, nf, ns]);
    }
    ord.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    for (const [, m, nt, nf, ns] of ord) {
      path[depth] = m;
      dfs(nt, nf, ns, depth + 1, (m / 3) | 0);
      if (nodes > nodeCap || states.length >= maxStates) return;
    }
  }
  dfs(twistEncode(cube.co), flipEncode(cube.eo), sliceEncode(cube.ep), 0, -1);
  states.sort((a, b) => ((a.d1 + a.h2) - (b.d1 + b.h2)) || (a.d1 - b.d1));
  return { states, nodes };
}

// One (cube, maxTotal) search: returns the move list, or null.
function solveOriented(cube, T, P, maxTotal, cap) {
  const s = new Solver(T, P);
  s.limit = cap;
  s.base = cube;
  const tw = twistEncode(cube.co), fl = flipEncode(cube.eo), sl = sliceEncode(cube.ep);
  const found = s.dfs1(tw, fl, sl, 0, Math.min(MAX_D1, maxTotal), maxTotal, -1);
  return { moves: found ? s.solution : null, nodes: s.nodes, aborted: s.aborted };
}

// ---------------------------------------------------------------- rotations
// Whole-cube rotations, via 3D facelet geometry. A rotation permutes facelets
// and relabels colours so the rotated string still parses (centres match).
function faceletGeom(i) {
  const face = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return { p: [-1 + c, 1, -1 + r], n: [0, 1, 0] };   // U
    case 1: return { p: [1, 1 - r, 1 - c], n: [1, 0, 0] };   // R (col 0 is the F side)
    case 2: return { p: [-1 + c, 1 - r, 1], n: [0, 0, 1] };   // F
    case 3: return { p: [-1 + c, -1, 1 - r], n: [0, -1, 0] }; // D
    case 4: return { p: [-1, 1 - r, -1 + c], n: [-1, 0, 0] };  // L (col 0 is the B side)
    default: return { p: [1 - c, 1 - r, -1], n: [0, 0, -1] }; // B
  }
}
const GEOM = [];
for (let i = 0; i < 54; i++) GEOM.push(faceletGeom(i));
const GEOM_INDEX = new Map();
for (let i = 0; i < 54; i++) GEOM_INDEX.set(GEOM[i].p.join(',') + '|' + GEOM[i].n.join(','), i);

function makeRotation(rot) {
  // rot: [x,y,z] -> [x,y,z]. Returns {perm, pi} where perm maps a new facelet
  // index to the old one, and pi maps an old face index to its new face index.
  // The preimage of a vector v under rot is found by scanning the facelets.
  const pre = (v, key) => {
    for (let j = 0; j < 54; j++) if (rot(GEOM[j][key]).join(',') === v.join(',')) return GEOM[j][key];
    return null;
  };
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const op = pre(GEOM[i].p, 'p');
    const on = pre(GEOM[i].n, 'n');
    perm[i] = GEOM_INDEX.get(op.join(',') + '|' + on.join(','));
  }
  const pi = new Array(6);
  for (let fi = 0; fi < 6; fi++) {
    const rn = rot(GEOM[fi * 9 + 4].n);
    pi[fi] = (GEOM.findIndex((g) => g.n.join(',') === rn.join(',')) / 9) | 0;
  }
  return { perm, pi };
}
const ROT_X = makeRotation((v) => [v[0], -v[2], v[1]]);   // U -> F
const ROT_Z = makeRotation((v) => [-v[1], v[0], v[2]]);   // U -> L
const ROT_ID = makeRotation((v) => v.slice());

function rotateFacelets(s, R) {
  const moved = new Array(54);
  for (let i = 0; i < 54; i++) moved[i] = s[R.perm[i]];
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[i] = FACES[R.pi[FACES.indexOf(moved[i])]];
  return out.join('');
}
function unrotateMoves(moves, R) {
  const inv = new Array(6);
  for (let fIdx = 0; fIdx < 6; fIdx++) inv[R.pi[fIdx]] = fIdx;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// ------------------------------------------------------------------- driver
// Orientations: three axes x (cube, inverse).
function orientations(cube) {
  const list = [];
  const rots = [ROT_ID, ROT_X, ROT_Z];
  for (const R of rots) {
    const rc = cubeFromFacelets(rotateFacelets(cubeToFacelets(cube), R));
    if (rc === null) continue;
    list.push({ cube: rc, mapBack: (mv) => unrotateMoves(mv, R) });
    const ic = invertCube(rc);
    list.push({ cube: ic, mapBack: (mv) => invertMoves(unrotateMoves(mv, R)) });
  }
  return list;
}

function solveCube(cube, T, P) {
  let best = null;
  let spent = 0;
  const oris = orientations(cube);
  // Two-stage search per orientation: enumerate G1 states once, then run
  // phase 2 on the most promising ones, tightening the limit as better
  // solutions are found. This is far cheaper than re-searching phase 1 for
  // every total depth, and it finds the short solutions the T-loop misses.
  for (const o of oris) {
    if (best && best.length <= 17) break;
    if (spent >= CUBE_NODE_BUDGET) break;
    const enumCap = Math.min(ENUM_NODE_CAP, CUBE_NODE_BUDGET - spent);
    const { states, nodes } = enumerateG1(o.cube, T, P, enumCap, ENUM_MAX_STATES);
    spent += nodes;
    if (states.length === 0) continue;
    // Fallback: solve the first G1 state generously so a solution exists.
    const first = states[0];
    const fc = cloneCube(o.cube);
    applyMoves(fc, first.path);
    const fr = solvePhase2(fc, T, P, 22 - first.d1, Math.min(500000, Math.max(0, CUBE_NODE_BUDGET - spent)));
    spent += fr.nodes;
    if (fr.moves) {
      const mv = o.mapBack(first.path.concat(fr.moves));
      if (!best || mv.length < best.length) best = mv;
    }
    // Improve: try the most promising G1 states, shortest bound first.
    for (const st of states) {
      if (best && best.length <= 17) break;
      if (spent >= CUBE_NODE_BUDGET) break;
      const bound = st.d1 + st.h2;
      if (best && bound >= best.length) continue; // cannot beat the best
      if (!best && bound >= 22) continue;
      const limit = (best ? best.length - 1 : 21) - st.d1;
      if (limit < st.h2) continue;
      const gc = cloneCube(o.cube);
      applyMoves(gc, st.path);
      const cap = Math.min(150000, CUBE_NODE_BUDGET - spent);
      if (cap <= 0) break;
      const r = solvePhase2(gc, T, P, limit, cap);
      spent += r.nodes;
      if (r.moves) {
        const mv = o.mapBack(st.path.concat(r.moves));
        if (!best || mv.length < best.length) best = mv;
      }
    }
  }
  if (!best) {
    // Fallback: plain first-solution search at 22 (the baseline's behaviour).
    for (const o of oris) {
      if (spent >= CUBE_NODE_BUDGET) break;
      const cap = Math.min(800000, CUBE_NODE_BUDGET - spent);
      const r = solveOriented(o.cube, T, P, 22, cap);
      spent += r.nodes;
      if (r.moves) { best = o.mapBack(r.moves); break; }
    }
  }
  return best;
}

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const T = buildCoordTables();
  const P = buildPruneTables(T);
  const ids = readdirSync(I).sort();
  for (const id of ids) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube, T, P);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map((m) => MOVE_NAME[m]).join(' ') + '\n');
  }
}
// Run only when executed directly (node /bot/main.ts); importing this file
// from a test harness must not start the solver.
if (process.argv[1] && (process.argv[1] === 'main.ts' || process.argv[1].endsWith('/main.ts'))) main();
export { cubeFromFacelets, cubeToFacelets, applyMove, applyMoves, invertCube, invertMoves, twistEncode, twistDecode, flipEncode, flipDecode, sliceEncode, sliceDecode, permEncode, permDecode, buildCoordTables, buildPruneTables, solveOriented, solvePhase2, enumerateG1, solveCube, rotateFacelets, unrotateMoves, orientations, ROT_ID, ROT_X, ROT_Z, MOVE_NAME, SLICE_SOLVED };
