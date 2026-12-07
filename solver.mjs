// rubiks2: a Kociemba two-phase Rubik's Cube solver, written from scratch
// for the make.fun rubiks-cube-solver-01-run-20261206 competition.
//
// Cubie model: corner permutation/orientation + edge permutation/orientation.
// All move and pruning tables are built at startup by BFS over coordinates;
// no tables are shipped. The search is budgeted purely by node counts, so
// two runs produce byte-identical output: no clock, no randomness, no network.
//
// Search plan per cube:
//   1. Seed: shortest phase-1 path (to the G1 subgroup) + a phase-2 IDA*
//      completion, giving an initial solution and a tight target.
//   2. Several combined passes: a phase-1 depth-first search; at every G1
//      state reached it tries a phase-2 completion shorter than the best
//      solution so far. Passes differ in move order and phase-1 depth, so
//      each explores a different part of the tree. A proof cache remembers
//      G1 states already shown to have no short completion.
// Phase 2 orders its moves by the pruning-table lower bound of the child,
// which finds short completions much faster than a fixed order.

const FACES = 'URFDLB';

// ---- Cube model -----------------------------------------------------------
// Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB (0..7); edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR (0..11). The six quarter turns below
// are the competition's own move definitions (kit program/generator/subject/
// cube.mjs): cp/ep give, for each destination position, which cubie moves
// there; co/eo give the orientation added at that destination.
const QUARTER = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// State convention: applying move M to state S gives
//   newCp[i] = S.cp[M.cp[i]], newCo[i] = (S.co[M.cp[i]] + M.co[i]) % 3
// (and likewise for edges). Composing A then B means: first A, then B.
function compose(A, B) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = A.cp[B.cp[i]]; co[i] = (A.co[B.cp[i]] + B.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = A.ep[B.ep[i]]; eo[i] = (A.eo[B.ep[i]] + B.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

// The 18 moves: move m = face*3 + power, power 0 quarter, 1 half, 2 counter.
export const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = QUARTER[f];
  const h = compose(q, q);
  MOVES.push(q, h, compose(h, q));
}
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const moveFace = (m) => (m / 3) | 0;
// Phase-2 moves (the G1 subgroup generators): U,U2,U',D,D2,D',R2,L2,F2,B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2_SET = new Set(P2);

// ---- Facelet string <-> cubie state ---------------------------------------
// Facelet indices (0-based, faces U,R,F,D,L,B x 9) of each cubie, Kociemba order.
const at = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_AT = [
  [at('U', 9), at('R', 1), at('F', 3)], [at('U', 7), at('F', 1), at('L', 3)],
  [at('U', 1), at('L', 1), at('B', 3)], [at('U', 3), at('B', 1), at('R', 3)],
  [at('D', 3), at('F', 9), at('R', 7)], [at('D', 1), at('L', 9), at('F', 7)],
  [at('D', 7), at('B', 9), at('L', 7)], [at('D', 9), at('R', 9), at('B', 7)],
];
const EDGE_AT = [
  [at('U', 6), at('R', 2)], [at('U', 8), at('F', 2)], [at('U', 4), at('L', 2)], [at('U', 2), at('B', 2)],
  [at('D', 6), at('R', 8)], [at('D', 2), at('F', 8)], [at('D', 4), at('L', 8)], [at('D', 8), at('B', 8)],
  [at('F', 6), at('R', 4)], [at('F', 4), at('L', 6)], [at('B', 6), at('L', 4)], [at('B', 4), at('R', 6)],
];
const CORNER_COL = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COL = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_AT[i][ori]] !== 'U' && s[CORNER_AT[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const j = CORNER_COL.findIndex((cc) =>
      cc[0] === s[CORNER_AT[i][ori]] &&
      cc[1] === s[CORNER_AT[i][(ori + 1) % 3]] &&
      cc[2] === s[CORNER_AT[i][(ori + 2) % 3]]);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_AT[i][0]], b = s[EDGE_AT[i][1]];
    let j = EDGE_COL.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COL.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

export function applyMoves(state, moves) {
  const cp = state.cp.slice(), co = state.co.slice(), ep = state.ep.slice(), eo = state.eo.slice();
  for (const m of moves) {
    const M = MOVES[m];
    const ocp = cp.slice(), oco = co.slice(), oep = ep.slice(), oeo = eo.slice();
    for (let i = 0; i < 8; i++) { cp[i] = ocp[M.cp[i]]; co[i] = (oco[M.cp[i]] + M.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = oep[M.ep[i]]; eo[i] = (oeo[M.ep[i]] + M.eo[i]) % 2; }
  }
  return { cp, co, ep, eo };
}

export function isSolved(st) {
  for (let i = 0; i < 8; i++) if (st.cp[i] !== i || st.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (st.ep[i] !== i || st.eo[i] !== 0) return false;
  return true;
}

// ---- Coordinates ----------------------------------------------------------
// twist: corner orientation as a base-3 number over the first 7 corners
// (0..2186). flip: edge orientation as bits over the first 11 edges
// (0..2047). slice: which 4 of the 12 edge positions hold a UD-slice edge,
// as a combination rank (0..494). cp: corner permutation rank (0..40319).
// ep: permutation rank of the 8 non-slice edges (0..40319). sp: permutation
// rank of the 4 slice edges across the slice positions (0..23).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM[n] = [];
  for (let k = 0; k <= 4; k++) BINOM[n][k] = (k > n) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k];
}

function permRank(arr) {
  const n = arr.length;
  let r = 0;
  const used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let v = 0; v < arr[i]; v++) if (!used[v]) smaller++;
    r += smaller * FACT[n - 1 - i];
    used[arr[i]] = true;
  }
  return r;
}
function permUnrank(rank, n, out) {
  const avail = [];
  for (let v = 0; v < n; v++) avail.push(v);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const k = (rank / f) | 0;
    rank -= k * f;
    out[i] = avail.splice(k, 1)[0];
  }
  return out;
}
function twistOf(co) { let t = 0, p = 1; for (let i = 0; i < 7; i++) { t += co[i] * p; p *= 3; } return t; }
function twistDecode(t, co) { let s = 0; for (let i = 0; i < 7; i++) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; } co[7] = (3 - (s % 3)) % 3; }
function flipOf(eo) { let t = 0, p = 1; for (let i = 0; i < 11; i++) { t += eo[i] * p; p *= 2; } return t; }
function flipDecode(t, eo) { let s = 0; for (let i = 0; i < 11; i++) { eo[i] = t & 1; s += eo[i]; t >>= 1; } eo[11] = s % 2; }
function sliceOf(ep) {
  let r = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { r += BINOM[i][k + 1]; k++; }
  return r;
}
function sliceDecode(idx, isSlice) {
  let r = idx;
  for (let k = 4; k >= 1; k--) {
    let p = k - 1;
    while (p + 1 <= 11 && BINOM[p + 1][k] <= r) p++;
    isSlice[p] = true;
    r -= BINOM[p][k];
  }
}
function slicePermOf(ep) {
  const s = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) s.push(ep[i] - 8);
  return permRank(s);
}
function coordsOf(st) {
  return {
    twist: twistOf(st.co), flip: flipOf(st.eo), slice: sliceOf(st.ep),
    cp: permRank(st.cp), ep: permRank(st.ep.slice(0, 8)), sp: slicePermOf(st.ep),
  };
}

