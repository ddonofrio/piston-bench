import test from 'node:test';
import assert from 'node:assert/strict';
import { Bench } from '../src/bench.js';
import { TEST_PRESET_ID } from '../src/presets/index.js';
import { calculateCycle, sampleCycle } from '../src/cycle.js';
import { defaultSettings } from '../src/settings.js';
import { EngineAudioSignal } from '../src/audio-signal.js';
import { exhaustPressureStep } from '../src/exhaust.js';
import { kernelQuenchProbability } from '../src/secondary-combustion.js';
import { surfaceCoefficient } from '../src/thermal.js';

function advance(bench, seconds) {
  for (let i = 0; i < Math.round(120 * seconds); i++) bench.step(1 / 120);
}

test('compression slows a heavy flywheel on starting, and the standard assembly can be bump started', () => {
  const b = new Bench(TEST_PRESET_ID);
  b.set('inertia', 0.18);
  b.setContact(true);
  b.engageStarter();
  advance(b, 0.6);
  assert.ok(b.rpm > 100 && b.rpm < 500);
  let high = 0;
  assert.ok(b.speedTrace.some(p => { high = Math.max(high, p.rpm); return high - p.rpm > 25; }));
  advance(b, 0.8);
  b.releaseStarter();
  advance(b, 0.6);
  assert.ok(b.firing && b.meanRpm > 650 && b.meanRpm < 1900);
  advance(b, 3);
  assert.ok(b.meanRpm > 2800);
  b.reset();
  b.setContact(true);
  b.pushShaft();
  assert.equal(b.rpm, 0);
  advance(b, 2.5);
  assert.ok(b.firing && b.rpm > 700 && b.starterTorque === 0 && b.pushTorque === 0);
  b.reset();
  b.set('dynoStop', false);
  b.set('dynoMode', 'hold');
  b.pushShaft();
  advance(b, 1);
  assert.equal(b.rpm, 0);
});

test('fuelled cranking wets the chamber, latches a no-start, and cleaning recovers without resetting controls', () => {
  const dry = new Bench(TEST_PRESET_ID);
  dry.set('fuel', false);
  dry.engageStarter();
  advance(dry, 5);
  assert.equal(dry.physicalSample.plugFilm + dry.physicalSample.wallFilm, 0);
  const b = new Bench(TEST_PRESET_ID);
  b.engageStarter();
  advance(b, 0.7);
  const first = b.physicalSample;
  advance(b, 1);
  assert.ok(b.physicalSample.plugFilm > first.plugFilm && b.physicalSample.wallFilm > first.wallFilm);
  const liquid = b.physicalSample.plugFilm;
  b.set('octane', 98);
  b.evaluate();
  sampleCycle(b.cycle, 720);
  b.step(0);
  assert.equal(b.physicalSample.plugFilm, liquid);
  advance(b, 5);
  assert.ok(b.plugFouled && !b.firing);
  b.releaseStarter();
  advance(b, 22);
  assert.ok(b.rpm === 0 && b.plugFouled);
  b.setContact(true);
  b.engageStarter();
  advance(b, 2);
  assert.ok(b.rpm > 200 && !b.firing && b.cycle.heat === 0);
  b.cleanChamber();
  assert.equal(b.physicalSample.wallFilm + b.physicalSample.plugFilm, 0);
  assert.ok(!b.plugFouled && b.contactOn && b.cranking && b.settings.octane === 98);
  assert.ok(Math.abs(b.cycle.fuelBalanceError) < 1e-12);
  advance(b, 2);
  b.releaseStarter();
  advance(b, 3);
  assert.ok(b.firing && b.rpm > 2000);
});

