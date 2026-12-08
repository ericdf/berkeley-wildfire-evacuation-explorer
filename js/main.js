import { loadData } from './data.js';
import { buildFireGrid, runFire, fireGridFor, cellOf, demAt, FUEL, LB_MAX, CELL, WIND_REF_MPH, EMBER_SHARE, URBAN_EMBER, ROTHERMEL_WIND, headWind } from './fire.js';
import { makeScenarios, familyOf, comparisonCases, familyWinds, QUAKE_ROS_FACTOR, SEVERITY, SEVERITY_NOTE, TIME_OF_DAY, TIME_NOTE, ETE_TARGETS } from './scenarios.js';
import { Evacuation, DEFAULT_PLAN, titleCase } from './sim.js';
import { PARKING_PLANS, ENFORCE_PLANS } from './parking.js';
import { PRESETS, FIRES } from './presets.js';
import { MapView, STREET_MODES, RISE_BINS, swatch } from './map.js';
import { fromUTM } from '../tools/utm.mjs';
import { accessCard, accessSummary, accessTable, accessLegend } from './access.js';
import { ROUTING, routingOf, complianceOf, worseOff, worseOffBeyondChance } from './guidance.js';
import { SHUTOFF } from './operations.js';
import { loadMitigations, mit, MEASURES } from './mitigate.js';
import { conflict, stackOf, dataFor } from './levers.js';
import { LINK_PROVENANCE } from '../tools/egress-link.mjs';
import { loadSpread, spread, PALETTE, edgeClasses, areaEdgeClasses } from './explore.js';
import { guidedUI } from './guided.js';
import { direction, chip } from './robust.js';
// localStorage can be missing or throw (private windows, blocked site data); the page works without it.
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };

const $ = id => document.getElementById(id);
const fmt = (x, d = 0) => x == null || Number.isNaN(x) ? '—' : x === Infinity ? '∞' : Number(x).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const mins = x => x == null ? '—' : x === Infinity ? 'none' : `${fmt(x)} min`;
const hm = s => { const m = Math.floor(s / 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };
const expertOnly = html => html.replace(/^<tr /, '<tr class="expert-only" '); // Expert view only (model time; product brief)
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const CAT = { sourced: 'sourced', derived: 'derived', assumption: 'assumption', 'model rule': 'rule', mixed: 'derived', synthetic: 'synthetic', unknown: 'missing' };
const badge = (cat, tip) => `<span class="badge b-${CAT[cat] || 'missing'}"${tip ? ` title="${esc(tip)}"` : ''}>${cat === 'unknown' ? 'no data' : cat}${tip ? ' ⓘ' : ''}</span>`;
const srcCat = src => !src ? 'unknown' : src.startsWith('city:') ? 'sourced' : src.startsWith('assumption:') ? 'assumption' : src.startsWith('derived:') ? 'derived' : src === 'unknown' ? 'unknown' : 'derived';

const A_NOTE = k => data.A._meta[k]?.note || '';
const state = {
  plans: { A: { ...DEFAULT_PLAN, name: 'Plan A: baseline' }, B: { ...DEFAULT_PLAN, name: 'Plan B: leave early + targeted parking', earlyShare: 0.5, hillsParking: 'narrow' } },
  editing: 'A', preset: null, fire: null, playing: false, speed: 900, sim: null, fires: new Map(), batch: 0,
};

const [data] = await Promise.all([loadData(undefined, { lite: true }), loadMitigations(), loadSpread()]);
const grid = buildFireGrid(data);
const scenarios = makeScenarios(data);
state.fire = FIRES.find(f => f.id === store.get('bhe-fire'))?.id ?? FIRES[0].id;
const map = new MapView($('map'), data);
$('loading').remove();
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

// ---------- controls ----------
for (const s of scenarios) $('scenario').add(new Option(s.name, s.id));
// Expert view opens on Guided view's fire: the east-wind fire from Grizzly Peak, or the last fire picked (Eric, 2026-12-08;
// the Preset menu lists the 1923 repeat first, which was the default when Expert view opened directly).
if (scenarios.some(s => s.id === state.fire)) $('scenario').value = state.fire;
for (const [k, v] of Object.entries(TIME_OF_DAY)) $('tod').add(new Option(v.label, k));
for (const [k, v] of Object.entries(STREET_MODES)) $('street-mode').add(new Option(v, k));
for (const n of data.names) $('street-names').append(new Option(titleCase(n)));
for (const n of [...data.layers.neighborhoods].sort((a, b) => a.name.localeCompare(b.name))) $('nbhd').add(new Option(n.name.replace(/\bBerekley\b/g, 'Berkeley'), n.name)); // the source layer spells one name "Berekley"
const LAYER_NAMES = { terrain: 'Terrain (DEM)', contours: 'Contours', streets: 'Streets', paths: 'Paths & stairways', evacZones: 'Evacuation zones', fireZones: 'Fire Zones 2–3',
  neighborhoods: 'Neighborhoods', fire1923: '1923 boundary', cityBoundary: 'City limits', stations: 'Stations & shelters', noParking: 'No-parking signs', tightTurns: 'Tight turns', access: 'Access constraints', demand: 'Residents 75+ (ACS)', structures: 'Structures (Fire Zones 2–3)',
  fire: 'Fire & embers', vehicles: 'Vehicles', queues: 'Queues', responder: 'Responder route' };
for (const [k, label] of Object.entries(LAYER_NAMES)) {
  if ((k === 'access' && !data.access) || (k === 'demand' && !data.demand) || (k === 'structures' && !data.structures)) continue; // optional data files
  const l = document.createElement('label');
  l.innerHTML = `<input type="checkbox" ${map.layers[k] ? 'checked' : ''}> ${label}`;
  l.querySelector('input').dataset.k = k;
  l.querySelector('input').onchange = e => { map.layers[k] = e.target.checked; if (k === 'access') inspect(map.selected); map.draw(); legend(); };
  $('layers').append(l);
}

function syncLayerBoxes() { $('layers').querySelectorAll('input[data-k]').forEach(b => b.checked = !!map.layers[b.dataset.k]); $('street-mode').value = map.streetMode; }
const scenario = () => scenarios.find(s => s.id === $('scenario').value);
const PLAN_FIELDS = ['name', 'alertKm', 'orderDelayMin', 'hillsOrderMin', 'earlyShare', 'earlyZones', 'hillsParking', 'parkingEnforce', 'r0',
  'contraflow', 'contraflowMode', 'contraflowPower', 'contraflowFallback', 'police', 'officers', 'officerDelayMin'];
function showPlan() {
  const p = state.plans[state.editing];
  for (const f of PLAN_FIELDS) $(`p-${f}`).value = p[f] ?? DEFAULT_PLAN[f] ?? '';
  document.querySelectorAll('#plan-tabs button').forEach(b => { b.classList.toggle('on', b.dataset.plan === state.editing); b.setAttribute('aria-pressed', String(b.dataset.plan === state.editing)); });
  parkingNote(); r0Note(); opsNote();
  showRouting(); // driver information and routing (js/guidance.js)
}
function readPlan() {
  const p = state.plans[state.editing];
  p.name = $('p-name').value || `Plan ${state.editing}`;
  p.alertKm = +$('p-alertKm').value; p.orderDelayMin = +$('p-orderDelayMin').value;
  p.hillsOrderMin = $('p-hillsOrderMin').value === '' ? null : +$('p-hillsOrderMin').value;
  p.earlyShare = +$('p-earlyShare').value; p.earlyZones = $('p-earlyZones').value; p.hillsParking = $('p-hillsParking').value; p.parkingEnforce = $('p-parkingEnforce').value || 'none';
  p.r0 = $('p-r0').value || 'none';
  p.contraflow = $('p-contraflow').value; p.contraflowMode = $('p-contraflowMode').value; p.contraflowPower = $('p-contraflowPower').value; p.contraflowFallback = $('p-contraflowFallback').value;
  p.police = $('p-police').value; p.officers = +$('p-officers').value; p.officerDelayMin = +$('p-officerDelayMin').value;
  parkingNote(); r0Note(); opsNote();
}
// ---------- traffic operations: contraflow, police control (plan) and power shutoff (scenario); js/operations.js ----------
const OPS = () => data.A.operations;
function opsNote() {
  const p = state.plans[state.editing], O = OPS(), cf = $('p-contraflow').value, signs = $('p-contraflowMode').value === 'signs';
  $('cf-opts').hidden = cf === 'none';
  document.querySelectorAll('.cf-signs').forEach(el => el.hidden = !signs);
  const lane = data.A.access.movingLaneM / 0.3048, cost = O.contraflow.costPerEntryUSD[$('p-contraflowPower').value];
  $('cf-note').innerHTML = cf === 'none' ? '' : `${cf === 'main' ? `${fmt(data.contraflow?.meta.segments)} street segments on ${fmt(data.contraflow?.meta.streets)} streets that carried the most order-zone traffic out of the hills in status-quo runs, plus the entrances of the larger access-constrained areas ${badge('model rule', data.contraflow?.meta.rule)}.`
    : `${(p.contraflowEdges || []).length} street segments chosen. Click a street on the map and use “Add to contraflow” in the Inspector.`}
    A street runs two outbound lanes only where at least ${fmt(2 * lane)} ft stays clear between this plan's parked cars; narrower streets stay two-way (the Inspector says which). Once it starts, nobody drives in: returning commuters turn back or find another way, and the model sends no engine up it. Junction capacity is unchanged. ${signs
    ? `Signs switch on ${O.contraflow.signDelayMin} min after the zone's order${$('p-contraflowPower').value === 'mechanical' ? ` plus ${O.contraflow.mechanicalExtraMin} min to swing gates and unfold signs by hand` : ''} ${badge('assumption', A_NOTE('operations.contraflow'))}; a sign fails if the fire reaches it first${$('p-contraflowPower').value === 'grid' ? ' or the power is shut off' : ''}. ${cost ? `Signs cost about $${fmt(cost[0] / 1000)}k–$${fmt(cost[1] / 1000)}k per entry point; gates are not costed` : 'No public unit cost was found for mechanical signs and gates'} ${badge('assumption', A_NOTE('operations.contraflow.costPerEntryUSD'))}.`
    : `One officer per entry point (each junction where a driver could turn into the closed direction), from the shared pool below ${badge('assumption', A_NOTE('operations.contraflow'))}.`}`;
  const pol = $('p-police').value;
  $('police-note').innerHTML = pol === 'none' && cf === 'none' ? '' : `Officers ${badge('assumption', A_NOTE('operations.police.officers'))} staff contraflow entry points first, then junctions on the evacuation routes, busiest first. ${pol === 'none' ? '' : `A junction an officer controls passes ${Math.round(O.police.capacityUplift * 100)}% more vehicles than its model capacity and lets traffic heading out go first ${badge('assumption', A_NOTE('operations.police.capacityUplift'))}. The 2025 Evacuation Time Study keeps signals on normal timing and models staffed control only where plans call for it (§4.3), so its times assume none of this.`}`;
}
function shutoffNote() {
  const v = $('powerShutoff').value;
  $('shutoff-note').innerHTML = v === 'none' ? '' : `${esc(SHUTOFF[v])}: each dark signal runs as an all-way stop (California Vehicle Code §21800(d)) and passes at most about ${fmt(OPS().powerShutoff.allWayStopVph)} vehicles per hour ${badge('assumption', A_NOTE('operations.powerShutoff.allWayStopVph'))}. No signal is assumed to have battery backup. Grid-powered contraflow signs fail. ${badge('model rule', A_NOTE('operations.powerShutoff'))}`;
}
$('powerShutoff').onchange = () => { shutoffNote(); newRun(); };
// Hayward Fault earthquake (scenario setting, Expert view, off by default; SOURCE_NOTES EQ10, docs/design/earthquake-fire.md option A).
function quakeNote() {
  const v = $('quake').value, F = data.faultClosures;
  $('quake-note').innerHTML = v === 'none' ? '' : !F ? 'The closure list (data/model/fault-closures.json) did not load; no street closes.'
    : `${fmt(F[v].length)} street segments close to through traffic and fire engines before the fire starts ${badge('model rule', F.meta[v])}; residents on a closed segment can still drive off it. Every City signal is dark, as in the citywide power shutoff ${badge('assumption', 'No source gives power outages for a Hayward Fault rupture; the USGS HayWired scenario describes shaking, not outages (SOURCE_NOTES EQ3).')}. ${scenario().kind === 'earthquake' ? 'This earthquake scenario uses the lower bound unless you choose the upper one here.' : '<b>The fire is still the wildfire scenario\'s</b>: one start at the wildland edge on a dry east wind. An earthquake fire starts in buildings, several at once, on whatever wind is blowing: choose a Hayward Fault earthquake scenario for that.'}`;
}
$('quake').onchange = () => { quakeNote(); newRun(); };
// Visibility (scenario setting, Expert view, off by default; SOURCE_NOTES VZ1–VZ6).
function visibilityNote() {
  const V = data.A.visibility, P = V?.poor;
  const capCut = P ? Math.round(100 * (1 - P.capacityFactor)) : 0;
  $('visibility-note').innerHTML = $('visibility').value !== 'poor' || !P ? '' : `Every street's free-flow speed is ${+(100 * (1 - P.speedFactor)).toFixed(1)}% lower, for residents' cars and fire engines alike ${badge('sourced', V.source)}${capCut ? `, and every lane and junction carries ${fmt(capCut)}% fewer vehicles per hour` : ''}. FHWA gives this for one fog case study, not for city streets, so applying it to every street is ${badge('assumption', 'FHWA has no fog or smoke figure for urban streets or arterials; its arterial figures cover rain and snow (SOURCE_NOTES VZ3).')}. ${capCut ? '' : `Capacity is not cut ${badge('assumption', 'FHWA\'s Road Weather page gives 12% for low visibility on freeways, citing HCM 2000, which could not be read; FHWA-HOP-07-073 reports that the HCM found no study quantifying fog\'s effect on capacity (SOURCE_NOTES VZ2). Eric, 2026-11-05: leave capacity uncut.')}: each lane and junction passes as many vehicles per hour as on a clear day. `}${esc(V.fireNote)}`;
}
$('visibility').onchange = () => { visibilityNote(); newRun(); };
// Signal green share (scenario setting, Expert view; SOURCE_NOTES CD21). Central is today's model.
function signalNote() {
  const S = data.A.intersections.signals, G = S?.levels[$('signalGreen').value]; if (!G) { $('signalgreen-note').innerHTML = ''; return; }
  const u = 1 - S.phases * S.lostSPerPhase / G.cycleS;
  $('signalgreen-note').innerHTML = `Each approach to a signal passes at most lanes × ${fmt(S.satFlowPerLaneVph)} vehicles per hour × its green share ${badge('sourced', 'FHWA Traffic Signal Timing Manual (FHWA-HOP-08-024) Eq. 3-2 and p. 3-6; the 2025 Time Study uses the same rule (pp. 4-2 to 4-4). SOURCE_NOTES CD21.')}. The City has not published its signal timings, so the green shares are ${badge('assumption', A_NOTE('intersections.signals'))}: pre-timed signals give the street of the highest road class ${G.majorGC.toFixed(2)} and the other streets ${G.minorGC.toFixed(2)}; actuated signals, and every signal outside Berkeley, give the street with more cars on its approaches ${Math.round(S.actuatedMainShare * 100)}% of the usable ${u.toFixed(2)} (a ${G.cycleS} s cycle less ${S.phases} × ${S.lostSPerPhase} s lost), or all of it when the other street has none.`;
}
$('signalGreen').onchange = () => { signalNote(); newRun(); };
// Home-to-street access time (scenario, both plans, Expert view; tools/walk-access.mjs, SOURCE_NOTES WA13). Off by default.
const walkNote = () => {
  const W = data.walk, on = $('walkAccess').value === 'terrain';
  $('walk-note').innerHTML = !on ? '' : !W ? (data.deferredDone ? 'data/model/walk-access.json is missing: no access time is applied.' : 'Loading the access-time data…')
    : `Each departing household leaves its street later by the terrain's extra walking time from door to curb for three legs (two trips out with belongings, one back) ${badge('assumption', 'Three legs is this project\'s assumption. Walking speed on slopes: Tobler\'s hiking function; stairs: Fruin\'s free-flow stair speeds (SOURCE_NOTES WA4–WA6).')}, drawn from its street segment's spread across hill homes ${badge('derived', 'Microsoft building footprints and the 4 m lidar DEM: height and distance from each footprint centroid to the nearest point of its street (tools/walk-access.mjs). Only per-segment percentiles are kept.')}. Across ${fmt(W.meta.counts.hillBuildings)} hill buildings the median is ${fmt(W.meta.counts.delayS.central[0])} s and the 90th percentile ${fmt(W.meta.counts.delayS.central[1])} s; for people with reduced mobility ${fmt(W.meta.counts.delayS.reduced[0])} and ${fmt(W.meta.counts.delayS.reduced[1])} s, which this setting does not apply. The Time Study's mobilization times may already include part of this walk.`;
};
$('walkAccess').onchange = () => { walkNote(); newRun(); };
// Night parking on narrow hill streets (Expert view, both plans; SOURCE_NOTES EV1–EV3, NP1–NP4). Acts only at night.
function nightParkingNote() {
  const N = data.A.parking.range.night, ft = m => fmt(m / 0.3048);
  $('nightparking-note').innerHTML = $('nightParking').value === 'pre20261105'
    ? `The rule used before 2026-11-05: residents stop parking a second side where under ${ft(data.A.parking.range.minLeftForCarsM)} ft would remain ${badge('model rule', A_NOTE('parking.range'))}, so most hill streets of 24 ft or less have cars on one side at night. Results match the simulator as it was before the night count.`
    : `At night, on hill streets ${ft(N.narrowMinM)}–${ft(N.narrowMaxM)} ft wide, residents park both sides on ${fmt(100 * N.narrowBothShareHills)}% of segments, leaving one car's width (${ft(N.narrowPinchClearM)} ft): cars take turns and a modeled engine does not pass ${badge('assumption', A_NOTE('parking.range.night.narrow'))}. From one night's count at about 1 a.m. on 11 narrow blocks.`;
}
$('nightParking').onchange = () => { nightParkingNote(); newRun(); };
// Fuel (scenario setting, Expert view, off by default): LANDFIRE FBFM40 in place of the fire-zone proxy (js/fire.js withLandfireFuel).
function fuelNote() {
  const on = $('fuel').value === 'landfire', M = data.fuel40?.meta;
  if (!data.fuel40 && data.deferredDone) { $('fuel').value = 'proxy'; $('fuel').disabled = true; }
  // Before the deferred data arrive (js/data.js), a loading line, so the change handler still reaches newRun(), which waits for them.
  $('fuel-note').innerHTML = !on ? '' : !M ? (data.deferredDone ? 'data/terrain/fbfm40.* is missing: the fire-zone proxy is used.' : 'Loading the LANDFIRE fuel data…') : `Spread factors from LANDFIRE ${esc(M.version)} FBFM40 fuel models on the fire grid ${badge('sourced', M.product)}, each factor Rothermel's relative surface spread rate for its Scott and Burgan (2005) fuel model ${badge('model rule', M.provenance.factorRule)}. Urban cells (NB1) keep the fire-zone proxy; ember throw and landing keep the proxy too. This changes the illustrative fire only; it is not a fire-behavior prediction. Comparison in docs/fire-validation.md.`;
}
$('fuel').onchange = () => { fuelNote(); newRun(); };
// Streets I choose: the clicked segment and the same-named two-way street running on from it.
function sameStreet(id) {
  const edges = data.net.edges, name = edges[id].name, seen = new Set([id]), stack = [id];
  const two = e => e.mode === 'vehicle' && !e.disconnected && e.lanes[0] > 0 && e.lanes[1] > 0;
  while (stack.length) { const e = edges[stack.pop()]; for (const n of [e.a, e.b]) for (const o of data.nodeEdges[n]) if (!seen.has(o) && edges[o].name === name && two(edges[o])) { seen.add(o); stack.push(o); } }
  return [...seen].filter(i => two(edges[i]));
}
function toggleContraflow(id) {
  const p = state.plans[state.editing], cur = new Set(p.contraflowEdges || []), ids = sameStreet(id), on = ids.every(i => cur.has(i));
  for (const i of ids) on ? cur.delete(i) : cur.add(i);
  p.contraflowEdges = [...cur]; p.contraflow = 'custom'; $('p-contraflow').value = 'custom';
  state.preset = null;
  opsNote(); newRun();
}
// ---------- future growth (scenario) and R0 (plan) ----------
// Growth is part of the world both plans face. Guided view always runs today's population.
// Household mix, Fuel and weekday placement (Expert view) join the world only when they are not today's, so default jobs and keys are unchanged.
const world = () => document.body.classList.contains('simple') ? { growth: 'none', powerShutoff: 'none' }
  : { growth: $('growth').value, powerShutoff: $('powerShutoff').value, ...($('quake').value !== 'none' ? { quake: $('quake').value } : {}), ...($('visibility').value === 'poor' ? { visibility: 'poor' } : {}), ...($('signalGreen').value !== 'central' ? { signalGreen: $('signalGreen').value } : {}), ...($('householdMix').value === 'citywide' ? { householdMix: 'citywide' } : {}), ...($('fuel').value === 'landfire' ? { fuel: 'landfire' } : {}), ...($('nrPlacement').value !== 'area' ? { nrPlacement: $('nrPlacement').value } : {}), ...($('walkAccess').value !== 'none' ? { walkAccess: $('walkAccess').value } : {}), ...($('nightParking').value !== 'count2026' ? { nightParking: $('nightParking').value } : {}) };
