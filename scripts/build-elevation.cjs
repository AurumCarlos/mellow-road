// Usage: node scripts/build-elevation.cjs <cache dir>/elev.json src/world/circuitElevation.ts
// Turns elev.json (fetch-elevation.cjs) into src/world/circuitElevation.ts.
const fs = require('fs');
const [src, out] = process.argv.slice(2);
const all = JSON.parse(fs.readFileSync(src, 'utf8'));

/** Replaces missing values by the nearest valid neighbour along the array. */
function fill(a) {
  const v = a.slice();
  for (let i = 0; i < v.length; i++) {
    if (Number.isFinite(v[i])) continue;
    for (let d = 1; d < v.length; d++) {
      const l = v[i - d], r = v[i + d];
      if (Number.isFinite(l)) { v[i] = l; break; }
      if (Number.isFinite(r)) { v[i] = r; break; }
    }
    if (!Number.isFinite(v[i])) v[i] = 0;
  }
  return v;
}

const detail = (d) =>
  d ? `    detail: { x0: ${d.x0}, z0: ${d.z0}, step: ${d.step}, nx: ${d.nx}, nz: ${d.nz}, grid: [${fill(d.h).map((v) => Math.round(v)).join(',')}] },\n` : '';

let s = `// Generated: DEM elevations (EU-DEM 25 m, else SRTM 30 m, via OpenTopoData) for each circuit.\n`;
s += `// Absolute metres above sea level, same local frame as circuitData.ts (x = east, z = south).\n\n`;
s += `export interface ElevationData {\n  /** Profile along the surveyed polyline, evenly spaced in arc length from its first point. */\n  track: number[];\n  /** Ground grid: h[j * nx + i] at (x0 + i·step, z0 + j·step). */\n  x0: number;\n  z0: number;\n  step: number;\n  nx: number;\n  nz: number;\n  grid: number[];\n  /** Finer grid close to the track (coastal circuits). */\n  detail?: { x0: number; z0: number; step: number; nx: number; nz: number; grid: number[] };\n}\n\n`;
s += `export const ELEVATION: Record<string, ElevationData> = {\n`;
for (const [id, e] of Object.entries(all)) {
  const track = fill(e.track).map((v) => Math.round(v * 10) / 10);
  const grid = fill(e.grid.h).map((v) => Math.round(v));
  const g = e.grid;
  s += `  '${id}': {\n    track: [${track.join(',')}],\n    x0: ${g.x0},\n    z0: ${g.z0},\n    step: ${g.step},\n    nx: ${g.nx},\n    nz: ${g.nz},\n    grid: [${grid.join(',')}],\n${detail(e.detail)}  },\n`;
}
s += `};\n`;
fs.writeFileSync(out, s);
console.log('wrote', Object.keys(all).length, 'circuits,', s.length, 'bytes');