test('the default rpm limiter cuts fuel, can be removed and re-engages immediately above its setpoint', () => {
  const b = new Bench(TEST_PRESET_ID);
  assert.ok(b.settings.revLimiterEnabled && b.settings.dynoStop);
  b.set('revLimit', 3200);
  b.set('dynoMode', 'off');
  b.setContact(true);
  b.engageStarter();
  advance(b, 1.5);
  b.releaseStarter();
  let cut = false;
  let peak = 0;
  for (let i = 0; i < 7 * 120; i++) {
    b.step(1 / 120);
    cut ||= b.limiting && !b.fuelOn;
    peak = Math.max(peak, b.rpm);
  }
  assert.ok(cut && peak > 3200 && peak < 3650);
  b.set('revLimiterEnabled', false);
  advance(b, 3);
  assert.ok(b.rpm > 4400 && !b.limiting && b.fuelOn && b.settings.dynoStop);
  b.set('revLimiterEnabled', true);
  b.step(0.001);
  assert.ok(b.limiting && !b.fuelOn);
  b.set('revLimiterEnabled', false);
  b.reset();
  assert.ok(b.settings.revLimiterEnabled);
});

test('phasing the spark into either open valve produces a local, fuel-conserving port reaction', () => {
  const s = defaultSettings();
  for (const [advance, port, other] of [[245,'backfire','afterfire'],[-150,'afterfire','backfire']]) {
    const b = new Bench(TEST_PRESET_ID);
    b.set('advance', advance);
    b.setContact(true);
    b.engageStarter();
    for (let i = 0; i < 340; i++) b.step(1 / 120);
    assert.ok(b.lastCombustion[port].count > 0);
    assert.equal(b.lastCombustion[other].count, 0);
    assert.ok(Math.abs(b.cycle.fuelBalanceError) < 1e-12);
    const cold = calculateCycle({ ...s, advance }, 750, false, true);
    assert.equal(cold.intakePortBurned + cold.exhaustPortBurned, 0);
  }
  for (const angle of [-360, -359, -180, 0, 180, 359, 360]) {
    const c = calculateCycle({ ...s, advance: angle }, 800, true, true);
    assert.equal(c.sparkAt, (720 + 360 - angle) % 720);
    assert.ok(c.ignition && Math.abs(c.fuelBalanceError) < 1e-12);
    if (angle === -359) {
      assert.ok(c.endState.carryFlame);
      const next = calculateCycle({ ...s, advance: angle }, 800, false, true, c.endState);
      assert.ok(next.samples.slice(1, 15).some(p => p.burnRate > 0) && !next.ignition);
    }
  }
});

test('low octane promotes end-gas knock under load and does not start a cold motored engine', () => {
  const s = { ...defaultSettings(), throttle: 90, coolantTemp: 125, advance: 30 };
  const low = calculateCycle({ ...s, octane: 70 }, 2700, true, true);
  const high = calculateCycle({ ...s, octane: 110 }, 2700, true, true);
  assert.ok(low.knockAt !== null && (high.knockAt === null || high.knockAt > low.knockAt));
  assert.ok(low.samples.some(p => p.knockPulse > 0) && Math.abs(low.fuelBalanceError) < 1e-12);
  const atKnock = low.samples.find(p => p.knockPulse > 0);
  assert.ok(atKnock.angle > low.sparkAt && atKnock.burned > 0 && atKnock.burned < 1);
  for (const rpm of [300, 450, 1200, 3000]) {
    const cold = calculateCycle({ ...s, coolantTemp: 22, octane: 60, compression: 14 }, rpm, false, true);
    assert.equal(cold.autoAt, null);
    assert.equal(cold.knockAt, null);
    assert.equal(cold.heat + cold.plumeBurned + cold.exhaustPortBurned, 0);
  }
  const b = new Bench(TEST_PRESET_ID);
  b.set('hotSpotTemp', 1040);
  b.engageStarter();
  advance(b, 2.8);
  assert.ok(!b.contactOn && !b.sparkOn && b.lastCombustion.auto.count === 0);
  assert.equal(b.autoAttempts, 0);
  assert.equal(b.readings().autoPeakKW, null);
  assert.ok(b.physicalSample.hotSpotTemp > 22 && b.physicalSample.hotSpotTemp < 300);
  const air = calculateCycle({ ...s, hotSpotTemp: 1100, octane: 60 }, 800, false, false);
  assert.equal(air.heat + air.intakePortBurned + air.exhaustPortBurned, 0);
});

