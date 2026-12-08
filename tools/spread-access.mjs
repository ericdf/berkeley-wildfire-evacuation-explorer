#!/usr/bin/env node
// Spread-and-access run set for the Guided view's four questions (product brief docs/product-brief-spread-access.md;
// method SOURCE_NOTES SA1–SA12). Today's plan (DEFAULT_PLAN) on the Guided-view fires (six since 2026-11-13, when quake and westWind were added), the fall-night case
// (Time Study S6), low/central/high severity × seeds 1–5: the same 15 runs per fire as the mitigation table, plus the
// Camp Fire pace's 5 runs on every fire but the earthquake (pace picker only; SOURCE_NOTES FP13)
// (tools/mitigations.mjs baseline) and Change the plan's comparisons. Writes data/model/spread-access.json:
//
//   streets   per fire and severity, for each street segment, in how many of the 5 runs the modeled embers and
//             the modeled fire front reached it within the run (one base-36 digit per segment)
//   residents mean synthetic persons per street segment over the 60 runs (households and persons per
//             household as the simulator draws them, ACS household mix by place)
//   areas     per access-constrained area (data/model/access-constraints.json) and fire: runs in which the fire
//             front and embers reached its entrance (its only drivable way out), synthetic residents behind it
//             who had not left when the front reached it, model minutes from the area's first order or warning to
//             the front reaching the entrance, and runs in which an engine fits through the entrance with the
//             night's parked cars (5 parking draws; the same on every fire)
//   runs      per run: synthetic residents on streets embers or the front reached, cars cut off by fire, hill
//             residents an engine cannot reach within 5 minutes or at all (at ignition), live engine reach
//   parking   engine reach at ignition under the alternative night parking rule (pre-2026-11-05), seeds 1–5
//   parkingByFire  the same for fires that change the street network (the earthquake's fault closures), seeds 1–5
//   levers    per new road or opened path in data/model/mitigations.json and fire: runs in which the fire front or
//             embers reached it; residents no longer behind a single drivable way out (egress-candidates.json)
//   backups   per fire and severity, hill street segments (Fire Zones 2–3) in zones ordered or warned during the run:
//             people in waiting cars, summed over the run (person-minutes), and the most people waiting at once, per
//             run (seeds 1–5). A car waits when it has been on its link longer than the link's free-flow time (the
//             queue layer's rule, js/queue-display.js), sampled every 30 model seconds; a resident car carries its
//             household's persons and any carless neighbors riding with it, split over the household's cars; a
//             non-resident car one person. Segments under BACKUP_MIN person-minutes in every run are left out.
//             Guided view's "Where traffic backed up" list (Eric, 2026-11-23; SOURCE_NOTES GV25).
//
//   node tools/spread-access.mjs [--seeds 5] [--workers N]
//
// Educational comparison, not a prediction. Every count of people is synthetic; no household-level record is kept.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = fileURLToPath(import.meta.url);
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FIRES = ['eastWind', 'ref1923', 'panoramic', 'northHills', 'quake', 'westWind']; // quake and westWind added 2026-11-13 (SOURCE_NOTES FF24, FF27)
const SEVS = ['low', 'central', 'high']; // js/scenarios.js CORE_SEVERITIES: every pooled figure counts these only
// The Camp Fire pace (Eric, 2026-12-07; SOURCE_NOTES FP13): stored per fire and severity for Guided view's pace picker on
// the fires it applies to (not the earthquake); pooled figures (residents, notLeft, gapMin) leave it out.
const PACE_ONLY = ['camp'], paceApplies = f => !/^quake/.test(f);
const ALL_SEVS = [...SEVS, ...PACE_ONLY], sevsFor = f => [...SEVS, ...(paceApplies(f) ? PACE_ONLY : [])];
const TOD = 'S6';
const WORLD = { growth: 'none', powerShutoff: 'none' }; // the Guided view's world (js/main.js world())
const BACKUP_EVERY = 30, BACKUP_MIN = 100; // seconds between samples; person-minutes kept (model rule, GV25)