// Household mix (Expert view, both plans; SOURCE_NOTES DM1–DM9, DM18). By place is the default; without
// data/model/demand-by-zone.json the simulator falls back to the Time Study's citywide mix.
if (!data.demand) { const o = $('householdMix').querySelector('option[value="place"]'); o.disabled = true; o.textContent += ' (needs data/model/demand-by-zone.json)'; $('householdMix').value = 'citywide'; }
function mixNote() {
  const D = data.A.demand, g = data.demand?.aggregate?.berkeley, pct = s => s ? `${(s.value * 100).toFixed(1)}% (${(s.range[0] * 100).toFixed(1)}–${(s.range[1] * 100).toFixed(1)}%)` : '—';
  $('mix-note').innerHTML = $('householdMix').value !== 'place'
    ? `Every zone: ${D.personsPerHousehold} persons per household and ${(D.householdsWithoutVehicleShare * 100).toFixed(2)}% of households without a vehicle, from the 2025 Evacuation Time Study's resident survey ${badge('sourced')}. The simulator uses these to check its traffic against the study (calibration); the default uses the ACS by place (SOURCE_NOTES DM3, DM18).`
    : `Each zone with households in its 2020 Census blocks (${fmt(data.demand._meta.zonesUsable)} of ${fmt(data.layers.evacZones.length)}) uses its own persons per household and share of households without a vehicle, from ACS 2020–2024 block groups allocated by housing units ${badge('derived', 'tools/build-demand.mjs; the block group\'s rates are assumed to hold in each of its blocks')}; the rest keep the Time Study's ${D.personsPerHousehold} and ${(D.householdsWithoutVehicleShare * 100).toFixed(2)}%. Berkeley's zones together: ${pct(g?.zeroVehicle)} without a vehicle, ${g?.personsPerHousehold?.value.toFixed(2)} persons per household. The Time Study's resident survey gives 7.47%; the ACS is the larger, census-based measure, and a self-selected survey can under-count carless renters and students (SOURCE_NOTES DM3, DM18). Vehicles per driving household, mobilization and ridesharing are the Time Study's.`
};
$('householdMix').onchange = () => { mixNote(); newRun(); };
function placementNote() {
  const wp = data.workplaces, on = $('nrPlacement').value === 'workplace';
  if (!wp && data.deferredDone) { const o = $('nrPlacement').querySelector('option[value="workplace"]'); o.disabled = true; o.textContent += ' (needs data/model/workplaces.json)'; }
  $('placement-note').innerHTML = !on ? '' : !wp ? (data.deferredDone ? 'data/model/workplaces.json is missing: non-residents are placed by the Time Study\'s areas.' : 'Loading the workplace data…') : `The 2025 Evacuation Time Study's employee, student and visitor vehicles per area stay the same ${badge('sourced')}. Employees park on streets within ${wp.params.walkM} m of the workplace blocks where LEHD LODES 2023 counts jobs held by people living outside Berkeley ${badge('derived')}; UC employee and commuting-student cars fill UC's off-street parking first (OpenStreetMap facilities scaled to UC's published 5,500 spaces), the rest park on streets near campus as before; Lab employees park in the Lab's lots ${badge('model rule')}. Visitors and on-campus students are placed as before. See docs/weekday-placement.md.`;
}
placementNote();
$('nrPlacement').onchange = () => { placementNote(); newRun(); };
for (const [k, o] of Object.entries(data.A.growth.options)) $('growth').add(new Option(o.label, k));
if (!data.access) { const o = $('p-r0').querySelector('option[value="access"]'); o.disabled = true; o.textContent += ' (needs data/model/access-constraints.json)'; }
const growthNote = () => { const o = data.A.growth.options[$('growth').value]; $('growth-note').innerHTML = `${esc(o.note)} ${badge(o.category)}`; };
function r0Note() {
  const v = $('p-r0').value, R = data.A.growth.r0;
  $('r0-note').innerHTML = v === 'none' || !v ? esc(R.none)
    : `${esc(R.areas[v])} <b>Legal status:</b> ${esc(R.legal)} ${badge('model rule', R.provenance)}${$('growth').value === 'none' ? ' <span class="muted">No effect while Future growth is set to none.</span>' : ''}`;
}
for (const [k, label] of Object.entries(PARKING_PLANS)) $('p-hillsParking').add(new Option(label, k));
for (const [k, label] of Object.entries(ENFORCE_PLANS)) $('p-parkingEnforce').add(new Option(label, k));
function parkingNote() {
  const v = $('p-hillsParking').value;
  $('parking-note').textContent = v === 'both' ? 'Each run draws which hill blocks are parked on one side or both, where cars sit partly off the pavement, and where one bad parking job (a wide vehicle or a car far from the curb) narrows the gap. Both plans see the same parked cars for the same seed; compare across seeds to see how often engines get through.'
    : v === 'oneside' ? 'Parking stays, but only on one side of hill streets (for example on Red Flag days). Leaves most hill streets with one clear lane for engines and for taking turns. Enforcement and resident impacts are not yet modeled.'
    : v === 'tight' ? 'Parking stays as it is, but cars must park tight to the curb, so there are no bad parking jobs. Shows how much engine access depends on a few badly parked vehicles. Enforcement is not yet modeled.'
    : v === 'none'
    ? 'Broad restriction. Berkeley’s 2025 Evacuation Time Study found broad parking restrictions unlikely to improve evacuation flow, and they could worsen intersection queues. This model does not count parking removal as extra evacuation lanes on two-way streets; its main effect here is on fire-engine access. Resident impacts (lost parking, enforcement) are not yet modeled.'
    : v === 'narrow' ? 'Targeted restriction on the City’s mapped narrow roads (Narrow_Roads layer). Aimed at responder ingress; enforcement and resident impacts are not yet modeled.' : '';
}
for (const f of PLAN_FIELDS) $(`p-${f}`).addEventListener('change', () => { readPlan(); newRun(); });
document.querySelectorAll('#plan-tabs button').forEach(b => b.onclick = () => { readPlan(); state.editing = b.dataset.plan; showPlan(); newRun(); });

// ---------- driver information and routing (plan setting; js/guidance.js, SOURCE_NOTES DG1–DG14) ----------
// Kept apart from PLAN_FIELDS: a plan without these fields routes with Today's model.
for (const [k, o] of Object.entries(ROUTING)) $('p-routing').add(new Option(o.label, k));
function routingNote() {
  const m = $('p-routing').value, R = ROUTING[m] || ROUTING.today;
  $('p-compliance').disabled = m === 'today';
  $('routing-note').innerHTML = `${esc(R.note)} ${badge(R.category)}${m === 'today' ? '' : ` Share of drivers ${badge('assumption')}: the households that follow are drawn per household from their own seeded stream, so the same households follow in Plan A and Plan B. Compare shows households worse off, household by household.`}`;
}
function showRouting() { const p = state.plans[state.editing]; $('p-routing').value = routingOf(p); $('p-compliance').value = String(complianceOf(p)); routingNote(); }
function readRouting() { const p = state.plans[state.editing]; p.routing = $('p-routing').value; p.compliance = +$('p-compliance').value; routingNote(); }
for (const id of ['p-routing', 'p-compliance']) $(id).addEventListener('change', () => { readRouting(); newRun(); });
// Results panel: who follows, and once the run is complete, households worse off against the
// natural comparison (Habit for the app and guidance options, Today's model for Habit), from two
// background runs of that comparison (the second with a different junction serving order).
const routingPairs = new Map();
// Who may need help (docs/design/assisted-evacuation.md option A; js/sim.js needsHelp; SOURCE_NOTES NH1–NH6).
// Public counts by zone, reported only: nobody in the simulator waits for a pickup.
// Open or closed, kept across the results panel's re-renders during playback ($('results').innerHTML is replaced every frame).
let needsHelpOpen = false;
// The click, not the toggle event: toggle fires after the next re-render may already have replaced the element.
$('results').addEventListener('click', e => { const sm = e.target.closest?.('details.needs-help > summary'); if (sm) needsHelpOpen = !sm.parentElement.open; });
function needsHelpPanel(S) {
  const N = S.needsHelp; if (!N) return '';
  const T = N.pickupMin, G = N.groups, r = o => `${fmt(o.range[0])}–${fmt(o.range[1])}`, v = o => `${fmt(o.value)} <span class="muted">(${r(o)})</span>`;
  const rows = [
    ['People who may need a wheelchair van or ambulance', G.specialized, r, 'derived', 'A range, not an estimate: the low end applies the City\'s emPOWER count (348 Medicare beneficiaries using electricity-dependent equipment, Time Study §3.8) as a share of residents; the high end the Time Study survey\'s 1.6% wheelchair van and 0.2% ambulance (Appendix D). The sources disagree, so both are shown (SOURCE_NOTES NH2).'],
    ['People with an ambulatory difficulty', G.ambulatory, v, 'derived', 'ACS 2020–2024 B18105, tract level, applied to each zone. A difficulty walking or climbing stairs, not a confirmed need for help. Range: ±90% margin of error.'],
    ['People 75 and older', G.age75, v, 'derived', 'ACS 2020–2024 B01001, block groups allocated to zones. Range: ±90% margin of error.'],
    ['Licensed beds in care homes, nursing facilities and hospitals', G.facilityBeds, o => fmt(o.value), 'derived', 'The ember columns spread each zone\'s licensed capacity evenly over its households\' streets (assumption): they do not say whether embers reached any particular facility, whose locations are not kept. The Time Study plans vehicles at medical facilities 90 minutes after the order.'],
  ];
  const cell = (o, f) => f(o);
  return `<details class="needs-help"${needsHelpOpen ? ' open' : ''}><summary>Who may need help: ${r(G.specialized.transitDependent)} people who may need a wheelchair van or ambulance live on streets embers reached within ${T.transitDependent / 60} hours of their zone's order ${badge('derived')}</summary>
    <p class="small">People in zones this run ordered or warned, from public counts by zone. The two right-hand columns count those on streets embers reached before the 2025 Evacuation Time Study's planned pickup: ${T.facilities} minutes after the order at medical facilities and schools, ${T.transitDependent} on transit-dependent pickup routes ${badge('sourced', 'ets.txt §2.4 4.a–c, p. 2-7')}. The simulator runs no pickups, paratransit or facility evacuations: everyone counted here is also among the synthetic households above, which leave on the survey's timing as if they needed no help. Not a prediction and not a casualty count.</p>
    <table class="kv"><tr><th></th><th class="num">In ordered or warned zones</th><th class="num">Embers within ${T.facilities} min of the order</th><th class="num">Within ${T.transitDependent} min</th></tr>
    ${rows.map(([label, g, f, cat, note]) => `<tr><td>${label} ${badge(cat, note)}</td><td class="num">${cell(g.inZones, f)}${g === G.facilityBeds ? ' ' + badge('sourced', 'CDSS and CDPH licensed capacity by zone, summed over the zones ordered or warned: licensed capacity, not occupancy.') : ''}</td><td class="num">${cell(g.facilities, f)}</td><td class="num">${cell(g.transitDependent, f)}</td></tr>`).join('')}
    </table>
    <p class="small muted">Each zone's counts are spread evenly over its synthetic households' streets ${badge('assumption')}, and a buyout removes its share of the zone's residents (not its facilities); ${fmt(N.zonesUsed)} of the ${fmt(N.zonesTold)} zones ordered or warned have ACS figures. Ember arrival is at the middle of each street. Same under both plans when the plans order the same zones at the same times. Design: <code>docs/design/assisted-evacuation.md</code>.</p></details>`;
}
function routingPanel(sim, S, done) {
  const mode = routingOf(sim.plan); if (mode === 'today') return '';
  const R = ROUTING[mode], st = S.routing, base = mode === 'habit' ? 'today' : 'habit';
  const tr = (label, value, tip) => `<tr title="${esc(tip)}"><td>${label} <span class="tip">ⓘ</span></td><td class="num">${value}</td></tr>`;
  let html = `<h3>Driver information and routing ${badge(R.category)}</h3><p class="small">${esc(R.short)}: ${fmt(st.followers)} of ${fmt(st.drivers)} cars ${mode === 'habit' ? 'drive by habit; the rest follow Today\'s model' : 'follow it; the rest drive by habit'} (share ${fmt(st.share * 100)}% ${badge('assumption')}).`
    + (mode === 'guided' ? ` Guidance decisions (one per junction per minute where a following car needed a route): a load-balancing route ${fmt(st.offered)} times; a route safer under the forecast than the driver's own ${fmt(st.safety)} times; an equally safe, faster route ${fmt(st.faster)} times; nothing, so the driver kept their own route, ${fmt(st.declined)} times.` : '')
    + (mode === 'system' ? ' <b>Comparison only:</b> this option can send some households on slower or riskier routes, which is why it is not a recommended design.' : '') + '</p>';
  if (!done) return html + '<p class="small muted">Households worse off appear here when the run is complete.</p>';
  const key = JSON.stringify([sim.scenario.id, sim.sevKey, sim.seed, $('tod').value, sim.plan, world()]);
  let P = routingPairs.get(key);
  if (!P) {
    P = { runs: [], mine: sim.householdOutcomes() }; routingPairs.set(key, P);
    const batch = ++state.batch, plan = { ...sim.plan, routing: base, compliance: 1, name: ROUTING[base].short };
    const job = { scenarioId: sim.scenario.id, sev: sim.sevKey, seed: sim.seed, tod: $('tod').value, plan, world: world(), outcomes: true };
    const on = ev => { const m = ev.data; if (m.batch !== batch) return; if (m.done) { worker.removeEventListener('message', on); P.ready = true; if (state.sim === sim) update(false); return; } P.runs.push(m.outcomes); };
    worker.addEventListener('message', on);
    worker.postMessage({ batch, jobs: [job, { ...job, reshuffle: true }, { ...job, plan: { ...sim.plan }, reshuffle: true }] });
  }
  const thr = data.A.routing.worseOffDelayMin;
  if (!P.ready) return html + `<p class="small muted">Checking households worse off against ${esc(ROUTING[base].short)}: three background runs of the same fire, households and seed…</p>`;
  const w = worseOff(P.runs[0], P.mine, thr), wb = worseOffBeyondChance(P.runs[0], P.runs[1], P.mine, P.runs[2], thr), floor = worseOff(P.runs[0], P.runs[1], thr), better = worseOff(P.mine, P.runs[0], thr);
  if (!w) return html;
  return html + `<table class="kv">
    ${tr(`Households worse off than under ${esc(ROUTING[base].short)}`, fmt(w.households), `Same fire, households, parked cars and seed; only routing differs. Worse off: still there when embers or the fire front reached them, or cut off, where they were not under ${ROUTING[base].short}, or leaving the order and warning area more than ${thr} min later or not at all (model rule).`)}
    ${tr('…beyond chance: worse off in both of two junction serving orders', `${fmt(wb.households)}${wb.later ? ` · worst ${fmt(wb.worstDelayMin)} min later` : ''}`, 'This run and a rerun with another order of serving cars at junctions, against the comparison and its rerun: a household counts only if it does worse in both runs than in both comparison runs. This filters out most households whose outcome changed by the luck of reaching a junction first.')}
    ${tr('…of these, newly still there when embers or the fire front arrived, or cut off', fmt(wb.embers + wb.fireFront + wb.cutOff), 'Households whose outcome level got worse, not only their arrival time.')}
    ${tr('Chance alone: households "worse off" when only the junction serving order changes', fmt(floor.households), `Two runs of ${ROUTING[base].short} that differ only in the order cars are served at junctions. A count near this one is within chance.`)}
    ${tr(`Households better off than under ${esc(ROUTING[base].short)} · average change in model time to leave the order area`, `${fmt(better.households)} · ${w.meanGainMin == null ? '—' : `${w.meanGainMin >= 0 ? fmt(w.meanGainMin, 1) + ' min faster' : fmt(-w.meanGainMin, 1) + ' min slower'}`}`, 'Average over households that left the order and warning area in both runs.')}
  </table>`;
}

function showScenario() {
  const sc = scenario();
  $('scenario-blurb').innerHTML = `${esc(sc.blurb)} <span class="badge b-${sc.kind === 'historical reference' ? 'sourced' : 'rule'}">${sc.kind}</span>`;
  $('scenario-sources').innerHTML = sc.sources.map(s => `<li>${esc(s)}</li>`).join('') + (sc.calibration ? `<li><b>Calibration:</b> ${esc(sc.calibration)}</li>` : '') + `<li>Ignition: ${esc(sc.ignitionLabel)}; ${sc.windSchedule ? `wind ${sc.windSchedule.map(w => `from ${w.windFrom}° at ${w.windMph} mph from minute ${w.fromMin}`).join(', ')}` : `wind from ${sc.windFrom}° at ${sc.windMph} mph`}; runs ${sc.durationMin} min.</li>` + (sc.windSource ? `<li>Wind: ${esc(sc.windSource)}.</li>` : '');
  $('tod').value = sc.timeOfDay; todNote();
  $('scrub').max = sc.durationMin;
  // The Camp Fire pace is for the wildfires only (SOURCE_NOTES FP12, FP13): the earthquake fires have their own paces, and
  // quakePace would run it as high severity. A Camp Fire choice carried over from a wildfire falls back to medium, as Guided view's does.
  const campOpt = $('severity').querySelector('option[value="camp"]'), quake = sc.kind === 'earthquake';
  campOpt.disabled = campOpt.hidden = quake;
  if (quake && $('severity').value === 'camp') $('severity').value = 'central';
  syncFamilies(); // the starting points shown on the map belong to this fire
}
$('scenario').onchange = () => { showScenario(); newRun(); };
const todNote = () => { $('tod-note').textContent = TIME_OF_DAY[$('tod').value].note; };
$('growth').onchange = () => { growthNote(); r0Note(); newRun(); };
mixNote();
['severity', 'seed', 'tod'].forEach(id => $(id).onchange = () => { todNote(); newRun(); });
$('street-mode').onchange = e => { map.streetMode = e.target.value; map.draw(); legend(); };
$('speed').onchange = e => { state.speed = +e.target.value; state.playRate = null; };
$('run').onclick = () => { if (state.sim.t >= state.sim.end) newRun(); state.playing = !state.playing; state.playRate = null; state.playAt = null; runLabel(state.playing ? '❚❚ Pause' : '▶ Run'); update(false); };
$('reset').onclick = () => newRun();
$('map-run').onclick = () => $('run').click();
$('map-reset').onclick = () => newRun();
function runLabel(t) { $('run').textContent = t; $('map-run').textContent = t; }
$('scrub').oninput = e => seek(+e.target.value * 60);
$('search').onchange = e => {
  const SUF = { AVENUE: 'AV', AVE: 'AV', WAY: 'WY', STREET: 'ST', ROAD: 'RD', DRIVE: 'DR', PLACE: 'PL', COURT: 'CT', LANE: 'LN', BOULEVARD: 'BL', TERRACE: 'TE', PATH: 'PA', WALK: 'WK' };
  const name = e.target.value.toUpperCase().trim().replace(/\b(\w+)$/, w => SUF[w] || w);
  const es = data.net.edges.filter(x => x.name === name);
  if (!es.length) return;
  const pts = es.map(x => data.edgeMid[x.id]); const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  map.selected = { kind: 'edge', id: es[Math.floor(es.length / 2)].id }; map.zoomTo(cx, cy, 1500); inspect(map.selected);
};
$('nbhd').onchange = e => {
  const n = data.layers.neighborhoods.find(x => x.name === e.target.value);
  if (!n) { map.fit(); map.draw(); return; } // "All of Berkeley": back to the full view
  const r = n.rings[0]; const xs = r.map(p => p[0]), ys = r.map(p => p[1]);
  map.fit([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]); map.draw();
};

// ---------- Guided view (js/guided.js; Eric, 2026-11-10, SOURCE_NOTES GV1–GV8) ----------
// One fire picker, the map and one Run button; results, changes and comparisons replace the map until dismissed.
// Guided view always runs the status quo (DEFAULT_PLAN, fall night S6, seed 1) on the chosen fire at the chosen fire pace
// (severity; SOURCE_NOTES GV21), with any changes the user applied (js/levers.js stackOf), the same baseline as the stored tables.
Object.assign(state, { todayCache: new Map(), families: false, liveBatch: null });
const FIRE_TITLE = () => FIRES.find(f => f.id === state.fire)?.title || state.fire;