test('a warm low-octane engine runs on temporarily and the hot surface lights only part of the charge', () => {
  const b = new Bench(TEST_PRESET_ID);
  b.set('octane', 60);
  b.set('throttle', 85);
  b.setContact(true);
  b.engageStarter();
  advance(b, 1.4);
  b.releaseStarter();
  advance(b, 55);
  assert.ok(b.readings().chamberTemperature > 110 && b.readings().pipeTemperature > 400 && b.rpm > 2500);
  const fires = b.lastCombustion.auto.count;
  const cutCycle = b.cycleIndex;
  b.setContact(false);
  advance(b, 1);
  const cut = b.readings();
  assert.ok(cut.rawExhaustFuel > 5 && cut.hc > 100 && cut.exhaustPortBurned + cut.plumeBurned === 0);
  advance(b, 56);
  assert.equal(b.rpm, 0);
  const thermalFirings = b.lastCombustion.auto.count - fires;
  assert.ok(thermalFirings >= 10 && thermalFirings < (b.cycleIndex - cutCycle) / 2);

  const settings = { ...defaultSettings(), hotSpotTemp: 1100, octane: 60, throttle: 70 };
  let state = calculateCycle(settings, 450, false, true).endState;
  Object.assign(state.metal, { hotSpot: 1075, head: 145, piston: 180, block: 100 });
  const angles = new Set();
  let ignitions = 0, attempts = 0, quenched = 0;
  for (let i = 0; i < 140; i++) {
    const c = calculateCycle(settings, 450, false, true, state, i);
    attempts += c.samples.reduce((sum, p) => sum + p.autoAttemptPulse, 0);
    quenched += c.samples.reduce((sum, p) => sum + p.autoMissPulse, 0);
    if (c.autoAt !== null) {
      ignitions++;
      angles.add(c.autoAt);
      assert.ok(c.burnedFuel > 0 && c.burnedFuel < 0.8 * c.fuelAtSpark);
    } else assert.equal(c.burnedFuel, 0);
    assert.ok(Math.abs(c.fuelBalanceError) < 1e-12);
    state = c.endState;
  }
  assert.equal(ignitions + quenched, attempts);
  assert.ok(ignitions > 100 && quenched >= 2 && quenched < attempts * 0.12 && angles.size >= 4);
});

test('skirt impacts follow thrust reversal and weaken as thermal clearance closes at the same speed and load', () => {
  const s = { ...defaultSettings(), throttle: 85 };
  const state = calculateCycle(s, 2900, false, false).endState;
  function run(temperatures, throttle = 85) {
    const metal = { ...state.metal, ...temperatures };
    return calculateCycle({ ...s, throttle }, 2900, true, true, { ...state, metal }).samples.slice(1);
  }
  const cold = run({ block: 22, head: 22, piston: 22 });
  const hot = run({ block: 87, head: 135, piston: 220 });
  const light = run({ block: 22, head: 22, piston: 22 }, 12);
  const strongest = points => points.reduce((a, b) => a.slapPulse > b.slapPulse ? a : b);
  const a = strongest(cold), b = strongest(hot);
  assert.ok(a.angle > 360 && a.angle < 400 && a.skirtSide < 0);
  assert.ok(a.slapPulse > 2 * b.slapPulse && a.skirtClearance > b.skirtClearance);
  assert.ok(strongest(light).slapPulse < a.slapPulse);
  assert.ok(cold.some(p => p.slapPulse > 0.01 && p.skirtSide > 0));
  for (const p of [...cold, ...hot]) {
    assert.ok(Math.abs(p.skirtOffset) <= p.skirtClearance / 2 + 1e-12);
    if (p.slapPulse > 0.01) assert.equal(Math.sign(p.skirtOffset), p.skirtSide);
  }
});

