// Usage: node scripts/build-circuits.cjs <f1-circuits.geojson> src/world/circuitData.ts
// Converts bacinger/f1-circuits GeoJSON into src/world/circuitData.ts (local metres).
const fs = require('fs');
const [src, out] = process.argv.slice(2);
const g = JSON.parse(fs.readFileSync(src, 'utf8'));

// id -> [display name, country, current calendar]
const META = {
  'mc-1929': ['Monaco', 'Monaco', 1],
  'it-1922': ['Monza', 'Italy', 1],
  'be-1925': ['Spa-Francorchamps', 'Belgium', 1],
  'gb-1948': ['Silverstone', 'United Kingdom', 1],
  'jp-1962': ['Suzuka', 'Japan', 1],
  'br-1940': ['Interlagos', 'Brazil', 1],
  'ca-1978': ['Gilles-Villeneuve', 'Canada', 1],
  'nl-1948': ['Zandvoort', 'Netherlands', 1],
  'at-1969': ['Red Bull Ring', 'Austria', 1],
  'hu-1986': ['Hungaroring', 'Hungary', 1],
  'es-1991': ['Barcelona-Catalunya', 'Spain', 1],
  'us-2012': ['Circuit of the Americas', 'United States', 1],
  'au-1953': ['Albert Park', 'Australia', 1],
  'bh-2002': ['Sakhir', 'Bahrain', 1],
  'cn-2004': ['Shanghai', 'China', 1],
  'sa-2021': ['Jeddah', 'Saudi Arabia', 1],
  'us-2022': ['Miami', 'United States', 1],
  'az-2016': ['Baku', 'Azerbaijan', 1],
  'sg-2008': ['Marina Bay', 'Singapore', 1],
  'mx-1962': ['Hermanos Rodríguez', 'Mexico', 1],
  'us-2023': ['Las Vegas', 'United States', 1],
  'qa-2004': ['Lusail', 'Qatar', 1],
  'ae-2009': ['Yas Marina', 'United Arab Emirates', 1],
  'es-2026': ['Madring', 'Spain', 1],
  'fr-1969': ['Paul Ricard', 'France', 0],
  'fr-1960': ['Magny-Cours', 'France', 0],
  'it-1953': ['Imola', 'Italy', 0],
  'de-1932': ['Hockenheim', 'Germany', 0],
  'de-1927': ['Nürburgring', 'Germany', 0],
  'pt-2008': ['Portimão', 'Portugal', 0],
  'it-1914': ['Mugello', 'Italy', 0],
  'tr-2005': ['Istanbul Park', 'Turkey', 0],
  'my-1999': ['Sepang', 'Malaysia', 0],
  'ru-2014': ['Sochi', 'Russia', 0],
  'pt-1972': ['Estoril', 'Portugal', 0],
  'br-1977': ['Jacarepaguá', 'Brazil', 0],
  'us-1909': ['Indianapolis', 'United States', 0],
  'ar-1952': ['Buenos Aires', 'Argentina', 0],
  'za-1961': ['Kyalami', 'South Africa', 0],
  'us-1956': ['Watkins Glen', 'United States', 0],
};

// Where the survey does not start on the line: start/finish offset along the lap (m).
const START = {};

const list = [];
for (const f of g.features) {
  const p = f.properties;
  const meta = META[p.id];
  if (!meta) throw new Error('no meta for ' + p.id);
  let c = f.geometry.coordinates;
  // Drop the closing duplicate.
  const a = c[0], b = c[c.length - 1];
  if (a[0] === b[0] && a[1] === b[1]) c = c.slice(0, -1);
  const lat0 = (a[1] * Math.PI) / 180;
  // Local tangent plane: x = east, z = south (keeps right turns right in a y-up right-handed world).
  const pts = [];
  for (const q of c) {
    const x = (q[0] - a[0]) * 111320 * Math.cos(lat0);
    const z = -(q[1] - a[1]) * 110540;
    pts.push(Math.round(x * 10) / 10, Math.round(z * 10) / 10);
  }
  // A finer trace from OpenStreetMap (scripts/build-osm-trace.cjs), same frame, starting on the line.
  const tracePath = require('path').join(__dirname, 'traces', p.id + '.json');
  const trace = fs.existsSync(tracePath) ? JSON.parse(fs.readFileSync(tracePath, 'utf8')) : null;
  list.push({
    id: p.id,
    name: meta[0],
    country: meta[1],
    current: !!meta[2],
    length: p.length,
    firstGp: p.firstgp,
    startAt: trace ? 0 : START[p.id] ?? 0,
    origin: [a[0], a[1]],
    smooth: trace ? 2.5 : 5,
    pts: trace ? trace.pts : pts,
    width: trace?.width ?? null,
  });
}
const order = Object.keys(META);
list.sort((x, y) => order.indexOf(x.id) - order.indexOf(y.id));

let s = `// Generated from https://github.com/bacinger/f1-circuits (MIT, © Tomislav Bacinger).\n`;
s += `// Centrelines in local metres: x = east, z = south, polyline from the survey, in race direction.\n`;
s += `// Where scripts/traces/<id>.json exists, the centreline comes from OpenStreetMap instead\n// (© OpenStreetMap contributors, ODbL), starting on the start/finish line.\n\n`;
s += `export interface CircuitData {\n  id: string;\n  name: string;\n  country: string;\n  /** On the current F1 calendar. */\n  current: boolean;\n  /** Official lap length (m). */\n  length: number;\n  firstGp: number;\n  /** Start/finish line, in metres along the lap from the first point. */\n  startAt: number;\n  /** GPS position [lon, lat] of the local frame origin (first surveyed point). */\n  origin: [number, number];\n  /** Smoothing of the centreline (Gaussian σ, m): lighter for the finer OpenStreetMap traces. */\n  smooth: number;\n  /** Track width (m) from OpenStreetMap, when tagged. */\n  width?: number;\n  /** Flat [x0, z0, x1, z1, …] closed polyline. */\n  pts: number[];\n}\n\n`;
s += `export const CIRCUITS: CircuitData[] = [\n`;
for (const c of list) {
  s += `  {\n    id: '${c.id}',\n    name: '${c.name.replace(/'/g, "\\'")}',\n    country: '${c.country.replace(/'/g, "\\'")}',\n    current: ${c.current},\n    length: ${c.length},\n    firstGp: ${c.firstGp},\n    startAt: ${c.startAt},\n    origin: [${c.origin.join(', ')}],\n    smooth: ${c.smooth},\n${c.width ? `    width: ${c.width},\n` : ''}    pts: [${c.pts.join(',')}],\n  },\n`;
}
s += `];\n`;
fs.writeFileSync(out, s);
console.log('wrote', list.length, 'circuits,', s.length, 'bytes');