// ---------- fire families (opt-in, Expert view; docs/design/fire-families.md, SOURCE_NOTES FF1–FF18) ----------
// Off by default. Checking the box opens the disclosure first; families take effect only after "Use them".
// With families on, Expert Compare (this scenario) runs every member of the fire (ignition point × wind from 0°, 30°, 45°, 60°).
const NOTES_URL = 'https://github.com/ericdf/berkeley-wildfire-evacuation-explorer/blob/main/SOURCE_NOTES.md#ignition-points-and-wind-directions-for-fire-families-public-sources-2026-11-02';
const scenById = id => scenarios.find(s => s.id === id);
const familyPoints = sc => [...new Map(familyOf(sc, data).map(m => [m.point, m])).values()];
const famStarts = sc => { const n = familyPoints(sc).length; return n > 1 ? `${n} starting points` : 'its usual starting point'; };
function disclose(after) {
  const sc = scenario(), pts = familyPoints(sc);
  modal(`<h2>Other likely starting points and wind directions</h2>
    <p>Fires start in different places and burn under different winds. With this on, a comparison also tries the fire from ${famStarts(sc)} and from ${familyWinds(sc).map(w => `${w}°`).join(', ')} (most dry, windy hours at the Oakland hills weather station blow from 20° to 70°, and about one in six from the north, 340° to 20°). The starts are places where fires here have started or where the County's fire-pathway study shows fire entering Berkeley. They are our choices; no source says where the next fire will start or how likely each start is, so each counts equally. A comparison takes longer.</p>
    <p class="small"><b>${esc(FIRES.find(f => f.id === sc.id)?.title || sc.name)}</b> ${badge('assumption', 'Points and winds are this project\'s choices, anchored to the sources listed. Speed, severity, time of day, duration and Berkeley\'s evacuation orders stay the fire\'s.')}</p>
    <ul class="small">${pts.map(p => `<li>${esc(p.label)}${p.source ? `. ${esc(p.source)}` : ''}</li>`).join('')}</ul>
    <p class="small">Berkeley's orders stay the scenario's, so a fire that starts elsewhere can burn into Berkeley zones nobody ordered; the comparison shows what each plan does then. Other cities and the County order their zones once the fire comes within ${data.A.orders.firePathKm} km ${badge('model rule', 'The distance is an assumption (Eric\'s choice, 2026-11-02, after comparing 2 km and 1 km); no source gives when Oakland, El Cerrito, Kensington, Albany or the County order a zone. Their cars join the traffic. SOURCE_NOTES FO1–FO6.')}, for every start. Sources: <a href="${NOTES_URL}" target="_blank" rel="noopener">SOURCE_NOTES FF1–FF18, FO1–FO6, WC9</a>.</p>
    <div class="btns">${after ? '<button id="fam-cancel">Cancel</button> <button class="primary" id="fam-use">Use them</button>' : '<button id="fam-cancel">Close</button>'}</div>`);
  $('fam-cancel').onclick = () => { $('modal').close(); syncFamilies(); };
  if ($('fam-use')) $('fam-use').onclick = () => { $('modal').close(); setFamilies(true); };
}
function setFamilies(on) {
  if (state.families === on) return syncFamilies();
  state.families = on; syncFamilies();
}
// The opt-in box (Expert Scenario section) and the map marks follow state.families; Guided view never shows them.
function syncFamilies() {
  $('families').checked = state.families;
  $('families-note').innerHTML = state.families ? `On: Compare (this scenario, low / medium / high) tries this fire from ${famStarts(scenario())} and with wind from ${familyWinds(scenario()).map(w => `${w}°`).join(', ')}, one pass per start, wind and severity (seeds added until there are at least 15). <button class="linkish fam-about">What this means</button>` : '';
  document.querySelectorAll('.fam-about').forEach(b => b.onclick = () => disclose(false));
  map.family = state.families && !document.body.classList.contains('simple') ? familyPoints(scenario()).map(p => ({ ignition: p.ignition, winds: familyWinds(scenario()) })) : [];
  map.draw();
}
const famBox = b => b.onchange = () => { if (b.checked) { b.checked = false; disclose(true); } else setFamilies(false); };
famBox($('families'));

// The status quo on the chosen fire (the stored tables' baseline: DEFAULT_PLAN, fall night).
const todayPreset = () => ({ id: 'today', title: 'Status quo', tod: 'S6', A: { ...DEFAULT_PLAN, name: 'A: status quo' }, B: { ...DEFAULT_PLAN, name: 'B: status quo' }, on: {}, off: {}, headline: null, always: true });
// The watched run in Guided view: the status quo, or the status quo with the applied changes (Plan B), at fire pace sev.
function guidedRun(levers, sev = 'central') {
  cancelCompare();
  const st = levers.length ? stackOf(levers) : null;
  state.preset = st ? { id: 'try', title: 'With changes', tod: 'S6', A: { ...DEFAULT_PLAN, name: 'A: status quo' }, B: { ...st.plan, name: 'B: with changes' }, on: {}, off: {}, headline: null, always: true, stack: st } : todayPreset();
  $('scenario').value = state.fire; showScenario();
  $('tod').value = 'S6'; todNote(); $('severity').value = sev; $('seed').value = 1;
  state.plans.A = { ...state.preset.A }; state.plans.B = { ...state.preset.B }; state.editing = st ? 'B' : 'A'; showPlan();
  $('compare-out').innerHTML = ''; newRun();
}
function play(on) { state.playing = on; state.playRate = null; state.playAt = null; runLabel(on ? '❚❚ Pause' : '▶ Run'); if (on) { say(`Run started. ${mapTitle()}.`); guided?.onRunStart(); } }

// Live paired comparison of two or three changes: the stored table's 5 passes at the chosen fire pace (seeds 1–5; GV21),
// each running the status quo and the stack on the same fire, households, parked cars and seed. Status quo results are
// cached per pass.
let pool = null;
const workers = () => pool ??= Array.from({ length: Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) }, () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
const passesFor = (fire, sev) => comparisonCases(scenById(fire), data, { families: false, severities: [sev], seeds: mit().meta.seeds });
function cancelLive(L) {
  for (const w of pool || []) w.postMessage({ cancel: L.batch });
  if (state.liveBatch === L.batch) state.liveBatch = null;
}
function runLive(levers, sev, onProgress) {
  const st = stackOf(levers), fire = state.fire, cases = passesFor(fire, sev);
  const L = { fire, ids: levers.map(l => l.id), cases, A: {}, B: {}, passes: 0, done: false };
  for (const c of cases) if (state.todayCache.has(c.key)) L.A[c.key] = state.todayCache.get(c.key);
  const base = { scenarioId: fire, tod: 'S6' }, W = world();
  const jobs = [...cases.filter(c => !L.A[c.key]).map(c => ({ ...base, member: c.member, sev: c.sev, seed: c.seed, key: c.key, side: 'A', plan: { ...DEFAULT_PLAN, name: 'A: status quo' }, world: W })),
    ...cases.map(c => ({ ...base, member: c.member, sev: c.sev, seed: c.seed, key: c.key, side: 'B', plan: { ...st.plan, name: 'B: with changes' }, world: { ...W, ...st.world }, net: st.net }))];
  const batch = L.batch = ++state.batch; state.liveBatch = batch;
  const ws = workers(), parts = ws.map(() => []); jobs.forEach((j, i) => parts[i % ws.length].push(j));
  let finished = 0;
  ws.forEach((w, i) => {
    w.onmessage = ev => {
      const m = ev.data; if (m.batch !== batch || state.liveBatch !== batch) return;
      if (m.done) { if (++finished === ws.length) { L.done = true; state.liveBatch = null; onProgress(); } return; }
      const v = Object.fromEntries(Object.entries(MEASURES).map(([k, d]) => [k, d.f(m.summary)]));
      L[m.job.side][m.job.key] = v; if (m.job.side === 'A') state.todayCache.set(m.job.key, v);
      L.passes = cases.filter(c => L.A[c.key] && L.B[c.key]).length; onProgress();
    };
    w.postMessage({ batch, jobs: parts[i] });
  });
  return L;
}
const guided = guidedUI({ data, map, state, $, esc, fmt, badge, FIRES, PRESETS, mit, spread, MEASURES, conflict, edgeClasses, areaEdgeClasses, PALETTE, store,
  setupRun: guidedRun, play, runLive, cancelLive, legend: () => legend(), keyOpenFor: v => { state.keyOverride = v; state.keyShut = null; legend(); }, keyShutFor: v => { state.keyShut = v; state.keyOverride = null; legend(); }, modal: (h, c) => modal(h, c),
  openIntro: () => intro(), openAssumptions: () => $('btn-assumptions').click(), openSources: () => $('btn-sources').click(), setMode: m => setMode(m) });