test('separate thermal masses warm under load, cool at rest and respond to block mass without temperature jumps', () => {
  const light = new Bench(TEST_PRESET_ID), heavy = new Bench(TEST_PRESET_ID);
  for (const [b, mass] of [[light, 2], [heavy, 20]]) {
    b.set('blockMass', mass);
    b.set('coolantTemp', 95);
    b.setContact(true);
    b.engageStarter();
    advance(b, 1.5);
    b.releaseStarter();
    advance(b, 18.5);
    const r = b.readings();
    assert.ok(r.pistonTemperature > 70 && r.chamberTemperature > 50 && r.blockTemperature > 22);
    assert.ok(r.pistonTemperature > r.chamberTemperature && r.chamberTemperature > r.blockTemperature);
    assert.equal(r.blockHeatCapacity, mass * 0.9);
  }
  assert.ok(light.readings().blockTemperature > heavy.readings().blockTemperature + 10);
  const was = heavy.physicalSample;
  heavy.set('blockMass', 3);
  heavy.set('coolantTemp', -25);
  heavy.set('ambientTemp', 130);
  heavy.step(0);
  assert.equal(heavy.physicalSample.blockTemp, was.blockTemp);
  assert.equal(heavy.physicalSample.pistonTemp, was.pistonTemp);
  assert.equal(heavy.readings().inletTemperature, 130);
  heavy.setContact(false);
  heavy.set('fuel', false);
  heavy.set('dynoStop', false);
  heavy.set('dynoMode', 'hold');
  advance(heavy, 2);
  const hot = heavy.readings();
  assert.equal(heavy.rpm, 0);
  advance(heavy, 35);
  const cool = heavy.readings();
  assert.ok(cool.blockTemperature < hot.blockTemperature && cool.pistonTemperature < hot.pistonTemperature &&
    cool.chamberTemperature < hot.chamberTemperature);
});

test('port pops and knock have distinct waveforms and are silent when playback is paused', () => {
  const waves = ['backfire', 'afterfire', 'knock', 'slap'].map(kind => {
    const synth = new EngineAudioSignal(24000);
    const packet = { rpm: 0, starter: 0, combustion: 0, exhaust: 0.7, playback: 1, effects: { [kind]: 1 } };
    const buffer = new Float32Array(1000);
    synth.set(packet);
    synth.render(buffer);
    assert.ok(buffer.some(v => Math.abs(v) > 0.25));
    const first = buffer.slice();
    synth.set({ ...packet, playback: 0, effects: {} });
    synth.render(buffer);
    assert.ok(buffer.every(v => v === 0));
    return first;
  });
  assert.notDeepEqual(waves[0], waves[1]);
  assert.notDeepEqual(waves[1], waves[2]);
  assert.notDeepEqual(waves[2], waves[3]);
});

test('audio preserves the spacing and strength of physical impacts with silent gaps on missed cycles', () => {
  function strike(strength, rate) {
    const synth = new EngineAudioSignal(24000);
    const result = new Float32Array(1800);
    synth.set({ rpm: 0, combustion: 0, starter: 0, exhaust: 0.7, playback: rate,
      events: [{ kind: 'slap', strength, delay: 0.010 }] });
    synth.render(result);
    const first = result.findIndex(x => Math.abs(x) > 0.00005);
    const energy = result.reduce((sum, v) => sum + v * v, 0);
    return { first, energy };
  }
  const strong = strike(0.8, 1), weak = strike(0.08, 1), slow = strike(0.8, 0.25);
  assert.ok(strong.first >= 240 && strong.first < 245 && Math.abs(slow.first - 4 * strong.first) < 10);
  assert.ok(weak.energy > 0 && weak.energy < 0.02 * strong.energy);
});

test('octane changes the frequency of unassisted firing on a hot coast-down', () => {
  function run(ron) {
    const b = new Bench(TEST_PRESET_ID);
    b.set('octane', ron);
    b.set('throttle', 85);
    b.set('coolantTemp', 145);
    b.setContact(true);
    b.engageStarter();
    advance(b, 1.3);
    b.releaseStarter();
    advance(b, 100);
    const before = b.lastCombustion.auto.count, initial = b.cycleIndex;
    assert.ok(b.readings().depositTemperature > b.readings().chamberTemperature + 300);
    b.setContact(false);
    advance(b, 25);
    assert.equal(b.rpm, 0);
    return { firings: b.lastCombustion.auto.count - before, cycles: b.cycleIndex - initial };
  }
  const low = run(60), high = run(95);
  assert.ok(low.firings >= 12 && low.firings < low.cycles / 2 && low.firings > 3 * high.firings);
});

