import * as THREE from 'three';
import { hashString } from '../core/rng';
import { f1 } from '../modes/f1';
import type { ModeConfig } from '../modes/types';
import { buildLap, circuitRoad } from './circuit';
import { buildBarrierMesh, type BarrierMesh } from './barrierMesh';
import { buildBarrierSet, type BarrierSet } from './barriers';
import { behindBarriers, brakeBoards, type BrakeBoard } from './brakeBoards';
import { buildCircuitDecor } from './circuitDecor';
import { buildCity, loadCity, loadedCity, seaTest, type CityData } from './cityScenery';
import type { CircuitData } from './circuitData';
import { Highway } from './highway';
import { pitLaneFor, withPitLane, type PitLaneLayout, type PitStatus } from './pitLane';
import { buildPitLaneMesh, PIT_ASPHALT, type PitLaneMesh } from './pitLaneMesh';
import { computeRacingLine } from './racingLine';
import { DS, RoadPath } from './road';
import { buildRoadChunk, CHUNK_SAMPLES, type RoadChunk, type RoadHooks, type RoadMaterials } from './roadMesh';
import { buildTile, createPropGeometries, TILE, type PropGeometries, type SceneryMaterials, type Tile } from './scenery';
import { Terrain } from './terrain';
import { loadedTrackside, loadTrackside, type TracksideData } from './tracksideData';
import { buildTracksideGround, tracksideGroundMaterial, type TracksideGround } from './tracksideGround';

export interface WorldQuality {
  viewDist: number;
  tileRes: number;
  treeScale: number;
  shadows: boolean;
}

/**
 * Streams the world around a focus point: the road centreline is generated
 * ahead, road chunks are built along the arc length, terrain tiles on a grid
 * around the focus. Everything out of range is disposed (geometry + instance
 * buffers) so memory stays flat on endless drives.
 *
 * On a real circuit the whole lap is built once (a few thousand metres of
 * track, so that the far side of the circuit stays visible); only the
 * terrain tiles keep streaming.
 */
export class World {
  readonly road: RoadPath;
  readonly terrain: Terrain;
  readonly group = new THREE.Group();
  readonly seed: number;
  private chunks = new Map<number, RoadChunk>();
  private tiles = new Map<string, Tile>();
  private dirty = new Set<string>();
  private roadMats: RoadMaterials;
  private sceneryMats: SceneryMaterials;
  private props: PropGeometries;
  private decor: { group: THREE.Group; dispose(): void } | null = null;
  /** Real city around a street circuit, loaded on demand. */
  private city: { group: THREE.Group; dispose(): void } | null = null;
  /**
   * What lines the circuit (surfaces, barriers, stands, pit lane), for the
   * simulation as for the renderer: null on the endless road, and on a
   * circuit until its data has arrived (preloaded from the menu, usually
   * there from the start).
   */
  trackside: TracksideData | null = null;
  /**
   * The circuit's barriers and grandstands as the physics hits them (laid
   * out from `trackside`); null without data. Street circuits only get their
   * stands from it: their walls come with the road (RoadParams.rails).
   */
  barriers: BarrierSet | null = null;
  private barrierMesh: BarrierMesh | null = null;
  /**
   * The circuit's pit lane in play (simulation: surface, walls, lines, speed
   * limit), null on the endless road, on a circuit without one or with one
   * turned down (pitStatus says why), and until the data has arrived.
   */
  pitLane: PitLaneLayout | null = null;
  /** What became of the data's pit lane; null until the data has arrived (and on the endless road). */
  pitStatus: PitStatus | null = null;
  private pitMesh: PitLaneMesh | null = null;
  private cityData: CityData | null = null;
  /** Whether the city was laid out knowing the pit lane (else it is redone when the lane comes). */
  private cityKnowsPit = false;
  /** Brake marker boards, as placed from the F1's racing line (before the trackside data moves any). */
  private boards: BrakeBoard[] = [];
  /** Trackside surfaces painted on the ground (gravel, run-offs…). */
  private tracksideGround: TracksideGround | null = null;
  private tracksideMat = tracksideGroundMaterial();
  private disposed = false;
  /** Motorway furniture and layout (endless highway only). */
  readonly highway: Highway | null = null;

