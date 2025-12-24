function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function norm01(v) { return clamp(v / 100, 0, 1); }

function neighbors4(r, c, N) {
  const out = [];
  if (r > 0) out.push([r - 1, c]);
  if (r < N - 1) out.push([r + 1, c]);
  if (c > 0) out.push([r, c - 1]);
  if (c < N - 1) out.push([r, c + 1]);
  return out;
}

function manhattan(a, b) { return Math.abs(a.r - b.r) + Math.abs(a.c - b.c); }

function gridPathLenKm(path) {
  // 시각화용 근사: 1칸 이동 ~ 0.5km
  if (!path || path.length < 2) return 0;
  return 0.5 * (path.length - 1);
}

function pickTopCells(grid, N, count, minSep) {
  const flat = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const v = grid[r][c];
    if (v > 0) flat.push({ r, c, v });
  }
  flat.sort((a, b) => b.v - a.v);
  const sel = [];
  for (const cell of flat) {
    let ok = true;
    for (const s of sel) {
      if (Math.abs(s.r - cell.r) + Math.abs(s.c - cell.c) < minSep) { ok = false; break; }
    }
    if (ok) sel.push({ r: cell.r, c: cell.c });
    if (sel.length >= count) break;
  }
  return sel;
}

function coveredMaskFromPath(N, path, radius) {
  const mask = Array.from({ length: N }, () => Array(N).fill(false));
  for (const p of path) {
    for (let dr = -radius; dr <= radius; dr++) {
      for (let dc = -radius; dc <= radius; dc++) {
        const r = p.r + dr, c = p.c + dc;
        if (r < 0 || r >= N || c < 0 || c >= N) continue;
        if (Math.abs(dr) + Math.abs(dc) <= radius) mask[r][c] = true; // diamond
      }
    }
  }
  return mask;
}

function sumOnMask(grid, mask, N) {
  let s = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (mask[r][c]) s += grid[r][c];
  return s;
}

// A*: cost = alpha*dist - gamma*demand + overlap*occupied
function aStar(grid, N, start, goal, alphaDist, gammaReward, overlapPenalty, occupied) {
  const EPS = 1e-5;
  const h = (p) => alphaDist * manhattan(p, goal);
  const key = (p) => `${p.r},${p.c}`;

  const open = [];
  const g = new Map();
  const came = new Map();

  open.push({ ...start, f: h(start), g: 0 });
  g.set(key(start), 0);

  const popBest = () => {
    let bestIdx = 0;
    for (let i = 1; i < open.length; i++) if (open[i].f < open[bestIdx].f) bestIdx = i;
    return open.splice(bestIdx, 1)[0];
  };

  while (open.length) {
    const cur = popBest();
    if (cur.r === goal.r && cur.c === goal.c) {
      const path = [{ r: cur.r, c: cur.c }];
      let k = key(cur);
      while (came.has(k)) {
        k = came.get(k);
        const [r, c] = k.split(",").map(Number);
        path.push({ r, c });
      }
      path.reverse();
      return path;
    }

    const curK = key(cur);
    const curG = g.get(curK);

    for (const [nr, nc] of neighbors4(cur.r, cur.c, N)) {
      const demand = grid[nr][nc];
      const step = Math.max(
        EPS,
        alphaDist * 1.0 - gammaReward * norm01(demand) + overlapPenalty * occupied[nr][nc]
      );

      const nb = { r: nr, c: nc };
      const nbK = key(nb);
      const ng = curG + step;

      if (!g.has(nbK) || ng < g.get(nbK)) {
        g.set(nbK, ng);
        came.set(nbK, curK);
        open.push({ ...nb, g: ng, f: ng + h(nb) });
      }
    }
  }
  return [start, goal];
}

function sampleStations(path, every) {
  if (!path.length) return [];
  const out = [];
  for (let i = 0; i < path.length; i++) {
    if (i === 0 || i === path.length - 1 || (every > 0 && i % every === 0)) out.push(path[i]);
  }
  return out;
}

function optimizeKLines(grid, N, K, radius, stationEvery, alphaDist, gammaReward, overlapPenalty) {
  const work = grid.map((row) => row.slice());
  const occupied = Array.from({ length: N }, () => Array(N).fill(0));
  const lines = [];

  const candidates = pickTopCells(work, N, Math.min(250, N * 3), 3);
  if (candidates.length < 2) return lines;

  for (let k = 0; k < K; k++) {
    let start = null;
    for (const cand of candidates) {
      if (work[cand.r][cand.c] > 0) { start = cand; break; }
    }
    if (!start) break;

    let goal = candidates[1] || start;
    let bestScore = -Infinity;
    for (const cand of candidates.slice(1, 50)) {
      const dist = manhattan(start, cand);
      const score = dist * (0.5 + work[cand.r][cand.c] / 100);
      if (dist > 4 && score > bestScore) { bestScore = score; goal = cand; }
    }

    const path = aStar(work, N, start, goal, alphaDist, gammaReward, overlapPenalty, occupied);
    const mask = coveredMaskFromPath(N, path, radius);
    const covered = sumOnMask(work, mask, N);

    // diminish + occupancy
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      if (mask[r][c]) {
        occupied[r][c] += 1.0;
        work[r][c] = Math.floor(work[r][c] * 0.35);
      }
    }

    lines.push({
      path,
      stations: sampleStations(path, stationEvery),
      lengthKm: gridPathLenKm(path),
      coveredScore: covered,
    });
  }

  return lines;
}

self.onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg?.type === "run") {
      const p = msg.payload;
      const lines = optimizeKLines(
        p.grid,
        p.gridN,
        Math.max(1, Math.min(8, p.kLines)),
        Math.max(1, Math.min(10, p.coverageRadius)),
        Math.max(1, Math.min(20, p.stationEvery)),
        Number(p.alphaDist),
        Number(p.gammaReward),
        Number(p.overlapPenalty)
      );
      self.postMessage({ type: "result", lines });
    }
  } catch (e) {
    self.postMessage({ type: "error", error: e?.message ?? String(e) });
  }
};
