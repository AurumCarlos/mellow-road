// Usage: node scripts/build-engine-loops.cjs [cache dir]
// Builds the F1 engine loops of public/sounds from CC0 field recordings (see public/sounds/CREDITS.md).
// Needs ffmpeg on the PATH, or its path in the FFMPEG environment variable.
//
// The recordings are trackside: the revs move all the time and there is no steady hold long enough
// to cut a loop from. So for each loop the script tracks the comb spacing of the exhaust note (the
// firing frequency) through a short stretch, resamples the stretch so that frequency becomes
// constant, flattens its loudness, cuts a whole number of engine cycles, blends the tail over the
// head so it loops, normalises it and encodes it as mono 96 kbps MP3. It then measures the firing
// frequency of the finished loop again and prints the rpm to put in ENGINE_BANKS (src/core/audio.ts).
// Downloads are cached (default: the OS temp dir), so a rerun is offline.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const SR = 44100;
const cache = process.argv[2] || path.join(os.tmpdir(), 'mellow-road-sounds');
const outDir = path.join(__dirname, '../public/sounds');

/** Freesound HQ previews (the full-quality originals need an account). All CC0. */
const SOURCES = {
  // Formula 1 2012 Red Bull Renault V8: idle and race start demo, Sydney Motorsport Park (Ears68).
  181187: 'https://cdn.freesound.org/previews/181/181187_2214631-hq.mp3',
  // V6 formula race car at a hillclimb: burnout, start and climb, Fairbairn, Canberra (Ears68).
  185152: 'https://cdn.freesound.org/previews/185/185152_2214631-hq.mp3',
};

/**
 * One loop: a stretch [t0, t1] (s) of a source whose firing frequency stays inside [lo, hi] Hz,
 * the cylinder count of that engine, the high-pass that strips wind and crowd rumble, and the
 * wanted length in seconds (shortened if the stretch is shorter).
 */
const LOOPS = [
  // V6 climbing away from the start line in first gear.
  { out: 'f1_v6_a', src: 185152, t0: 16.9, t1: 17.8, lo: 170, hi: 230, cyl: 6, hp: 60, len: 0.8 },
  { out: 'f1_v6_b', src: 185152, t0: 19.2, t1: 19.9, lo: 260, hi: 330, cyl: 6, hp: 80, len: 0.6 },
  // V6 held at revs on the line during the burnout.
  { out: 'f1_v6_c', src: 185152, t0: 4.5, t1: 5.4, lo: 340, hi: 400, cyl: 6, hp: 90, len: 0.8 },
  // F1 V8 pulling away after the start, between upshifts.
  { out: 'f1_v8_a', src: 181187, t0: 11.95, t1: 12.6, lo: 395, hi: 470, cyl: 8, hp: 150, len: 0.6 },
  { out: 'f1_v8_b', src: 181187, t0: 8.6, t1: 10.2, lo: 440, hi: 510, cyl: 8, hp: 150, len: 1.0 },
  { out: 'f1_v8_c', src: 181187, t0: 10.65, t1: 11.7, lo: 500, hi: 580, cyl: 8, hp: 150, len: 0.8 },
  { out: 'f1_v8_d', src: 181187, t0: 7.06, t1: 7.45, lo: 540, hi: 640, cyl: 8, hp: 150, len: 0.5 },
];

function ffmpeg(args, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', ...args], { input, maxBuffer: 1 << 30 });
  if (r.error) throw new Error(`cannot run ${FFMPEG}: ${r.error.message} (set FFMPEG to its path)`);
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
  return r.stdout;
}

function decode(file) {
  const raw = ffmpeg(['-i', file, '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-']);
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
}

function encode(x, file) {
  ffmpeg(['-y', '-f', 'f32le', '-ar', String(SR), '-ac', '1', '-i', '-', '-c:a', 'libmp3lame', '-b:a', '96k', file], Buffer.from(x.buffer));
}

