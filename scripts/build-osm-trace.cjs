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
const segsOf = (ids) => {
  const out = [];
  for (const wid of ids) {
    const p = ways.get(wid).geometry.map(local);
    for (let i = 0; i + 1 < p.length; i++) out.push({ a: p[i], b: p[i + 1], key: `${wid}:${i}`, way: wid });
  }
  return out;
};

// Walk the survey every 2 m and snap each step onto the nearest raceway segment running the same
// way, keeping to the same way unless another is clearly (5 m) closer: where alternative layouts
// or duplicated ways run side by side, the line must not hop between them. The snapped points
// follow the lap in order, so the result can never double back; where two consecutive snaps fall
// on adjacent segments, the OSM vertex between them is kept so corners keep their shape.
const n = guide.length / 2;
function match(segs) {
  const chain = [];
  const usedWays = new Set();
  let steps = 0, matched = 0;
  let prev = null;
  const push = (p) => {
    const last = chain[chain.length - 1];
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) chain.push(p);
  };
  for (let k = 0; k < n; k++) {
    const ax = guide[2 * k], az = guide[2 * k + 1];
    const bx = guide[(2 * k + 2) % guide.length], bz = guide[(2 * k + 3) % guide.length];
    const L = Math.hypot(bx - ax, bz - az);
    for (let t = 0; t < L; t += 2) {
      steps++;
      const x = ax + ((bx - ax) * t) / L, z = az + ((bz - az) * t) / L;
      const fx = (bx - ax) / L, fz = (bz - az) / L;
      let best = null, onPrev = null;
      for (const s of segs) {
        const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1];
        const sl = Math.hypot(dx, dz) || 1;
        const cos = (dx * fx + dz * fz) / sl;
        if (Math.abs(cos) < 0.6) continue;
        const u = Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / (sl * sl)));
        const d = Math.hypot(s.a[0] + dx * u - x, s.a[1] + dz * u - z);
        if (d > 25) continue;
        const hit = { s, d, p: [s.a[0] + dx * u, s.a[1] + dz * u] };
        if (!best || d < best.d) best = hit;
        if (prev && s.way === prev.s.way && (!onPrev || d < onPrev.d)) onPrev = hit;
      }
      const pick = onPrev && best && onPrev.d <= best.d + 5 ? onPrev : best;
      if (!pick) continue;
      matched++;
      usedWays.add(pick.s.way);
      // Moving onto the next segment of the same way: keep the vertex they share.
      if (prev && prev.s !== pick.s) {
        for (const v of [prev.s.a, prev.s.b]) {
          if ([pick.s.a, pick.s.b].some((w) => Math.hypot(w[0] - v[0], w[1] - v[1]) < 0.01)) push(v);
        }
      }
      push(pick.p);
      prev = pick;
    }
  }
  return { chain, usedWays, coverage: matched / steps };
}

// First against every raceway around; then, if one circuit relation holds most of the matched
// ways, again against that relation's ways alone (when they cover the lap), so the trace follows
// one layout and does not stray onto another drawn alongside (Bahrain's Outer and Oval circuits).
let matching = match(segsOf([...ways.keys()]));
let layout = null;
let bestShare = 0;
for (const r of relations) {
  const ids = (r.members || []).filter((mb) => mb.type === 'way' && mb.role === '' && ways.has(mb.ref)).map((mb) => mb.ref);
  const share = ids.filter((w) => matching.usedWays.has(w)).length;
  if (share > bestShare) [bestShare, layout] = [share, { r, ids }];
}
if (layout) {
  const only = match(segsOf(layout.ids));
  if (only.coverage >= 0.98) matching = only;
  else layout = null;
}
const { chain, usedWays } = matching;
const coverage = matching.coverage;
const fail = (why) => {
  console.log(`${id}: kept the survey (${why})`);
  if (fs.existsSync(out)) fs.unlinkSync(out);
  process.exit(0);
};
if (chain.length < 10) fail('no raceway in OpenStreetMap');
if (Math.hypot(chain[0][0] - chain[chain.length - 1][0], chain[0][1] - chain[chain.length - 1][1]) < 0.5) chain.pop();

