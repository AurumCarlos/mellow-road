// Usage: node scripts/fetch-osm-tracks.cjs <cache dir> [circuit ids…]
// Downloads, for each circuit, the OpenStreetMap raceways around it (Overpass API): the ways
// tagged highway=raceway and the circuit relations (type=circuit, with their start-finish node).
// Resumable: one <id>.json per circuit in the cache dir. Retries across mirrors with backoff,
// since the public servers are often saturated. Data © OpenStreetMap contributors, ODbL.
const fs = require('fs');
const path = require('path');
const [dir, ...only] = process.argv.slice(2);
const data = fs.readFileSync(path.join(__dirname, '../src/world/circuitData.ts'), 'utf8');
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const circuits = [];
for (const m of data.matchAll(/id: '([a-z]{2}-\d{4})'[\s\S]*?origin: \[([^\]]*)\],[\s\S]*?pts: \[([^\]]*)\]/g)) {
  const [lon0, lat0] = m[2].split(',').map(Number);
  const pts = m[3].split(',').map(Number);
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), kz = 110540;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]); x1 = Math.max(x1, pts[i]);
    z0 = Math.min(z0, pts[i + 1]); z1 = Math.max(z1, pts[i + 1]);
  }
  const M = 300;
  // South, west, north, east.
  circuits.push({ id: m[1], bbox: [lat0 - (z1 + M) / kz, lon0 + (x0 - M) / kx, lat0 - (z0 - M) / kz, lon0 + (x1 + M) / kx] });
}

async function fetchOne(c) {
  const b = c.bbox.map((v) => v.toFixed(6)).join(',');
  const q = `[out:json][timeout:90];(way["highway"="raceway"](${b});relation["type"="circuit"](${b}););out geom;`;
  for (let attempt = 0; attempt < 12; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': 'route-douce-game/1.0 (personal project)', Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
      });
      const text = await res.text();
      if (res.ok && text.startsWith('{')) return text;
    } catch {
      // Network hiccup: try the next mirror.
    }
    await sleep(4000 * (attempt + 1));
  }
  throw new Error('no answer for ' + c.id);
}

(async () => {
  fs.mkdirSync(dir, { recursive: true });
  for (const c of circuits) {
    if (only.length && !only.includes(c.id)) continue;
    const file = path.join(dir, c.id + '.json');
    if (fs.existsSync(file)) continue;
    const text = await fetchOne(c);
    fs.writeFileSync(file, text);
    const j = JSON.parse(text);
    const ways = j.elements.filter((e) => e.type === 'way').length;
    const rels = j.elements.filter((e) => e.type === 'relation').map((e) => e.tags?.name).join(' / ');
    console.log(c.id, ways, 'raceways', rels ? '| relations: ' + rels : '');
    await sleep(1500);
  }
  console.log('done');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