// ---- Move tables (built at runtime) ---------------------------------------
// The solved state's slice rank is 494 (slice edges already in the slice in
// solved order), not 0; pruning BFS must start from there.
export const SLICE_SOLVED = 494;

function buildMoveTables() {
  const co = new Array(8), eo = new Array(12), isSlice = new Array(12);
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    twistDecode(t, co);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = (co[M.cp[i]] + M.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let t = 0; t < 2048; t++) {
    flipDecode(t, eo);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const ne = new Array(12);
      for (let i = 0; i < 12; i++) ne[i] = (eo[M.ep[i]] + M.eo[i]) % 2;
      flipMove[t * 18 + m] = flipOf(ne);
    }
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    isSlice.fill(false);
    sliceDecode(s, isSlice);
    for (let m = 0; m < 18; m++) {
      const M = MOVES[m];
      const ep = new Array(12);
      for (let i = 0; i < 12; i++) ep[i] = isSlice[M.ep[i]] ? 8 : 0;
      sliceMove[s * 18 + m] = sliceOf(ep);
    }
  }
  // Phase-2 tables over the 10 G1 moves.
  const cpMove = new Uint16Array(40320 * 10);
  const cpArr = new Array(8);
  for (let c = 0; c < 40320; c++) {
    permUnrank(c, 8, cpArr);
    for (let j = 0; j < 10; j++) {
      const M = MOVES[P2[j]];
      const nc = new Array(8);
      for (let i = 0; i < 8; i++) nc[i] = cpArr[M.cp[i]];
      cpMove[c * 10 + j] = permRank(nc);
    }
  }
  const epMove = new Uint16Array(40320 * 10);
  const epArr = new Array(8);
  for (let e = 0; e < 40320; e++) {
    permUnrank(e, 8, epArr);
    for (let j = 0; j < 10; j++) {
      const M = MOVES[P2[j]];
      const ne = new Array(8);
      for (let i = 0; i < 8; i++) ne[i] = epArr[M.ep[i]];
      epMove[e * 10 + j] = permRank(ne);
    }
  }
  // Slice permutation: slice cubies sit in edge positions 8..11.
  const spMove = new Uint8Array(24 * 10);
  const sArr = new Array(4);
  for (let s = 0; s < 24; s++) {
    permUnrank(s, 4, sArr);
    for (let j = 0; j < 10; j++) {
      const M = MOVES[P2[j]];
      const ns = new Array(4);
      for (let k = 0; k < 4; k++) ns[k] = sArr[M.ep[8 + k] - 8];
      spMove[s * 10 + j] = permRank(ns);
    }
  }
  return { twistMove, flipMove, sliceMove, cpMove, epMove, spMove };
}