  constructor(
    readonly mode: ModeConfig,
    seedText: string,
    public quality: WorldQuality,
    readonly circuit: CircuitData | null = null,
  ) {
    this.seed = hashString(seedText + ':' + mode.id);
    this.road = circuit ? new RoadPath(this.seed, circuitRoad(mode.road, circuit), buildLap(circuit)) : new RoadPath(this.seed, mode.road);
    this.terrain = new Terrain(this.road, this.seed);
    this.roadMats = {
      surface: new THREE.MeshLambertMaterial({ vertexColors: true }),
      lamp: new THREE.MeshLambertMaterial({ color: 0x444444, emissive: 0xffd49a, emissiveIntensity: 0 }),
      fence: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false }),
    };
    this.sceneryMats = {
      ground: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
      props: new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }),
    };
    this.props = createPropGeometries();
    this.road.ensure(3000);
    if (!this.road.loop && this.road.params.markings === 'highway') {
      const hw = new Highway(this.road, this.terrain, this.seed, { surface: this.roadMats.surface, lamp: this.roadMats.lamp, ground: this.sceneryMats.ground }, quality.shadows);
      this.highway = hw;
      this.terrain.shape = (p, v) => hw.layout.shape(p, v);
      // The overpass approaches reach ~150 m from the centreline.
      this.terrain.extraReach = 80;
      this.group.add(hw.group);
    }
    if (this.road.loop) {
      this.buildLapChunks();
      // Brake boards are placed from the F1's speed profile, whatever car is driven.
      this.boards = brakeBoards(this.road, computeRacingLine(this.road, f1.car));
      if (circuit) {
        // The pit lane first when its data is already there: the city keeps off it from the start.
        const ready = loadedTrackside(circuit.id);
        if (ready) this.preparePit(ready);
        // Not preloaded yet: the city comes when it arrives, and the terrain is redone for its coastline.
        this.onLoad(loadedCity(circuit.id), loadCity(circuit.id), (data, late) => {
          this.addCity(data);
          if (late) this.rebuild(this.quality);
        });
        this.onLoad(loadedTrackside(circuit.id), loadTrackside(circuit.id), (data, late) => {
          this.addTrackside(data);
          // The ground under the pit lane changed: the terrain tiles already built follow.
          if (late && this.pitLane) this.rebuild(this.quality);
        });
      }
      if (!this.decor) this.buildDecor();
    }
  }

  /** Circuits: (re)builds the road mesh of the whole lap. */
  private buildLapChunks(): void {
    for (const chunk of this.chunks.values()) {
      this.group.remove(chunk.group);
      chunk.dispose();
    }
    this.chunks.clear();
    const pit = this.pitLane;
    const hooks: RoadHooks = pit
      ? {
          railGap: (i, side) => pit.wallGap(i, side),
          corridor: (i, side) => (side === pit.side ? pit.segment(i) : null),
          corridorColor: PIT_ASPHALT,
          keepClear: (i, u) => pit.coversAt(i * DS, u, 1),
        }
      : {};
    for (let c = 0; c < Math.ceil(this.road.loop!.n / CHUNK_SAMPLES); c++) {
      const chunk = buildRoadChunk(this.road, c, this.roadMats, (i, side) => this.skirtDepth(i, side), hooks);
      this.chunks.set(c, chunk);
      this.group.add(chunk.group);
    }
  }

  /** (Re)builds the circuit's dressing: it makes room for the real stands and barriers once the data is there. */
  private buildDecor(): void {
    if (this.decor) {
      this.group.remove(this.decor.group);
      this.decor.dispose();
    }
    const set = this.barriers;
    const boards = set ? behindBarriers(this.road, this.boards, set) : this.boards;
    this.decor = buildCircuitDecor(this.road, this.terrain, this.sceneryMats.props, boards, set?.stands, this.pitLane);
    this.group.add(this.decor.group);
  }

  /**
   * Uses a circuit's on-demand data now when it is already downloaded, else
   * as soon as it arrives (unless this world is gone by then); `late` tells
   * which. Until then the world works without it.
   */
  private onLoad<T>(ready: T | null, pending: Promise<T> | null, use: (data: T, late: boolean) => void): void {
    if (ready) use(ready, false);
    else void pending?.then((data) => {
      if (!this.disposed) use(data, true);
    });
  }

  /**
   * The circuit's trackside data: the physics reads it from now on (surfaces,
   * barriers), the ground shows its surfaces, the barriers and stands rise.
   */
  /**
   * Decides the circuit's pit lane from its data (once): the track loses its
   * kerbs where the lane meets it, the terrain makes it a bed.
   */
  private preparePit(data: TracksideData): void {
    if (this.pitStatus) return;
    this.pitStatus = pitLaneFor(this.road, data);
    const pit = this.pitStatus.state === 'active' ? this.pitStatus.lane : null;
    this.pitLane = pit;
    if (!pit) return;
    this.road.setKerbFree(pit.side, pit.kerbFreeSamples());
    this.terrain.shape = (p, v) => pit.shapeTerrain(p, v);
    this.terrain.clearance = (p) => pit.clearance(p);
    this.terrain.extraReach = Math.max(0, pit.reach + 40 - this.terrain.flatWidth - 60);
    this.terrain.reshaped();
  }

  private addTrackside(data: TracksideData): void {
    this.preparePit(data);
    const pit = this.pitLane;
    // The lane takes its ground from the data: zones, barriers and stands make way for it.
    if (pit) data = withPitLane(data, pit);
    this.trackside = data;
    // Kerbs laid by hand: the road mesh shows them, the wheels feel them.
    if (data.kerbs?.length) this.road.setKerbZones(data.kerbs);
    if (data.kerbs?.length || pit) this.buildLapChunks();
    const garages = pit?.garages ?? [];
    this.barriers = buildBarrierSet(this.road, data, garages);
    this.buildTracksideGround();
    this.barrierMesh = buildBarrierMesh(this.road, this.terrain, this.barriers, { solid: this.sceneryMats.props, fence: this.roadMats.fence }, this.quality.shadows);
    this.group.add(this.barrierMesh.group);
    if (pit) {
      this.pitMesh = buildPitLaneMesh(pit, this.terrain, garages, { surface: this.roadMats.surface, props: this.sceneryMats.props }, this.quality.shadows);
      this.group.add(this.pitMesh.group);
      // The city came first: it makes room for the lane now.
      if (this.cityData && !this.cityKnowsPit) this.addCity(this.cityData);
    }
    this.buildDecor();
  }

  /** (Re)builds the painted surfaces: they lie on the terrain, whose facets depend on the quality. */
  private buildTracksideGround(): void {
    if (!this.trackside) return;
    if (this.tracksideGround) {
      this.group.remove(this.tracksideGround.mesh);
      this.tracksideGround.dispose();
    }
    this.terrain.gridStep = TILE / this.quality.tileRes;
    this.tracksideGround = buildTracksideGround(this.road, this.terrain, this.trackside, this.tracksideMat, this.quality.shadows);
    this.group.add(this.tracksideGround.mesh);
  }

  /**
   * Circuits: the skirt at the edge of the track reaches down to the ground,
   * like a retaining wall, except over another road (a bridge).
   */
  private skirtDepth(i: number, side: 1 | -1): number {
    const r = this.road;
    const q = r.toWorld(i * DS, side * (r.halfWidth + 1));
    if (r.otherBelow(q.x, q.z, i, q.y - 3)) return 2;
    return Math.min(Math.max(q.y - this.terrain.heightAt(q.x, q.z) + 0.5, 2), 25);
  }

  private addCity(data: CityData): void {
    if (this.city) {
      this.group.remove(this.city.group);
      this.city.dispose();
    }
    this.cityData = data;
    if (data.coast.length) this.terrain.sea = seaTest(data.coast);
    const pit = this.pitLane;
    const keepOut = pit ? (x: number, z: number, margin: number) => pit.covers(x, z, margin) : undefined;
    this.city = buildCity(this.road, this.terrain, data, this.sceneryMats.props, this.quality.shadows, keepOut);
    this.cityKnowsPit = this.pitStatus !== null;
    this.group.add(this.city.group);
  }

  /** Arc length where the car is placed at the start. */
  get spawnS(): number {
    // Circuits: a rolling start on the approach to the line, so the first lap is a flying lap.
    return this.road.loop ? -260 : 220;
  }

  setNight(night: number): void {
    (this.roadMats.lamp as THREE.MeshLambertMaterial).emissiveIntensity = night * 2.2;
  }

  private markDirty(fromIndex: number): void {
    const m = this.terrain.margin;
    for (let i = fromIndex; i <= this.road.lastIndex; i += 4) {
      const x = this.road.x(i);
      const z = this.road.z(i);
      for (let tx = Math.floor((x - m) / TILE); tx <= Math.floor((x + m) / TILE); tx++) {
        for (let tz = Math.floor((z - m) / TILE); tz <= Math.floor((z + m) / TILE); tz++) {
          const key = `${tx},${tz}`;
          if (this.tiles.has(key)) this.dirty.add(key);
        }
      }
    }
  }

  /** @param budget max terrain tiles built this call */
  update(fx: number, fz: number, fs: number, budget = 1): void {
    const q = this.quality;
    const before = this.road.lastIndex;
    if (this.road.ensure(fs + q.viewDist * 1.6 + 1200) > 0) this.markDirty(before + 1);
    this.road.prune(fs - 4000);

    // Road chunks along the arc length.
    if (!this.road.loop) this.streamChunks(fs);
    this.updateTiles(fx, fz, budget);
  }

  private streamChunks(fs: number): void {
    const q = this.quality;
    const c0 = Math.max(Math.ceil(this.road.firstIndex / CHUNK_SAMPLES), Math.floor((fs - 350) / (CHUNK_SAMPLES * DS)));
    const c1 = Math.min(Math.floor(this.road.lastIndex / CHUNK_SAMPLES) - 1, Math.floor((fs + q.viewDist * 1.3) / (CHUNK_SAMPLES * DS)));
    for (const [c, chunk] of this.chunks) {
      if (c < c0 || c > c1) {
        this.group.remove(chunk.group);
        chunk.dispose();
        this.chunks.delete(c);
      }
    }
    for (let c = c0; c <= c1; c++) {
      if (!this.chunks.has(c)) {
        const chunk = buildRoadChunk(this.road, c, this.roadMats, undefined, this.highway?.layout.hooks());
        this.chunks.set(c, chunk);
        this.group.add(chunk.group);
      }
    }
    this.highway?.stream(c0, c1);
  }

  /** True under a roof (motorway tunnel): no rain, darker. */
  covered(s: number): boolean {
    return this.highway?.inTunnel(s) ?? false;
  }

  private updateTiles(fx: number, fz: number, budget: number): void {
    const q = this.quality;
    // Terrain tiles in a disc around the focus.
    const radius = q.viewDist + TILE * 0.75;
    const ctx = Math.floor(fx / TILE);
    const ctz = Math.floor(fz / TILE);
    const r = Math.ceil(radius / TILE);
    const wanted: { tx: number; tz: number; d: number }[] = [];
    const keep = new Set<string>();
    for (let tx = ctx - r; tx <= ctx + r; tx++) {
      for (let tz = ctz - r; tz <= ctz + r; tz++) {
        const cx = Math.max(tx * TILE, Math.min(fx, tx * TILE + TILE));
        const cz = Math.max(tz * TILE, Math.min(fz, tz * TILE + TILE));
        const d = Math.hypot(cx - fx, cz - fz);
        if (d > radius) continue;
        const key = `${tx},${tz}`;
        keep.add(key);
        if (!this.tiles.has(key) || this.dirty.has(key)) wanted.push({ tx, tz, d });
      }
    }
    for (const [key, tile] of this.tiles) {
      if (!keep.has(key)) {
        this.group.remove(tile.group);
        tile.dispose();
        this.tiles.delete(key);
        this.dirty.delete(key);
      }
    }
    wanted.sort((a, b) => a.d - b.d);
    // Build more when something close is missing (start, teleport).
    const n = wanted.length && wanted[0].d < 200 ? Math.max(budget, 3) : budget;
    for (let k = 0; k < Math.min(n, wanted.length); k++) {
      const { tx, tz } = wanted[k];
      const key = `${tx},${tz}`;
      const old = this.tiles.get(key);
      if (old) {
        this.group.remove(old.group);
        old.dispose();
      }
      const tile = buildTile(tx, tz, this.road, this.terrain, this.seed, this.sceneryMats, this.props, {
        res: q.tileRes,
        treeScale: q.treeScale,
        shadows: q.shadows,
      });
      this.tiles.set(key, tile);
      this.dirty.delete(key);
      this.group.add(tile.group);
    }
  }

  /** Builds everything needed around the focus synchronously. */
  warmup(fx: number, fz: number, fs: number): void {
    this.update(fx, fz, fs, 1000);
  }

  /** Rebuilds all tiles (quality change). */
  rebuild(quality: WorldQuality): void {
    this.quality = quality;
    for (const key of this.tiles.keys()) this.dirty.add(key);
    this.buildTracksideGround();
  }

  get stats(): { chunks: number; tiles: number } {
    return { chunks: this.chunks.size, tiles: this.tiles.size };
  }

  dispose(): void {
    for (const c of this.chunks.values()) c.dispose();
    for (const t of this.tiles.values()) t.dispose();
    this.decor?.dispose();
    this.city?.dispose();
    this.tracksideGround?.dispose();
    this.barrierMesh?.dispose();
    this.pitMesh?.dispose();
    this.highway?.dispose();
    this.disposed = true;
    this.chunks.clear();
    this.tiles.clear();
    this.group.clear();
    this.props.pine.dispose();
    this.props.leafy.dispose();
    this.props.rock.dispose();
    for (const m of [this.roadMats.surface, this.roadMats.lamp, this.roadMats.fence, this.sceneryMats.ground, this.sceneryMats.props, this.tracksideMat]) m.dispose();
  }
}