test('extreme heat sustains intermittent shaft work without the key or starter until fuel is cut', () => {
  const b = new Bench(TEST_PRESET_ID);
  for (const [key, value] of Object.entries({
    compression: 14, octane: 60, throttle: 100, coolantTemp: 210, ambientTemp: 150, hotSpotTemp: 1100,
  })) b.set(key, value);
  b.setContact(true);
  b.engageStarter();
  advance(b, 1.3);
  b.releaseStarter();
  advance(b, 60);
  b.setContact(false);
  advance(b, 45);
  let fired = 0, missed = 0;
  const attempts = b.autoAttempts, quenched = b.autoMisses;
  const angles = new Set();
  const powers = [];
  for (let i = 0; i < 120 * 20; i++) {
    const previous = b.cycleIndex;
    b.step(1 / 120);
    if (previous === b.cycleIndex) continue;
    const c = b.lastDischargeCycle;
    assert.ok(!c.ignition && !b.sparkOn && b.starterTorque === 0 && b.pushTorque === 0);
    assert.ok(b.meanRpm > 600 && Math.abs(c.fuelBalanceError) < 1e-12);
    if (c.autoAt === null) {
      missed++;
      assert.equal(c.heat, 0);
    } else {
      fired++;
      angles.add(c.autoAt);
      assert.ok(c.work > 0 && c.samples.some(p => p.blowdownPulse > 0.1));
      const event = b.lastAutoCycle;
      const energy = c.samples.reduce((total, p) => total + p.autoHeatJ, 0);
      assert.ok(Math.abs(event.energyJ - energy) < 1e-8 && Math.abs(energy * 0.8 - c.heat) < 1e-7);
      assert.equal(event.peakKW, Math.max(...c.samples.map(p => p.autoPowerKW)));
      assert.equal(event.workJ, c.work);
      assert.ok(event.peakKW > event.indicatedKW && event.indicatedKW > 0);
      powers.push(event.peakKW);
    }
  }
  assert.ok(fired > 50 && missed > 0 && missed < fired / 6 && angles.size >= 4);
  const quenchRate = (b.autoMisses - quenched) / (b.autoAttempts - attempts);
  assert.ok(quenchRate > 0.005 && quenchRate < 0.12 && Math.max(...powers) > 1.2 * Math.min(...powers));
  assert.ok(b.autoEventLog.filter(e => e.result === 'Quenched').every(e => e.energyJ === 0 && e.peakKW === 0));
  b.set('fuel', false);
  advance(b, 2);
  const afterFlush = b.lastCombustion.auto.count;
  advance(b, 25);
  assert.equal(b.rpm, 0);
  assert.equal(b.lastCombustion.auto.count, afterFlush);
});

test('exhaust pressure responds continuously to release energy, vent area and burn time', () => {
  const volume = 0.00025, area = 0.00039, c = 510;
  const step = (q, t, aperture = area) => exhaustPressureStep(0, q, t, volume, aperture, c);
  const p = step(0.94, 0.0013);
  assert.ok(p > 0 && step(0, 0.0013) === 0);
  assert.ok(Math.abs(step(1.47 * 0.94, 0.0013) / p - 1.47) < 1e-10);
  assert.ok(step(0.94, 0.0039) < p && step(0.94, 0.0013, 2 * area) < p);
  const half = step(0.47, 0.00065);
  assert.ok(Math.abs(exhaustPressureStep(half, 0.47, 0.00065, volume, area, c) - p) < 1e-9);
  assert.ok(exhaustPressureStep(p, 0, 0.01, volume, area, c) < p / 100);
});

