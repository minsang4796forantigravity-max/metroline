import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const app = express();
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 8787;

// 도시 bbox(대략적) — 지도 정밀도보다 “커버 범위 + 성능” 우선
// bbox: [south, west, north, east]
const CITIES = {
  SEOUL:   { name: "서울",   bbox: [37.413, 126.734, 37.715, 127.269], center: [37.5665, 126.9780] },
  DAEJEON: { name: "대전",   bbox: [36.207, 127.277, 36.480, 127.540], center: [36.3504, 127.3845] },
  DAEGU:   { name: "대구",   bbox: [35.770, 128.440, 36.000, 128.780], center: [35.8722, 128.6014] },
  BUSAN:   { name: "부산",   bbox: [35.050, 128.860, 35.330, 129.310], center: [35.1796, 129.0756] },
  GWANGJU: { name: "광주",   bbox: [35.060, 126.760, 35.280, 127.020], center: [35.1595, 126.8526] },
  SUWON:   { name: "수원",   bbox: [37.200, 126.930, 37.330, 127.090], center: [37.2636, 127.0286] },
  CHEONAN: { name: "천안",   bbox: [36.750, 127.050, 36.890, 127.300], center: [36.8151, 127.1139] },
};

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const CACHE_DIR = path.join(process.cwd(), "cache");
if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });

function sha1(s) {
  return crypto.createHash("sha1").update(s).digest("hex");
}

// OpenStreetMap POI를 Overpass QL로 조회 (노드만; 성능 위해)
// “실제 유동인구”가 아니라 “활동지수 proxy”
// (POI 밀도는 현실 수요 분포의 거친 대체로 사용)
function buildOverpassQL(bbox) {
  const [s, w, n, e] = bbox;
  return `
[out:json][timeout:25];
(
  node["amenity"](${s},${w},${n},${e});
  node["shop"](${s},${w},${n},${e});
  node["leisure"](${s},${w},${n},${e});
  node["tourism"](${s},${w},${n},${e});
  node["public_transport"](${s},${w},${n},${e});
);
out;`;
}

async function postJSON(url, ql) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: new URLSearchParams({ data: ql }).toString(),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Overpass HTTP ${res.status}: ${t.slice(0, 200)}`);
  }
  return res.json();
}

// POI -> grid(0..100)
function poisToGrid(pois, bbox, N) {
  const [south, west, north, east] = bbox;
  const dlat = (north - south) / N;
  const dlon = (east - west) / N;

  const grid = Array.from({ length: N }, () => Array(N).fill(0));

  for (const p of pois) {
    const lat = p.lat, lon = p.lon;
    if (typeof lat !== "number" || typeof lon !== "number") continue;
    const r = Math.max(0, Math.min(N - 1, Math.floor((lat - south) / dlat)));
    const c = Math.max(0, Math.min(N - 1, Math.floor((lon - west) / dlon)));
    grid[r][c] += 1;
  }

  // robust normalize
  let max = 0;
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) max = Math.max(max, grid[r][c]);
  if (max <= 0) return grid;

  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      const v = grid[r][c] / max; // 0..1
      grid[r][c] = Math.round(100 * Math.pow(v, 0.6)); // 대비 강화
    }
  }
  return grid;
}

async function fetchWithCache(cityKey, gridN, force) {
  const city = CITIES[cityKey];
  if (!city) throw new Error("Unknown city");
  const ql = buildOverpassQL(city.bbox);

  const cacheKey = sha1(JSON.stringify({ cityKey, gridN, ql }));
  const cachePath = path.join(CACHE_DIR, `${cacheKey}.json`);

  if (!force && fs.existsSync(cachePath)) {
    return JSON.parse(fs.readFileSync(cachePath, "utf-8"));
  }

  let lastErr = null;
  for (const ep of OVERPASS_ENDPOINTS) {
    try {
      const data = await postJSON(ep, ql);
      const elements = Array.isArray(data.elements) ? data.elements : [];
      const pois = elements
        .filter((el) => typeof el.lat === "number" && typeof el.lon === "number")
        .map((el) => ({ lat: el.lat, lon: el.lon }));
      const grid = poisToGrid(pois, city.bbox, gridN);

      const payload = {
        ts: Date.now(),
        endpoint: ep,
        poisCount: pois.length,
        gridN,
        grid,
      };
      fs.writeFileSync(cachePath, JSON.stringify(payload), "utf-8");
      return payload;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`Overpass failed: ${lastErr?.message ?? String(lastErr)}`);
}

app.get("/api/cities", (_req, res) => {
  res.json({ ok: true, cities: CITIES });
});

app.get("/api/demand/osm", async (req, res) => {
  try {
    const city = String(req.query.city || "DAEJEON").toUpperCase();
    const gridN = Math.max(10, Math.min(120, Number(req.query.gridN || 40)));
    const force = String(req.query.force || "0") === "1";

    const payload = await fetchWithCache(city, gridN, force);

    res.json({
      ok: true,
      source: {
        name: "OpenStreetMap POI density (Overpass API) — activity proxy, not measured foot traffic",
        license: "ODbL 1.0",
        endpointUsed: payload.endpoint,
      },
      meta: {
        city,
        gridN,
        poisCount: payload.poisCount,
        cachedAt: payload.ts,
      },
      grid: payload.grid,
      bbox: CITIES[city].bbox,
      center: CITIES[city].center,
    });
  } catch (e) {
    res.status(500).json({ ok: false, error: e?.message ?? String(e) });
  }
});

app.listen(PORT, () => {
  console.log(`Server: http://localhost:${PORT}`);
});