// ---- Pruning tables: BFS distance over a pair of coordinates --------------
function buildPrune(nA, moveA, nMoves, nB, moveB, startIdx = 0) {
  const N = nA * nB;
  const dist = new Uint8Array(N).fill(255);
  const queue = new Int32Array(N);
  let head = 0, tail = 0;
  dist[startIdx] = 0;
  queue[tail++] = startIdx;
  while (head < tail) {
    const idx = queue[head++];
    const d = dist[idx];
    const a = (idx / nB) | 0, b = idx % nB;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ni = moveA[baseA + m] * nB + moveB[baseB + m];
      if (dist[ni] === 255) { dist[ni] = d + 1; queue[tail++] = ni; }
    }
  }
  return dist;
}

export function buildTables() {
  const T = buildMoveTables();
  return {
    ...T,
    // Phase 1: distance to G1 (twist 0, flip 0, slice solved).
    pruneSliceTwist: buildPrune(495, T.sliceMove, 18, 2187, T.twistMove, SLICE_SOLVED * 2187),
    pruneSliceFlip: buildPrune(495, T.sliceMove, 18, 2048, T.flipMove, SLICE_SOLVED * 2048),
    pruneTwistFlip: buildPrune(2187, T.twistMove, 18, 2048, T.flipMove, 0),
    // Phase 2: distance to solved inside G1.
    pruneCpSlice: buildPrune(40320, T.cpMove, 10, 24, T.spMove),
    pruneEpSlice: buildPrune(40320, T.epMove, 10, 24, T.spMove),
  };
}

// ---- Search ----------------------------------------------------------------
class BudgetOut extends Error {}
class CallOut extends Error {}

// Orders used by the combined passes. Different orders walk different parts
// of the phase-1 tree, so later passes find solutions the first pass missed.
const ORDERS = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17],
  [9, 10, 11, 12, 13, 14, 15, 16, 17, 0, 1, 2, 3, 4, 5, 6, 7, 8],
  [17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
  [3, 4, 5, 0, 1, 2, 6, 7, 8, 15, 16, 17, 12, 13, 14, 9, 10, 11],
];