async function source(id) {
  fs.mkdirSync(cache, { recursive: true });
  const file = path.join(cache, `${id}.mp3`);
  if (!fs.existsSync(file)) {
    const res = await fetch(SOURCES[id]);
    if (!res.ok) throw new Error(`download of ${id} failed: ${res.status}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  return decode(file);
}

/** In-place iterative radix-2 FFT. */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const c = Math.cos(a * k), s = Math.sin(a * k);
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * c - im[i + k + len / 2] * s;
        const vi = re[i + k + len / 2] * s + im[i + k + len / 2] * c;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
      }
    }
  }
}

const WIN = 3072;
const NFFT = 16384;
const HOP = 220;
const HARMONICS = 8;

/** Log-compressed magnitude spectrum of the frame centred on sample c. */
function spectrum(x, c) {
  const re = new Float64Array(NFFT), im = new Float64Array(NFFT);
  for (let i = 0; i < WIN; i++) {
    const j = c - WIN / 2 + i;
    re[i] = (j >= 0 && j < x.length ? x[j] : 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
  }
  fft(re, im);
  const m = new Float64Array(NFFT / 2);
  let max = 1e-12;
  for (let i = 0; i < m.length; i++) max = Math.max(max, (m[i] = Math.hypot(re[i], im[i])));
  for (let i = 0; i < m.length; i++) m[i] = Math.log1p((m[i] / max) * 1000);
  return m;
}

/**
 * Weighted harmonic sum: how well a comb with spacing f fits the spectrum. The firing frequency
 * itself is the strongest line in these recordings, so it counts most.
 */
function combScore(m, f) {
  let s = 0;
  for (let k = 1; k <= HARMONICS; k++) {
    const b = (k * f * NFFT) / SR;
    const i = Math.floor(b);
    if (i + 1 >= m.length) break;
    s += (m[i] + (m[i + 1] - m[i]) * (b - i)) * (k === 1 ? 3 : 1 / k);
  }
  return s;
}

function bestComb(m, lo, hi) {
  let best = lo, score = -1;
  for (let f = lo; f <= hi; f += 0.25) {
    const s = combScore(m, f);
    if (s > score) [best, score] = [f, s];
  }
  return best;
}

/** Firing frequency every HOP samples over [a, b), following it from frame to frame. */
function track(x, a, b, lo, hi) {
  const f = [];
  let prev = 0;
  for (let c = a; c < b; c += HOP) {
    const m = spectrum(x, c);
    prev = prev ? bestComb(m, Math.max(lo, prev * 0.95), Math.min(hi, prev * 1.05)) : bestComb(m, lo, hi);
    f.push(prev);
  }
  // Moving average over ~40 ms.
  return f.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - 4); j <= Math.min(f.length - 1, i + 4); j++, n++) s += f[j];
    return s / n;
  });
}

const median = (v) => [...v].sort((p, q) => p - q)[v.length >> 1];

/** Catmull-Rom read at a fractional index. */
function readAt(x, t) {
  const i = Math.floor(t), u = t - i;
  const p0 = x[Math.max(0, i - 1)], p1 = x[i], p2 = x[Math.min(x.length - 1, i + 1)], p3 = x[Math.min(x.length - 1, i + 2)];
  return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)));
}

/** Engine firings elapsed at each input sample of the tracked stretch. */
function firings(f) {
  const n = f.length * HOP;
  const phase = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const k = i / HOP, j = Math.min(f.length - 1, Math.floor(k));
    const fi = f[j] + (f[Math.min(f.length - 1, j + 1)] - f[j]) * (k - j);
    phase[i + 1] = phase[i] + fi / SR;
  }
  return phase;
}

/**
 * Resamples the stretch starting at sample a so its firing frequency becomes `target`: the output
 * advances by the same number of firings per sample everywhere.
 */
function flatten(x, a, phase, target, count) {
  const n = phase.length - 1;
  const y = new Float32Array(count);
  let i = 0;
  for (let o = 0; o < count; o++) {
    const want = (o * target) / SR;
    while (i < n - 1 && phase[i + 1] < want) i++;
    const u = (want - phase[i]) / (phase[i + 1] - phase[i] || 1);
    y[o] = readAt(x, a + i + u);
  }
  return y;
}

/** Second-order Butterworth high-pass, in place. */
function highpass(x, fc) {
  const w = Math.tan((Math.PI * fc) / SR), q = Math.SQRT2;
  const n = 1 / (1 + q * w + w * w);
  const b0 = n, b1 = -2 * n, b2 = n, a1 = 2 * (w * w - 1) * n, a2 = (1 - q * w + w * w) * n;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x[i], y1, v];
    x[i] = v;
  }
}

/** Divides out the slow loudness changes (the car moving, the throttle): RMS over ~80 ms. */
function flattenLevel(x) {
  const w = Math.round(0.08 * SR);
  const p = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) p[i + 1] = p[i] + x[i] * x[i];
  const env = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const a = Math.max(0, i - w), b = Math.min(x.length, i + w);
    env[i] = Math.sqrt((p[b] - p[a]) / (b - a)) + 1e-6;
  }
  for (let i = 0; i < x.length; i++) x[i] /= env[i];
}

async function build(spec) {
  const x = await source(spec.src);
  const a = Math.round(spec.t0 * SR), b = Math.round(spec.t1 * SR);
  const f = track(x, a, b, spec.lo, spec.hi);
  const phase = firings(f);
  const target0 = median(f);
  // A whole number of engine cycles (cyl firings each) that fits in the stretch with the fade,
  // then the firing frequency that makes it exactly N samples.
  const fade = Math.round(0.06 * SR);
  const total = phase[phase.length - 1];
  const cycles = Math.floor(Math.min(spec.len * target0, total - (fade * target0) / SR) / spec.cyl);
  if (cycles < 1) throw new Error(`${spec.out}: stretch too short`);
  const N = Math.round((cycles * spec.cyl * SR) / target0);
  const target = (cycles * spec.cyl * SR) / N;
  const y = flatten(x, a, phase, target, N + fade);
  highpass(y, spec.hp);
  flattenLevel(y);
  // Tail over head: both ends are in phase (whole cycles apart), so a linear blend keeps the level.
  const loop = new Float32Array(N);
  for (let i = 0; i < N; i++) loop[i] = i < fade ? y[i] * (i / fade) + y[N + i] * (1 - i / fade) : y[i];
  let sum = 0, peak = 0;
  for (const v of loop) {
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  const gain = Math.min(0.2 / Math.sqrt(sum / N), 0.95 / peak);
  for (let i = 0; i < N; i++) loop[i] *= gain;
  const file = path.join(outDir, `${spec.out}.mp3`);
  encode(loop, file);
  // Measure the finished loop: decode it, repeat it, and track its firing frequency again.
  const back = decode(file);
  const rep = new Float32Array(back.length * 3);
  for (let k = 0; k < 3; k++) rep.set(back, k * back.length);
  const fm = median(track(rep, back.length, 2 * back.length, spec.lo * 0.9, spec.hi * 1.1));
  const range = [Math.min(...f), Math.max(...f)].map((v) => v.toFixed(0)).join('-');
  return { out: spec.out, src: spec.src, range, fire: fm, rpm: Math.round((fm * 120) / spec.cyl), cyl: spec.cyl, dur: N / SR, bytes: fs.statSync(file).size };
}

(async () => {
  const rows = [];
  for (const spec of LOOPS) rows.push(await build(spec));
  console.log('loop       source  tracked Hz  firing Hz  cyl    rpm  length  size');
  for (const r of rows) {
    console.log(
      `${r.out.padEnd(10)} ${String(r.src).padEnd(7)} ${r.range.padStart(10)} ${r.fire.toFixed(1).padStart(10)} ${String(r.cyl).padStart(4)} ${String(r.rpm).padStart(6)} ${r.dur.toFixed(2).padStart(6)}s ${(r.bytes / 1024).toFixed(1).padStart(5)} KB`,
    );
  }
  console.log('bank total', (rows.reduce((s, r) => s + r.bytes, 0) / 1024).toFixed(1), 'KB');
  console.log('ENGINE_BANKS.f1:');
  for (const r of rows) console.log(`    { file: '${r.out}', rpm: ${r.rpm}, cyl: ${r.cyl} },`);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