test('a viable hot kernel has a small, size-dependent chance of quenching', () => {
  const risk = (radius, products, wet) => kernelQuenchProbability(1.3e6, 840, 1, products, wet, radius);
  const normal = risk(0.0009, 0.05, 0);
  assert.ok(normal > 0.005 && normal < 0.10);
  assert.ok(risk(0.0016, 0.05, 0) < normal && risk(0.0004, 0.05, 0) > normal);
  assert.ok(risk(0.0009, 0.13, 0.2) > normal);
});

function runAtTestSpeed() {
  const b = new Bench(TEST_PRESET_ID);
  b.set('dynoSpeed', 5000);
  b.set('throttle', 78);
  b.setContact(true);
  b.engageStarter();
  advance(b, 1.3);
  b.releaseStarter();
  advance(b, 16);
  assert.ok(Math.abs(b.meanRpm - 5000) < 100);
  return b;
}

test('recovering from a rich excursion at 5000 rpm burns stored exhaust fuel and produces distinct pops', () => {
  const b = runAtTestSpeed();
  const clean = b.readings();
  b.set('lambda', 0.65);
  advance(b, 2);
  const rich = b.readings();
  assert.ok(rich.headerFuelMass + rich.tailpipeFuelMass > clean.headerFuelMass + clean.tailpipeFuelMass + 5);
  const before = b.lastCombustion.afterfire.count;
  b.set('lambda', 1);
  const pops = [], heard = new Set();
  let exhaustBurned = 0, plumeBurned = 0, brightest = 0;
  for (let i = 0; i < 120; i++) {
    const frame = { headerGlow: 0, tailGlow: 0, outletFlame: 0 };
    const previous = b.cycleIndex;
    b.step(1 / 120, frame);
    for (const e of b.soundHistory) if (e.kind === 'afterfire' && e.time > rich.time) heard.add(e.time);
    brightest = Math.max(brightest, frame.outletFlame);
    if (previous === b.cycleIndex) continue;
    const c = b.lastDischargeCycle;
    assert.ok(Math.abs(c.fuelBalanceError) < 1e-12 && c.plumeBurned <= c.rawExhaustFuel + 1e-14);
    exhaustBurned += c.exhaustPortBurned;
    plumeBurned += c.plumeBurned;
    for (const p of c.samples) if (p.afterfirePulse > 0) pops.push(p.afterfirePulse);
  }
  assert.ok(exhaustBurned > 0 && plumeBurned > 0 && brightest > 0.1);
  assert.ok(pops.length >= 2 && pops[0] > 0.7 && pops.at(-1) < pops[0]);
  assert.ok(b.exhaustCurve.size > 4 && [...b.exhaustCurve.values()].every(g => g.peak + 1e-10 >= g.y));
  assert.ok([...b.exhaustCurve.values()].some(g => g.peak > 1));
  assert.equal(heard.size, b.lastCombustion.afterfire.count - before);
  assert.equal(heard.size, pops.length);
  const cleanAgain = b.readings();
  assert.ok(cleanAgain.headerFuelMass + cleanAgain.tailpipeFuelMass < (rich.headerFuelMass + rich.tailpipeFuelMass) / 5);
  advance(b, 2);
  assert.equal(b.lastCombustion.afterfire.count, cleanAgain.afterfireCount);
});