function setMode(m) {
  // Guided view runs without growth (world()), so a switch rebuilds the run once the class has changed.
  // Guided view sets the map layers itself (js/guided.js); Expert view gets its own back.
  const wasSimple = document.body.classList.contains('simple');
  if (m === 'simple' && !wasSimple) state.expertMap = { layers: { ...map.layers }, mode: map.streetMode };
  document.body.classList.toggle('simple', m === 'simple'); document.body.classList.toggle('expert', m === 'expert');
  document.documentElement.classList.toggle('g', m === 'simple');
  document.querySelectorAll('#modes button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  store.set('bhe-mode', m);
  $('g-panel').hidden = true;
  map.resize();
  if (m === 'simple') { guided.enter(); syncFamilies(); return; }
  if (wasSimple && state.expertMap) { Object.assign(map.layers, state.expertMap.layers); map.streetMode = state.expertMap.mode; map.edgeClass = null; syncLayerBoxes(); }
  if (wasSimple) { guided.leave(); map.fit(); }
  $('clock').hidden = false;
  // Street, road and buyout changes run only in the Guided view (Expert's controls and Compare carry plan
  // settings only), so leaving it drops the stack: Plan B keeps its plan settings under a name that says so.
  if (state.preset?.stack) { state.preset = null; state.plans.B = { ...state.plans.B, name: 'B: your plan settings only (street, road and buyout changes are in Guided view)' }; showPlan(); }
  syncFamilies(); newRun(); legend();
}
document.querySelectorAll('button[data-mode]').forEach(b => b.onclick = () => setMode(b.dataset.mode));
// Changing any expert control leaves Guided view's run setup.
document.querySelectorAll('#left .expert-only select, #left .expert-only input').forEach(el => el.addEventListener('change', () => { state.preset = null; }));

// ---------- runs ----------
function getFire(sc, sev, seed) {
  const fuel = world().fuel || 'proxy', k = `${sc.id}|${sev}|${seed}|${fuel}`;
  if (!state.fires.has(k)) state.fires.set(k, runFire(fireGridFor(grid, data, fuel), sc, SEVERITY[sev], seed));
  return state.fires.get(k);
}
let runGen = 0; // newRun calls so far: a deferred rebuild runs only if no later call has come since (Codex on #91)
function newRun() {
  // Opt-in settings whose data load after the page is up (js/data.js deferred): wait for it, then run, unless a later
  // call (say, the setting switched back off) has started or queued a newer run meanwhile.
  const gen = ++runGen;
  const w = world(); if (!data.deferredDone && (w.walkAccess || w.nrPlacement || w.fuel)) { data.deferred.then(() => { if (gen === runGen) newRun(); }); return; }
  const sc = scenario(), sev = $('severity').value, seed = +$('seed').value || 1;
  // Your plan in Change the plan (Plan B) can change streets, add roads and buy out blocks (js/levers.js); Expert view runs plans only.
  const st = document.body.classList.contains('simple') && state.editing === 'B' ? state.preset?.stack : null, d = st ? dataFor(data, st.net) : data;
  state.sim = new Evacuation(d, grid, getFire(sc, sev, seed), sc, sev, { ...state.plans[state.editing] }, seed, TIME_OF_DAY[$('tod').value], { ...world(), ...(st?.world || {}) });
  map.data = d; map.sim = state.sim;
  state.playing = false; runLabel('▶ Run'); $('scrub').value = 0;
  if (map.selected?.kind === 'edge' && !d.net.edges[map.selected.id]) { map.selected = null; inspect(null); } // a new road from the previous network
  $('run-plan').textContent = `Plan ${state.editing}${state.preset ? ': ' + state.plans[state.editing].name.replace(/^[AB]: /, '') : ''}`;
  update(true); map.draw(); guided?.refresh();
}
function seek(tSec) {
  if (!state.sim || tSec < state.sim.t) newRun();
  while (state.sim.t < tSec && state.sim.t < state.sim.end) state.sim.step();
  update(true); map.draw(); guided?.refresh();
}
let last = performance.now(), lastUi = 0;
function loop(now) {
  // Up to 0.5 s of wall time per frame, so a slower computer keeps the chosen Speed in bigger jumps instead of
  // falling behind it (at 0.1 s, a CPU 4 times slower played 15 min/s at about 7). A longer gap, such as a
  // background tab, is not made up.
  const dt = Math.min(0.5, (now - last) / 1000); last = now;
  const sim = state.sim;
  if (state.playing && sim) {
    state.stepDue = (state.stepDue || 0) + state.speed * dt / sim.dt; // fractional steps carry over, so 1 min/s is not rounded to 0 steps a frame
    let steps = Math.min(400, Math.floor(state.stepDue)); state.stepDue = Math.min(1, state.stepDue - steps);
    const t0 = sim.t; while (steps-- > 0 && sim.t < sim.end) sim.step();
    const wall = (now - (state.playAt ?? now)) / 1000; state.playAt = now; // achieved model seconds per wall second, smoothed
    if (wall > 0 && wall < 2) state.playRate = state.playRate ? state.playRate + Math.min(1, wall / 2) * ((sim.t - t0) / wall - state.playRate) : (sim.t - t0) / wall;
    if (sim.t >= sim.end) { state.playing = false; runLabel('▶ Run again'); update(true); map.draw(); say(`Run complete. ${mapTitle()}.`); if (document.body.classList.contains('simple')) guided.onRunEnd(); requestAnimationFrame(loop); return; }
    $('scrub').value = Math.floor(sim.t / 60);
    if (document.body.classList.contains('simple')) guided.tick(); // Guided view: the view widens with the fire
    map.draw();
    if (now - lastUi > 300) { update(false); lastUi = now; }
  }
  requestAnimationFrame(loop);
}

// ---------- the map in words (MASTER, 2026-11-23; SOURCE_NOTES GV32) ----------
// The canvas is an image to assistive technology: its name says which fire and when, and #map-desc (its description)
// says that, the key in words, the map's caption and the longest queues. #map-live announces only a run's start and
// end and a change of what the map shows, so a playing run does not speak every frame.
// Messages that arrive together (a run ends and the map switches to its results) are spoken as one.
let sayQueue = [], sayTimer = null;
const say = t => { sayQueue.push(t); clearTimeout(sayTimer); sayTimer = setTimeout(() => { $('map-live').textContent = sayQueue.join(' '); sayQueue = []; }, 150); };
function mapTitle() {
  const sim = state.sim; if (!sim) return 'Map of Berkeley';
  const simple = document.body.classList.contains('simple');
  const what = simple ? guided.title() : `${sim.scenario.name}, ${SEVERITY[sim.sevKey].label.toLowerCase()} severity, seed ${sim.seed}, ${sim.plan.name}`;
  const when = sim.t <= 0 ? 'before ignition' : `${hm(sim.t)} after ignition${sim.t >= sim.end ? ', run complete' : state.playing ? ', running' : ''}`;
  return `Map: ${what}; ${when}`;
}
function describeMap(S = null) {
  const sim = state.sim; if (!sim) return;
  const cap = !$('g-caption').hidden && document.body.classList.contains('simple') ? $('g-caption').textContent.trim() : '';
  const q = sim.t > 0 ? (S || sim.summary()).bottlenecks.slice(0, 3) : [];
  $('map').setAttribute('aria-label', mapTitle());
  $('map-desc').textContent = [`Key: ${state.keyText || ''}`, cap, q.length ? `Longest queues so far: ${q.map(b => `${b.name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase())}, ${b.max} cars`).join('; ')}.` : ''].filter(Boolean).join(' ');
}
// ---------- results panel ----------
function update(full) {
  const sim = state.sim, S = sim.summary(), sc = sim.scenario;
  const done = sim.t >= sim.end;
  $('clock').classList.toggle('done', done);
  $('scrub-t').textContent = hm(sim.t);
  // Guided view: the clock alone, over the map while the run plays (Eric, 2026-11-10).
  if (document.body.classList.contains('simple')) $('clock').innerHTML = `${hm(sim.t)} <span class="of">after ignition</span>`;
  else $('clock').innerHTML = `${done ? '<span class="done-tag">✓ Run complete</span> ' : ''}Model time ${hm(sim.t)} <span class="of">of ${hm(sim.end)}${done ? '' : state.playing ? ' · running' + (state.playRate && state.playRate < 0.85 * state.speed ? ` · this computer plays it at about ${Math.max(1, Math.round(state.playRate / 60))} min/s, slower than the chosen speed` : '') : sim.t > 0 ? ' · paused' : ''}</span> <span class="sub">${esc(sc.name)} · ${SEVERITY[sim.sevKey].label} severity · seed ${sim.seed} · ${esc(sim.plan.name)}</span>`;
  const c = (k, v, cls = '', tip = '') => `<div class="card ${cls}" title="${esc(tip)}"><div class="v">${v}</div><div class="k">${k}${tip ? ' <span class="tip">ⓘ</span>' : ''}</div></div>`;
  const tr = (label, value, tip) => `<tr title="${esc(tip)}"><td>${label} <span class="tip">ⓘ</span></td><td class="num">${value}</td></tr>`;
  const exposed = S.exposedHome + S.exposedRoad + S.exposedNoVehicle + S.notOrderedExposed;
  if ($('run-status')) $('run-status').innerHTML = done ? `<b>✓ Run complete.</b> ${esc(sim.plan.name)} ran the full ${hm(sim.end)} (h:mm of model time) after ignition. The outcomes on the right are final for this one run; Run again restarts it.` : '';
  $('results').innerHTML = `<h2>${done ? 'This run, at the end' : 'This run, so far'} ${badge('synthetic')}</h2>
    <p class="small muted">One run of one modeled scenario. People are synthetic households placed from Genasys zone population estimates (2020 Census blocks where Genasys publishes none); the fire is an illustrative overlay.</p>
    <div class="cards">
      ${c('people in ordered zones', fmt(S.orderedPeople), '', `Residents of zones under an evacuation order so far. An order means leave now; the 2025 Evacuation Time Study assumes everyone in an order zone leaves. Of them, ${fmt(S.otherCityOrderedPeople)} live in zones of other cities and the County (Oakland, Kensington, Albany and others), which order a zone once the fire comes within ${data.A.orders.firePathKm} km (model rule; the distance is an assumption).`)}
      ${c('warned and leaving', fmt(S.warnedLeaving), '', 'Residents of zones under an evacuation warning (get ready, and leave now if you need extra time) who leave anyway. The Time Study assumes half of warned households leave.')}
      ${c('out of the order and warning area', fmt(S.reachedSafety), 'good', `Ordered or warned people whose household's vehicles left the order and warning area and the modeled ember area (model rule). Includes ${fmt(S.riders)} people riding with a neighbor.`)}
      ${c('shadow evacuees on the move', fmt(S.shadowLeaving), '', `"Shadow evacuees" are people outside every order and warning zone who leave anyway, out of caution. The Time Study assumes 20% of them leave. They drive out of the modeled area and add ${fmt(S.shadowVehicles)} cars to the roads, but they are not counted in evacuation time.`)}
      ${c('left early (before ignition)', fmt(S.leftEarly), S.leftEarly ? 'good' : '', 'People who left on the Red Flag warning, before the fire started (plan setting: early departure). They are never in the evacuation traffic.')}
      ${c('on the road now', fmt(S.onRoad), '', 'Ordered or warned people whose car has left home but has not yet left the order and warning area.')}
      ${c('ordered, not yet left', fmt(S.notLeft), S.notLeft ? 'bad' : '', 'People in ordered or warned zones still at home: getting ready (departure times from the Time Study survey), waiting for a commuter to drive home, or picking up children.')}
      ${c('no vehicle and no ride', fmt(S.noVehicle), S.noVehicle ? 'bad' : '', 'Carless households that found no neighbor to ride with (Time Study: 86.9% of people without a car ride with someone else). Phase 2 adds buses, paratransit and check-ins.')}
      ${c('not yet out when embers reached their street', fmt(exposed), exposed ? 'bad' : '', `People still at home when embers first reached their street, or on the road in a car that drove a street under embers after they left; each person counted once, where they were when embers first reached them. Not a count of deaths or injuries: many would shelter or come through unharmed. At home ${fmt(S.exposedHome)}; on roads ${fmt(S.exposedRoad)}; without a vehicle ${fmt(S.exposedNoVehicle)}; in zones with no order ${fmt(S.notOrderedExposed)}`)}
      ${c('not yet out when the fire front reached their street', fmt(S.fireFrontHome + S.fireFrontRoad), S.fireFrontHome + S.fireFrontRoad ? 'bad' : '', `People still at home when the fire itself reached their street, or on the road in a car that drove a burning street after they left; each person counted once. A harsher measure than embers. Still not a count of deaths or injuries. At home ${fmt(S.fireFrontHome)}; on roads ${fmt(S.fireFrontRoad)}`)}
      ${c('cars with no open modeled route', fmt(S.vehiclesNoRoute), S.vehiclesNoRoute ? 'bad' : '', 'Cars for which the modeled fire had closed every route from where they were, almost always before they set off. A model state, not a count of people trapped. Parking rules do not change this number; leaving earlier does.')}
    </div>
    <table class="kv" style="margin-top:8px">
      ${expertOnly(tr('Model time after the first order until 50% / 90% / all vehicles are out', `${mins(S.clearP50)} / ${mins(S.clearP90)} / ${S.clearP100 == null ? 'not yet' : mins(S.clearP100)}`, `Minutes from the first evacuation order until half, 90% and all of the cars that started in zones Berkeley's plan orders have left the order and warning area. This is how the 2025 Evacuation Time Study measures its evacuation time estimate (ETE). The ${fmt(S.otherCityVehicles)} cars from zones only other cities order are on the same roads but not in this count; counting them, 90% are out after ${mins(S.clearP90All)}.`))}
      ${expertOnly(tr('Last household with a car out, model time after the first order', S.lastHousehold == null ? 'not yet' : mins(S.lastHousehold), 'Model minutes from the first order until the last ordered or warned household with a car left the order and warning area.'))}
      <tr class="expert-only"><td colspan="2" class="small ete-note">${eteNote(sc.id, todKeyOf(sim.tod))}</td></tr>
      ${tr('Vehicles on roads now · peak queued', `${fmt(S.vehiclesOnRoad)} · ${fmt(S.peakQueued)}`, 'Cars on the road at this moment, and the most cars waiting in queues at any one moment so far.')}
      ${tr(`Modeled engine drive to the fire edge, model time: at ignition → now (City standard: ${data.A.access.engineServiceMin} min)`, `${S.responderFree === Infinity ? '<b style="color:#b91c1c">no modeled route past parked cars</b>' : mins(S.responderFree)} → ${S.responderBlocked ? '<b style="color:#b91c1c">no modeled route</b>' : mins(S.responderEta)}`, 'Model minutes for a fire engine to drive from the nearest station to the nearest point of the fire edge it can reach: at ignition, and now, with evacuation traffic in the way. At ignition, "no modeled route past parked cars" means parked cars leave less than an engine\'s width on every modeled route. Later, "no modeled route" means none is left: parked cars, streets the fire has burned across, fixed barriers or a contraflow street\'s closed direction cut every one. The City\'s standard is 5 minutes.')}
      ${tr(`Hill homes an engine can reach within ${data.A.access.engineServiceMin} minutes (City standard)`, `${fmt(S.engineReach5Share * 100, 1)}% · ${fmt(S.engineReach5People)} people`, `Share of synthetic residents of Berkeley's Fire Zones 2–3 whose street a fire engine can reach from the nearest of Berkeley's 7 fire stations within the City's ${data.A.access.engineServiceMin}-minute standard, at ignition, before traffic and fire, under this plan's parking rules and this seed's parked cars. Model rule: the engine must reach the nearer end of the home's street segment by a route on which every segment leaves an engine's width (10 ft) clear and no fixed barrier closes it; the home's own segment need not pass. ${fmt(S.engineReachUnreachablePeople)} of ${fmt(S.engineReachHillPeople)} hill residents have no engine route at all. Now, with evacuation traffic and the fire: ${fmt(S.engineReach5ShareNow * 100, 1)}% (a street the fire has reached counts as not reached; the model sends no engine up a contraflow street); averaged every 5 min since the first order: ${fmt(S.engineReach5ShareLiveMean * 100, 1)}%. This measures access only: engines do not fight the fire in this simulator, so it says nothing about firefighting outcomes. Color streets by "Engine drive time" (Expert view, Map) to see where.`)}
      ${tr('Street segments narrower than an engine needs with this run\'s parked cars', fmt(S.engineBlockedSegments), 'Street segments where parked cars leave less than 10 ft, an engine\'s width, under this plan\'s parking rules and this seed\'s parked cars.')}
      ${tr('Two-way segments where oncoming drivers take turns', fmt(S.sharedLanes), 'Two-way street segments where parked cars leave room for only one moving car, so drivers meeting from opposite directions take turns at gaps such as driveways.')}
      ${tr('Commuters driving home into the area: home · turned back', `${fmt(S.commutersHome)} of ${fmt(S.commutersInbound)} · ${fmt(S.commutersTurnedBack)}`, 'On weekdays some households wait for a family member to drive home before leaving (Time Study: 13% of households midweek). How many of those commuters got home, out of all driving in, and how many turned back because the fire, or a contraflow street closed to inbound traffic, left no way home.')}
      ${S.contraflowPlannedEntries || S.officersUsed || S.signalsDark ? tr('Traffic operations: contraflow segments running · officers used · junctions officers control · signals dark', `${fmt(S.contraflowSegments)} · ${fmt(S.officersUsed)} · ${fmt(S.junctionsControlled)} · ${fmt(S.signalsDark)}`, 'Contraflow street segments with both lanes outbound so far; officers assigned from the plan\'s pool to contraflow entry points and junctions; junctions under officer control; signals dark in the Red Flag power shutoff (scenario setting). Model rules and assumptions; see Assumptions & limits. The event log lists what started when and what did not run.') : ''}
      ${tr('Zones ordered · warned', `${fmt(S.zonesOrdered)} · ${fmt(S.zonesWarned)}`, 'Evacuation zones under an order (leave now) and under a warning (get ready) so far.')}
      ${data.structures ? `<tr title="${esc(`Context, the same under every plan for this scenario and seed: the fire overlay does not depend on the plan. Structures: City of Berkeley footprints in Fire Zones 2–3 (${fmt(S.structuresTotal)} in all), each counted in the 30 m fire cell holding its center, reached when the fire front or embers reach that cell. Elsewhere: OpenStreetMap building outlines, counted the same way; OpenStreetMap maps about 23% more outlines than the City in Fire Zones 2–3, likely garages and sheds, so read that count as high. Counts exposure only: not ignition and not homes lost.`)}"><td>Structures the fire front · embers had reached: Fire Zones 2–3 (City footprints); elsewhere (OpenStreetMap). Same under every plan ${badge('derived', 'City footprints (2023) and OpenStreetMap building outlines, counted per fire cell by tools/build-structures.mjs; SOURCE_NOTES PH10, PH24.')} <span class="tip">ⓘ</span></td><td class="num">${fmt(S.structuresFireFront)} · ${fmt(S.structuresEmbers)}; ${data.structures.meta.osmBuilt ? `${fmt(S.structuresOtherFireFront)} · ${fmt(S.structuresOtherEmbers)}` : 'not available'}</td></tr>` : ''}
      ${data.structures && data.A.structures?.lossIfFront ? `<tr title="${esc(`Of the City-footprint structures in Fire Zones 2–3 the fire front had reached, how many would be lost, as a range: ${Math.round(100 * data.A.structures.lossIfFront.within18m[0])}–${Math.round(100 * data.A.structures.lossIfFront.within18m[1])}% of those under 50 ft from their nearest neighbor and ${Math.round(100 * data.A.structures.lossIfFront.beyond18m[0])}–${Math.round(100 * data.A.structures.lossIfFront.beyond18m[1])}% of those farther apart. Knapp et al. 2021 (homes in Paradise in the 2018 Camp Fire) give 94% lost within 18 m (59 ft) of a destroyed building and 27–65% farther away; the model applies the near band under 50 ft, and its 85% lower end is this project\'s allowance. Structures reached only by embers get no loss figure, because no source gives that share. The same under every plan unless the plan hardens homes or adds Zone 0, which cut the share lost (assumption ranges, SOURCE_NOTES PH32); the fire itself does not change.`)}"><td>Structures lost where the fire front reached them (Fire Zones 2–3), same under every plan without hardening or Zone 0 ${badge('assumption', 'data/assumptions.json structures.lossIfFront; SOURCE_NOTES PH18, PH23; docs/design/structure-spread.md.')} <span class="tip">ⓘ</span></td><td class="num">${fmt(S.structuresLostLow)}–${fmt(S.structuresLostHigh)}</td></tr>` : ''}
      ${S.growthOption !== 'none' ? `<tr title="Homes added by the Future growth setting (Scenario, Expert view) and the residents living in them. They are counted in every number above. Homes barred by R0 are those the plan\'s R0 setting blocks in its area."><td>Future growth: added homes · residents (counted in every number above)${S.growthBlocked ? ` · homes barred by R0` : ''} ${badge('synthetic')}</td><td class="num">${fmt(S.addedUnits)} · ${fmt(S.addedResidents)}${S.growthBlocked ? ` · ${fmt(S.growthBlocked)}` : ''}</td></tr>` : ''}
    </table>
    ${needsHelpPanel(S)}
    ${routingPanel(sim, S, done)}
    <canvas class="spark" id="spark" width="330" height="60"></canvas>
    <div class="small muted"><span style="color:#b91c1c">■</span> vehicles queued &nbsp; <span style="color:#1d4ed8">■</span> on roads &nbsp; <span style="color:#0e7490">■</span> engine ETA (scaled)</div>
    ${S.bottlenecks.length ? `<h3>Worst queues so far</h3><table>${S.bottlenecks.map(b => `<tr><td>${esc(b.name)}</td><td class="num">${b.max} veh</td><td class="num">t+${fmt(b.at)}m</td></tr>`).join('')}</table>` : ''}
    ${disputedNote(sc, S)}
    <p class="small muted">Where embers land is illustrative: across runs it does not follow the County's Ember Threat Zones (rank correlation −0.09 at medium severity, four wildfires, 2026-11-24), though it ranks the City's 2025 fire hazard zones in the City's order (docs/fire-validation.md, finding 4). Structures lost is an assumption range for structures the fire front reached; embers alone get no loss figure, and the fire does not respond to structures. Population outside the modeled street network: ${fmt(S.unplacedPeople)}.</p>`;
  spark(sim);
  $('events').innerHTML = sim.events.map(e => `<li class="k-${e.kind}"><span class="t">t+${hm(e.t)}</span>${esc(e.text)}</li>`).join('');
  if (map.selected) inspect(map.selected, true);
  describeMap(S);
}
// Model performance (Assumptions & limits): the simulator's fire-off 90% times against the 2025 Evacuation Time Study,
// shown as a known limitation of the traffic model, not as validation (product brief, "Evacuation-time outputs";
// SOURCE_NOTES CD1–CD16). Times come from tests/calibration.mjs (data/model/calibration.json) and ETE_TARGETS.
function modelPerformanceHTML() {
  const C = data.calibration, M = C?._meta;
  const rows = Object.entries(ETE_TARGETS).flatMap(([id, T]) => Object.keys(TIME_OF_DAY).map(tk => {
    const v = T.p90[tk], c = C?.regions?.[id]?.[tk]?.p90, d = c ? Math.round(100 * (c.median - v) / v) : null;
    return `<tr><td>${esc(T.region)}</td><td>${esc(TIME_OF_DAY[tk].label)}</td><td class="num">${v}</td><td class="num">${c ? Math.round(c.median) : '—'}</td><td class="num">${d == null ? '—' : `${d > 0 ? '+' : ''}${d}%`}</td></tr>`;
  })).join('');
  return `<h3 id="model-performance">Model performance: evacuation time against the City study (a known limitation)</h3>
  <p class="small">The explorer does not report evacuation times as results, because its traffic model clears roads much faster than the City's 2025 Evacuation Time Study in most cases. With the fire off, on the study's zones, the simulator's time until 90% of order-zone vehicles are out ${badge('synthetic', `tests/calibration.mjs, ${M?.seeds ?? 3} seeds, built ${M?.built ?? 'n/a'}; the Time Study's citywide household mix.`)} against the study's ${badge('sourced', '2025 Evacuation Time Study, Table 7-1 (js/scenarios.js ETE_TARGETS).')}:</p>
  <table><tr><th>Region</th><th>Time Study case</th><th class="num">Study, min</th><th class="num">Simulator, min</th><th class="num">Difference</th></tr>${rows}</table>
  <p class="small">Departures match the study; the gap is time on the road. The likely causes act together: routing that sends drivers on idealized routes, the unadjusted saturation flow of 1,900 passenger cars per hour per lane, actuated signals that give all of the usable green share to one approach, and no turn lanes or left-turn phases. The simulator has little congestion inside the order area (median road time 2–7 min against the study's 40–80 min on a 1923 weekday; SOURCE_NOTES CD1, CD19), and the City's signal timings are not published (CD7, CD21). A counting fix on 2026-11-06 (CD12–CD15) moved the 90% times by at most 2 min. Since 2026-11-06 evacuees drive on to the model's exits instead of leaving the model at the edge of the order and warning area (CD17); that added 0–10 min to the 90% times. Since 2026-11-12 each approach to a signal passes at most lanes × 1,900 vehicles per hour × an assumed green share (CD21, CD22); that moved every 90% time by at most 1.1 min, because those green shares give most signal junctions more capacity than the model's earlier rule by road class (CD24). The 1923 weekday case still runs 39% short. This comparison is a record of the traffic model's limitation. It does not validate the fire spread or access results, which come from the fire model and the street network, and it is why every clock the explorer shows reads model time.</p>`;
}
// How far the model's evacuation time runs from the City study on the case matching a run: the Time Study region the
// scenario orders (ETE_TARGETS, by id or orderRegion) at the run's time of day, fire off (data/model/calibration.json).
// Shown beside every model evacuation time in Expert view (MASTER, 2026-11-23; SOURCE_NOTES GV28).
const todKeyOf = tod => Object.keys(TIME_OF_DAY).find(k => TIME_OF_DAY[k] === tod) ?? $('tod').value;
function eteGap(scId, tk) {
  const C = data.calibration?.regions, sc = scenarios.find(s => s.id === scId);
  const hit = Object.entries(ETE_TARGETS).find(([k, T]) => k === scId || (sc?.orderRegion && T.region.startsWith(sc.orderRegion + ' ')));
  const c = hit && C?.[hit[0]]?.[tk]; if (!c) return null;
  const T = hit[1], g = m => c[m]?.median == null ? null : { study: T[m][tk], model: Math.round(c[m].median), pct: Math.round(100 * (c[m].median - T[m][tk]) / T[m][tk]) };
  return { region: T.region, tk, p90: g('p90'), p100: g('p100') };
}
const gapWords = (d, b = '') => d.pct < 0 ? `${-d.pct}% ${b} short of` : d.pct > 0 ? `${d.pct}% ${b} longer than` : `level ${b} with`;
const MP_LINK = '<a href="#model-performance" data-goto="model-performance">Assumptions &amp; limits → Model performance</a>';
function eteNote(scId, tk, p100 = true) {
  const G = eteGap(scId, tk), M = data.calibration?._meta;
  const gapB = badge('derived', 'Model time against the study time, as a share of the study time: data/model/calibration.json against js/scenarios.js ETE_TARGETS.');
  const modelB = badge('synthetic', `data/model/calibration.json (tests/calibration.mjs, ${M?.seeds ?? 3} seeds, built ${M?.built ?? 'n/a'}): fire off, the first order at ignition, the Time Study's citywide household mix; median of the seeds.`);
  const studyB = badge('sourced', '2025 Evacuation Time Study, Tables 7-1 and 7-2 (js/scenarios.js ETE_TARGETS).');
  if (!G?.p90) {
    const short = Object.keys(ETE_TARGETS).flatMap(id => Object.keys(TIME_OF_DAY).map(k => eteGap(id, k)?.p90?.pct)).filter(x => x != null);
    return short.length ? `The City's 2025 Evacuation Time Study has no case for this fire; on its cases the model's 90% time runs up to ${-Math.min(...short)}% short ${gapB} (${MP_LINK}).` : '';
  }
  return `Model runs ${gapWords(G.p90, gapB)} the City's 2025 Evacuation Time Study on this case (${esc(G.region)}, ${esc(tk)}, fire off, Time Study household mix): 90% out ${G.p90.model} min ${modelB} against ${G.p90.study} ${studyB}${p100 && G.p100 ? `; all out ${G.p100.model} against ${G.p100.study}` : ''} (${MP_LINK}).`;
}
document.addEventListener('click', e => {
  if (!e.target.closest('[data-goto="model-performance"]')) return;
  e.preventDefault(); $('btn-assumptions').click(); $('model-performance')?.scrollIntoView({ block: 'start' });
});
// Disputed input beside the results it moves (SOURCE_NOTES DM3, DM18): the household mix this run did not use, on
// this fire, from tools/demand-compare.mjs (the status quo, medium severity, the fire's usual time of day).
function disputedNote(sc, S) {
  const id = sc.id === 'eastWindDay' ? 'eastWind' : sc.id, F = data.demandCompare?.fires?.[id]; if (!F?.citywide || !F?.place) return '';
  const med = a => { const v = a.filter(x => x != null).sort((x, y) => x - y); return v.length ? v[Math.floor(v.length / 2)] : null; };
  const m = k => ({ stranded: med(F[k].map(r => r.stranded)), exposedNoVehicle: med(F[k].map(r => r.exposedNoVehicle)) });
  const P = m('place'), C = m('citywide'), place = S.householdMix === 'place';
  return `<p class="small"><b>Disputed input: households without a vehicle</b> ${badge('derived', 'docs/demand-by-place.md; data/model/demand-compare.json; SOURCE_NOTES DM3, DM17, DM18')}. This run uses ${place ? 'each zone\'s ACS share (about a fifth of households in Berkeley\'s zones)' : 'the Time Study survey\'s 7.47% in every zone'}. On this fire (today's plan, medium severity, ${esc(TIME_OF_DAY[F.tod]?.label || F.tod)}, median of ${data.demandCompare._meta.seeds.length} seeds), ${place ? 'the survey\'s 7.47%' : 'the ACS by place'} gives ${fmt(place ? C.stranded : P.stranded)} people with no vehicle and no ride against ${fmt(place ? P.stranded : C.stranded)}, and ${fmt(place ? C.exposedNoVehicle : P.exposedNoVehicle)} of them still home when embers arrived against ${fmt(place ? P.exposedNoVehicle : C.exposedNoVehicle)}. Evacuation times move by a few minutes at most.</p>`;
}
function spark(sim) {
  const cv = $('spark'); if (!cv) return; const ctx = cv.getContext('2d'), s = sim.series;
  const W = cv.width, H = cv.height, n = sim.end / 60;
  ctx.clearRect(0, 0, W, H);
  const maxV = Math.max(10, ...s.onRoad);
  const line = (arr, color, scale) => { ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); arr.forEach((v, i) => { const x = s.t[i] / 60 / n * W, y = H - 2 - (v === Infinity || v == null ? 0 : Math.min(1, v / scale)) * (H - 4); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.stroke(); };
  line(s.onRoad, '#1d4ed8', maxV); line(s.queued, '#b91c1c', maxV);
  line(s.eta.map(e => e === Infinity ? null : e), '#0e7490', Math.max(600, ...s.eta.filter(isFinite)));
}

// ---------- inspector ----------
map.onSelect = sel => inspect(sel);
map.onHover = (x, y) => {
  // The full DEM where loaded (tools), else the fire grid's 30 m cell (the browser's light set, SOURCE_NOTES GV19).
  const z = data.Z ? demAt(data.dem, data.Z, x, y) : (c => c >= 0 && data.elev30[c] !== -32768 ? data.elev30[c] / 10 : null)(cellOf(grid, x, y)); const [lon, lat] = fromUTM(x + data.net.meta.origin[0], y + data.net.meta.origin[1]);
  $('status').textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)} · elevation ${z == null ? '—' : z.toFixed(0) + ' m'} (bare-earth DEM${data.Z ? '' : ', 30 m cell'})`;
};
// ACS and licensing figures for one zone (data/model/demand-by-zone.json): reported, never trips.
function zoneDemandRows(id, row) {
  const d = data.demand?.zones?.[id]; if (!d) return '';
  const pct = s => s ? `${(s.value * 100).toFixed(1)}% <span class="muted">(${(s.range[0] * 100).toFixed(1)}–${(s.range[1] * 100).toFixed(1)}%)</span>` : '—';
  const n = c => c ? `${fmt(c.value)} <span class="muted">(${fmt(c.range[0])}–${fmt(c.range[1])})</span>` : '—';
  const acs = `ACS 2020–2024 5-year, block groups ${d.blockGroups.join(', ') || 'none'}, allocated to the zone by 2020 housing units or population (tools/build-demand.mjs). Range: estimate ± 90% margin of error.`;
  let out = row('Households without a vehicle (ACS)', pct(d.zeroVehicle), 'derived', acs + ' Used by default (Household mix: by place).')
    + row('Persons per household (ACS)', d.personsPerHousehold ? `${d.personsPerHousehold.value.toFixed(2)} <span class="muted">(${d.personsPerHousehold.range.map(v => v.toFixed(2)).join('–')})</span>` : '—', 'derived', acs + ' Used by default (Household mix: by place).')
    + row('People 75 and older', n(d.implied.peopleAge75), 'derived', acs + ' Share of population applied to the zone\'s modeled population. Reported only; no trips.')
    + row('People with an ambulatory difficulty', n(d.implied.peopleAmbulatory), 'derived', 'ACS 2020–2024 B18105, tract level (no block-group table exists), share of the civilian noninstitutionalized population 5 and older, applied to the zone\'s modeled population. Reported only; no trips.')
    + row('Households of one person 65+', n(d.implied.households65Alone), 'derived', acs + ' B11007. Reported only; no trips.');
  const F = d.facilities, L = { rcfe: 'Residential care for the elderly', adultResidential: 'Adult residential', skilledNursing: 'Skilled nursing', intermediateCare: 'Intermediate care', hospital: 'Hospitals', childCareCenter: 'Child care centers', publicSchool: 'Public schools', privateSchool: 'Private schools' };
  if (F) out += row('Licensed facilities and schools', Object.entries(L).filter(([k]) => F[k]).map(([k, l]) => { const f = F[k], c = f.capacity ?? f.beds ?? f.enrollment; return `${l}: ${f.n} (${fmt(c)} ${f.beds != null ? 'beds' : f.enrollment != null ? 'enrolled' : 'licensed capacity'}${f.unknown ? `; ${f.unknown} unknown` : ''})`; }).join('<br>'), 'sourced',
    'CDSS Community Care Licensing (licensed facilities, capacity), CDPH licensed healthcare facilities (beds), CDE school directory with 2025-26 enrollment and NCES private school locations (tools/fetch-demand-facilities.mjs). Counts by zone only. Reported only; no trips.');
  return out;
}
function inspect(sel, quiet) {
  const box = $('inspector');
  map.selectedArea = sel?.kind === 'edge' && map.layers.access ? data.access?.edgeAreas.get(sel.id)?.[0] ?? null : null;
  if (document.body.classList.contains('simple')) { guided.sheet(sel); if (!quiet) map.draw(); return; } // Guided view: a short street card as a bottom sheet
  if (!sel) { box.innerHTML = '<h2>Inspector</h2><p class="muted small">Click a street or an evacuation zone.</p>'; return; }
  const sim = state.sim, F = data.net.meta.fields, net = (sim?.data || data).net; // a watched stack may add links
  const row = (k, v, cat, note) => `<tr><td>${k}</td><td>${v}${badge(cat, note)}</td></tr>`;
  if (sel.kind === 'edge') {
    const e = net.edges[sel.id];
    // A hypothetical road from Change the plan (tools/egress-link.mjs): not a County record; every value is an assumption, derived or a model rule.
    if (e.newLink || e.opened) {
      const P = LINK_PROVENANCE, cat = s => s.split(':')[0];
      box.innerHTML = `<h2>Hypothetical new road ${badge('assumption', 'Not a County street record: added for Guided view\'s Changes by tools/egress-link.mjs. Not a design.')}</h2><table class="kv">
        ${row('Connection', esc(e.opened ? titleCase(e.name) + ' (an existing path opened to cars)' : mit()?.levers.find(l => l.delta?.link?.id === e.src?.egressCandidate)?.delta.link.street || e.name), 'derived', P.geom)}
        ${row('Lanes [forward, back]', e.lanes.join(', '), cat(P.lanes), P.lanes)}
        ${row('Pavement width', `${fmt(e.widthM, 1)} m (${fmt(e.widthM / 0.3048)} ft), no parking`, cat(P.widthM), P.widthM)}
        ${row('Length', `${fmt(e.len)} m`, 'derived', P.geom)}
        ${e.grade == null ? '' : row('Grade (ground profile)', `${fmt(e.grade, 1)}%`, cat(P.grade), P.grade)}
        ${row('Speed', `${fmt(e.speedMps * 2.23694)} mph`, cat(P.speedMps), P.speedMps)}
        ${row('Capacity per lane', `${fmt(e.capPerLaneVph)} vehicles/h${e.steep ? ' (steep)' : ''}`, cat(P.capPerLaneVph), P.capPerLaneVph)}
        ${row('Households on it', 'none', cat(P.evacZone), P.evacZone)}</table>`;
      return;
    }
    const travel = { B: 'two-way', FT: 'one-way (drawn direction)', TF: 'one-way (against drawn direction)', NT: 'no vehicle travel' }[e.trav] || e.trav;
    const fix = e.correction, fixNote = fix ? (fix.why || data.A._meta['network.segmentCorrections']?.note || F.correction?.source || '') : '';
    let rows = row('Street', esc(titleCase(e.name)), 'sourced', fix ? fixNote : undefined) + row('Class', esc(e.cls), 'sourced') + row('Direction', travel, 'sourced', fix ? fixNote : F.trav.source)
      + (fix ? row('Corrected County record', `County file: ${esc(titleCase(fix.county.STREET || e.name))}, ${{ B: 'two-way', FT: 'one-way', TF: 'one-way', NT: 'no vehicle travel' }[fix.county.TRVLWAY] || esc(fix.county.TRVLWAY)}. Corrected to a street from OpenStreetMap way <a href="https://www.openstreetmap.org/way/${fix.osmWay}" target="_blank" rel="noopener">${fix.osmWay}</a> and the sources in the note`, 'sourced', fixNote) : '')
      + row('Use', e.mode, 'derived', F.mode.source) + row('Length', `${fmt(e.len)} m`, 'derived', 'Measured in UTM 10N meters');
    if (e.mode === 'vehicle') {
      rows += row('Lanes [forward, back]', `${e.lanes.join(', ')}`, srcCat(e.lanesSrc), e.lanesSrc)
        + row('Pavement width', e.widthM == null ? 'unknown' : `${fmt(e.widthM, 1)} m (${fmt(e.widthM / 0.3048)} ft)`, srcCat(e.widthSrc), e.widthSrc)
        + (e.narrow ? row('City survey: width with parking', `${fmt(e.clearWidthM / 0.3048)} ft`, 'sourced', 'City Narrow_Roads Width_w_Parking: pavement minus 7 ft per parked side, assuming perfect parking. Used as one possible state, not a measurement.') : '');
      if (sim) {
        const cw = sim.clear[e.id], P = sim.parking, sd = P.sides[e.id];
        rows += row('Parked sides (this run)', sd < 0 ? '—' : `${sd}${P.offPave[e.id] ? ', partly off the pavement' : ''}${P.pinchM[e.id] ? `; one bad parking job takes ${fmt(P.pinchM[e.id] / 0.3048, 1)} ft more` : ''}${P.nightPinch?.[e.id] ? `; night rule: both sides parked, leaving one car's width (${fmt(A.parking.range.night.narrowPinchClearM / 0.3048, 1)} ft)` : ''}`, 'model rule', A_NOTE('parking.range'))
          + row('Clear width under this plan', Number.isNaN(cw) ? 'unknown' : `${fmt(cw, 1)} m (${fmt(cw / 0.3048)} ft)`, Number.isNaN(cw) ? 'unknown' : 'derived', 'Pavement width minus parked cars (8 ft per side, KLD), minus any bad parking job, for this run\'s seed; at night, a 17–24 ft hill street parked on both sides keeps one car\'s width (8 ft; assumption from the 2026-11-05 count)')
          + row('Moving lanes that fit', sim.eff[e.id] < 0 ? 'unknown' : sim.eff[e.id], 'model rule', F.effLanes.source)
          + row('Fire engine can pass', sim.engineOK[e.id] ? 'yes' : '<b style="color:#b91c1c">no</b>', 'model rule', F.engineBlocked.source)
          + opsRows(e, sim, row);
      }
      rows += row('Steep grade', e.gradeReliable ? `${fmt(e.gradeMax, 1)}%` : `${fmt(e.gradeMax, 1)}% (unreliable)`, 'derived', F.gradeMax.source)
        + row('Net grade (drawn direction)', `${fmt(e.grade, 1)}%`, 'derived', F.grade.source)
        + row('Elevation at ends', `${fmt(e.z[0])} m → ${fmt(e.z[1])} m`, 'derived', F.z.source)
        + row('Speed · capacity per lane', `${fmt(e.speedMps * 2.237)} mph · ${fmt(e.capPerLaneVph)} veh/h${e.steep ? ' (steep)' : ''}`, 'model rule', F.capPerLaneVph.source)
        + (e.barrier ? row(e.barrier.cityId ? `${e.barrier.gate ? 'Gate' : 'Diverter'} (City list #${e.barrier.cityId}, shape from OpenStreetMap)` : 'Barrier (OpenStreetMap)',
          `${esc(String(e.barrier.kind).replace('_', ' '))}${e.barrier.action ? ' · ' + esc(e.barrier.action) : ''}${e.barrier.street ? ' (' + esc(e.barrier.street) + ')' : ''}${e.barrier.closed ? ': closed to residents\' cars' + (e.barrier.engines ? '; engines pass after ' + data.A.access.barrierDelayS / 60 + ' min' : '; engines blocked') : e.barrier.keptOpen ? ': left open (' + esc(e.barrier.keptOpen) + ')' : ''}`, 'sourced', F.barrier.source) : '')
        + (e.fireZoneSrc?.startsWith('proxy') ? row('Fire zone', 'hills (outside Berkeley)', 'model rule', F.fireZoneSrc.source) : row('Fire zone', e.fireZone ?? 'outside', 'sourced', F.fireZone.source))
        + row('Evacuation zone', e.evacZone ?? '—', 'sourced', F.evacZone.source)
        + (e.src.osmWay ? '' : row('City segment match', e.city?.id ?? 'none', e.city ? 'derived' : 'unknown', 'Matched by street name and distance'));
      if (sim) {
        const ls = sim.edgeLinks.get(e.id) || [];
        const q = ls.map(l => sim.links[l].q.length).reduce((a, b) => a + b, 0);
        rows += row('Vehicles on segment now', q, 'synthetic')
          + row('Fire reaches · embers reach', `${sim.tFire[e.id] === Infinity ? 'never' : 't+' + hm(sim.tFire[e.id])} · ${sim.tEmber[e.id] === Infinity ? 'never' : 't+' + hm(sim.tEmber[e.id])}`, 'model rule', 'Illustrative overlay for this scenario, severity and seed');
      }
    }
    rows += e.src.osmWay ? row('Source record', `OpenStreetMap way <a href="https://www.openstreetmap.org/way/${e.src.osmWay}" target="_blank" rel="noopener">${e.src.osmWay}</a> (© OpenStreetMap contributors, ODbL)`, 'sourced', F.osm.source)
      : row('Source record', `County OBJECTID ${e.src.OBJECTID}, SEGID ${e.src.SEGID}`, 'sourced');
    const areas = data.access?.edgeAreas.get(e.id);
    if (areas && !map.layers.access) rows += row('Access-constrained area', `${esc(areas[0].id)}, behind ${esc(areas[0].chokeStreets.join(' / '))} (turn on the Access constraints layer)`, 'derived');
    box.innerHTML = (map.selectedArea ? accessCard(data, map.selectedArea, H) : '') + `<h2>Street segment</h2><table class="kv">${rows}</table>`;
    if ($('cf-toggle')) $('cf-toggle').onclick = () => toggleContraflow(e.id);
  } else {
    const z = data.layers.evacZones[sel.id];
    const berk = /^(BER|LBL)-/.test(z.id);
    let rows = row('Zone', esc(z.id), 'sourced') + row('Described as', esc(z.knownAs || '—'), 'sourced')
      + row('Outline', z.outlineSrc === 'genasys' ? 'Genasys Protect map' : 'City of Berkeley zones layer', 'sourced',
        z.outlineSrc !== 'genasys' ? 'City of Berkeley GenasysZonesBerkeley layer'
          : berk ? 'The City layer clips this zone at the city line (or lacks it), so the outline comes from the Genasys Protect map service (2026-11-01); population and description stay from the City layer where it has them. SOURCE_NOTES Z1–Z4.'
          : 'Genasys Protect map service (2026-11-01); the City layer holds only a sliver of zones outside Berkeley. SOURCE_NOTES X4.')
      + row('Estimated population', fmt(z.pop) + (z.popOverride ? ` (census2020; Genasys estimate ${fmt(z.genasysPop)})` : ''), z.popOverride ? 'assumption' : 'sourced', z.popOverride ? z.popOverride : z.popSrc === 'census2020' ? '2020 Census population of the blocks whose interior point lies in this Genasys zone (Genasys publishes no estimate for it)' : 'Genasys zone estimate in the City layer (method not documented there)')
      + row('2020 Census, same zone', fmt(z.census2020), 'sourced', 'Population of 2020 Census blocks whose interior point lies in the zone, inside the model area plus a small margin. A check on the Genasys estimate.');
    if (sim) {
      let hh = 0, left = 0, noCar = 0;
      for (let h = 0; h < sim.hh.n; h++) if (sim.hh.zone[h] === sel.id) { hh++; if (sim.hh.leftHome[h] <= sim.t || sim.hh.early[h]) left++; if (!sim.hh.veh[h]) noCar++; }
      rows += row('Share inside the modeled area', `${fmt(sim.zoneModeledShare[sel.id] * 100)}%`, 'derived', 'Share of the zone\'s population inside the model area (the elevation grid\'s extent): 2020 Census blocks for zones without a Genasys estimate, the zone\'s area share otherwise')
        + row('Modeled households', fmt(hh), 'synthetic', sim.hhPersons ? `Population inside the modeled area ÷ the zone's persons per household (household mix by place)` : `Population inside the modeled area ÷ ${data.A.demand.personsPerHousehold} persons per household`)
        + row('Households without a vehicle', fmt(noCar), 'synthetic')
        + row('Order issued', sim.orderT[sel.id] === Infinity ? 'no order in this run' : `t+${hm(sim.orderT[sel.id])}`, 'model rule')
        + row('Households gone so far', fmt(left), 'synthetic');
    }
    rows += zoneDemandRows(z.id, row);
    box.innerHTML = `<h2>Evacuation zone</h2><table class="kv">${rows}</table>`;
  }
}

