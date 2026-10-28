// Usage: node scripts/build-osm-trace.cjs <overpass relation.json> <circuit id> <out.json>
// Rebuilds a circuit's centreline from its OpenStreetMap relation (type=circuit, ways tagged
// highway=raceway), which is drawn along the actual streets. OSM relations are rarely one clean
// loop (pit exits branch off, some ways are split), so the ways are not chained directly: the
// current survey (circuitData.ts) is walked every 2 m and each step is matched to the nearest
// OSM segment running the same way; the matched segments, in lap order, give the vertex chain.
// The loop is then rotated to start at the relation's start-finish node.
// Overpass query: relation(<id>); out geom;
// Data © OpenStreetMap contributors, ODbL.
const fs = require('fs');
const path = require('path');
const [src, id, out] = process.argv.slice(2);
const osm = JSON.parse(fs.readFileSync(src, 'utf8'));
const rel = osm.elements.find((e) => e.type === 'relation');

const data = fs.readFileSync(path.join(__dirname, '../src/world/circuitData.ts'), 'utf8');
const m = data.match(new RegExp(`id: '${id}'[\\s\\S]*?origin: \\[([^\\]]*)\\],[\\s\\S]*?pts: \\[([^\\]]*)\\]`));
const [lon0, lat0] = m[1].split(',').map(Number);
const guide = m[2].split(',').map(Number);
const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
const local = (p) => [(p.lon - lon0) * kx, -(p.lat - lat0) * kz];
const round = (v) => Math.round(v * 10) / 10;

// OSM segments of the track proper.
const segs = [];
for (const mb of rel.members) {
  if (mb.type !== 'way' || mb.role !== '' || !mb.geometry) continue;
  const p = mb.geometry.map(local);
  for (let i = 0; i + 1 < p.length; i++) segs.push({ a: p[i], b: p[i + 1], key: `${mb.ref}:${i}` });
}

// Walk the survey every 2 m, matching each step to an OSM segment in the same direction.
const chain = [];
const visited = new Set();
const n = guide.length / 2;
for (let k = 0; k < n; k++) {
  const ax = guide[2 * k], az = guide[2 * k + 1];
  const bx = guide[(2 * k + 2) % guide.length], bz = guide[(2 * k + 3) % guide.length];
  const L = Math.hypot(bx - ax, bz - az);
  for (let t = 0; t < L; t += 2) {
    const x = ax + ((bx - ax) * t) / L, z = az + ((bz - az) * t) / L;
    const fx = (bx - ax) / L, fz = (bz - az) / L;
    let best = 25, pick = null;
    for (const s of segs) {
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
      const sl = Math.hypot(dx, dz) || 1;
      const cos = (dx * fx + dz * fz) / sl;
      if (Math.abs(cos) < 0.6) continue;
      const u = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / (sl * sl)));
      const d = Math.hypot(s.a[0] + dx * u - x, s.a[1] + dz * u - z);
      if (d < best) [best, pick] = [d, { s, fwd: cos > 0 }];
    }
    if (!pick || visited.has(pick.s.key)) continue;
    visited.add(pick.s.key);
    const [p0, p1] = pick.fwd ? [pick.s.a, pick.s.b] : [pick.s.b, pick.s.a];
    for (const p of [p0, p1]) {
      const last = chain[chain.length - 1];
      if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) chain.push(p);
    }
  }
}
// Drop a closing duplicate.
if (Math.hypot(chain[0][0] - chain[chain.length - 1][0], chain[0][1] - chain[chain.length - 1][1]) < 0.5) chain.pop();

// Start at the start-finish node: insert its projection and rotate the loop there.
const sfm = rel.members.find((mb) => mb.role === 'start-finish');
const sf = local(sfm);
let bi = 0, bp = null, bd = Infinity;
for (let i = 0; i < chain.length; i++) {
  const a = chain[i], b = chain[(i + 1) % chain.length];
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const u = Math.max(0, Math.min(1, ((sf[0] - a[0]) * dx + (sf[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  const p = [a[0] + dx * u, a[1] + dz * u];
  const d = Math.hypot(p[0] - sf[0], p[1] - sf[1]);
  if (d < bd) [bd, bi, bp] = [d, i, p];
}
const loop = [bp, ...chain.slice(bi + 1), ...chain.slice(0, bi + 1)].filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.5);
let length = 0;
for (let i = 0; i < loop.length; i++) {
  const b = loop[(i + 1) % loop.length];
  length += Math.hypot(b[0] - loop[i][0], b[1] - loop[i][1]);
}


fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify({ source: 'OpenStreetMap relation ' + rel.id + ' (© OpenStreetMap contributors, ODbL)', pts: loop.flat().map(round) }));
console.log(`${loop.length} points, ${Math.round(length)} m (official ${rel.tags.length}), start line ${bd.toFixed(1)} m from the chain, ${visited.size}/${segs.length} segments used`);