async function setup() {
  const { loadData } = await import(R + '/js/data.js');
  const { buildFireGrid, runFire, cellOf } = await import(R + '/js/fire.js');
  const { makeScenarios, SEVERITY, TIME_OF_DAY } = await import(R + '/js/scenarios.js');
  const { Evacuation, DEFAULT_PLAN } = await import(R + '/js/sim.js');
  const { waiting } = await import(R + '/js/queue-display.js');
  const data = await loadData(async (p, k) => { const b = fs.readFileSync(path.resolve(R, p)); return k === 'json' ? JSON.parse(b) : b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
  const grid = buildFireGrid(data);
  const scen = Object.fromEntries(makeScenarios(data).map(s => [s.id, s]));
  const mit = JSON.parse(fs.readFileSync(path.join(R, 'data/model/mitigations.json'), 'utf8'));
  return { data, grid, scen, runFire, cellOf, SEVERITY, TIME_OF_DAY, Evacuation, DEFAULT_PLAN, mit, waiting };
}

// The people results at another ember threshold: the same fire, plan and seed, with emberShare set (FW20).
const EMBER_BAND = [0.1, 0.5];
function altShare(E, j, share) {
  const sc = E.scen[j.fire], fire = E.runFire(E.grid, sc, { ...E.SEVERITY[j.sev], emberShare: share }, j.seed);
  return new E.Evacuation(E.data, E.grid, fire, sc, j.sev, { ...E.DEFAULT_PLAN }, j.seed, E.TIME_OF_DAY[TOD], WORLD).runToEnd();
}
// Persons per household of household h in this run.
const persons = (sim, h) => sim.hhPersons ? sim.hhPersons[h] : sim.data.A.demand.personsPerHousehold;

function runOne(E, j) {
  const { data, grid, scen } = E, sc = scen[j.fire], fire = E.runFire(grid, sc, E.SEVERITY[j.sev], j.seed);
  const sim = new E.Evacuation(data, grid, fire, sc, j.sev, { ...E.DEFAULT_PLAN }, j.seed, E.TIME_OF_DAY[TOD], WORLD);
  const nE = data.net.edges.length, end = sim.end, hh = sim.hh;
  // Fire on each segment within the run (fire-only: the same under every plan).
  const ember = new Uint8Array(nE), front = new Uint8Array(nE);
  for (let e = 0; e < nE; e++) { ember[e] = sim.tEmber[e] <= end ? 1 : 0; front[e] = sim.tFire[e] <= end ? 1 : 0; }
  // Synthetic persons per segment (before any trip; bought-out households: none in today's plan).
  const pe = new Float64Array(nE);
  for (let h = 0; h < hh.n; h++) pe[hh.edge[h]] += persons(sim, h);
  // Run to the end as sim.runToEnd() does, sampling the queues every BACKUP_EVERY model seconds (read-only).
  const { v } = sim, carry = new Float64Array(hh.n);
  for (let h = 0; h < hh.n; h++) if (hh.ride[h] >= 0) carry[hh.ride[h]] += persons(sim, h);
  const perCar = i => { const h = v.hh[i]; return h >= 0 ? (persons(sim, h) + carry[h]) / Math.max(1, hh.veh[h]) : 1; };
  const bpm = new Float64Array(nE), bpk = new Float64Array(nE);
  while (sim.t < sim.end) {
    sim.step();
    if (Math.round(sim.t) % BACKUP_EVERY) continue;
    const now = new Map();
    for (const lid of sim.active) {
      const L = sim.links[lid]; let p = 0;
      for (const i of L.q) if (sim.t >= v.enter[i] + L.ff) p += perCar(i);
      if (p) now.set(L.e, (now.get(L.e) || 0) + p);
    }
    for (const [e, p] of now) { bpm[e] += p * BACKUP_EVERY / 60; if (p > bpk[e]) bpk[e] = p; }
  }
  const S = sim.summary();
  const zi = new Map(data.layers.evacZones.map((z, i) => [z.id, i]));
  const backup = {};
  for (let e = 0; e < nE; e++) {
    if (!bpm[e] || !(data.net.edges[e].fireZone >= 2)) continue;
    const z = zi.get(data.net.edges[e].evacZone);
    if (z == null || !(sim.orderT[z] <= end || sim.warnT[z] <= end)) continue;
    backup[e] = [Math.round(bpm[e]), Math.round(bpk[e])]; // whole person-minutes and people (load size, PR #91)
  }
  // Areas: entrance (choke) timing, residents behind who had not left when the front reached it.
  const areas = {};
  for (const a of data.access?.areas || []) {
    if (!(a.residents > 0)) continue;
    const tF = Math.min(...a.chokeEdges.map(e => sim.tFire[e])), tE = Math.min(...a.chokeEdges.map(e => sim.tEmber[e]));
    const member = new Set(a.memberEdges);
    let res = 0, notLeft = 0, firstTold = Infinity;
    for (let h = 0; h < hh.n; h++) {
      if (!member.has(hh.edge[h])) continue;
      const p = persons(sim, h); res += p;
      const z = hh.zone[h]; firstTold = Math.min(firstTold, sim.orderT[z], sim.warnT[z]);
      const r = hh.ride[h] >= 0 ? hh.ride[h] : h;
      if (tF <= end && !hh.early[h] && !hh.gone[h] && hh.leftHome[r] > tF) notLeft += p;
    }
    const fits = a.chokeEdges.every(e => sim.engineOK[e]);
    const beyond5 = a.memberEdges.reduce((s, e) => s + (sim.engineReach0[e] > 300 ? pe[e] : 0), 0);
    areas[a.id] = { f: tF <= end ? 1 : 0, m: tE <= end ? 1 : 0, nl: Math.round(notLeft * 10) / 10, res: Math.round(res * 10) / 10,
      gap: tF <= end && firstTold < Infinity ? Math.round((tF - firstTold) / 60) : null, fits: fits ? 1 : 0, b5: Math.round(beyond5 * 10) / 10 };
  }
  // New roads and opened paths in the mitigation table: fire at the link (midpoint cell of each piece).
  const levers = {};
  for (const l of E.mit.levers) {
    const L = l.delta?.link; if (!L) continue;
    const pts = L.open ? L.open.map(id => data.edgeMid[id]) : [L.geom[Math.floor(L.geom.length / 2)]];
    const at = arr => Math.min(...pts.map(([x, y]) => { const c = E.cellOf(grid, x, y); return c < 0 ? Infinity : arr[c] * 60; }));
    levers[l.id] = { f: at(fire.arrival) <= end ? 1 : 0, m: at(fire.ember) <= end ? 1 : 0 };
  }
  let emberRes = 0, frontRes = 0; for (let e = 0; e < nE; e++) { if (ember[e]) emberRes += pe[e]; if (front[e]) frontRes += pe[e]; }
  let structCity = 0; for (const list of [data.structures?.structures || [], data.structures?.structuresOther || []]) for (const [c, k] of list) if (grid.inCity[c] && fire.arrival[c] <= sc.durationMin) structCity += k;
  const flat = e => /^BER/.test(data.net.edges[e].evacZone || '') && !(data.net.edges[e].fireZone >= 2);
  let flatsE = 0, flatsF = 0; for (let e = 0; e < nE; e++) if (flat(e)) { if (ember[e]) flatsE += pe[e]; if (front[e]) flatsF += pe[e]; }
  const run = { fire: j.fire, sev: j.sev, seed: j.seed, emberResidents: Math.round(emberRes), frontResidents: Math.round(frontRes),
    cutOff: S.vehiclesNoRoute, engineBeyond5: Math.round(S.engineReachBeyond5People), engineNoRoute: Math.round(S.engineReachUnreachablePeople),
    engineHill: Math.round(S.engineReachHillPeople), engineLiveMeanShare: S.engineReach5ShareLiveMean == null ? null : Math.round(S.engineReach5ShareLiveMean * 1000) / 1000,
    clearP90ModelMin: S.clearP90,
    // The two "people not yet out" results split four ways (Guided view, SOURCE_NOTES GV13); each set sums to the
    // mitigation table's ember and frontPeople measures for the same run. Persons, rounded to 0.1.
    split: Object.fromEntries(Object.entries({
      ember: [S.exposedHome, S.exposedNoVehicle, S.notOrderedExposed, S.exposedRoad],
      front: [S.fireFrontHome - S.fireFrontNoVehicle - S.fireFrontNotOrdered, S.fireFrontNoVehicle, S.fireFrontNotOrdered, S.fireFrontRoad],
    }).map(([k, v]) => [k, v.map(x => Math.round(x * 10) / 10)])),
    // Of the "never ordered" part, those whose zone was under a warning only (ember, front).
    splitWarned: [S.notOrderedWarnedExposed, S.fireFrontNotOrderedWarned].map(x => Math.round(x * 10) / 10),
    // Where those people live (js/sim.js summary; Guided view, MASTER 2026-11-24; SOURCE_NOTES FL1): [Berkeley's hill
    // fire zones (Fire Zones 2–3), the rest of Berkeley]; the remainder of each total live in other cities' zones or are
    // non-residents on the road. Persons, rounded to 0.1.
    zone: { ember: [S.emberHill, S.emberFlats].map(x => Math.round(x * 10) / 10), front: [S.frontHill, S.frontFlats].map(x => Math.round(x * 10) / 10) },
    // Synthetic residents of Berkeley streets outside Fire Zones 2–3 that embers or the fire front reached within the run,
    // whether or not they had left (SOURCE_NOTES FL3).
    flatsReached: { ember: Math.round(flatsE), front: Math.round(flatsF) },
    // People who may need a wheelchair van or ambulance on streets embers reached within 180 min of their zone's order or
    // warning (js/sim.js needsHelp; SOURCE_NOTES NH1–NH6, FL6): [middle, low end, high end].
    needsHelp: (o => o ? [o.value, ...o.range] : null)(S.needsHelp?.groups?.specialized?.transitDependent),
    // Structures inside Berkeley the fire front reached within the run (City footprints in Fire Zones 2–3, OpenStreetMap
    // outlines elsewhere, data/model/structures.json; the measure of tools/fire-wind-fit.mjs quake, WC8, FW15, FW19).
    structuresCity: Math.round(structCity),
    // The people results with the ember threshold (js/fire.js EMBER_SHARE, 0.25, an assumption; FW11) at the ends of
    // the band EMBER_BAND: [embers, fire front] per share, each from its own run (embers also steer routing; FW20).
    emberBand: Object.fromEntries(EMBER_BAND.map(share => { const S2 = altShare(E, j, share); return [share, [S2.exposedHome + S2.exposedRoad + S2.exposedNoVehicle + S2.notOrderedExposed, S2.fireFrontHome + S2.fireFrontRoad].map(x => Math.round(x * 10) / 10)]; })) };
  return { j, run, backup, ember: Buffer.from(ember).toString('base64'), front: Buffer.from(front).toString('base64'), pe: Array.from(pe, x => Math.round(x * 100) / 100), areas, levers };
}

// Engine reach at ignition under the pre-2026-11-05 night parking rule (Expert-view scenario setting): fire-independent.
// Engine reach at ignition under the two night parking rules. Fire-independent except on fires that change the street
// network (the earthquake's fault closures, SOURCE_NOTES FF27), which get their own runs (parkingByFire).
function parkingAlt(E, seed, fireId = 'eastWind') {
  const sc = E.scen[fireId], fire = E.runFire(E.grid, sc, E.SEVERITY.central, seed), out = {};
  for (const rule of ['count2026', 'pre20261105']) {
    const sim = new E.Evacuation(E.data, E.grid, fire, sc, 'central', { ...E.DEFAULT_PLAN }, seed, E.TIME_OF_DAY[TOD], { ...WORLD, ...(rule === 'count2026' ? {} : { nightParking: rule }) });
    const S = sim.summary();
    out[rule] = { engineBeyond5: Math.round(S.engineReachBeyond5People), engineNoRoute: Math.round(S.engineReachUnreachablePeople),
      areaFits: Object.fromEntries((E.data.access?.areas || []).filter(a => a.residents > 0).map(a => [a.id, a.chokeEdges.every(e => sim.engineOK[e]) ? 1 : 0])) };
  }
  return out;
}

if (!isMainThread) {
  const E = await setup();
  parentPort.on('message', j => {
    if (!j) process.exit(0);
    parentPort.postMessage(j.parking ? { j, parking: parkingAlt(E, j.seed, j.parkingFire) } : runOne(E, j));
  });
  parentPort.postMessage(null);
} else {
  const workers = +arg('--workers', Math.max(1, os.cpus().length - 1)), nSeeds = +arg('--seeds', 5);
  const seeds = Array.from({ length: nSeeds }, (_, i) => i + 1);
  const NETWORK_FIRES = FIRES.filter(f => f === 'quake'); // fires whose street network differs (fault closures)
  const jobs = [...seeds.map(seed => ({ parking: true, seed })), ...NETWORK_FIRES.flatMap(parkingFire => seeds.map(seed => ({ parking: true, seed, parkingFire }))), ...FIRES.flatMap(fire => sevsFor(fire).flatMap(sev => seeds.map(seed => ({ fire, sev, seed }))))];
  const t0 = Date.now(), results = [];
  await new Promise((done, fail) => {
    let next = 0, live = 0;
    for (let w = 0; w < Math.min(workers, jobs.length); w++) {
      const W = new Worker(SELF); live++;
      W.on('error', fail);
      W.on('exit', () => { if (--live === 0) done(); });
      W.on('message', m => {
        if (m) { results.push(m); console.log(`${results.length}/${jobs.length} ${m.j.parking ? `parking seed ${m.j.seed}` : `${m.j.fire} ${m.j.sev} ${m.j.seed}`} ${((Date.now() - t0) / 60000).toFixed(1)} min`); }
        W.postMessage(next < jobs.length ? jobs[next++] : null);
      });
    }
  });
  const { loadData } = await import(R + '/js/data.js');
  const data = await loadData(async (p, k) => { const b = fs.readFileSync(path.resolve(R, p)); return k === 'json' ? JSON.parse(b) : b.buffer.slice(b.byteOffset, b.byteOffset + b.length); });
  const nE = data.net.edges.length, mit = JSON.parse(fs.readFileSync(path.join(R, 'data/model/mitigations.json'), 'utf8'));
  const egress = JSON.parse(fs.readFileSync(path.join(R, 'data/model/egress-candidates.json'), 'utf8'));
  // In a fixed order, so sums of floating-point values (residentsPerEdge) do not depend on which worker finished first.
  const runs = results.filter(r => !r.j.parking).sort((a, b) => FIRES.indexOf(a.j.fire) - FIRES.indexOf(b.j.fire) || ALL_SEVS.indexOf(a.j.sev) - ALL_SEVS.indexOf(b.j.sev) || a.j.seed - b.j.seed);
  const core = runs.filter(r => SEVS.includes(r.j.sev));
  const dec = s => Buffer.from(s, 'base64');
  const digits = counts => Array.from(counts, c => c.toString(36)).join('');
  const streets = {}, areas = {}, levers = {}, backups = {};
  const peSum = new Float64Array(nE);
  for (const r of core) for (let e = 0; e < nE; e++) peSum[e] += r.pe[e];
  for (const fire of FIRES) {
    streets[fire] = {}; areas[fire] = {}; levers[fire] = {};
    for (const sev of sevsFor(fire)) {
      const rs = runs.filter(r => r.j.fire === fire && r.j.sev === sev).sort((a, b) => a.j.seed - b.j.seed);
      const em = new Uint8Array(nE), fr = new Uint8Array(nE);
      for (const r of rs) { const a = dec(r.ember), b = dec(r.front); for (let e = 0; e < nE; e++) { em[e] += a[e]; fr[e] += b[e]; } }
      streets[fire][sev] = { runs: rs.length, ember: digits(em), front: digits(fr) };
      // Backups: segments with at least BACKUP_MIN person-minutes in some run; per run (seed order) person-minutes and
      // the most people waiting at once (0 where the segment had no qualifying backup in that run).
      const keep = [...new Set(rs.flatMap(r => Object.keys(r.backup).map(Number)))].filter(e => rs.some(r => (r.backup[e]?.[0] || 0) >= BACKUP_MIN)).sort((a, b) => a - b);
      backups[fire] ||= {};
      backups[fire][sev] = { seeds: rs.map(r => r.j.seed), edges: keep, pm: keep.map(e => rs.map(r => r.backup[e]?.[0] || 0)), peak: keep.map(e => rs.map(r => r.backup[e]?.[1] || 0)) };
      for (const r of rs) {
        for (const [id, a] of Object.entries(r.areas)) {
          const A = areas[fire][id] ||= { front: {}, ember: {}, notLeft: [], gapMin: [] };
          A.front[sev] = [(A.front[sev]?.[0] || 0) + a.f, (A.front[sev]?.[1] || 0) + 1];
          A.ember[sev] = [(A.ember[sev]?.[0] || 0) + a.m, (A.ember[sev]?.[1] || 0) + 1];
          if (a.f && SEVS.includes(sev)) { A.notLeft.push(a.nl); if (a.gap != null) A.gapMin.push(a.gap); }
        }
        for (const [id, l] of Object.entries(r.levers)) {
          const L = levers[fire][id] ||= { front: {}, ember: {} };
          L.front[sev] = [(L.front[sev]?.[0] || 0) + l.f, (L.front[sev]?.[1] || 0) + 1];
          L.ember[sev] = [(L.ember[sev]?.[0] || 0) + l.m, (L.ember[sev]?.[1] || 0) + 1];
        }
      }
    }
  }
  // Fire-independent per area: residents (mean over runs) and engine fit at the entrance per parking draw (seed).
  const areaStatic = {};
  const central = runs.filter(r => r.j.fire === 'eastWind' && r.j.sev === 'central');
  for (const a of data.access?.areas || []) {
    if (!(a.residents > 0)) continue;
    const rs = core.map(r => r.areas[a.id]).filter(Boolean);
    const alt = results.filter(r => r.j.parking && !r.j.parkingFire).map(r => r.parking.pre20261105.areaFits[a.id]);
    areaStatic[a.id] = { residents: Math.round(10 * rs.reduce((s, x) => s + x.res, 0) / rs.length) / 10,
      engineFits: [central.reduce((s, r) => s + (r.areas[a.id]?.fits || 0), 0), central.length],
      engineFitsAltRule: [alt.reduce((s, x) => s + (x || 0), 0), alt.length],
      beyond5: Math.round(10 * central.reduce((s, r) => s + (r.areas[a.id]?.b5 || 0), 0) / Math.max(1, central.length)) / 10 };
  }
  const leverStatic = {};
  for (const l of mit.levers) {
    const L = l.delta?.link; if (!L) continue;
    const c = egress.candidates.find(x => x.id === L.id);
    leverStatic[l.id] = { residentsFreed: c?.access?.asIs?.residentsFreed ?? null, hillResidentsFreed: c?.access?.asIs?.hillResidentsFreed ?? null,
      source: c ? `data/model/egress-candidates.json, candidate ${L.id}, access.asIs.residentsFreed (tools/access-constraints.mjs --links, built ${egress.meta?.built || 'n/a'})` : null };
  }
  const parkingRow = r => ({ seed: r.j.seed, count2026: { engineBeyond5: r.parking.count2026.engineBeyond5, engineNoRoute: r.parking.count2026.engineNoRoute }, pre20261105: { engineBeyond5: r.parking.pre20261105.engineBeyond5, engineNoRoute: r.parking.pre20261105.engineNoRoute } });
  const parkingByFire = Object.fromEntries(NETWORK_FIRES.map(f => [f, results.filter(r => r.j.parkingFire === f).sort((a, b) => a.j.seed - b.j.seed).map(parkingRow)]));
  const parking = results.filter(r => r.j.parking && !r.j.parkingFire).sort((a, b) => a.j.seed - b.j.seed).map(r => ({ seed: r.j.seed, count2026: { engineBeyond5: r.parking.count2026.engineBeyond5, engineNoRoute: r.parking.count2026.engineNoRoute }, pre20261105: { engineBeyond5: r.parking.pre20261105.engineBeyond5, engineNoRoute: r.parking.pre20261105.engineNoRoute } }));
  const out = {
    meta: { built: new Date().toISOString().slice(0, 10), tool: 'tools/spread-access.mjs', fires: FIRES, severities: SEVS, paceOnly: { severities: PACE_ONLY, fires: FIRES.filter(paceApplies), note: 'Stored per fire and severity for Guided view\'s pace picker; pooled figures (residentsPerEdge, areaStatic, notLeftMedian, gapMedianMin) and the 15-run classes count low/central/high only (SOURCE_NOTES FP13).' }, seeds, timeOfDay: TOD, plan: 'DEFAULT_PLAN (js/sim.js): today\'s plan', world: WORLD,
      runs: runs.length, wallMin: Math.round((Date.now() - t0) / 6000) / 10, edges: nE,
      note: 'Educational comparison, not a prediction and not an official evacuation plan. Fires are illustrative scenario outputs; people are synthetic households; minutes are model time, not a forecast. A share of runs is not a probability.',
      encoding: 'streets[fire][severity].ember/front: one base-36 digit per street segment (network edge id order), the number of runs (of streets[fire][severity].runs) in which the modeled embers or fire front reached the segment\'s midpoint cell within the run' },
    residentsPerEdge: Array.from(peSum, x => Math.round(10 * x / core.length) / 10),
    streets, areas, areaStatic, levers, leverStatic, parking, parkingByFire, backups,
    backupsNote: `backups[fire][severity]: hill street segments (Fire Zones 2–3) in zones ordered or warned during the run; pm = person-minutes in waiting cars over the run, peak = most people waiting at once, per seed; sampled every ${BACKUP_EVERY} model seconds; segments under ${BACKUP_MIN} person-minutes in every run left out (model rule, SOURCE_NOTES GV25).`,
    runs: runs.map(r => r.run).sort((a, b) => FIRES.indexOf(a.fire) - FIRES.indexOf(b.fire) || ALL_SEVS.indexOf(a.sev) - ALL_SEVS.indexOf(b.sev) || a.seed - b.seed),
  };
  // Keep only what the page needs: drop per-area entries never reached and with no residents.
  for (const fire of FIRES) for (const [id, A] of Object.entries(areas[fire])) {
    const med = xs => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
    A.notLeftMedian = med(A.notLeft); A.notLeftMax = A.notLeft.length ? Math.max(...A.notLeft) : null; A.gapMedianMin = med(A.gapMin);
    delete A.notLeft; delete A.gapMin;
    if (!Object.values(A.front).some(v => v[0]) && !Object.values(A.ember).some(v => v[0])) delete areas[fire][id];
  }
  const file = path.join(R, 'data/model/spread-access.json');
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`wrote ${file} (${(fs.statSync(file).size / 1024).toFixed(0)} kB), ${runs.length} runs in ${out.meta.wallMin} min`);
}