test('sharp overrun pops with a small open intake; gentle lift and an emptied induction system stay quiet', () => {
  const b = runAtTestSpeed();
  b.set('throttle', 35);
  const steady = b.lastCombustion.afterfire.count;
  advance(b, 3);
  assert.equal(b.lastCombustion.afterfire.count, steady);
  b.set('throttle', 78);
  advance(b, 2);
  b.set('throttle', 10);
  let exhaustPulses = 0, overrunPops = 0;
  for (let i = 0; i < 120 * 3; i++) {
    const previous = b.cycleIndex;
    b.step(1 / 120);
    if (previous === b.cycleIndex) continue;
    const c = b.lastDischargeCycle;
    assert.ok(c.freshAir > 0 && Math.abs(c.fuelBalanceError) < 1e-12);
    if (c.samples.some(p => p.blowdownPulse > 0.20)) exhaustPulses++;
    if (c.samples.some(p => p.afterfirePulse > 0.15)) overrunPops++;
  }
  assert.ok(b.meanRpm < 4500 && exhaustPulses > 6 && overrunPops > 0);
  b.set('throttle', 0);
  advance(b, 2);
  const empty = b.lastCombustion.afterfire.count;
  assert.equal(b.readings().freshAirFlow, 0);
  assert.ok(b.lastDischargeCycle.admittedFuel < 1e-9);
  assert.ok(!b.soundHistory.some(e => e.kind === 'blowdown' || e.kind === 'afterfire'));
  advance(b, 15);
  assert.equal(b.rpm, 0);
  assert.equal(b.lastCombustion.afterfire.count, empty);
});

test('a very rich charge gives muffled exhaust pulses on actual firings, misses cycles and stalls', () => {
  const b = new Bench(TEST_PRESET_ID);
  b.setContact(true);
  b.engageStarter();
  advance(b, 1.3);
  b.releaseStarter();
  advance(b, 8);
  assert.ok(b.soundHistory.some(e => e.kind === 'blowdown' && e.muffle === 0 && e.strength > 0.4));
  b.set('lambda', 0.65);
  let misses = 0, muffled = 0;
  for (let i = 0; i < 120 * 30 && b.rpm > 0; i++) {
    const previous = b.cycleIndex;
    b.step(1 / 120);
    if (previous === b.cycleIndex) continue;
    const c = b.lastDischargeCycle;
    const pulse = c.samples.find(p => p.blowdownPulse > 0);
    if (c.heat === 0) { misses++; assert.equal(pulse, undefined); }
    if (pulse?.blowdownMuffle > 0.5 && pulse.blowdownPulse > 0.05) {
      muffled++;
      assert.ok(c.burnedFuel > 0 && pulse.exhaustFlow > 0);
    }
  }
  assert.ok(misses > 2 && muffled > 4);
  assert.equal(b.rpm, 0);
  assert.ok(b.contactOn && !b.cranking);
});

test('rich combustion softens the normal exhaust waveform while retaining an audible low-frequency pulse', () => {
  function measure(muffle) {
    const synth = new EngineAudioSignal(24000);
    synth.set({ rpm: 0, starter: 0, exhaust: 0.7, playback: 1,
      events: [{ kind: 'blowdown', strength: 0.8, delay: 0, muffle }] });
    const samples = new Float32Array(4000);
    synth.render(samples);
    let energy = 0, difference = 0;
    for (let i = 1; i < samples.length; i++) {
      energy += samples[i] ** 2;
      difference += (samples[i] - samples[i - 1]) ** 2;
    }
    return { energy, highFrequencyWeight: difference / energy };
  }
  const normal = measure(0), rich = measure(0.9);
  assert.ok(rich.energy > 0.35 * normal.energy);
  assert.ok(rich.highFrequencyWeight < 0.4 * normal.highFrequencyWeight);
});

test('a colder room draws more heat from the block surface and leaves it cooler', () => {
  const readings = [-30, 45].map((outside) => {
    const b = new Bench(TEST_PRESET_ID);
    b.set('blockMass', 2);
    b.set('outsideTemp', outside);
    b.setContact(true);
    b.engageStarter();
    advance(b, 1.5);
    b.releaseStarter();
    advance(b, 10);
    const r = b.readings();
    assert.equal(r.outsideTemperature, outside);
    return r;
  });
  const [cold, hot] = readings;
  assert.ok(cold.blockSurfaceLoss > hot.blockSurfaceLoss + 50);
  assert.ok(cold.blockTemperature < hot.blockTemperature);
});

test('free convection and radiation give a typical still-air surface coefficient', () => {
  const h = surfaceCoefficient(85, 22);
  assert.ok(h > 9 && h < 14, `h = ${h}`);
  assert.ok(surfaceCoefficient(85, -10) * 95 > h * 63);
});