// Contraflow status of a street segment and officer or power status of the junctions at its ends.
function opsRows(e, sim, row) {
  let out = '';
  const cf = sim.ops?.cf, st = cf?.status.get(e.id), need = 2 * data.A.access.movingLaneM / 0.3048;
  if (st) {
    const c = cf.comps[st.comp], d = st.dir === 0 ? [e.a, e.b] : [e.b, e.a];
    out += row('Contraflow (this plan)', st.note ? `Stays two-way: ${esc(st.note)}. In a run that orders or warns its zone, both lanes would run toward ${esc(sim.nodeName(d[1]))}.` : !st.ok ? `<b>Gains nothing here</b>: ${esc(st.reason)}. The street stays two-way. Widening it or a red curb (no parking) would let it run two lanes out.`
      : `Both lanes toward ${esc(sim.nodeName(d[1]))}; ${c?.state === 'running' ? `running since t+${hm(c.t)}` : c?.state === 'scheduled' ? `starts at t+${hm(c.t)}` : esc(c?.state || '')}`, 'model rule', `Two outbound lanes need at least ${need.toFixed(0)} ft clear between parked cars (2 × access.movingLaneM). Clear width here: ${Number.isNaN(st.clear) ? 'unknown' : (st.clear / 0.3048).toFixed(0) + ' ft'}.`);
  } else if (sim.plan.contraflow === 'custom' || (sim.plan.contraflow === 'main' && data.contraflow)) out += row('Contraflow (this plan)', 'not on this plan\'s list', 'model rule');
  if (sim.plan.contraflow === 'custom' && e.lanes[0] > 0 && e.lanes[1] > 0) out += `<tr><td></td><td><button id="cf-toggle">${(sim.plan.contraflowEdges || []).includes(e.id) ? 'Remove this street from contraflow' : 'Add this street to contraflow'}</button></td></tr>`;
  const J = data.signals?.junctions; if (!J) return out;
  for (const n of [e.a, e.b]) {
    const sg = sim.signalAt?.get(n), app = sg && (sim.edgeLinks.get(e.id) || []).map(l => sim.links[l]).find(L => L.to === n && L.sigK);
    if (app && !sg.dark) { // this street's approach to the signal (SOURCE_NOTES CD21)
      const G = sim.signalGreen, k = sg.groups[0].includes(app.id) ? 0 : 1;
      const share = sg.control === 'pretimed' && !sg.police ? `green share ${sg.gC[k].toFixed(2)} (pre-timed)` : `green share up to ${G.usable.toFixed(2)} (${sg.police ? 'officer control' : 'actuated'}: 75% of it while the crossing street has fewer cars on its approaches, all of it while that street has none, 25% while it has more)`;
      out += row(`Signal at ${esc(sim.nodeName(n))}${sg.src === 'osm' ? ' (OpenStreetMap)' : ''}`, `this street's approach passes at most about ${fmt(Math.round(app.sigK * 3600 * (sg.control === 'pretimed' && !sg.police ? sg.gC[k] : G.usable) * sg.uplift))} vehicles per hour: ${app.lanes} lane${app.lanes === 1 ? '' : 's'}, ${share}`, 'assumption', A_NOTE('intersections.signals'));
    }
    const j = J.find(x => x.node === n); if (!j) continue;
    const ctl = sim.ops?.police?.nodes.includes(n), dark = sim.ops?.shutoff && j.signal && (sim.world.powerShutoff === 'all' || j.hills);
    out += row(`Junction ${esc(j.name)}`, `${j.signal ? `${j.control === 'pretimed' ? 'pre-timed' : 'actuated'} signal (City layer)` : 'no signal'}${j.appF ? `; Time Study congestion point: ${esc(j.appF)}` : ''}`, j.signal ? 'sourced' : 'derived', data.signals.meta.rule);
    if (ctl) out += row('Officer control (this plan)', sim.ops.police.controlled ? `officers in control since t+${hm(sim.ops.police.t)}` : `officers take over at t+${hm(sim.ops.police.t)}`, 'assumption', `Officers from the plan's pool arrive ${sim.plan.officerDelayMin ?? data.A.operations.police.delayMin} min after the first order; the junction then passes ${Math.round(data.A.operations.police.capacityUplift * 100)}% more vehicles and serves approaches heading out of the order area first (SOURCE_NOTES CF7, CF8).`);
    if (dark) out += row('Power shutoff (scenario)', ctl ? 'signal dark; all-way stop until officers arrive' : 'signal dark: all-way stop', 'model rule', `Signals ${sim.world.powerShutoff === 'all' ? 'across the city' : 'in and next to the hills'} go dark from the start and pass at most ${data.A.operations.powerShutoff.allWayStopVph} vehicles per hour (SOURCE_NOTES CF9, CF10). No source says which Berkeley signals went dark in past shutoffs.`);
  }
  return out;
}

// ---------- legend ----------
function legend() {
  const m = map.streetMode, sw = (c, t) => `<div><span class="sw" style="background:${c}"></span>${t}</div>`;
  // Street classes: a line in the class's color and pattern (js/map.js swatch; SOURCE_NOTES GV31).
  const sl = (c, t) => `<div>${swatch(m, c)}${t}</div>`;
  const L = {
    class: sl('#c0703a', 'Principal arterial') + sl('#c09a3a', 'Collector') + sl('#3d4f63', 'Local, hill fire zones') + sl('#5b5b5b', 'Local, flats') + sl('#7a4b9c', 'Freeway / ramp'),
    clearWidth: sl('#2f8a4a', '≥ 20 ft: two 10-ft lanes') + sl('#9cc65a', '10–20 ft: one 10-ft lane') + sl('#e8c21e', '9–10 ft: constrained') + sl('#e07a1e', '7–8 ft: moderately constrained') + sl('#c0262d', '≤ 6 ft: severely constrained') + sl('#aaa', 'width unknown') + '<div class="small muted">Tiers from the City SB 99 analysis (KLD)</div>',
    engine: sl('#2f8a4a', 'Engine passes oncoming traffic') + sl('#e08a1e', 'Engine fits, but oncoming cars must pull over') + sl('#c0262d', 'Too narrow for an engine with parked cars') + sl('#aaa', 'unknown'),
    engineTime: sl('#2f8a4a', `Within ${data.A.access.engineServiceMin} min (City standard)`) + sl('#e0a21e', `${data.A.access.engineServiceMin}–8 min`) + sl('#c0262d', 'Over 8 min') + sl('#7f1d1d', 'No engine route (parked cars, barriers)') + '<div class="small muted">At ignition, no traffic or fire.</div><div class="small muted">From Berkeley\'s 7 stations only.</div><div class="small muted">A home counts at its segment\'s nearer end.</div>',
    grade: sl('#4f7f9b', '< 5%') + sl('#8fae4a', '5–10%') + sl('#e0b21e', '10–15%') + sl('#e07a1e', '15–20%') + sl('#c0262d', '≥ 20%') + sl('#aaa', 'unreliable (structure or DEM artefact)'),
    widthSource: sl('#2b6cb0', 'City pavement-management width') + sl('#8a3fb8', 'City narrow-roads survey') + sl('#aaa', 'no width data'),
    oneway: sl('#d1495b', 'One-way (arrow = direction)') + sl('#666', 'Two-way'),
    walkRise: RISE_BINS.map(([, c, t]) => sl(c, t)).join('') + sl('#d4d4d4', 'not a hill street, or no data') + '<div class="small muted">90th percentile of hill homes\' height above or below the nearest point of their street (DEM at footprint centroids, Microsoft footprints). Segments with fewer than 5 buildings show their zone\'s figure.</div>',
    ops: sl('#1d4ed8', 'Contraflow running: both lanes out') + sl('#93c5fd', 'Contraflow planned, not started') + sl('#e07a1e', 'On the plan, too narrow for two lanes out') + sl('#9ca3af', 'On the plan, not running (see event log)') + '<div class="small muted">Junctions: <span class="dot" style="background:#7c3aed"></span>officer control · <span class="dot" style="background:#111"></span>dark signal (all-way stop)</div>',
  }[m];
  const extra = (map.layers.fire ? `<div><span class="dot" style="background:#ff7a00"></span>Active fire (last 15 min)</div><div><span class="dot" style="background:#5a1e19"></span>Burned</div><div><span class="dot" style="background:#ffb020;opacity:.6"></span>Ember exposure</div>` : '')
    + (map.layers.vehicles ? `<div><span class="dot" style="background:#1d4ed8"></span>Vehicle leaving · <span class="dot" style="background:#d97706"></span>commuter driving home · <span class="dot" style="background:#e11d48"></span>in ember area</div>` : '')
    + (map.layers.queues ? sw('rgba(200,20,40,.8)', 'Queue (width = how full)') : '')
    + (map.layers.responder ? sw('#0e7490', 'Engine route to fire edge') : '')
    + (map.layers.streets ? '<div><b style="color:#111">✕</b> diverter or bollard, closed to cars · <b style="color:#7c3aed">✕</b> engines can pass (City diverter list, OpenStreetMap)</div>' : '')
    + (map.layers.demand && data.demand ? `<div><b>Residents 75 and older</b>, share by zone (ACS 2020–2024 block groups, allocated by 2020 Census population; figures only, no trips)</div>${[[0.06, 'under 5%'], [0.18, '5–10%'], [0.32, '10–15%'], [0.48, '15% or more']].map(([a, l]) => sw(`rgba(13,110,140,${a})`, l)).join('')}` : '')
    + (map.layers.paths ? `<div><span class="sw" style="background:repeating-linear-gradient(90deg,#8a5a2b 0 3px,transparent 3px 6px)"></span>Paths &amp; stairways (no vehicles)</div>` : '')
    + (map.layers.structures && data.structures ? `<div><span class="dot" style="background:rgb(60,30,100)"></span>30 m square with structures (Fire Zones 2–3): darker where more stand under 25 ft apart; more opaque with more structures</div>` : '');
  const access = map.layers.access && data.access ? accessLegend() : '';
  let saved = null; try { saved = localStorage.getItem('bhe-key'); } catch {}
  // Guided view opens the key the first time each map view is shown in a session (GV42), then follows the saved choice.
  const forced = state.keyOverride && document.body.classList.contains('simple') && state.keyOverride === guided?.keyView?.();
  // Folded for one view without saving the choice, when a street card has no room beside it (guided.js fitSheet; GV43).
  const shut = !forced && state.keyShut && document.body.classList.contains('simple') && state.keyShut === guided?.keyView?.();
  const open = !shut && (forced || (saved ? saved !== 'hidden' : !matchMedia('(max-width: 760px)').matches)); // on a phone the key starts closed: open, it covers half the map
  const keyHTML = document.body.classList.contains('simple') ? guided.legendHTML() : `<b>${STREET_MODES[m]}</b>${L}${extra}${access}`;
  $('legend').innerHTML = `<button class="key-toggle" aria-expanded="${open}" title="${open ? 'Hide' : 'Show'} the map key">${document.body.classList.contains('simple') ? (open ? 'Key ▾' : 'Key ▸') : open ? 'Hide key ▾' : 'Show key ▸'}</button>${open ? `<div>${keyHTML}</div>` : ''}`;
  // The key in words for the map's text description, whether or not the key is open (GV32).
  const box = document.createElement('div'); box.innerHTML = keyHTML.replace(/<\/(div|b)>/g, '$&. ');
  const keyText = box.textContent.replace(/\s+/g, ' ').replace(/(\. )+/g, '. ').replace(/\.\s*\./g, '.').trim();
  if (state.keyText && keyText !== state.keyText) say(`Map shows: ${keyText.split('. ')[0]}.`);
  state.keyText = keyText; describeMap();
  $('legend').querySelector('.key-toggle').onclick = () => { state.keyOverride = null; state.keyShut = null; try { localStorage.setItem('bhe-key', open ? 'hidden' : 'shown'); } catch {} legend(); };
}