// Start: the start-finish node of the relation sharing the most ways with the matched lap (the
// right layout when several are mapped), if near the surveyed start; else the surveyed start.
let sf = [guide[0], guide[1]];
let startFrom = 'survey';
let bestShared = 0;
for (const r of relations) {
  const node = (r.members || []).find((mb) => mb.role === 'start-finish' && mb.lat !== undefined);
  if (!node) continue;
  const p = local(node);
  const shared = (r.members || []).filter((mb) => mb.type === 'way' && usedWays.has(mb.ref)).length;
  if (shared > bestShared && Math.hypot(p[0] - guide[0], p[1] - guide[1]) < 500) [sf, startFrom, bestShared] = [p, 'relation ' + (r.tags?.name ?? r.id), shared];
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
let loop = [bp, ...chain.slice(bi + 1), ...chain.slice(0, bi + 1)].filter((p, i, a) => i === 0 || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.5);

// Flatten wobbles: where the line strays from the chord between its neighbours ±12 m away by
// less than a metre, or by less than 2.5 m with no net change of direction, it goes back on the chord. A real corner bends much further
// over the same distance (a 30 m radius already gives 2.4 m), so only survey jitter and small
// hops between side-by-side ways go.
for (let pass = 0; pass < 3; pass++) {
  const m = loop.length;
  const cum = [0];
  for (let i = 1; i <= m; i++) cum.push(cum[i - 1] + Math.hypot(loop[i % m][0] - loop[i - 1][0], loop[i % m][1] - loop[i - 1][1]));
  const total = cum[m];
  const next = loop.map((p) => p.slice());
  for (let i = 1; i < m; i++) {
    let j = i, k = i;
    while (cum[i] - cum[j] < 12 && j > i - m) j--;
    while (cum[k] - cum[i] < 12 && k < i + m) k++;
    const a = loop[((j % m) + m) % m], b = loop[k % m];
    if (cum[i] - (j < 0 ? cum[j + m] - total : cum[j]) > 40) continue;
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L2 = dx * dx + dz * dz || 1;
    const t = ((loop[i][0] - a[0]) * dx + (loop[i][1] - a[1]) * dz) / L2;
    const px = a[0] + dx * t, pz = a[1] + dz * t;
    // Up to 1 m always; up to 2.5 m when the line leaves the window in the direction it came in
    // (a sideways jog, not a corner). Real chicanes shift the car well over 3 m.
    const dev = Math.hypot(loop[i][0] - px, loop[i][1] - pz);
    const a2 = loop[((j + 1) % m + m) % m], b2 = loop[((k - 1) % m + m) % m];
    let net = Math.atan2(b[0] - b2[0], b[1] - b2[1]) - Math.atan2(a2[0] - a[0], a2[1] - a[1]);
    net = Math.abs(Math.atan2(Math.sin(net), Math.cos(net)));
    if (dev < 1 || (dev < 2.5 && net < (8 * Math.PI) / 180)) next[i] = [px, pz];
  }
  loop = next;
}

// Remove spikes: a point the line reaches and immediately turns back from (a snap jittering
// either side of an OSM vertex).
for (let pass = 0; pass < 20; pass++) {
  const keep = loop.filter((b, i) => {
    if (i === 0) return true;
    const a = loop[i - 1], c = loop[(i + 1) % loop.length];
    const h1 = Math.atan2(b[0] - a[0], b[1] - a[1]), h2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
    let dh = Math.abs(h2 - h1);
    if (dh > Math.PI) dh = 2 * Math.PI - dh;
    return dh < (100 * Math.PI) / 180;
  });
  if (keep.length === loop.length) break;
  loop = keep;
}

/** Douglas–Peucker on an open polyline. */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let worst = 0, at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const L = Math.hypot(dx, dz) || 1;
    const d = Math.abs((pts[i][0] - a[0]) * dz - (pts[i][1] - a[1]) * dx) / L;
    if (d > worst) [worst, at] = [d, i];
  }
  if (worst <= tol) return [a, b];
  return [...simplify(pts.slice(0, at + 1), tol).slice(0, -1), ...simplify(pts.slice(at), tol)];
}
// Straights collapse to a few points; curves keep theirs (within 15 cm). The start stays first.
// A closed loop starts and ends on the same point, which Douglas–Peucker cannot take as a baseline:
// simplify it as two open halves, split at the point farthest from the start.
{
  let far = 0;
  for (let i = 1; i < loop.length; i++) if (Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]) > Math.hypot(loop[far][0] - loop[0][0], loop[far][1] - loop[0][1])) far = i;
  loop = [...simplify(loop.slice(0, far + 1), 0.15).slice(0, -1), ...simplify([...loop.slice(far), loop[0]], 0.15).slice(0, -1)];
}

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
const ratio = length / official;
const report = `${loop.length} points, ${Math.round(length)} m (official ${official}, ${((ratio - 1) * 100).toFixed(1)} %), coverage ${(coverage * 100).toFixed(0)} %, max ${far.toFixed(0)} m from the survey, sharpest turn ${((reversal * 180) / Math.PI).toFixed(0)}°, start from ${startFrom}${layout ? `, layout ${layout.r.tags?.name ?? layout.r.id}` : ""}`;
if (coverage < 0.92) fail(`only ${(coverage * 100).toFixed(0)} % of the lap mapped as raceway; ${report}`);
if (Math.abs(ratio - 1) > 0.05) fail(`length off; ${report}`);
if (far > 30) fail(`strays from the survey; ${report}`);
if (reversal > (100 * Math.PI) / 180) fail(`doubles back; ${report}`);

// Real width, where the raceways are tagged with one.
const widths = [...usedWays].map((w) => parseFloat(ways.get(w)?.tags?.width)).filter((w) => w >= 10 && w <= 20).sort((a, b) => a - b);
const width = widths.length ? widths[widths.length >> 1] : null;

fs.mkdirSync(path.dirname(out), { recursive: true });
const result = { source: 'OpenStreetMap raceways (© OpenStreetMap contributors, ODbL)', pts: loop.flat().map(round) };
if (width) result.width = width;
fs.writeFileSync(out, JSON.stringify(result));
console.log(`${id}: ${report}${width ? `, width ${width} m` : ''}`);
