export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function makeGrid(N, fill = 0) {
  return Array.from({ length: N }, () => Array(N).fill(fill));
}

export function deepCopyGrid(g) {
  return g.map((row) => row.slice());
}

export function colorFor(v) {
  // 0..100 blue scale
  if (v <= 10) return "#F7FAFF";
  if (v <= 25) return "#E7F0FF";
  if (v <= 45) return "#BFD9FF";
  if (v <= 65) return "#7FB5FF";
  if (v <= 85) return "#3E8CFF";
  return "#1F5EFF";
}

export function gridStats(grid) {
  let sum = 0, nonzero = 0, mx = 0;
  for (const row of grid) {
    for (const v of row) {
      sum += v;
      if (v > 0) nonzero += 1;
      mx = Math.max(mx, v);
    }
  }
  return { sum, nonzero, mx };
}
