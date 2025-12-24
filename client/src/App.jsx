import React, { useEffect, useMemo, useRef, useState } from "react";
import OptimizerWorker from "./worker/optimizer.worker?worker";
import { CITIES } from "./lib/cities";
import { clamp, makeGrid, gridStats, colorFor, deepCopyGrid } from "./lib/grid";

const PRESET_LEVELS = [
  { key: "LOW",  label: "낮음",  value: 20, chip: "#EEF3FF" },
  { key: "MID",  label: "중간",  value: 55, chip: "#A8D4FF" },
  { key: "HIGH", label: "높음", value: 90, chip: "#2F6BFF" },
];

export default function App() {
  const [cityKey, setCityKey] = useState("DAEJEON");
  const [gridN, setGridN] = useState(40);

  const [grid, setGrid] = useState(() => makeGrid(40, 0));
  const [editedMask, setEditedMask] = useState(() => makeGrid(40, 0));

  const [editOn, setEditOn] = useState(true);
  const [brush, setBrush] = useState(2);
  const [preset, setPreset] = useState("HIGH");
  const [manualValue, setManualValue] = useState(80);
  const [useManual, setUseManual] = useState(false);

  const [kLines, setKLines] = useState(3);
  const [coverageRadius, setCoverageRadius] = useState(3);
  const [stationEvery, setStationEvery] = useState(4);

  const [alphaDist, setAlphaDist] = useState(1.0);
  const [gammaReward, setGammaReward] = useState(1.0);
  const [overlapPenalty, setOverlapPenalty] = useState(0.8);

  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState(false);
  const [sourceMeta, setSourceMeta] = useState(null);

  const canvasRef = useRef(null);
  const overlayRef = useRef(null);
  const isDrawingRef = useRef(false);
  const lastCellRef = useRef(null);

  const workerRef = useRef(null);
  useEffect(() => {
    const w = new OptimizerWorker();
    workerRef.current = w;
    w.onmessage = (ev) => {
      const msg = ev.data;
      if (msg?.type === "result") {
        setLines(msg.lines);
        setBusy(false);
      }
      if (msg?.type === "error") {
        console.error(msg.error);
        alert(msg.error);
        setBusy(false);
      }
    };
    return () => w.terminate();
  }, []);

  async function loadOSMDemand({ force = false } = {}) {
    setBusy(true);
    setLines([]);
    try {
      const res = await fetch(`/api/demand/osm?city=${cityKey}&gridN=${gridN}&force=${force ? 1 : 0}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "Failed to load demand");
      setGrid(json.grid);
      setEditedMask(makeGrid(gridN, 0));
      setSourceMeta({
        ...json.source,
        city: json.meta.city,
        gridN: json.meta.gridN,
        poisCount: json.meta.poisCount,
        cachedAt: json.meta.cachedAt,
      });
    } catch (e) {
      alert(String(e.message || e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    setGrid(makeGrid(gridN, 0));
    setEditedMask(makeGrid(gridN, 0));
    setLines([]);
    loadOSMDemand({ force: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityKey, gridN]);

  const presetValue = useMemo(() => {
    const p = PRESET_LEVELS.find((x) => x.key === preset) || PRESET_LEVELS[2];
    return p.value;
  }, [preset]);

  const paintValue = useMemo(() => (useManual ? manualValue : presetValue), [useManual, manualValue, presetValue]);

  function canvasSizePx() {
    const cellPx = Math.max(7, Math.min(14, Math.floor(480 / gridN)));
    return { cellPx, w: cellPx * gridN, h: cellPx * gridN };
  }

  function rcFromXY(x, y, cellPx) {
    const c = Math.floor(x / cellPx);
    const r = Math.floor(y / cellPx);
    return { r: clamp(r, 0, gridN - 1), c: clamp(c, 0, gridN - 1) };
  }

  function applyBrush(r0, c0, value) {
    setGrid((prev) => {
      const next = deepCopyGrid(prev);
      const maskNext = deepCopyGrid(editedMask);

      const rad = brush;
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          const r = r0 + dr;
          const c = c0 + dc;
          if (r < 0 || r >= gridN || c < 0 || c >= gridN) continue;
          const dist = Math.sqrt(dr * dr + dc * dc);
          if (dist > rad) continue;
          const infl = 1 - dist / (rad + 1e-9);
          const v = clamp(Math.round(value * infl), 0, 100);
          next[r][c] = Math.max(next[r][c], v);
          maskNext[r][c] = 1;
        }
      }
      setEditedMask(maskNext);
      return next;
    });
    setLines([]);
  }

  function onPointerDown(ev) {
    if (!editOn) return;
    isDrawingRef.current = true;
    lastCellRef.current = null;
    onPointerMove(ev);
  }

  function onPointerUp() {
    isDrawingRef.current = false;
    lastCellRef.current = null;
  }

  function onPointerMove(ev) {
    if (!editOn || !isDrawingRef.current) return;
    const rect = overlayRef.current.getBoundingClientRect();
    const { cellPx } = canvasSizePx();
    const x = ev.clientX - rect.left;
    const y = ev.clientY - rect.top;
    const { r, c } = rcFromXY(x, y, cellPx);
    const k = `${r},${c}`;
    if (lastCellRef.current === k) return;
    lastCellRef.current = k;
    applyBrush(r, c, paintValue);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    if (!canvas || !overlay) return;

    const { cellPx, w, h } = canvasSizePx();
    canvas.width = w;
    canvas.height = h;
    overlay.width = w;
    overlay.height = h;

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    for (let r = 0; r < gridN; r++) {
      for (let c = 0; c < gridN; c++) {
        const v = grid[r][c];
        ctx.fillStyle = colorFor(v);
        ctx.fillRect(c * cellPx, r * cellPx, cellPx, cellPx);
      }
    }

    ctx.strokeStyle = "rgba(0,0,0,0.06)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= gridN; i++) {
      ctx.beginPath();
      ctx.moveTo(0, i * cellPx);
      ctx.lineTo(w, i * cellPx);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(i * cellPx, 0);
      ctx.lineTo(i * cellPx, h);
      ctx.stroke();
    }

    const octx = overlay.getContext("2d");
    octx.clearRect(0, 0, w, h);

    const lineColors = ["#C9322C", "#7C3AED", "#059669", "#2563EB", "#D97706", "#DB2777", "#0EA5E9", "#111827"];

    lines.forEach((ln, idx) => {
      const col = lineColors[idx % lineColors.length];
      octx.strokeStyle = col;
      octx.lineWidth = 4;
      octx.lineJoin = "round";
      octx.lineCap = "round";

      const path = ln.path || [];
      if (path.length >= 2) {
        octx.beginPath();
        for (let i = 0; i < path.length; i++) {
          const p = path[i];
          const x = (p.c + 0.5) * cellPx;
          const y = (p.r + 0.5) * cellPx;
          if (i === 0) octx.moveTo(x, y);
          else octx.lineTo(x, y);
        }
        octx.stroke();
      }

      (ln.stations || []).forEach((s) => {
        const x = (s.c + 0.5) * cellPx;
        const y = (s.r + 0.5) * cellPx;
        octx.fillStyle = "white";
        octx.strokeStyle = col;
        octx.lineWidth = 2;
        octx.beginPath();
        octx.arc(x, y, 5, 0, Math.PI * 2);
        octx.fill();
        octx.stroke();
      });
    });
  }, [grid, gridN, lines]);

  function runOptimize() {
    if (busy) return;
    setBusy(true);
    setLines([]);
    workerRef.current.postMessage({
      type: "run",
      payload: {
        grid,
        gridN,
        kLines,
        coverageRadius,
        stationEvery,
        alphaDist,
        gammaReward,
        overlapPenalty,
      }
    });
  }

  function resetToOSM() { loadOSMDemand({ force: false }); }
  function forceReloadOSM() { loadOSMDemand({ force: true }); }

  const stats = useMemo(() => {
    const s = gridStats(grid);
    const totalStations = lines.reduce((acc, ln) => acc + (ln.stations?.length || 0), 0);
    const totalLen = lines.reduce((acc, ln) => acc + (ln.lengthKm || 0), 0);
    const avgCovered = lines.length
      ? (lines.reduce((acc, ln) => acc + (ln.coveredScore || 0), 0) / lines.length).toFixed(1)
      : "0.0";
    return { ...s, totalStations, totalLen: totalLen.toFixed(1), avgCovered };
  }, [grid, lines]);

  const presetChip = (key) => (PRESET_LEVELS.find((p) => p.key === key) || PRESET_LEVELS[0]).chip;

  return (
    <div className="page">
      <div className="shell">
        <header className="header">
          <div>
            <h1>도시 격자 기반 지하철 노선 설계 (실데이터 Proxy + 사용자 편집 + K노선)</h1>
            <p className="sub">
              데이터: OpenStreetMap POI → Overpass API → 격자 밀도화. (ODbL 1.0) / POI 밀도는 “활동지수 proxy”입니다.
            </p>
          </div>
          <div className="header-actions">
            <button className="btn ghost" onClick={() => setEditOn((v) => !v)}>
              {editOn ? "편집 ON" : "편집 OFF"}
            </button>
            <button className="btn" onClick={runOptimize} disabled={busy}>
              ▶ 최적 노선 계산
            </button>
          </div>
        </header>

        <div className="grid2">
          <section className="panel">
            <div className="panel-title">
              <span>유동인구(활동지수) 히트맵 + 노선</span>
              <div className="legend">
                <div className="legend-block">
                  <span className="legend-title">유동인구 지수:</span>
                  <div className="chip" style={{ background: "#EEF3FF" }} /> 낮음
                  <div className="chip" style={{ background: "#A8D4FF" }} /> 중간
                  <div className="chip" style={{ background: "#2F6BFF" }} /> 높음
                </div>
                <div className="legend-block">
                  <span className="linechip" /> 지하철 노선
                  <span className="stationchip" /> 역
                </div>
              </div>
            </div>

            <div className="canvasWrap">
              <canvas ref={canvasRef} className="baseCanvas" />
              <canvas
                ref={overlayRef}
                className={`overlayCanvas ${editOn ? "crosshair" : ""}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={onPointerUp}
              />
            </div>

            <div className="panel-foot">
              <div className="hint">
                {editOn ? <>클릭/드래그로 수요를 보정한 뒤 “최적 노선 계산”을 누르세요.</> : <>편집 OFF 상태입니다.</>}
              </div>
            </div>
          </section>

          <section className="side">
            <div className="card">
              <div className="card-title">기본 설정</div>

              <label className="field">
                <span>도시</span>
                <select value={cityKey} onChange={(e) => setCityKey(e.target.value)}>
                  {Object.keys(CITIES).map((k) => (
                    <option key={k} value={k}>{CITIES[k].name}</option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>격자 크기</span>
                <select value={gridN} onChange={(e) => setGridN(Number(e.target.value))}>
                  {[20, 30, 40, 50, 60, 80].map((n) => (
                    <option key={n} value={n}>{n} × {n}</option>
                  ))}
                </select>
              </label>

              <div className="row">
                <button className="btn" onClick={resetToOSM} disabled={busy}>↻ 데이터 재생성(캐시)</button>
                <button className="btn ghost" onClick={forceReloadOSM} disabled={busy}>Overpass 강제 재조회</button>
              </div>

              <div className="meta">
                {sourceMeta ? (
                  <>
                    <div className="metaRow"><span>출처</span><span>OSM POI / Overpass</span></div>
                    <div className="metaRow"><span>POI 수</span><span>{sourceMeta.poisCount.toLocaleString()}</span></div>
                    <div className="metaRow"><span>라이선스</span><span>{sourceMeta.license}</span></div>
                  </>
                ) : (
                  <div className="muted">데이터 로딩 중…</div>
                )}
              </div>
            </div>

            <div className="card">
              <div className="card-title">편집(유동인구 보정)</div>

              <div className="toggleRow">
                <span className="muted">편집 모드</span>
                <button className={`pill ${editOn ? "on" : ""}`} onClick={() => setEditOn((v) => !v)}>
                  {editOn ? "ON" : "OFF"}
                </button>
              </div>

              <div className="field">
                <span>브러시 반경</span>
                <input type="range" min={1} max={6} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
                <div className="subrow"><span className="muted">1</span><span className="muted">{brush}</span><span className="muted">6</span></div>
              </div>

              <div className="field">
                <span>지수 선택</span>
                <div className="radioRow">
                  {PRESET_LEVELS.map((p) => (
                    <button
                      key={p.key}
                      className={`radioBtn ${preset === p.key && !useManual ? "active" : ""}`}
                      onClick={() => { setUseManual(false); setPreset(p.key); }}
                    >
                      <span className="dot" style={{ background: p.chip }} />
                      {p.label}
                    </button>
                  ))}
                  <button className={`radioBtn ${useManual ? "active" : ""}`} onClick={() => setUseManual(true)}>
                    수동
                  </button>
                </div>
              </div>

              {useManual && (
                <div className="field">
                  <span>수동 값</span>
                  <input type="range" min={0} max={100} value={manualValue} onChange={(e) => setManualValue(Number(e.target.value))} />
                  <div className="subrow"><span className="muted">0</span><span className="muted">{manualValue}</span><span className="muted">100</span></div>
                </div>
              )}

              <div className="row">
                <button
                  className="btn ghost"
                  onClick={() => {
                    setGrid(makeGrid(gridN, 0));
                    setEditedMask(makeGrid(gridN, 0));
                    setLines([]);
                  }}
                  disabled={busy}
                >
                  그리드 초기화(0)
                </button>
              </div>

              <div className="meta">
                <div className="metaRow">
                  <span>선택 지수</span>
                  <span className="badge" style={{ background: presetChip(useManual ? "MID" : preset) }}>
                    {paintValue}
                  </span>
                </div>
                <div className="metaRow">
                  <span>편집된 칸</span>
                  <span>{editedMask.flat().reduce((a, b) => a + (b ? 1 : 0), 0).toLocaleString()}</span>
                </div>
              </div>
            </div>

            <div className="card">
              <div className="card-title">최적화 설정 (K 노선)</div>

              <label className="field">
                <span>노선 수 K</span>
                <input type="number" min={1} max={8} value={kLines} onChange={(e) => setKLines(Number(e.target.value))} />
              </label>

              <div className="field">
                <span>커버 반경(칸)</span>
                <input type="range" min={1} max={8} value={coverageRadius} onChange={(e) => setCoverageRadius(Number(e.target.value))} />
                <div className="subrow"><span className="muted">1</span><span className="muted">{coverageRadius}</span><span className="muted">8</span></div>
              </div>

              <div className="field">
                <span>역 간격(칸)</span>
                <input type="range" min={1} max={12} value={stationEvery} onChange={(e) => setStationEvery(Number(e.target.value))} />
                <div className="subrow"><span className="muted">1</span><span className="muted">{stationEvery}</span><span className="muted">12</span></div>
              </div>

              <div className="field">
                <span>거리 비용 α</span>
                <input type="range" min={0.2} max={3.0} step={0.1} value={alphaDist} onChange={(e) => setAlphaDist(Number(e.target.value))} />
                <div className="subrow"><span className="muted">0.2</span><span className="muted">{alphaDist.toFixed(1)}</span><span className="muted">3.0</span></div>
              </div>

              <div className="field">
                <span>수요 보상 γ</span>
                <input type="range" min={0.0} max={3.0} step={0.1} value={gammaReward} onChange={(e) => setGammaReward(Number(e.target.value))} />
                <div className="subrow"><span className="muted">0.0</span><span className="muted">{gammaReward.toFixed(1)}</span><span className="muted">3.0</span></div>
              </div>

              <div className="field">
                <span>중복 패널티</span>
                <input type="range" min={0.0} max={3.0} step={0.1} value={overlapPenalty} onChange={(e) => setOverlapPenalty(Number(e.target.value))} />
                <div className="subrow"><span className="muted">0.0</span><span className="muted">{overlapPenalty.toFixed(1)}</span><span className="muted">3.0</span></div>
              </div>

              <button className="btn primary" onClick={runOptimize} disabled={busy}>
                {busy ? "계산 중…" : "▶ 최적 노선 계산"}
              </button>
            </div>

            <div className="card gradient">
              <div className="card-title">노선 통계</div>
              <div className="statRow"><span>정차역 수</span><strong>{stats.totalStations}개</strong></div>
              <div className="statRow"><span>총 노선 길이(추정)</span><strong>{stats.totalLen}km</strong></div>
              <div className="statRow"><span>평균 커버 수요</span><strong>{stats.avgCovered}</strong></div>
              <div className="small muted">
                그리드 한 칸을 약 0.5km로 근사(시각화용). 실제 스케일은 bbox/투영에 따라 달라질 수 있음.
              </div>
            </div>
          </section>
        </div>

        <footer className="footer">
          <div className="footnote">
            출처: OpenStreetMap(ODbL) + Overpass API 기반 POI 밀도. “측정 유동인구”가 아니라 활동지수 proxy.
          </div>
        </footer>
      </div>
    </div>
  );
}
