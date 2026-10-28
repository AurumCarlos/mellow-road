// Usage: node scripts/build-osm-trace.cjs <overpass.json> <circuit id> <out.json>
// Rebuilds a circuit's centreline from OpenStreetMap, where the track is drawn along the actual
// tarmac (ways tagged highway=raceway, often grouped in a type=circuit relation). The raceways
// around a circuit are rarely one clean loop (pit lanes, alternative layouts, split ways), so they
// are not chained directly: the current survey (circuitData.ts) is walked every 2 m and each step
// is matched to the nearest raceway segment running the same way; the matched segments, in lap
// order, give the vertex chain. The loop starts at a relation's start-finish node when one lies
// near the surveyed start, else where the survey starts.
// The result is checked (length against the official one, distance to the survey, no doubling
// back, coverage); a trace that fails is not written and the circuit keeps its survey.
// Input: scripts/fetch-osm-tracks.cjs (raceways + relations around the circuit), or for one
// relation: (relation(<id>);); out geom;
// Data © OpenStreetMap contributors, ODbL.
const fs = require('fs');
const path = require('path');
const [src, id, out] = process.argv.slice(2);
const osm = JSON.parse(fs.readFileSync(src, 'utf8'));

const data = fs.readFileSync(path.join(__dirname, '../src/world/circuitData.ts'), 'utf8');
const m = data.match(new RegExp(`id: '${id}'[\\s\\S]*?length: (\\d+)[\\s\\S]*?origin: \\[([^\\]]*)\\],[\\s\\S]*?pts: \\[([^\\]]*)\\]`));
const official = Number(m[1]);
const [lon0, lat0] = m[2].split(',').map(Number);
const guide = m[3].split(',').map(Number);
const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
const local = (p) => [(p.lon - lon0) * kx, -(p.lat - lat0) * kz];
const round = (v) => Math.round(v * 10) / 10;
const PIT = /pit|stand|box|garage|paddock|service/i;

// Raceway ways of the track proper (pit lanes and the like left out), from the ways themselves
// and from any circuit relation's members.
const ways = new Map();
for (const e of osm.elements) {
  if (e.type === 'way' && e.geometry && e.tags?.highway === 'raceway' && !PIT.test(e.tags.name || '') && !PIT.test(e.tags.raceway || '') && !e.tags.service) ways.set(e.id, { geometry: e.geometry, tags: e.tags });
}
const relations = osm.elements.filter((e) => e.type === 'relation');
for (const r of relations) {
  for (const mb of r.members || []) if (mb.type === 'way' && mb.role === '' && mb.geometry && !ways.has(mb.ref)) ways.set(mb.ref, { geometry: mb.geometry, tags: {} });
}
const segs = [];
for (const [wid, w] of ways) {
  const p = w.geometry.map(local);
  for (let i = 0; i + 1 < p.length; i++) segs.push({ a: p[i], b: p[i + 1], key: `${wid}:${i}`, way: wid });
}

// Walk the survey every 2 m, matching each step to a segment in the same direction.
const chain = [];
const visited = new Set();
const usedWays = new Set();
const n = guide.length / 2;
let steps = 0, matched = 0;
for (let k = 0; k < n; k++) {
  const ax = guide[2 * k], az = guide[2 * k + 1];
  const bx = guide[(2 * k + 2) % guide.length], bz = guide[(2 * k + 3) % guide.length];
  const L = Math.hypot(bx - ax, bz - az);
  for (let t = 0; t < L; t += 2) {
    steps++;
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
    if (!pick) continue;
    matched++;
    if (visited.has(pick.s.key)) continue;
    visited.add(pick.s.key);
    usedWays.add(pick.s.way);
    const [p0, p1] = pick.fwd ? [pick.s.a, pick.s.b] : [pick.s.b, pick.s.a];
    for (const p of [p0, p1]) {
      const last = chain[chain.length - 1];
      if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) chain.push(p);
    }
  }
}
const fail = (why) => {
  console.log(`${id}: kept the survey (${why})`);
  if (fs.existsSync(out)) fs.unlinkSync(out);
  process.exit(0);
};
if (chain.length < 10) fail('no raceway in OpenStreetMap');
if (Math.hypot(chain[0][0] - chain[chain.length - 1][0], chain[0][1] - chain[chain.length - 1][1]) < 0.5) chain.pop();

// Start: a relation's start-finish node near the surveyed start, else the surveyed start itself.
let sf = [guide[0], guide[1]];
let startFrom = 'survey';
for (const r of relations) {
  const node = (r.members || []).find((mb) => mb.role === 'start-finish' && mb.lat !== undefined);
  if (!node) continue;
  const p = local(node);
  if (Math.hypot(p[0] - guide[0], p[1] - guide[1]) < 500) [sf, startFrom] = [p, 'relation'];
}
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

// Checks.
let length = 0, reversal = 0, far = 0;
for (let i = 0; i < loop.length; i++) {
  const a = loop[i], b = loop[(i + 1) % loop.length], c = loop[(i + 2) % loop.length];
  length += Math.hypot(b[0] - a[0], b[1] - a[1]);
  const h1 = Math.atan2(b[0] - a[0], b[1] - a[1]), h2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
  let dh = Math.abs(h2 - h1);
  if (dh > Math.PI) dh = 2 * Math.PI - dh;
  reversal = Math.max(reversal, dh);
}
// Largest distance from the new loop (every ~5 m) to the survey.
for (let i = 0; i < loop.length; i++) {
  const a = loop[i], b = loop[(i + 1) % loop.length];
  const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (let t = 0; t <= L; t += 5) {
    const x = a[0] + ((b[0] - a[0]) * t) / (L || 1), z = a[1] + ((b[1] - a[1]) * t) / (L || 1);
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const gx = guide[2 * k], gz = guide[2 * k + 1], hx = guide[(2 * k + 2) % guide.length], hz = guide[(2 * k + 3) % guide.length];
      const dx = hx - gx, dz = hz - gz;
      const u = Math.max(0, Math.min(1, ((x - gx) * dx + (z - gz) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(gx + dx * u - x, gz + dz * u - z));
    }
    far = Math.max(far, best);
  }
}
const coverage = matched / steps;
const ratio = length / official;
const report = `${loop.length} points, ${Math.round(length)} m (official ${official}, ${((ratio - 1) * 100).toFixed(1)} %), coverage ${(coverage * 100).toFixed(0)} %, max ${far.toFixed(0)} m from the survey, sharpest turn ${((reversal * 180) / Math.PI).toFixed(0)}°, start from ${startFrom}`;
if (coverage < 0.92) fail(`only ${(coverage * 100).toFixed(0)} % of the lap mapped as raceway; ${report}`);
if (Math.abs(ratio - 1) > 0.05) fail(`length off; ${report}`);
if (far > 30) fail(`strays from the survey; ${report}`);
if (reversal > (100 * Math.PI) / 180) fail(`doubles back; ${report}`);

// Real width, where the raceways are tagged with one.
const widths = [...usedWays].map((w) => parseFloat(ways.get(w)?.tags?.width)).filter((w) => w >= 6 && w <= 25).sort((a, b) => a - b);
const width = widths.length ? widths[widths.length >> 1] : null;

fs.mkdirSync(path.dirname(out), { recursive: true });
const result = { source: 'OpenStreetMap raceways (© OpenStreetMap contributors, ODbL)', pts: loop.flat().map(round) };
if (width) result.width = width;
fs.writeFileSync(out, JSON.stringify(result));
console.log(`${id}: ${report}${width ? `, width ${width} m` : ''}`);
