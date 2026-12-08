import test from 'node:test';
import assert from 'node:assert/strict';
import { Bench } from '../src/bench.js';
import { calculateCycle, engineTrace, torqueAt } from '../src/cycle.js';
import { interpolate } from '../src/ignition.js';
import { getPreset, presets, presetSettings, TEST_PRESET_ID } from '../src/presets/index.js';
import { settingSpecs } from '../src/settings.js';

const CHEVETTE = 'chevrolet-chevette-scooter-1976';

function advance(bench, seconds) {
  for (let i = 0; i < Math.round(120 * seconds); i++) bench.step(1 / 120);
}

test('every preset only sets known controls, inside its own ranges', () => {
  for (const preset of presets) {
    const settings = presetSettings(preset.id);
    for (const name of [...Object.keys(preset.ranges), ...preset.estimated]) assert.ok(settingSpecs[name], `${preset.id}: ${name}`);
    for (const name of Object.keys(settingSpecs)) {
      const bench = new Bench(preset.id);
      const { min, max } = bench.spec(name);
      assert.ok(settings[name] >= min && settings[name] <= max, `${preset.id}: ${name}=${settings[name]} outside ${min}–${max}`);
    }
    assert.equal(preset.engine.firingOrder.length, settings.cylinders, preset.id);
  }
});

test('the Chevette preset matches the published 1.4 L engine', () => {
  const bench = new Bench(CHEVETTE);
  const { geometry } = bench.cycle;
  assert.equal(geometry.cylinders, 4);
  assert.ok(Math.abs(geometry.totalSwept * 1e6 - getPreset(CHEVETTE).engine.displacementCm3) < 1);
  assert.equal(geometry.firingInterval, 180);
});

test('a multi-cylinder engine sums identical cylinders one firing interval apart', () => {
  const settings = { ...presetSettings(TEST_PRESET_ID), cylinders: 4 };
  const cycle = calculateCycle(settings, 3000, true, true);
  const trace = engineTrace(cycle, 'gasTorque');
  const single = engineTrace(cycle, 'gasTorque', 1);
  for (const angle of [0, 92, 360, 540]) {
    const index = angle / 4;
    const sum = [0, 180, 360, 540].reduce((total, lag) => total + torqueAt(cycle, angle - lag), 0);
    assert.ok(Math.abs(trace[index] - sum) < 1e-9);
    assert.ok(Math.abs(single[index] - cycle.samples[index].gasTorque) < 1e-9);
  }
  // A four-cylinder trace repeats every half revolution.
  for (let index = 0; index + 45 <= 180; index++) assert.ok(Math.abs(trace[index] - trace[index + 45]) < 1e-6);
});

test('the Chevette cranks, catches and produces its rated torque and power at full throttle', () => {
  const bench = new Bench(CHEVETTE);
  bench.setContact(true);
  bench.engageStarter();
  advance(bench, 2);
  bench.releaseStarter();
  advance(bench, 2);
  assert.equal(bench.status, 'Running');
  // Rated figures are for a warm engine with the choke open.
  bench.set('autoChoke', false);
  bench.set('dynoStop', false);
  bench.set('dynoLimit', 250);
  bench.set('throttle', 100);
  const curve = [];
  for (const rpm of [2500, 5500]) {
    bench.set('dynoSpeed', rpm);
    advance(bench, 3.5);
    let torque = 0;
    for (let i = 0; i < 30; i++) { advance(bench, 1 / 30); torque += bench.readings().brakeTorque / 30; }
    curve.push({ rpm, torque, power: torque * rpm * Math.PI / 30 / 1000 });
  }
  const [low, high] = curve;
  // Published: 95 N·m and 39 kW (52 hp SAE net).
  assert.ok(low.torque > 88 && low.torque < 108, `torque ${low.torque.toFixed(1)} N·m`);
  assert.ok(high.power > 35 && high.power < 44, `power ${high.power.toFixed(1)} kW`);
});

test('changing preset restores that engine and its dynamometer capacity', () => {
  const bench = new Bench(TEST_PRESET_ID);
  bench.set('bore', 80);
  bench.loadPreset(CHEVETTE);
  assert.equal(bench.settings.bore, 82);
  assert.equal(bench.dynoFullTorque, 250);
  bench.set('dynoMode', 'hold');
  assert.equal(bench.dynoDemand, 0, 'brake-to-zero needs the stop released');
  bench.set('dynoStop', false);
  bench.set('dynoMode', 'hold');
  assert.equal(bench.dynoDemand, 250);
});

test('the distributor adds centrifugal advance by speed and ported vacuum advance at part throttle', () => {
  assert.equal(interpolate([[1000, 0], [2000, 10]], 500), 0);
  assert.equal(interpolate([[1000, 0], [2000, 10]], 1500), 5);
  assert.equal(interpolate([[1000, 0], [2000, 10]], 9000), 10);
  const bench = new Bench(CHEVETTE);
  bench.setContact(true);
  bench.engageStarter();
  advance(bench, 1.5);
  bench.releaseStarter();
  bench.set('autoChoke', false);
  bench.set('throttle', 38);
  advance(bench, 3);
  const cruise = bench.readings();
  assert.ok(cruise.vacuumAdvance > 4, `vacuum advance ${cruise.vacuumAdvance}`);
  assert.ok(cruise.sparkAdvance > bench.settings.advance + cruise.vacuumAdvance);
  bench.set('throttle', 100);
  advance(bench, 3);
  const full = bench.readings();
  assert.ok(full.vacuumAdvance < 1, 'no vacuum advance at full throttle');
  bench.set('advanceCurve', false);
  assert.equal(bench.sparkAdvance, bench.settings.advance);
  bench.evaluate(true);
  assert.equal(bench.cycle.sparkAt, 360 - bench.settings.advance);
});

function coldStart(autoChoke) {
  const bench = new Bench(CHEVETTE);
  // A cold soak: air, coolant, metal, plug and choke coil all at -10 °C.
  Object.assign(bench.settings, { ambientTemp: -10, coolantTemp: -10, autoChoke, dynoMode: 'off', throttle: 0, idleBypass: 30 });
  const metal = bench.cycleStart.metal;
  metal.head = metal.piston = metal.block = -10;
  bench.cycleStart.film.tipTemp = bench.autoChoke.coil = -10;
  bench.evaluate(true);
  bench.setContact(true);
  bench.engageStarter();
  let started = null;
  for (let i = 0; i < 120 * 8; i++) {
    bench.step(1 / 120);
    if (started === null && bench.status === 'Running') started = i / 120;
    if (bench.starterHeld && (started !== null || i > 120 * 3)) bench.releaseStarter();
  }
  return { started, running: bench.status === 'Running', choke: bench.chokeClosure };
}

test('at -10 °C the automatic choke starts the Chevette and keeps it running; without it the engine stalls', () => {
  const choked = coldStart(true);
  const unchoked = coldStart(false);
  assert.ok(choked.started !== null && choked.started < 1.2, `choked start at ${choked.started}`);
  assert.ok(choked.running);
  assert.ok(choked.choke > 0.3 && choked.choke <= 0.55, 'vacuum break holds the plate partly open');
  assert.equal(unchoked.running, false);
});

test('engines without distributor or choke data feed the cycle their settings unchanged', () => {
  const bench = new Bench(TEST_PRESET_ID);
  assert.equal(bench.cycleSettings(), bench.settings);
  assert.equal(bench.chokeClosure, 0);
  assert.equal(bench.distributorAdvance, 0);
});
