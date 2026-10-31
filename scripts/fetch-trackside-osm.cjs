// Usage: node scripts/fetch-trackside-osm.cjs [circuit ids…]
// Downloads, for each circuit, what OpenStreetMap knows about the edge of the track (Overpass API),
// within ~150 m of the circuit's line:
//  - ground: natural=sand|wood, landuse=grass|forest, and areas tagged surface=gravel|sand|grass|asphalt
//    (gravel traps, run-off areas) that are not roads;
//  - barrier=* lines (walls, fences, guard rails, tyre walls);
//  - building=grandstand footprints;
//  - every highway=raceway in the circuit's box, from which the pit lane is picked later.
// The answers are compacted (only the tags used downstream, coordinates to 1e-6°, ≈ 0.1 m) and cached
// as scripts/trackside/osm/<id>.json, versioned so that scripts/build-trackside.ts can be replayed
// without the network. Resumable: circuits already cached are skipped (delete a file to fetch it
// again). One circuit at a time, retried across mirrors with exponential backoff since the public
// servers are often saturated (406 without an Accept header, 429/502/504 under load).
// Data © OpenStreetMap contributors, ODbL.
const fs = require('fs');
const path = require('path');
const only = process.argv.slice(2);
const dir = path.join(__dirname, 'trackside/osm');
const data = fs.readFileSync(path.join(__dirname, '../src/world/circuitData.ts'), 'utf8');
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Search radius around the circuit's line (m): the build keeps what lies within 120 m of the track. */
const AROUND = 150;
/** Tags kept in the cache. */
const KEEP = ['highway', 'name', 'raceway', 'service', 'area', 'natural', 'landuse', 'surface', 'barrier', 'building', 'building:levels', 'height', 'type'];

const circuits = [];
for (const m of data.matchAll(/id: '([a-z]{2}-\d{4})'[\s\S]*?origin: \[([^\]]*)\],[\s\S]*?pts: \[([^\]]*)\]/g)) {
  const [lon0, lat0] = m[2].split(',').map(Number);
  const pts = m[3].split(',').map(Number);
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  // The circuit's line for "around", one point every ~40 m, closed.
  const line = [];
  let last = null;
  for (let i = 0; i <= pts.length; i += 2) {
    const x = pts[i % pts.length], z = pts[(i + 1) % pts.length];
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    if (last && Math.hypot(x - last[0], z - last[1]) < 40 && i < pts.length) continue;
    last = [x, z];
    line.push((lat0 - z / kz).toFixed(6), (lon0 + x / kx).toFixed(6));
  }
  const M = 300;
  // South, west, north, east.
  const bbox = [lat0 - (z1 + M) / kz, lon0 + (x0 - M) / kx, lat0 - (z0 - M) / kz, lon0 + (x1 + M) / kx];
  circuits.push({ id: m[1], bbox, line: line.join(',') });
}

function query(c) {
  const b = c.bbox.map((v) => v.toFixed(6)).join(',');
  const a = `(around:${AROUND},${c.line})`;
  return `[out:json][timeout:180];(
way["highway"="raceway"](${b});
wr["natural"~"^(sand|wood)$"]${a};
wr["landuse"~"^(grass|forest)$"]${a};
wr["surface"~"^(gravel|sand|grass|asphalt)$"][!"highway"]${a};
way["barrier"]${a};
wr["building"="grandstand"]${a};
);out geom;`;
}

async function fetchOne(c) {
  const q = query(c);
  for (let attempt = 0; attempt < 10; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    let status = 'network error';
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'route-douce-game/1.0 (personal project)', Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      const text = await res.text();
      // Overpass reports timeouts and memory errors inside a 200 answer, in "remark".
      if (res.ok && text.startsWith('{') && !/"remark":\s*"runtime error/.test(text)) return JSON.parse(text);
      status = res.status + (res.ok ? ' (runtime error)' : '');
    } catch {
      // Network hiccup: try the next mirror.
    }
    const wait = Math.min(120000, 5000 * 2 ** attempt);
    console.log(`  ${c.id}: ${url} → ${status}, retrying in ${wait / 1000} s`);
    await sleep(wait);
  }
  throw new Error('no answer for ' + c.id);
}

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const geom = (g) => g.map((p) => [r6(p.lat), r6(p.lon)]);
function tagsOf(t = {}) {
  const out = {};
  for (const k of KEEP) if (t[k] !== undefined) out[k] = t[k];
  return out;
}

/** Keeps what the build uses: tags of interest, geometries as [lat, lon] pairs, way members of relations. */
function compact(j) {
  const elements = [];
  for (const e of j.elements) {
    if (e.type === 'way' && e.geometry) elements.push({ type: 'way', id: e.id, tags: tagsOf(e.tags), geometry: geom(e.geometry) });
    else if (e.type === 'relation') {
      const members = (e.members || []).filter((m) => m.type === 'way' && m.geometry).map((m) => ({ role: m.role, geometry: geom(m.geometry) }));
      if (members.length) elements.push({ type: 'relation', id: e.id, tags: tagsOf(e.tags), members });
    }
  }
  elements.sort((a, b) => (a.type === b.type ? a.id - b.id : a.type < b.type ? 1 : -1));
  return { generator: 'scripts/fetch-trackside-osm.cjs', copyright: 'Data © OpenStreetMap contributors, ODbL', timestamp: j.osm3s?.timestamp_osm_base, elements };
}

(async () => {
  fs.mkdirSync(dir, { recursive: true });
  for (const c of circuits) {
    if (only.length && !only.includes(c.id)) continue;
    const file = path.join(dir, c.id + '.json');
    if (fs.existsSync(file)) continue;
    const out = compact(await fetchOne(c));
    fs.writeFileSync(file, JSON.stringify(out));
    const count = {};
    for (const e of out.elements) {
      const t = e.tags;
      const k = t.highway === 'raceway' ? 'raceway' : t.barrier ? 'barrier' : t.building ? 'grandstand' : t.natural || t.landuse || 'surface=' + t.surface;
      count[k] = (count[k] || 0) + 1;
    }
    console.log(c.id, JSON.stringify(count));
    await sleep(2000);
  }
  console.log('done');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
