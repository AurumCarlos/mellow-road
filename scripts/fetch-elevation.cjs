// Usage: node scripts/fetch-elevation.cjs <f1-circuits.geojson> <cache dir>
// Fetches DEM elevations (OpenTopoData, EU-DEM 25 m then SRTM 30 m) for every circuit:
// a profile every ~20 m along the surveyed polyline, a 150 m grid around the circuit and,
// for coastal circuits, a 40 m grid close to the track.
// Resumable: results are cached per circuit in <dir>/elev.json.
const fs = require('fs');
const path = require('path');
const [src, outDir] = process.argv.slice(2);
const cachePath = outDir + '/elev.json';
const g = JSON.parse(fs.readFileSync(src, 'utf8'));
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, 'utf8')) : {};
const STEP = 20, GRID = 150, MARGIN = 1200;
// Coastal circuits also get a fine grid close to the track, so harbours and sea fronts show as water.
const DETAIL = ['mc-1929', 'az-2016', 'ae-2009', 'sg-2008', 'sa-2021', 'ru-2014', 'nl-1948', 'br-1977'];
const DETAIL_GRID = 40, DETAIL_MARGIN = 300;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function query(pts) {
  const out = [];
  for (let i = 0; i < pts.length; i += 100) {
    const chunk = pts.slice(i, i + 100);
    const url = 'https://api.opentopodata.org/v1/eudem25m,srtm30m?locations=' + chunk.map(([lat, lon]) => `${lat.toFixed(6)},${lon.toFixed(6)}`).join('|');
    for (let attempt = 0; ; attempt++) {
      await sleep(1100);
      const res = await fetch(url);
      if (res.ok) {
        const j = await res.json();
        for (const r of j.results) out.push(r.elevation === null ? NaN : Math.round(r.elevation * 10) / 10);
        break;
      }
      if (attempt > 6) throw new Error('HTTP ' + res.status);
      await sleep(5000 * (attempt + 1));
    }
  }
  return out;
}

(async () => {
  for (const f of g.features) {
    const id = f.properties.id;
    // A circuit rebuilt from OpenStreetMap (scripts/traces) needs its profile along that trace.
    const tracePath = path.join(__dirname, 'traces', id + '.json');
    const trace = fs.existsSync(tracePath) ? JSON.parse(fs.readFileSync(tracePath, 'utf8')) : null;
    const staleTrack = trace && cache[id] && cache[id].trackSource !== 'trace';
    if (cache[id] && !staleTrack && (cache[id].detail || !DETAIL.includes(id))) continue;
    let c = f.geometry.coordinates;
    const a = c[0], b = c[c.length - 1];
    if (a[0] === b[0] && a[1] === b[1]) c = c.slice(0, -1);
    const lat0 = (a[1] * Math.PI) / 180;
    const kx = 111320 * Math.cos(lat0), kz = 110540;
    let P = c.map((q) => [(q[0] - a[0]) * kx, -(q[1] - a[1]) * kz]);
    if (trace) {
      P = [];
      for (let i = 0; i < trace.pts.length; i += 2) P.push([trace.pts[i], trace.pts[i + 1]]);
    }
    const toLL = (x, z) => [a[1] - z / kz, a[0] + x / kx];
    // Profile: evenly spaced in arc length along the closed polyline, from point 0.
    const cum = [0];
    for (let i = 0; i < P.length; i++) {
      const j = (i + 1) % P.length;
      cum.push(cum[i] + Math.hypot(P[j][0] - P[i][0], P[j][1] - P[i][1]));
    }
    const L = cum[P.length];
    const K = Math.round(L / STEP);
    const prof = [];
    let s = 0;
    for (let k = 0; k < K; k++) {
      const t = (L * k) / K;
      while (cum[s + 1] < t) s++;
      const u = (t - cum[s]) / (cum[s + 1] - cum[s]);
      const j = (s + 1) % P.length;
      prof.push(toLL(P[s][0] + (P[j][0] - P[s][0]) * u, P[s][1] + (P[j][1] - P[s][1]) * u));
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of P) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
    x0 = Math.floor((x0 - MARGIN) / GRID) * GRID;
    z0 = Math.floor((z0 - MARGIN) / GRID) * GRID;
    const nx = Math.ceil((x1 + MARGIN - x0) / GRID) + 1;
    const nz = Math.ceil((z1 + MARGIN - z0) / GRID) + 1;
    const grid = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) grid.push(toLL(x0 + i * GRID, z0 + j * GRID));
    if (!cache[id]) {
      const track = await query(prof);
      const h = await query(grid);
      cache[id] = { track, grid: { x0, z0, step: GRID, nx, nz, h } };
    } else if (staleTrack) cache[id].track = await query(prof);
    if (trace) cache[id].trackSource = 'trace';
    if (DETAIL.includes(id) && !cache[id].detail) {
      const b = [x0 + MARGIN - DETAIL_MARGIN, z0 + MARGIN - DETAIL_MARGIN];
      const dx0 = Math.floor(b[0] / DETAIL_GRID) * DETAIL_GRID, dz0 = Math.floor(b[1] / DETAIL_GRID) * DETAIL_GRID;
      const dnx = Math.ceil((x1 + DETAIL_MARGIN - dx0) / DETAIL_GRID) + 1;
      const dnz = Math.ceil((z1 + DETAIL_MARGIN - dz0) / DETAIL_GRID) + 1;
      const pts = [];
      for (let j = 0; j < dnz; j++) for (let i = 0; i < dnx; i++) pts.push(toLL(dx0 + i * DETAIL_GRID, dz0 + j * DETAIL_GRID));
      cache[id].detail = { x0: dx0, z0: dz0, step: DETAIL_GRID, nx: dnx, nz: dnz, h: await query(pts) };
    }
    fs.writeFileSync(cachePath, JSON.stringify(cache));
    console.log(id, 'grid', nx + 'x' + nz, cache[id].detail ? 'detail ' + cache[id].detail.nx + 'x' + cache[id].detail.nz : '');
  }
  console.log('done');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