export function solveCube(facelets, tables, opts = {}) {
  const start = fromFacelets(facelets.trim());
  if (!start) return null;
  const c0 = coordsOf(start);
  const { twistMove, flipMove, sliceMove, cpMove, epMove, spMove,
    pruneSliceTwist, pruneSliceFlip, pruneTwistFlip, pruneCpSlice, pruneEpSlice } = tables;

  const p1LB = (tw, fl, sl) => Math.max(
    pruneSliceTwist[sl * 2187 + tw],
    pruneSliceFlip[sl * 2048 + fl],
    pruneTwistFlip[tw * 2048 + fl]);
  const p2LB = (cp, ep, sp) => Math.max(pruneCpSlice[cp * 24 + sp], pruneEpSlice[ep * 24 + sp]);

  let nodes = 0;        // nodes spent in the current budget window
  let nodeLimit = 0;    // current window's cap
  let totalNodes = 0;
  let best = null;
  let bestLen = Infinity;
  // Stop searching a cube once it is this short: par is at most 16, so a
  // 16-move solution already scores 1000 on a par-16 cube and at least 812
  // on a par-14 one; further shortening is worth little against the wall.
  const FLOOR = opts.floor ?? 16;

  // Canonical move pruning: moves on opposite faces commute (U with D, R
  // with L, F with B), so a sequence with an opposite-face pair in either
  // order reaches the same state. Only one order is explored (the larger
  // face index second), and same-face neighbours are skipped outright:
  // every state reachable in d moves still has a canonical sequence of
  // at most d moves, so nothing is lost and the tree shrinks a lot.
  const nextFaceOk = (f, prevFace) =>
    f !== prevFace && !(prevFace >= 0 && (f + 3) % 6 === prevFace && f < prevFace);

  // Phase-2 IDA*: shortest completion of a G1 state within maxDepth.
  // Moves are tried in ascending order of the child's lower bound (ties by
  // move index, so the order is deterministic); this finds short
  // completions far faster than a fixed move order. callCap bounds the
  // nodes spent on this one call; exceeding it aborts with capped=true.
  function solveP2(cp, ep, sp, maxDepth, callCap) {
    const startNodes = nodes;
    const path = new Array(30);
    // One scratch list per depth: at most one call is active at a given
    // depth, so children can rank moves here without allocating.
    const scratch = [];
    for (let d = 0; d <= 30; d++) scratch.push([]);
    function dfs(c, e, s, depth, prevFace, lbHere) {
      if (++nodes - startNodes > callCap || nodes > nodeLimit) throw new CallOut();
      if (c === 0 && e === 0 && s === 0) return true;
      if (depth === 0) return false;
      if (lbHere > depth) return false;
      // Rank the 10 moves by the child's lower bound (ties by move index,
      // so the order is deterministic); this finds short completions far
      // faster than a fixed move order. The child's bound is passed down,
      // so it is never recomputed.
      const kids = scratch[depth];
      kids.length = 0;
      for (let j = 0; j < 10; j++) {
        if (!nextFaceOk(moveFace(P2[j]), prevFace)) continue;
        const nc = cpMove[c * 10 + j], ne = epMove[e * 10 + j], ns = spMove[s * 10 + j];
        kids.push([p2LB(nc, ne, ns), j, nc, ne, ns]);
      }
      kids.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
      for (let k = 0; k < kids.length; k++) {
        const [lb, j, nc, ne, ns] = kids[k];
        if (lb > depth - 1) continue;
        path[30 - depth] = P2[j];
        if (dfs(nc, ne, ns, depth - 1, moveFace(P2[j]), lb)) return true;
      }
      return false;
    }
    const lb = p2LB(cp, ep, sp);
    for (let d = lb; d <= maxDepth; d++) {
      try {
        if (dfs(cp, ep, sp, d, -1, lb)) return { moves: path.slice(30 - d, 30), capped: false };
      } catch (e) {
        if (e instanceof CallOut) return { moves: null, capped: true };
        throw e;
      }
    }
    return { moves: null, capped: false };
  }

  // Phase-1: first solution at exactly `depth` (plain DFS, fixed order).
  function findP1(tw, fl, sl, depth) {
    const path = new Array(depth);
    function dfs(t, f, s, d, prevFace) {
      if (++nodes > nodeLimit) throw new BudgetOut();
      if (d === 0) return t === 0 && f === 0 && s === SLICE_SOLVED;
      if (p1LB(t, f, s) > d) return false;
      for (let m = 0; m < 18; m++) {
        if (!nextFaceOk(moveFace(m), prevFace)) continue;
        const nt = twistMove[t * 18 + m], nf = flipMove[f * 18 + m], ns = sliceMove[s * 18 + m];
        path[depth - d] = m;
        if (dfs(nt, nf, ns, d - 1, moveFace(m))) return true;
      }
      return false;
    }
    return dfs(tw, fl, sl, depth, -1) ? path.slice() : null;
  }

  // Proof cache: G1 states already shown to have no phase-2 completion
  // within a given depth are not re-proven. Keyed by (cp, ep, sp); the value
  // is the largest depth proven. Cap-aborted calls prove nothing and are
  // not cached.
  const proven = new Map();
  const stats = { p2Calls: 0, p2Capped: 0, p2Found: 0, p2Proven: 0, g1Nodes: 0 };
  function tryP2(p1path, maxTotal, callCap) {
    const g1 = applyMoves(start, p1path);
    const gc = coordsOf(g1);
    const maxD2 = maxTotal - p1path.length;
    const key = (gc.cp * 40320 + gc.ep) * 24 + gc.sp;
    const already = proven.get(key);
    if (already !== undefined && already >= maxD2) return null;
    stats.p2Calls++;
    const r = solveP2(gc.cp, gc.ep, gc.sp, maxD2, callCap);
    if (r.moves) stats.p2Found++;
    else if (r.capped) stats.p2Capped++;
    else { stats.p2Proven++; if (already === undefined || maxD2 > already) proven.set(key, maxD2); }
    return r.moves ? p1path.concat(r.moves) : null;
  }

  // Seed: the shortest phase-1 path plus a generous phase-2, to get a
  // solution (and a tight target) cheaply before the combined search.
  try {
    nodeLimit = 1000000;
    nodes = 0;
    const lb1 = p1LB(c0.twist, c0.flip, c0.slice);
    for (let d = lb1; d <= 12; d++) {
      const p1 = findP1(c0.twist, c0.flip, c0.slice, d);
      if (p1) {
        const sol = tryP2(p1, 24, 200000);
        if (sol) { best = sol; bestLen = sol.length; }
        break;
      }
    }
  } catch (e) { if (!(e instanceof BudgetOut)) throw e; }
  totalNodes += nodes;

  // Combined passes: phase-1 DFS; at every G1 node, try a phase-2
  // completion shorter than the best so far. A G1 node reached by a
  // phase-2 move from a G1 parent is skipped: its completion can be no
  // shorter than its parent's.
  const passes = opts.passes ?? [
    { order: ORDERS[0], p1Max: 12, nodeLimit: 20000000, p2Cap: 5000 },
    { order: ORDERS[0], p1Max: 13, nodeLimit: 10000000, p2Cap: 5000 },
    { order: ORDERS[1], p1Max: 13, nodeLimit: 10000000, p2Cap: 5000 },
    { order: ORDERS[2], p1Max: 13, nodeLimit: 10000000, p2Cap: 5000 },
  ];
  for (const pass of passes) {
    if (bestLen <= FLOOR) break;
    nodeLimit = pass.nodeLimit;
    nodes = 0;
    const P1MAX = pass.p1Max;
    const P2CAP = pass.p2Cap;
    const ORDER = pass.order;
    const path = new Array(P1MAX);
    const dfsP1 = (t, f, s, depthLeft, depthSoFar, prevFace, prevWasP2) => {
      if (++nodes > nodeLimit) throw new BudgetOut();
      const inG1 = t === 0 && f === 0 && s === SLICE_SOLVED;
      if (inG1) stats.g1Nodes++;
      if (inG1 && !prevWasP2) {
        const target = bestLen === Infinity ? 23 : bestLen - 1;
        if (target >= depthSoFar) {
          const sol = tryP2(path.slice(0, depthSoFar), target, P2CAP);
          if (sol && sol.length < bestLen) { best = sol; bestLen = sol.length; }
        }
      }
      if (depthLeft === 0) return;
      if (p1LB(t, f, s) > depthLeft) return;
      if (bestLen !== Infinity && depthSoFar + 1 >= bestLen) return;
      for (const m of ORDER) {
        if (!nextFaceOk(moveFace(m), prevFace)) continue;
        const nt = twistMove[t * 18 + m], nf = flipMove[f * 18 + m], ns = sliceMove[s * 18 + m];
        path[depthSoFar] = m;
        dfsP1(nt, nf, ns, depthLeft - 1, depthSoFar + 1, moveFace(m), inG1 && P2_SET.has(m));
      }
    };
    try {
      dfsP1(c0.twist, c0.flip, c0.slice, P1MAX, 0, -1, false);
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
    }
    totalNodes += nodes;
    if (opts.log) opts.log('pass', { p1Max: P1MAX, nodes, limit: pass.nodeLimit, completed: nodes < pass.nodeLimit, bestLen });
  }

  // Safety net: if nothing was found, retry the seed with a wider phase-2.
  if (!best) {
    try {
      nodeLimit = 10000000;
      nodes = 0;
      const lb1 = p1LB(c0.twist, c0.flip, c0.slice);
      for (let d = lb1; d <= 14 && !best; d++) {
        const p1 = findP1(c0.twist, c0.flip, c0.slice, d);
        if (p1) best = tryP2(p1, 26, 400000);
      }
    } catch { /* keep null */ }
    totalNodes += nodes;
  }
  return { moves: best, nodes: totalNodes, stats };
}

export function solveToString(facelets, tables, opts) {
  const r = solveCube(facelets, tables, opts);
  if (!r || !r.moves) return { text: '', moves: null, nodes: r ? r.nodes : 0 };
  return { text: r.moves.map(moveName).join(' '), moves: r.moves, nodes: r.nodes };
}