// ---------- comparison ----------
function cancelCompare() {
  if (state.compareBatch == null) return;
  worker.postMessage({ cancel: state.compareBatch }); state.compareBatch = null;
  $('sim-banner').hidden = true; if ($('simple-compare')) $('simple-compare').disabled = false;
}
$('compare').onclick = () => {
  readPlan();
  const scope = $('cmp-scope').value, seeds = [1, 2, 3], sc = scenario();
  // Fire families on (Scenario section): this scenario's passes run every member (js/scenarios.js comparisonCases).
  const fam = scope === 'severities' && state.families && !document.body.classList.contains('simple'); // Ready-made comparisons keep their 9 passes
  const cases = fam ? comparisonCases(sc, data, { families: true, severities: ['low', 'central', 'high'] }).map(c => ({ scenarioId: sc.id, member: c.member, sev: c.sev, seed: c.seed, tod: $('tod').value }))
    : scope === 'severities' ? ['low', 'central', 'high'].flatMap(sev => seeds.map(seed => ({ scenarioId: sc.id, sev, seed, tod: $('tod').value })))
    : scenarios.flatMap(s => seeds.map(seed => ({ scenarioId: s.id, sev: 'central', seed, tod: s.timeOfDay })));
  const W = world(), jobs = ['A', 'B'].flatMap(p => cases.map(c => ({ ...c, tod: state.preset?.tods?.[p] ?? c.tod, planKey: p, plan: { ...state.plans[p] }, world: W })));
  if (routingDiffers()) { for (const j of jobs) j.outcomes = true; jobs.push(...jobs.filter(j => j.planKey === 'A' || j.planKey === 'B').map(j => ({ ...j, planKey: j.planKey + '2', reshuffle: true }))); } // households worse off (js/guidance.js)
  const batch = ++state.batch, results = []; state.compareBatch = batch;
  // Progress goes in a small banner above the map (Eric, 2026-11-01), visible from either panel.
  const progress = (t, done = 0) => { $('sim-banner').hidden = !t; $('sim-banner-text').textContent = t; $('sim-banner-bar').style.width = `${Math.round(100 * done / jobs.length)}%`; };
  if ($('simple-compare')) $('simple-compare').disabled = true;
  progress(`Comparing Plan A and Plan B: running ${jobs.length} simulations on the same fires and households. This takes a few minutes…`);
  worker.onmessage = ev => {
    const m = ev.data; if (m.batch !== batch || state.compareBatch !== batch) return; // a closed comparison renders nothing
    if (m.done) {
      state.compareBatch = null;
      progress(''); renderCompare(results, scope, fam ? { n: cases.length, words: `${familyPoints(sc).length > 1 ? `${familyPoints(sc).length} starting points × ` : ''}winds from ${familyWinds(sc).join('°, ')}°` } : null);
      return;
    }
    results.push(m); progress(`Comparing Plan A and Plan B: ${results.length} of ${jobs.length} simulations done…`, results.length);
  };
  worker.postMessage({ batch, jobs });
};
const METRICS = [
  ['Modeled residents not yet out when embers reached their street', S => S.exposedHome + S.exposedRoad + S.exposedNoVehicle + S.notOrderedExposed, -1],
  ['  …at home with a car, not yet left', S => S.exposedHome, -1],
  ['  …on roads', S => S.exposedRoad, -1],
  ['  …without a vehicle', S => S.exposedNoVehicle, -1],
  ['Modeled residents not yet out when the fire front reached their street', S => S.fireFrontHome + S.fireFrontRoad, -1],
  ['People in ordered zones', S => S.orderedPeople, 0],
  ['Added residents (growth)', S => S.addedResidents, 0],
  ['People with no vehicle and no ride', S => S.noVehicle, -1],
  ['Left early', S => S.leftEarly, 0],
  ['Vehicles evacuating', S => S.vehicles, 0],
  ['Model time until 90% of vehicles are out, min after order', S => S.clearP90, -1],
  ['Peak vehicles queued', S => S.peakQueued, -1],
  ['Cars with no open modeled route', S => S.vehiclesNoRoute, -1],
  ['Modeled engine drive to the fire edge at ignition (model min; ∞ = no route past parked cars)', S => S.responderFree, -1],
  ['Hill residents with no engine route meeting the 5-min standard (at ignition)', S => S.engineReachBeyond5People, -1],
  ['Hill residents with no engine route (at ignition)', S => S.engineReachUnreachablePeople, -1],
  ['Segments too narrow for an engine', S => S.engineBlockedSegments, -1],
  ['Commuters turned back (fire, or a contraflow street closed to them)', S => S.commutersTurnedBack, -1],
  ['Cars following the routing option (Habit: driving by habit)', S => S.routing ? S.routing.followers : null, 0],
  ['Hill residents an engine can reach within 5 min, live (mean share since the first order, %)', S => S.engineReach5ShareLiveMean == null ? null : S.engineReach5ShareLiveMean * 100, 1],
  ['Contraflow segments running', S => S.contraflowSegments, 0],
  ['Officers used (contraflow and junctions)', S => S.officersUsed, 0],
  ['Signals dark (power shutoff)', S => S.signalsDark, 0],
];
function renderCompare(results, scope, fam = null) {
  const groups = scope === 'severities' ? ['low', 'central', 'high'] : scenarios.map(s => s.id);
  const gname = g => scope === 'severities' ? SEVERITY[g].label + ' severity' : scenarios.find(s => s.id === g).name;
  const pick = (p, g) => results.filter(r => r.job.planKey === p && (scope === 'severities' ? r.job.sev === g : r.job.scenarioId === g)).map(r => r.summary);
  const med = a => { const s = a.filter(x => x != null && !Number.isNaN(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
  const range = a => { const s = a.filter(x => x != null && !Number.isNaN(x)); return s.length ? `${fmt(Math.min(...s))}–${fmt(Math.max(...s))}` : '—'; };
  let html = `<h2>Plan comparison ${badge('synthetic')}</h2>
    <p class="small">Green or red means B is better or worse than A in every run, by at least 10%; gray means the change is smaller or points different ways across runs, so there is no clear difference. A: <b>${esc(state.plans.A.name)}</b> · B: <b>${esc(state.plans.B.name)}</b>.${results[0]?.job.world?.growth && results[0].job.world.growth !== 'none' ? ` Future growth for both: ${esc(data.A.growth.options[results[0].job.world.growth].label)}.` : ''}${results[0]?.job.world?.householdMix === 'citywide' ? ' Household mix for both: the Time Study\'s citywide values.' : ''} ${fam ? ` Fire families on: each severity ran ${esc(fam.words)} (${fam.n / 3} runs per plan per severity, our choices, counted equally; Berkeley's orders stay the scenario's, other cities order their zones within ${data.A.orders.firePathKm} km of each fire). Both plans ran the same fires, households and seeds. Values are the median of those runs with the min–max range under it.` : ' Both plans ran the same fires, households and random seeds (1–3). Values are the median of 3 seeds with the min–max range under it.'} A difference smaller than the range is not a robust result.</p>`;
  html += takeaway(results, scope) + householdTakeaway(results, scope);
  for (const g of groups) {
    const A = pick('A', g), B = pick('B', g);
    html += `<h3>${esc(gname(g))}</h3><table><tr><th></th><th class="num">A</th><th class="num">B</th><th class="num">B − A</th></tr>`;
    for (const [label, f, dir] of METRICS) {
      const a = A.map(f), b = B.map(f), ma = med(a), mb = med(b);
      let d = ma != null && mb != null && isFinite(ma) && isFinite(mb) ? mb - ma : null;
      if (d != null && Math.abs(d) < 0.5) d = 0;
      // Color a difference only when every same-seed run has a value for both plans and B moves the same way in all of them; otherwise it is noise or incomplete.
      const pairs = a.map((x, i) => [x, b[i]]).filter(([x, y]) => x != null && y != null && isFinite(x) && isFinite(y));
      const better = pairs.filter(([x, y]) => (y - x) * dir > 0.5 * Math.abs(dir)).length, worse = pairs.filter(([x, y]) => (y - x) * dir < -0.5 * Math.abs(dir)).length;
      // ...and only when the median change is at least 10% of A's value: three runs can agree on a small change by chance (the parking question showed +2 to +8 people at low severity in seeds 1–3, but −6 in seed 4).
      const steady = pairs.length && pairs.length === a.length && (better === pairs.length || worse === pairs.length) && (d != null && Math.abs(d) >= 0.10 * Math.abs(ma || 0));
      const cls = d == null || dir === 0 || Math.abs(d) < 1e-9 ? '' : !steady ? 'delta-mixed' : (d * dir > 0 ? 'delta-good' : 'delta-bad');
      html += `<tr><td>${esc(label)}</td><td class="num">${fmt(ma)}<div class="small muted">${range(a)}</div></td><td class="num">${fmt(mb)}<div class="small muted">${range(b)}</div></td><td class="num ${cls}"${cls === 'delta-mixed' ? ' title="Smaller than 10%, or B is better in some runs and worse in others: no clear difference"' : ''}>${d == null ? '—' : (d > 0 ? '+' : '') + fmt(d)}</td></tr>`;
    }
    const tk = results.find(r => r.job.planKey === 'A' && (scope === 'severities' || r.job.scenarioId === g))?.job.tod;
    html += `</table><p class="small ete-note">Model time until 90% out: ${eteNote(scope === 'severities' ? results[0]?.job.scenarioId : g, tk, false)}</p>` + householdTable(results, g, scope);
  }
  html += `<h3>Why the outcomes differ (Plan B, first seed)</h3><ul class="small">${explain(results, groups[Math.floor(groups.length / 2)], scope)}</ul>`;
  $('compare-out').innerHTML = html;
}
// One plain sentence on the preset's headline metric: medians and in how many runs B beat A.
function takeaway(results, scope) {
  const p = state.preset; if (!p?.headline || scope !== 'severities') return '';
  const { label, f, dir } = p.headline;
  const twin = a => results.find(b => b.job.planKey === 'B' && b.job.sev === a.job.sev && b.job.seed === a.job.seed && b.job.member === a.job.member);
  const pairs = results.filter(r => r.job.planKey === 'A').map(a => [f(a.summary), f(twin(a).summary)]);
  const med = a => { const v = [...a].sort((x, y) => x - y); return v[Math.floor(v.length / 2)]; };
  const ma = med(pairs.map(x => x[0])), mb = med(pairs.map(x => x[1]));
  const better = pairs.filter(([a, b]) => (b - a) * dir > 0).length, worse = pairs.filter(([a, b]) => (b - a) * dir < 0).length;
  const robust = better === pairs.length || worse === pairs.length;
  const byLevel = {}; for (const a of results.filter(r => r.job.planKey === 'A')) { const t = byLevel[a.job.sev] ||= { better: 0, worse: 0, n: 0 }, d = (f(twin(a).summary) - f(a.summary)) * dir; t.n++; if (d > 0) t.better++; else if (d < 0) t.worse++; }
  const D = direction(byLevel), dtip = `${pairs.length} paired runs: low, medium and high severity × seeds; same fire, households and parked cars in each pair. By severity: ${levelText(byLevel)}. A share of runs is not a probability.`;
  const exF = S => S.exposedHome + S.exposedRoad + S.exposedNoVehicle + S.notOrderedExposed;
  let other = '';
  if (f.toString() !== exF.toString() && !/embers/.test(label)) {
    const ex = results.filter(r => r.job.planKey === 'A').map(a => exF(twin(a).summary) - exF(a.summary));
    if (!(ex.every(x => x < -0.5) || ex.every(x => x > 0.5))) other = ` Modeled residents not yet out when embers reached their street show no clear difference (B − A ranges from ${fmt(Math.min(...ex))} to ${fmt(Math.max(...ex))} across runs).${p.otherNote ? ' ' + esc(p.otherNote) : ''}`;
  }
  return `<div class="takeaway${robust ? '' : ' mixed'}">${chip(D.label, dtip)} <b>${esc(label)}:</b> about ${fmt(ma)} under Plan A and ${fmt(mb)} under Plan B (median of ${pairs.length} runs). Plan B did better in ${better} of ${pairs.length} runs and worse in ${worse}.${robust ? '' : ' The difference does not hold in every run, so treat it as uncertain.'}${other}</div>`;
}
// ---------- households worse off (Compare, when Plan A and Plan B differ in routing; js/guidance.js) ----------
function routingDiffers() {
  const a = state.plans.A, b = state.plans.B, ra = routingOf(a), rb = routingOf(b);
  return ra !== rb || (ra !== 'today' && complianceOf(a) !== complianceOf(b));
}
// Same-seed pairs: B against A; B in both serving orders against A in both (beyond chance: each
// plan also reruns with another junction serving order); A against its rerun (chance alone); and
// A against B (better off under B).
function householdPairs(results, g, scope) {
  const thr = data.A.routing.worseOffDelayMin, same = (x, y) => x.job.sev === y.job.sev && x.job.seed === y.job.seed && x.job.scenarioId === y.job.scenarioId && x.job.member === y.job.member;
  return results.filter(r => r.job.planKey === 'A' && r.outcomes && (g == null || (scope === 'severities' ? r.job.sev === g : r.job.scenarioId === g))).map(a => {
    const f = k => results.find(r => r.job.planKey === k && same(r, a)), b = f('B'), a2 = f('A2'), b2 = f('B2');
    if (!b?.outcomes || !a2?.outcomes || !b2?.outcomes) return null;
    const w = worseOff(a.outcomes, b.outcomes, thr); if (!w) return null;
    return { w, wb: worseOffBeyondChance(a.outcomes, a2.outcomes, b.outcomes, b2.outcomes, thr), floor: worseOff(a.outcomes, a2.outcomes, thr), better: worseOff(b.outcomes, a.outcomes, thr) };
  }).filter(Boolean);
}
const medOf = a => { const s = a.filter(x => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const rangeOf = a => { const s = a.filter(x => x != null); return s.length ? `${fmt(Math.min(...s))}–${fmt(Math.max(...s))}` : '—'; };
function householdTable(results, g, scope) {
  const P = householdPairs(results, g, scope); if (!P.length) return '';
  const row = (label, xs, tip, d = 0) => `<tr title="${esc(tip)}"><td>${esc(label)}</td><td class="num">${fmt(medOf(xs), d)}<div class="small muted">${rangeOf(xs)}</div></td></tr>`;
  const thr = data.A.routing.worseOffDelayMin;
  return `<table><tr><th>Household by household, B against A ${badge('synthetic')}</th><th class="num">median (range)</th></tr>
    ${row('Households worse off under B', P.map(p => p.w.households), `Still there when embers or the fire front reached them, or cut off, where they were not under A, or leaving the order and warning area more than ${thr} min later or not at all (model rule).`)}
    ${row('  …beyond chance: worse off under B in both serving orders than under A in both', P.map(p => p.wb.households), 'Each plan also runs a second time with another order of serving cars at junctions; a household counts only if it does worse under both B runs than under both A runs.')}
    ${row('  …of these, newly still there when embers or the fire front arrived, or cut off', P.map(p => p.wb.embers + p.wb.fireFront + p.wb.cutOff), 'Outcome level worse, not only time.')}
    ${row('  …of these, worst delay (min)', P.map(p => p.wb.later ? p.wb.worstDelayMin : 0), 'Largest delay among households beyond chance that left the order and warning area later.')}
    ${row('Chance alone: A against A rerun with another serving order', P.map(p => p.floor.households), 'Households "worse off" when nothing changes except which car reaches a junction first.')}
    ${row('Households better off under B', P.map(p => p.better.households), 'Households worse off under A than under B, by the same rule.')}
    ${row('Average change in model time to leave the order area (min; + = faster under B)', P.map(p => p.w.meanGainMin), 'Households that left the order and warning area under both plans.', 1)}
  </table>`;
}
function householdTakeaway(results, scope) {
  const P = householdPairs(results, null, scope); if (!P.length) return '';
  const n = P.length, wb = P.map(p => p.wb.households), worseRuns = wb.filter(x => x > 0).length, aboveChance = P.filter(p => p.wb.households > p.floor.households).length;
  const lvl = P.map(p => p.wb.embers + p.wb.fireFront + p.wb.cutOff), worst = Math.max(0, ...P.map(p => p.wb.later ? p.wb.worstDelayMin : 0));
  const rb = routingOf(state.plans.B);
  const flag = worseRuns
    ? ` <b>⚠ Plan B leaves households worse off in ${worseRuns} of ${n} runs</b> (beyond chance: median ${fmt(medOf(wb))}, up to ${fmt(Math.max(...wb))}; ${fmt(Math.max(...lvl))} at most newly still there when embers or the fire front arrived, or cut off; worst delay ${fmt(worst)} min). ${aboveChance ? `In ${aboveChance} of ${n} runs that is more than chance alone produces.` : 'In every run that is no more than chance alone produces (Plan A against its rerun with only the junction serving order changed).'}${rb === 'system' ? ' Unconstrained system-optimal routing has no protection for the individual.' : ''}`
    : ' No household did worse under Plan B than under both Plan A runs, in any run.';
  return `<div class="takeaway${worseRuns ? ' mixed' : ''}"><b>Households worse off, household by household:</b> under Plan B, ${fmt(medOf(P.map(p => p.w.households)))} households (median of ${n} runs, range ${rangeOf(P.map(p => p.w.households))}) did worse than under Plan A, and ${fmt(medOf(P.map(p => p.better.households)))} did better. Changing only the order cars are served at junctions moves ${rangeOf(P.map(p => p.floor.households))} households by as much.${flag}</div>`;
}
function explain(results, g, scope) {
  const r = results.find(x => x.job.planKey === 'B' && x.job.seed === 1 && (scope === 'severities' ? x.job.sev === g : x.job.scenarioId === g));
  return r ? r.events.filter(e => ['plan', 'responder', 'warn'].includes(e.kind)).slice(0, 6).map(e => `<li>${esc(e.text)}</li>`).join('') || '<li>No plan-specific events.</li>' : '';
}

// ---------- modals ----------
// Every pop-up is the one native modal <dialog>: it keeps focus inside and closes on Escape. Its first heading labels it,
// and focus goes back to what opened it (MASTER, 2026-11-23; SOURCE_NOTES GV33).
let modalOpener = null;
function modal(html, cls = '') {
  const M = $('modal'); M.className = cls; $('modal-body').innerHTML = html;
  for (const h of M.querySelectorAll('[id="modal-title"]')) h.removeAttribute('id');
  const h = $('modal-body').querySelector('h1, h2, h3'); if (h) h.id = 'modal-title';
  if (h) { M.setAttribute('aria-labelledby', 'modal-title'); M.removeAttribute('aria-label'); } else { M.removeAttribute('aria-labelledby'); M.setAttribute('aria-label', 'Details'); }
  if (!M.open) { modalOpener = document.activeElement; M.showModal(); }
}
// Tab and Shift+Tab cycle inside the open pop-up instead of leaving it for the browser's own controls.
$('modal').addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const F = [...$('modal').querySelectorAll('button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && (x.checkVisibility ? x.checkVisibility() : x.offsetParent !== null)); // checkVisibility: links inside a closed Details fold are not visible (GV41)
  if (!F.length) return;
  const first = F[0], last = F[F.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('modal').addEventListener('close', () => { const o = modalOpener; modalOpener = null; if (o?.isConnected && typeof o.focus === 'function') o.focus(); });
// How to use: the header's ⓘ menu in Guided view, the How to use button in Expert view (Eric, 2026-11-10: short, plain).
function intro() {
  modal(`<div class="intro"><h2>How to use</h2>
  <ol class="howto">
    <li><b>Pick a fire</b> above the map. Each starts at a set place, with a set wind, and Berkeley orders out set zones.</li>
    <li><b>Fire pace</b>: Slower, 1923 pace (the default), 1991 pace or Camp Fire pace (not on the earthquake fire). Every result and change below uses the 5 runs at that pace; the labels for all runs count the first three only.</li>
    <li><b>Run simulation</b> plays one run of that fire with the status quo: the first evacuation order 10 minutes after ignition, today's street parking, a fall night.</li>
    <li><b>Explore results</b> gives five results for that fire, each the median of 5 runs at the chosen pace (5 random seeds), with the other paces' medians below it. <b>Explain this</b> says what a result counts, where it comes from and its limits.</li>
    <li><b>Explore changes that could help</b> lists the changes tested against the status quo, grouped by the result they improve. Pick up to three, run them, and see each result with and without them.</li>
  </ol>
  <p>People are synthetic households placed from public population counts; the fire is an illustrative model run on Berkeley's real streets and terrain.</p>
  <p>Two fixed settings shape the results most: the first order 10 minutes after ignition, and night parking on both sides of most 17–24 ft hill streets, leaving one car's width (one night's count of 11 blocks, 2026-11-05).</p>
  <p>Expert view sets every input, including time of day, fire severity, housing growth, power shutoffs, routing, contraflow and police control.</p>
  <div class="start"><button class="primary" id="intro-ok">OK</button></div></div>`, 'intro');
  $('intro-ok').onclick = () => $('modal').close();
}
$('btn-intro').onclick = intro;
$('btn-assumptions').onclick = () => {
  const A = data.A, F = data.net.meta.fields;
  const val = path => { const v = path.split('.').reduce((o, k) => o?.[k], A);
    if (path === 'network.segmentCorrections') return v.map(c => `County SEGID ${c.SEGID}: ${c.county.STREET} ${c.county.TRVLWAY} → ${c.set.STREET} ${c.set.TRVLWAY}`).join('; '); if (path === 'growth.options') return Object.values(v).map(o => `${o.label.replace(/ \(.*/, '')}: ${o.units.toLocaleString()} units`).join(', '); return typeof v === 'object' ? JSON.stringify(v).replace(/[{}"]/g, '').replace(/,/g, ', ') : v; };
  modal(`<h2>Assumptions &amp; limits</h2>
  <p class="note">The fire and traffic models are illustrative, not calibrated fire-behavior or traffic models (Model performance, below). Official instructions: <a href="https://berkeleyca.gov/safety-health/disaster-preparedness/fire-weather-and-evacuation" target="_blank" rel="noopener">City of Berkeley fire weather &amp; evacuation</a>.</p>
  <p>Labels used throughout: ${badge('sourced')} published data used as-is · ${badge('derived')} computed from sourced data · ${badge('assumption')} a placeholder you can change in <code>data/assumptions.json</code> · ${badge('model rule')} a simplification that makes the simulator work · ${badge('synthetic')} generated people or vehicles.</p>
  <h3>Editable assumptions and model rules (data/assumptions.json)</h3>
  <table>${Object.entries(A._meta).map(([k, m]) => `<tr><td><code>${k}</code></td><td>${esc(val(k))}</td><td>${badge(m.category)} ${esc(m.note)}</td></tr>`).join('')}</table>
  <h3>Street network fields</h3>
  <table>${Object.entries(F).map(([k, m]) => `<tr><td><code>${k}</code></td><td>${badge(m.category)} ${esc(m.source)}${m.note ? ' ' + esc(m.note) : ''}</td></tr>`).join('')}</table>
  <h3>Fire and ember overlay ${badge('model rule')}</h3>
  <p class="small"><b>Fire crews.</b> The fire's pace comes from the 1991 fire and the City's present-day repeat of 1923, a City scenario rather than an observed fire (Guided view's "1991 pace" and "1923 pace", high and medium severity), so it includes the firefighting effort seen in 1991 and assumed in the City's scenario. In a wind-driven fire the Fire Department expects crews to focus on supporting evacuation, and aircraft are grounded in high wind (SOURCE_NOTES FS14). The simulator does not add crews holding the fire's sides, or the fire stopping when the wind changes, as both 1923 and 1991 did (FS15). High severity (Guided view's "1991 pace") runs faster for its first hour, then at medium's rate, and never slower than medium ${badge('model rule', 'Every crossing at high severity is at least as fast as at medium; after 60 minutes it runs at medium\'s rate (Eric, 2026-11-24). Fitted to the 1991 record: a 1991-like fire in the model reaches a median of 722 structures in its first hour, 1,146 by 2 h, 2,031 by 4 h and 3,949 by 8.5 h, against about 800, 1,100, 1,700 and 2,900 ("almost 800 structures were ignited within the first hour and more than 300 per hour for the next seven hours", USFA-TR-060), and its front is 2.4 km downwind at 64 minutes against "more than a mile". Its spot fires are medium\'s: more or farther ones carried the front as far or farther but reached fewer structures in the first two hours. The 1991 head nearly stalled after the first hour as the wind eased and crews arrived; keeping the 1923 pace instead is why the later figures run over. SOURCE_NOTES FW6, FW17.')}. The Camp Fire pace (Guided view; "Camp Fire" in Expert view) has the same shape at twice high severity\'s first-hour rate ${badge('model rule', 'First-hour head rate 90 m/min in a 32 mph wind, then medium\'s rate, never slower than medium; fitted so the front crosses the hills at a median 4.3 km/h (runs 3.7–5.4; tools/camp-pace-fit.mjs) against the first-hour runs of the 2018 Camp Fire (5 km to the first burning homes in Concow in about 65 minutes, NIST TN 2135) and the 2017 Tubbs Fire (6.7 km in about 100 minutes, Coen et al. 2018), 4.0–4.6 km/h. Those runs crossed canyon, brush or grass; Berkeley\'s hills are about 2.5 km wide, and the flats slow it. It is a pace to pick: Compare and the labels for all runs count low, medium and high only. Eric, 2026-12-07; SOURCE_NOTES FP11–FP13.')}. Medium and low severity keep their rate for the whole run, so they may exaggerate the spread as winds die and firefighters establish control. Engines in the simulator only drive, to measure whether they could reach homes.</p>
  <p class="small">${esc(SEVERITY_NOTE)} Only the 1923 repeat's timing is tuned: at medium severity it loses about 1,230 buildings in Fire Zones 2–3 (status quo, median of seeds 1–5), against 584 homes destroyed in 1923 ${badge('sourced', 'Hills Emergency Forum, "Fires in the Oakland - Berkeley Hills", rev. 02/28/05, p. 1 (SOURCE_NOTES FF8, FW22). The footprints include garages and other outbuildings, and the repeat starts 1.3 km farther uphill, where neighborhoods now stand.')}. Spread runs on ${CELL} m cells: wind sets an elliptical shape (Anderson 1983 length-to-breadth, capped at ${LB_MAX}); uphill is faster and downhill slower; a proxy fuel factor comes from the City fire zones of the 2025 Fire Code (${Object.entries(FUEL).map(([k, v]) => `${k} ${v}`).join(', ')}; the Panoramic and Grizzly Peak Mitigation Zones are wildland interface, the rest of the hill fire zones hill residential), not from vegetation data ${badge('sourced', 'Zones: Berkeley Fire Code 2025 (Council 2025-04-15, Special Item 02, Attachment 1); outlines from the City layer grizz_pano_mitigation (72 and 271 acres). No City layer draws the 2025 Hills zone, so it keeps the 2013 Fire Zones 2–3 outline less the two new zones (SOURCE_NOTES FV18, ISSUES.md I3).')}. The Fuel setting (Scenario, Expert view, off by default) swaps in LANDFIRE 2025 FBFM40 fuel models on the same cells, each with a factor from Rothermel's relative spread rate for its Scott and Burgan (2005) model ${badge('model rule', data.fuel40?.meta.provenance.factorRule || '')}; homes (LANDFIRE's NB1 urban class) keep the proxy, and the medium severity keeps the rate tuned on the proxy (docs/fire-validation.md). Spot fires start from burning cells, the built-up flats at a quarter of the chance of hill and wildland cells (embers from burning buildings), land mostly near and are random, so seeds differ ${badge('model rule', 'Landing distance has a density falling linearly to zero at the ember reach, so three quarters of spot fires land in the near half of it (SOURCE_NOTES FW9). The quarter weight for the flats is Eric\'s choice, 2026-11-24 (FW10).')}. A cell is "ember-exposed" once the cells burning upwind of it, each counted less the farther away it is and the flats at a quarter, add up to ${Math.round(100 * EMBER_SHARE)}% of what a fully burning upwind reach of hills would send; a broad front gets there at half the ember reach ${badge('model rule', `Each burning cell at distance d within the reach adds (1 − d / reach) × its ember weight: ${URBAN_EMBER} on the flats, 1 on hill residential, wildland interface and wildland, the same weight that scales spot-fire starts (SOURCE_NOTES FW10, FW11).`)}. The 1923 reference fire is confined to the City's archival boundary.</p>
  <p class="small"><b>Wind.</b> Each wildfire's wind, 30 to 35 mph, is an extreme hour: dry north-east winds at the Oakland hills weather station average 30 mph or more in about 1% of dry offshore-wind hours (98 of 7,340 hours, June 1992 – October 2026; SOURCE_NOTES FF5). The 1923 and 1991 fires burned in such winds. The head spreads faster in a stronger wind and slower in a weaker one, by Rothermel's wind factor; each severity's head spread rate is its rate in a ${WIND_REF_MPH} mph wind, the 1923 repeat's ${badge('model rule', `Rothermel (1972) wind factor with Scott and Burgan's (2005) fuel model ${ROTHERMEL_WIND.model} at moisture D2L2, midflame wind 0.4 of the 20 ft wind, without Rothermel's wind limit. Head rate at 5, 15 and 35 mph: ${[5, 15, 35].map(u => (headWind(u) / headWind(WIND_REF_MPH)).toFixed(2)).join(', ')} times the rate at ${WIND_REF_MPH} mph, at every severity (SOURCE_NOTES FW16). Hill fuel models give nearly the same ratios (SOURCE_NOTES FW2, FW3).`)}. The ember reach grows in proportion to the wind speed ${badge('model rule', `Each severity's ember distance below is its reach at ${WIND_REF_MPH} mph (SOURCE_NOTES FW8).`)}. Above about 14 mph the fire's shape stops narrowing (length-to-breadth capped at ${LB_MAX}), at every severity.</p>
  <p class="small"><b>Earthquake fires</b> (the spring-afternoon fire is also in Guided view, where it keeps its spring-afternoon wind but runs with fall-night households and traffic, like every Guided fire). Fires start in buildings, about 20 at once, drawn for each pass from the USGS HayWired fire-following model, and spread by the wildfire rules at ${fmt(Math.round(100 * QUAKE_ROS_FACTOR))}% of medium severity's rate in a 32 mph wind ${badge('model rule', 'Fitted so the spring-afternoon fire reaches a median 2,334 structures inside Berkeley by 6 hours (seeds 1–5) against about 2,270 single-family-home equivalents of floor area HayWired burns in Berkeley\'s fire station areas. The factor was 0.27 of a 14 m/min medium rate until 2026-11-24, when the head rate began to rise with wind: in the spring breeze the flats now burn at about a third of the 32 mph rate (SOURCE_NOTES EQ11, WC8, FW12, FW15).')}. Low severity runs at half that rate and high severity at twice it for the whole run, with medium's spot fires: the earthquake fires do not take the wildfires' first-hour burst, which comes from the 1991 fire's run in a Diablo wind ${badge('model rule', 'MASTER, 2026-11-24. No source anchors either multiple. Spring-afternoon fire, structures in Berkeley by 6 h, seeds 1–5: low 571, medium 2,334, high 7,748 (SOURCE_NOTES FW24).')}. HayWired's burned estimate already allows for water mains broken by the earthquake and too few engines for the number of fires (Scawthorn 2018, chap. P, pp. 384, 388, 391), so the fitted rate includes both ${badge('sourced')}. Not modeled: HayWired's spread from block to block across streets and firebreaks; buildings burn as fuel at their fire zone's rate (SOURCE_NOTES FW21). Three winds, each measured at the Oakland hills weather station, June 1992 – October 2026 ${badge('derived', 'tools/wind-climate.mjs, data/model/wind-climate.json; SOURCE_NOTES WC1–WC8.')}: a spring afternoon at HayWired's 4:18 p.m., from 205° (south-south-west, off the Bay) at the hour's median speed, 7.0 mph easing to 5.4 mph by evening; a winter day with a north wind, from 0° at 5.9 mph rising to 9.2 mph after dark (north winds there are mostly humid, not the dry Diablo wind); and the rare dry wind from 45° at 30 mph as the worst case. The rate was fitted in the 7 mph spring breeze, and HayWired assumed ordinary April west winds; at 30 mph the flats' spread rests on Hamada's urban wind term alone, so the dry-wind fire's median of 7,803 structures reached by 6 h is an extrapolation beyond that fit ${badge('model rule', 'tools/fire-wind-fit.mjs quake, seeds 1–5: 5,625 / 7,803 / 7,805 / 6,866 / 8,209 (SOURCE_NOTES FW15, FW21).')}. The wind changes each hour of the run; each crossing of a 30 m cell uses the wind in force when it starts, and a burning cell can start a crossing again when the wind changes. At the ridge the spring wind keeps its direction into the evening and only slows; the reversal to an offshore wind comes later at night, on about one spring night in seven at Oakland airport (SOURCE_NOTES WC5). Starts, spread and winds are the same under every plan.</p>
  <p class="small"><b>Visibility</b> (scenario setting, Expert view, off by default). Poor visibility, from fog or smoke, lowers free-flow speed on every street by ${+(100 * (1 - A.visibility.poor.speedFactor)).toFixed(1)}%, for residents and fire engines ${badge('sourced', A.visibility.source)}${A.visibility.poor.capacityFactor < 1 ? `, and every lane's and junction's capacity by ${fmt(Math.round(100 * (1 - A.visibility.poor.capacityFactor)))}%` : '; lane and junction capacity is not cut, because the only FHWA capacity figure (12%, freeways) traces to a source that could not be read and that another FHWA report contradicts'}. FHWA gives no figure for fog or smoke on city streets, so applying the speed cut to every street is ${badge('assumption')}. ${esc(A.visibility.fireNote)} The households, parked cars and fire are the same as on a clear day.</p>
  <p class="small"><b>Fire families</b> ${badge('assumption')} (off by default; Expert view's Scenario section). With them on, a comparison also runs each fire from other starting points (the 1923 fire keeps the City's) and with wind from 0°, 30°, 45° and 60°: 30–60° is the core of dry, windy hours at that station (20–70° held 71.8% of them), and 0° stands for the north winds (340–20° held 17.6%). The points are tied to past fire origins and the County's fire-pathway study and are our choices: no source gives where the next fire will start, so every start and wind counts equally. Speed, severity, time of day, duration and Berkeley's orders stay the fire's, so a start elsewhere can burn into Berkeley zones the fire's orders leave out; other cities' zones follow the rule below for every start. The 1923 fire stays inside the City's footprint at every wind, which cuts it more at 30° and 60° than at 45°; it would remove 93% of a fire from 0°, so the 1923 family leaves that wind out (SOURCE_NOTES FF16–FF18, WC9).</p>
  <p class="small"><b>Other cities' orders</b> ${badge('model rule')} Berkeley and Lab zones are ordered as the scenario says: the City's region for that fire. Every other evacuation zone (Oakland, Kensington and El Cerrito, Albany, Emeryville, Richmond, Orinda and unincorporated Contra Costa) is ordered ${A.orders.firePathDelayMin} minutes after the fire front first comes within ${A.orders.firePathKm} km of it ${badge('assumption', 'Eric\'s choice, 2026-11-02, after comparing 2 km and 1 km. No source gives when these jurisdictions order a zone. The delay is the simulator\'s default decision delay; a plan\'s order delay changes the scenario\'s orders only.')}, on every fire and every start, the same under both plans. Their residents' cars use the same roads. Evacuation time (ETE) still counts only cars from zones Berkeley's plan orders, as the Time Study does for its regions; the cars from other cities' zones slow it as traffic (SOURCE_NOTES FO1–FO6). The plan setting "…plus any zone within N km of the fire" still adds Berkeley zones, and other cities' zones a little sooner, since it measures a square around the fire rather than a circle.</p>
  <table><tr><th>Severity</th><th>Head spread (m/min)</th><th>Ember reach at ${WIND_REF_MPH} mph (m)</th><th>Spot probability</th><th>After the first hour</th></tr>${Object.values(SEVERITY).map(s => `<tr><td>${s.label}</td><td>${s.rosMpm}</td><td>${s.emberM}</td><td>${s.spotProb}</td><td>${s.floor ? `medium's rate after ${s.slowAfterMin} min, never slower than medium` : 'same rate'}</td></tr>`).join('')}</table>
  <h3>Time of day ${badge('assumption')}</h3><p class="small">${esc(TIME_NOTE)}</p>
  <table>${Object.values(TIME_OF_DAY).map(t => `<tr><td>${t.label}</td><td>households awaiting a commuter ${t.commuterShare * 100}%, school in session ${t.schoolInSession * 100}%, background traffic allowance ${t.background * 100}%</td><td class="small">${esc(t.note)}</td></tr>`).join('')}</table>
  <h3>How people and vehicles are modeled ${badge('synthetic')}</h3>
  <ul class="small">
    <li>Households are synthetic. Each zone's Genasys population estimate (sourced; the 2020 Census count of the zone's blocks where Genasys publishes none, as in Oakland's hills beyond the City's layer, Kensington and El Cerrito) is cut to the share inside the model area, divided by its persons per household (ACS by place; the Time Study's ${A.demand.personsPerHousehold} where the ACS has no households, or everywhere under the citywide mix), and spread over the zone's streets in proportion to length. Residents are not reduced by time of day (Time Study).</li>
    <li><b>Future growth</b> (Scenario, both plans; Expert view only): added homes from the 2025 Evacuation Time Study's Hillside Overlay figures (${badge('sourced')} middle housing 870 units, maximum ADU build-out 27,060) or a moderate case (${badge('assumption')} ${A.growth.options.moderate.units.toLocaleString()} units). The study gives no split by street, so units go to Berkeley's Fire Zones 2–3 in proportion to today's households on each street ${badge('assumption')}. Each unit is a synthetic household drawn like today's (${A.demand.personsPerHousehold} persons, about 1.12 vehicles against the study's 1.14) and is counted in every result. Parked cars do not increase with growth. With the maximum build-out the simulator's 90% evacuation time in the large regions rises less than the study's (fall weekday, fire off: 1923 region +42% against +58%, Fire Zones 2–3 +3% against +97%), because its junctions pass traffic faster than the study's signals, so read growth's effect there as a lower bound. On Panoramic Hill it rises more (+120% against +25%): with one way out, its streets lock up and the simulator's gridlock rule decides much of the result, so that figure is less certain. <b>R0</b> (plan setting ${badge('model rule')}) bars added homes in one area and moves none elsewhere; it does not treat homes lost to fire as people moving out. Legal status: ${esc(A.growth.r0.legal)}</li>
    <li>Households without a vehicle: each zone's ACS share by default (about ${data.demand ? `${(data.demand.aggregate.berkeley.zeroVehicle.value * 100).toFixed(1)}%` : 'a fifth'} across Berkeley's zones), or the Time Study's ${(A.demand.householdsWithoutVehicleShare * 100).toFixed(2)}% under the citywide mix. ${A.demand.carlessRideshareShare * 100}% of those ride with a neighbor on the same street (Time Study survey, whose carless respondents may differ from the ACS's carless households); the rest are stranded and counted as at risk. Households that drive take 1–4 vehicles (Time Study survey). Age is not used at all.</li>
    <li><b>Household mix</b> (Scenario, both plans; by place is the default, citywide is an Expert setting): <i>by place</i> gives each zone its own persons per household and share of households without a vehicle from ACS 2020–2024 block groups ${badge('derived')}, allocated to zones by 2020 Census housing units ${badge('assumption', 'A block group\'s rates are assumed to hold in each of its blocks.')}; zones without households in their 2020 blocks keep the Time Study's values ${badge('model rule')}. The ACS puts ${data.demand ? `${(data.demand.aggregate.berkeley.zeroVehicle.value * 100).toFixed(1)}%` : 'about a fifth'} of households in Berkeley's zones without a vehicle, against the Time Study survey's 7.47%. The ACS is the default because it is the census measure, with published margins of error, and shows where carless households live; the survey is self-selected (Eric, 2026-11-04; SOURCE_NOTES DM3, DM18). <i>Citywide</i> uses the Time Study's values everywhere and is what the calibration against the study runs on. Each zone's people 75 and older, people with an ambulatory difficulty (ACS, tract level), households of one person 65+, and licensed care, hospital and school capacity are shown in the Inspector as figures only. Nobody in the simulator needs help to leave: no pickup, no paratransit, no facility evacuation. Walking from the door to the car takes no time unless the home-to-street access setting is on, and that setting uses central walking speeds, not reduced-mobility ones. A design for assisted evacuation is in <code>docs/design/assisted-evacuation.md</code>.</li>
    <li>Who leaves: everyone in Order zones, ${A.demand.compliance.warning * 100}% of Warning zones, and ${A.demand.compliance.shadow * 100}% of all other households in the model area (Berkeley and the neighboring parts of Oakland, Emeryville, Albany, Kensington, El Cerrito and Richmond, which roughly match the Time Study's Shadow Region) as shadow evacuees driving out of the modeled area (Time Study). Orders follow the Time Study's zone lists for the 1923 and Panoramic Hill regions, the City's Fire Zones 2–3 region for the east-wind fires, and optionally the plan's distance rule.</li>
    <li>When: each household's departure after the order is drawn from the Time Study's survey-based mobilization tables (Table 5-9), which include noticing the order and getting ready. Households waiting for a commuter, or picking up children on school days, leave later.</li>
    <li>Evacuation time is measured like the Time Study's ETE: from the first order until 90% (and 100%) of evacuating vehicles have left the order and warning area. <code>node tests/calibration.mjs</code> compares the simulator with the study's results with the fire switched off.</li>
    <li>Vehicles may use every street. They drive on to the model exits, where streets leave the modeled area, as the Time Study's evacuees drive to destinations beyond its region; a car counts as out of the order and warning area at the first road node inside a zone not under order or warning (model rule). Under Today's model they re-plan every minute around queues, fire and embers. Other ways drivers could find their route are under Driver information and routing below.</li>
    <li>Each link passes at most its capacity, holds at most its storage, and each intersection passes at most its capacity. On two-way streets with only one moving lane between parked cars, both directions share that lane: when cars come from both ways they take turns at gaps such as driveways, and the street loses capacity. Removing parking does not add evacuation lanes on two-way streets.</li>
    <li>Parked cars vary by block and seed: hill blocks are parked on one side or both, some cars sit partly off the pavement, and an occasional bad parking job (a wide vehicle, or a car far from the curb) narrows the gap. Residents stop parking where less than 8 ft would remain for a car. The City survey's "width with parking" is treated as the both-sides case.</li>
    <li>At night, hill streets ${fmt(data.A.parking.range.night.narrowMinM / 0.3048)}–${fmt(data.A.parking.range.night.narrowMaxM / 0.3048)} ft wide are parked on both sides on ${fmt(100 * data.A.parking.range.night.narrowBothShareHills)}% of segments, leaving one car's width (8 ft): cars take turns and a modeled engine does not pass ${badge('assumption', A_NOTE('parking.range.night.narrow'))}. The rule rests on one night's count, at about 1 a.m. on 2026-11-05, of 11 narrow blocks, 10 of them parked on both sides. An Expert-view setting (Scenario) restores the rule used before that count.</li>
    <li>Households awaiting a commuter (Time Study) wait for that person to drive home first. The commuter enters at the edge of the evacuating area nearest home and drives in against the outbound traffic. A commuter turned back by fire leaves the household one car short.</li>
    <li>Gridlock relief: a vehicle stuck ${data.A.capacity.gridlockReliefS} s at the head of a queue squeezes forward. Without it the queue model can lock up for good in rings such as traffic circles.</li>
    <li>Engines travel from the nearest station to the road point nearest the ignition that the fire has not yet reached. Modeled engines do not pass segments narrower than an engine (with parked cars), and are delayed by oncoming evacuees where only one lane is clear.</li>
    <li>Engine reach ${badge('model rule')}: a home counts as reached within the City's ${data.A.access.engineServiceMin}-minute standard ${badge('sourced')} when an engine from one of Berkeley's 7 stations can drive to the nearer end of the home's street segment in that time, at ignition, before traffic and fire, on a route where every segment leaves 10 ft clear between parked cars and no fixed barrier closes it (gates and removable bollards cost ${data.A.access.barrierDelayS / 60} min). The home's own segment need not pass: the engine stops at its end. Engines drive both ways on one-way streets at 1.15 times the posted speed, with no turn or grade delays, so drive times are short: in the runs tested nearly every hill home with an engine route is within 5 minutes, and the measure mostly counts homes that parked cars cut off. Stations in Oakland, Kensington and Albany are not modeled, so the measure covers Berkeley's evacuation zones only. It says nothing about what an engine does on arrival.</li>
  </ul>
  <h3>Driver information and routing (plan setting, Expert view)</h3>
  <p class="small">Every option sends drivers to the same places (outside the ordered and warned zones and the illustrative fire's ember area) ${badge('model rule')}; the options differ in what drivers know on the way and whom they follow. The households that follow an option are drawn per household from a seeded stream of their own, so plans that differ only in routing see the same households, parked cars and fire.</p>
  <ul class="small">${Object.values(ROUTING).map(o => `<li><b>${esc(o.label)}</b> ${badge(o.category)}: ${esc(o.note)}</li>`).join('')}
    <li><b>Share of drivers who follow</b> ${badge('assumption')}: 100%, 65%, 50% or 15%. 15%: after the 2017 Northern and Southern California fires, 18–19% of surveyed evacuees used GPS and followed its route, and 7.5% after the 2018 Carr fire (Wong, Broader and Shaheen 2020, UC Institute of Transportation Studies, Table 10). 65%: in a 2024 evacuation drill in Roxborough Park, Colorado, 78 of 122 answers said the driver followed the route instructions (Dugstad et al. 2026). No real wildfire has measured compliance with official route guidance. The share stands in for everything the simulator cannot show: phone networks down or overloaded, people who distrust or ignore instructions, and agencies unwilling to direct people because of liability.</li>
    <li><b>Constrained guidance, settings</b>: forecast margin ${data.A.routing.forecastMarginMin} min ${badge('assumption')}; time tolerance ${data.A.routing.timeToleranceS} s ${badge('assumption')}; one second in the forecast ember area counts as ${data.A.routing.emberSecondWeight} s of driving ${badge('model rule')}; load balancing counts each car's queue delay ${1 + data.A.routing.systemQueueWeight} times ${badge('model rule')}. A street counts as in the forecast ember or fire area if embers or the front are forecast there by the time the driver would leave it, plus the margin. The forecast is the simulator's own fire, so it is never wrong; a real forecast would be uncertain, and the margin stands in for that. The comparison is the route the driver would take on their own (by habit). The time check uses current queues, and every following car at a junction gets the same route, so "never worse off" holds when the route is offered, not after the cars it sends together have built new queues. A route that is strictly safer under the forecast may be slower: with a perfect forecast the margin buys no safety in the simulator and only costs time, so some guided households reach safety later than by habit (see Households worse off below).</li>
    <li><b>Households worse off</b> ${badge('model rule')} (Compare, when the plans differ in routing; outcomes panel, against Habit or Today's model): a household is worse off under Plan B if it is still there when embers or the fire front reach it, or cut off, where it was not under Plan A, or leaves the order and warning area more than ${data.A.routing.worseOffDelayMin} min later, or not at all. Runs are paired by seed, households by identity. Which car reaches a junction first is partly chance, and changing only that order moves hundreds to thousands of households by more than ${data.A.routing.worseOffDelayMin} min, so Compare runs each plan a second time with another serving order and counts households worse off under both B runs than under both A runs ("beyond chance"). In test runs on three fires (SOURCE_NOTES DG23), every option, constrained guidance included, left some households worse off than Habit beyond chance in nearly every run, while leaving thousands better off.</li>
    <li><b>What no simulator run can justify.</b> These runs compare designs on synthetic households and an illustrative fire. None of them justifies deploying route guidance in an evacuation; at most they help decide whether a carefully constrained pilot study is worth designing. The simulator does not model the liability of telling people which way to go, how people respond to an instruction they do not trust, or what happens when the guidance itself is wrong.</li>
  <h3>Contraflow, police control and power shutoff ${badge('model rule')} ${badge('assumption')}</h3>
  <ul class="small">
    <li><b>Contraflow</b> (plan setting): once it starts, both lanes of a chosen two-way street carry traffic away from the order area and the inbound direction is closed. It runs only where at least ${fmt(2 * data.A.access.movingLaneM / 0.3048)} ft stays clear between the plan's parked cars (two 10-ft lanes); on narrower streets it gains nothing and the street stays two-way. The main hill exit streets are those that carried the most order-zone traffic out of the hills in status-quo runs, plus the entrances of the larger access-constrained areas (<code>tools/contraflow-streets.mjs</code>). A street runs contraflow only while its zone is ordered or warned: a segment in a zone told later starts later, and one in a zone the run never orders or warns stays two-way. Junction capacity is unchanged, so where the junction at the bottom of a street is the bottleneck, contraflow adds room to queue but not throughput. Costs it models: returning commuters do not drive in (they turn back or reroute), and the model sends no engine up a contraflow street (engines take another route or find none). Officer-staffed contraflow needs one officer at every entry point (the street's outbound end and every side-street junction) and starts when they arrive; pre-installed signs and gates start ${OPS().contraflow.signDelayMin} min after the order. A sign fails if the fire reaches it first, or if it runs on grid power alone during a power shutoff; a failed sign falls back to officers or to no contraflow. Battery backup is assumed to last the whole run, which a shutoff that starts a day ahead of the fire might not allow. Not modeled: drivers who ignore the signs, wrong-way crashes, the time to clear inbound traffic off the street before it reverses, and rehearsal making people leave sooner.</li>
    <li><b>Police control of junctions</b> (plan setting): officers arrive a set time after the first order and staff contraflow entry points first, then target junctions on the evacuation routes, busiest first (by the households whose first route passes through). An officer-controlled junction passes ${Math.round(OPS().police.capacityUplift * 100)}% more vehicles than its model capacity and lets approaches heading out of the order area go first. That uplift is an assumption kept modest: the Time Study models staffed control as actuated signal timing (§4.3, p. 4-7) and finds converting pre-timed signals to actuated cuts evacuation time by up to 13% (p. 10-9); manual control can also do worse than a signal. At a signal the officer gives most of the green to the street with more cars on its approaches, as an actuated signal does, with the uplift on each approach; elsewhere the uplift acts on the junction's capacity by road class. The simulator has no signal phases, only each approach's share of the green.</li>
    <li><b>Night parking on narrow hill streets</b> (scenario setting, both plans; Expert view only): the default parks both sides of most 17–24 ft hill streets at night, leaving 8 ft ${badge('assumption', A_NOTE('parking.range.night.narrow'))}; the other option is the rule used before the 2026-11-05 count, under which residents stop parking a second side where under 8 ft would remain. Daytime parking is the same under both.</li>
    <li><b>Home-to-street access time</b> (scenario setting, both plans; Expert view only; off by default): a household leaves its street later by the terrain's extra walking time from door to curb, for three legs (two trips out with belongings, one back) ${badge('assumption')}. Height and distance come from Microsoft building footprints and the 4 m lidar DEM, joined to the nearest street ${badge('derived')}; walking speed on slopes from Tobler's hiking function and stair speeds from Fruin (${badge('sourced')}). Each household's delay is drawn from a separate random stream, so turning the setting on moves no other draw. Reduced-mobility times (MUTCD 3.0 ft/s, NIST stair speeds) are reported in <code>docs/walk-access.md</code> and not applied. The DEM is bare earth: it shows no retaining walls, inside stairs or floor levels, and the route is a straight line, so a winding stair or driveway takes longer than this.</li>
    <li><b>Red Flag power shutoff</b> (scenario setting): dark signals run as all-way stops (California Vehicle Code §21800(d)) at about ${fmt(OPS().powerShutoff.allWayStopVph)} vehicles per hour through the junction, or less where the model's capacity was already lower; the signal's per-approach green shares no longer apply. Signals outside Berkeley stay on. No public source says which Berkeley signals have battery backup, so none is assumed. An officer at a dark signal restores it to officer control. Streetlights, phones, alerts and water pressure, which a shutoff also affects, are not modeled.</li>
    <li><b>Weekday non-resident placement</b> (scenario setting, Expert view; default by area): the Time Study gives employee, student and visitor vehicles by area, not by street ${badge('sourced')}. By area spreads each area's vehicles over its streets by length ${badge('model rule')}. By workplace keeps those totals and places employees within a 10-minute walk (800 m) of the blocks where LEHD LODES 2023 counts jobs held by people living outside Berkeley ${badge('derived')}, and UC and Lab cars in off-street parking from OpenStreetMap, scaled to UC's published 5,500 spaces ${badge('model rule')}. LODES counts every employer, the study only those with 100 or more staff, and LODES puts all of UC's jobs on one block, so UC uses parking instead. With it on, weekday 90% times move by 0–5 min (calibration, fire off); the weekday gap to the study stays (docs/weekday-placement.md).</li>
  </ul>
  ${modelPerformanceHTML()}
  <h3>Known data gaps ${badge('assumption')}</h3>
  <ul class="small">
    <li><b>Traffic signal timing.</b> The City has not published its signal timings. Each approach to one of the 143 junctions carrying the City's 146 signals, or to one of 119 OpenStreetMap signal junctions outside Berkeley, passes at most lanes × 1,900 vehicles per hour × an assumed green share (<code>intersections.signals</code> above; Expert setting "Signal green share"); other junctions get a capacity by road class (<code>intersections</code>), and every junction a typical delay. The model has no turn lanes, left-turn phases or coordination between signals. The 2025 Time Study used the City's timings for its pre-timed signals and found intersections to be the main constraint.</li>
    <li><b>Parked cars at night.</b> One night's count (2026-11-05, about 1 a.m., 19 of 22 blocks) sets the night rule; there is no count for streets under 17 ft or for corners. Findings that change with the rule are labeled sensitive.</li>
    <li><b>Where employees, students and visitors park.</b> The Time Study gives vehicles by area, not by street; the simulator places them by area.</li>
    <li><b>How the Lab runs its gates, and which Berkeley signals have battery backup.</b> No public source; the simulator assumes exit-only gates and no backup.</li>
    <li><b>Fire behavior.</b> The fire uses a fuel proxy from the City fire zones, not vegetation data by default; where its embers land does not follow the County's Ember Threat Zones (docs/fire-validation.md).</li>
    <li>None of these needs a government response or a field survey to use the explorer; each is disclosed here and in DATA_INVENTORY.md.</li>
  </ul>
  <h3>What Phase 1 does not do</h3>
  <ul class="small">
    <li>Engines do not fight the fire. The simulator times an engine's drive from the nearest station to the fire edge, but nothing an engine does slows the fire, protects homes or helps people leave, so better engine access has no effect on the fire. Parking rules still change how much traffic hill streets carry; in the runs tested, the parking options made no consistent difference to people still there when embers arrived.</li>
    <li>No deaths or injuries. "Still there when embers arrived" counts people at home or on the road when embers first reached their street (enough hill or wildland burning upwind, by the ember rule above); "…when the fire front arrived" counts those still there when the fire itself reached the street. Whether they would be hurt depends on house survival, sheltering, fire intensity and smoke, none of which the simulator models.</li>
    <li>Structures do not change how the fire spreads. Structures lost is an assumption range applied after the fact to City-footprint structures the fire front reached (below); structures reached only by embers get none. Home hardening and Zone 0, among Guided view's Changes, lower those loss shares; they do not change the fire. Vegetation management is not modeled.</li>
    <li>Home-to-street access time is off by default; when on, it uses central walking speeds, not reduced-mobility ones. No assistance for people who need help (Phase 2).</li>
    <li>Employees, students, visitors and I-80 and CA-24 through traffic use the Time Study's vehicle counts, placed by area (an approximation).</li>
    <li>Capacities of junctions without a signal are illustrative per road class; the study models each signal and stop sign. Traffic circles (900 vehicles per hour, Time Study) and diverters come from the City's list of traffic-calming devices (75 diverters, 63 circles); how each one channels traffic is read from OpenStreetMap. 13 of the 75 stay open: OpenStreetMap shows no restriction at 6 and only banned turns at 1 (turn bans are not modeled), 2 could not be placed on the network, and 4 would cut streets off or leave cars on one-way streets with no way out.</li>
    <li>Road closures beyond fire-blocked segments and contraflow streets are not modeled. Officers do not direct turning movements or close streets; they raise a junction's capacity and let outbound traffic go first.</li>
    <li>Streets outside Berkeley come from OpenStreetMap, with widths assumed from Berkeley's medians and lanes from OSM tags or by road class. The model area stops at the edge of the elevation grid (37.84–37.91° N, 122.33–122.21° W: about 1 km into Oakland, the middle of Kensington, the Caldecott Tunnel); traffic that reaches the edge has left, and people beyond it are not modeled (about 1,500 of Kensington's 5,428 residents in the 2020 Census).</li>
    ${data.structures ? `<li>Structures the fire front or embers reached ${badge('derived')} count City of Berkeley footprints in Fire Zones 2–3 (${fmt(data.structures.meta.totals.structures)}, 2023), each in the 30 m fire cell holding its center, and OpenStreetMap building outlines elsewhere (OpenStreetMap maps about 23% more outlines than the City inside Fire Zones 2–3, likely including garages and sheds). They are exposure, the same under every plan: the modeled fire does not ignite or burn structures. "Lost" (Guided view's buildings lost, Expert view's structures lost) is a separate estimate: each structure the fire front reached counts as lost with the probability of its distance band, after Knapp et al. 2021 (see Structures lost above). The gap between structures is measured from the footprints: ${fmt(data.structures.meta.totals.under25ft)} of them stand under 25 ft from the nearest one. The City layer's distance field reads about 27% high, as distances measured on a Web Mercator map do at Berkeley's latitude (SOURCE_NOTES PH10).</li>` : ''}
  </ul>`);
};
$('btn-sources').onclick = () => {
  const S = [...(data.layers.meta.sources || []), ...(data.structures ? [
    { title: 'Structures in Fire Zones 2–3 (footprints, counted per 30 m cell)', category: 'sourced', publisher: 'City of Berkeley ArcGIS Online, Distance_between_structures_in_Fire_Zones_2_and_3_WFL1', retrieved: data.structures.meta.built, lastEdit: '2023-09-13', url: 'https://services1.arcgis.com/IYiCpZoSIq9lAxi8/arcgis/rest/services/Distance_between_structures_in_Fire_Zones_2_and_3_WFL1/FeatureServer/3', why: 'Structures the fire front or embers reach (results, context) and the Structures map layer. Only geometry and the distance field are read; counts per cell are kept, footprints are not.' },
    { title: 'OpenStreetMap building outlines (outside Fire Zones 2–3)', category: 'sourced', publisher: '© OpenStreetMap contributors, ODbL; Overpass API', retrieved: (data.structures.meta.sources.structuresOther || '').match(/\d{4}-\d{2}-\d{2}/)?.[0] || '', why: 'Structures the fire front or embers reach outside Fire Zones 2–3 (results, context). Geometry only; counts per cell are kept.' }] : [])];
  modal(`<h2>Data sources</h2><p class="small">Every imported layer, where it came from and how the simulator uses it. See <code>DATA_INVENTORY.md</code> for missing inputs.</p>
  <p class="small">Each layer stays under its publisher's terms. OpenStreetMap data © OpenStreetMap contributors, available under the <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">Open Database License</a>; the street network built with it carries that license. The simulator's code is MIT-licensed; its writing, including the text on this page, is CC BY 4.0, both © 2026 Eric Friedman and both requiring attribution (<code>LICENSE</code>, <code>LICENSE-TEXT.md</code>).</p>
  <table><tr><th>Layer</th><th>Publisher · retrieved</th><th>Used for</th></tr>${S.map(s => `<tr><td>${esc(s.title)} ${badge(s.category)}${s.url ? `<div class="small"><a href="${esc(s.url)}" target="_blank" rel="noopener">service</a></div>` : ''}</td><td class="small">${esc(s.publisher)}<br>${esc(s.retrieved || '')}${s.lastEdit ? `<br>last edited ${esc(s.lastEdit)}` : ''}</td><td class="small">${esc(s.why)}</td></tr>`).join('')}</table>`);
};

// ---------- access-constrained areas (Expert view, Map section) ----------
const H = { badge, esc, fmt };
if (data.access) {
  $('access-summary').innerHTML = accessSummary(data, H);
  $('access-table-link').onclick = ev => {
    ev.preventDefault();
    const t = accessTable(data, H, a => {
      $('modal').close();
      if (!map.layers.access) { map.layers.access = true; [...$('layers').querySelectorAll('label')].find(l => l.textContent.trim() === LAYER_NAMES.access).querySelector('input').checked = true; legend(); }
      const [x0, y0, x1, y1] = a.bbox; map.fit([x0 - 150, y0 - 150, x1 + 150, y1 + 150]);
      map.selected = { kind: 'edge', id: a.chokeEdges[0] }; inspect(map.selected); map.draw();
    });
    modal(t.html, 'wide'); t.render();
  };
}

// ---------- start ----------
growthNote(); shutoffNote(); quakeNote(); visibilityNote(); signalNote(); fuelNote(); walkNote(); nightParkingNote(); showScenario(); showPlan(); legend(); newRun();
data.deferred.then(() => { fuelNote(); walkNote(); placementNote(); }); // their data load after the page is up (js/data.js)
setMode(store.get('bhe-mode') === 'expert' ? 'expert' : 'simple');
requestAnimationFrame(loop);
// How to use opens by itself on the first visit only, in Guided view (reviewer round via MASTER, 2026-11-23; GV41).
if (store.get('bhe-mode') !== 'expert' && !store.get('bhe-intro-seen')) { store.set('bhe-intro-seen', '1'); intro(); }
