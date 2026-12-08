#!/usr/bin/env node
// Camp Fire pace fit (SOURCE_NOTES FP11–FP13). Report only: nothing here changes a default or a data file. The fire
// overlay alone (js/fire.js runFire), no traffic.
//
//   node tools/camp-pace-fit.mjs [--rates 60,70,80] [--seeds N]
//
// For each first-hour head rate tried (m/min, merged onto SEVERITY.camp, or onto high if camp is absent), the four
// Diablo-wind fires (eastWind, ref1923, panoramic, northHills) and the 1991-like fire (FV9, 45°), seeds 1–N: the
// farthest burned cell downwind of the ignition at 10, 20, 30, 45 and 60 min, and the front's speed across the hills,
// the farthest downwind hill cell (fuel factor 0.5 or more: hill residential, wildland interface, wildland) the front
// had reached at 20 min, divided by 20 min. Target: the first-hour runs of the Camp and Tubbs fires, 4.0–4.6 km/h
// (FP2, FP3, FP5).
import fs from 'node:fs';
import { loadData } from '../js/data.js';
import { buildFireGrid, runFire, CELL, BUILT_MAX } from '../js/fire.js';
import * as SC from '../js/scenarios.js';
import { toUTM } from './utm.mjs';

const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const nSeeds = +(opt('--seeds') || 5);
const base = SC.SEVERITY.camp || SC.SEVERITY.high;
const rates = (opt('--rates') || [SC.SEVERITY.high.rosMpm, base.rosMpm].join(',')).split(',').map(Number);
const data = await loadData(async (p, k) => { const b = fs.readFileSync(p); return k === 'json' ? JSON.parse(b) : b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
const grid = buildFireGrid(data), { W, H } = grid, N = W * H;
const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const center = i => [(i % W + 0.5) * CELL, (Math.floor(i / W) + 0.5) * CELL];
const scen = SC.makeScenarios(data), byId = id => scen.find(s => s.id === id);
const O = data.net.meta.origin, [lx, ly] = toUTM(-122.2205, 37.8625);
const fires = [...['eastWind', 'ref1923', 'panoramic', 'northHills'].map(byId),
  { id: 'like1991', ignition: [lx - O[0], ly - O[1]], windFrom: 45, windMph: 30, durationMin: 120 }];
const TS = [10, 20, 30, 45, 60], HILL_T = 20;
const fmt = x => Math.round(x).toLocaleString('en-US');
console.log(`base severity ${JSON.stringify({ ...base, floor: base.floor ? 'medium' : undefined })}; seeds 1–${nSeeds}`);
for (const r of rates) {
  const sev = { ...base, rosMpm: r };
  const speeds = [];
  for (const sc of fires) {
    const toR = ((sc.windFrom + 180) % 360) * Math.PI / 180, dx = Math.sin(toR), dy = Math.cos(toR), [ox, oy] = sc.ignition;
    const runs = Array.from({ length: nSeeds }, (_, k) => {
      const F = runFire(grid, sc, sev, k + 1), far = TS.map(() => 0); let hill = 0;
      for (let i = 0; i < N; i++) { const a = F.arrival[i]; if (!(a <= 60)) continue; const [x, y] = center(i), d = (x - ox) * dx + (y - oy) * dy;
        TS.forEach((T, j) => { if (a <= T) far[j] = Math.max(far[j], d); }); if (a <= HILL_T && grid.fuel[i] >= BUILT_MAX) hill = Math.max(hill, d); }
      return { far, kmh: hill / 1000 / (HILL_T / 60) };
    });
    speeds.push(...runs.map(x => x.kmh));
    console.log(`rate ${String(r).padStart(3)} ${sc.id.padEnd(10)} downwind ${TS.map((T, j) => `${T}m ${fmt(med(runs.map(x => x.far[j])))}`).join('  ')}  hills ${med(runs.map(x => x.kmh)).toFixed(1)} km/h`);
  }
  console.log(`rate ${String(r).padStart(3)} ALL: hill speed median ${med(speeds).toFixed(2)} km/h, runs ${Math.min(...speeds).toFixed(1)}–${Math.max(...speeds).toFixed(1)} (target 4.0–4.6)`);
}
