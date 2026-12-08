import test from 'node:test';
import assert from 'node:assert/strict';
import { Bench } from '../src/bench.js';
import { calculateCycle, engineTrace, throttleOpening, torqueAt } from '../src/cycle.js';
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
    for (const name of Object.keys(preset.ranges)) assert.ok(settingSpecs[name], `${preset.id}: ${name}`);
    for (const name of preset.estimated) assert.ok(name in settings, `${preset.id}: ${name}`);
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

function coldStart(autoChoke, temperature) {
  const bench = new Bench(CHEVETTE);
  Object.assign(bench.settings, { autoChoke, dynoMode: 'off', throttle: 0 });
  bench.soak(temperature);
  bench.setContact(true);
  bench.engageStarter();
  let started = null;
  for (let i = 0; i < 120 * 8; i++) {
    bench.step(1 / 120);
    if (started === null && bench.status === 'Running') started = i / 120;
    if (bench.starterHeld && (started !== null || i > 120 * 3)) bench.releaseStarter();
  }
  return { started, running: bench.status === 'Running', choke: bench.chokeClosure, rpm: bench.meanRpm };
}

test('the automatic choke quickens a cold start and gives a fast idle', () => {
  const choked = coldStart(true, -10);
  const unchoked = coldStart(false, -10);
  assert.ok(choked.started !== null && choked.started < 1.2, `choked start at ${choked.started}`);
  assert.ok(unchoked.started === null || unchoked.started > 1.5 * choked.started);
  assert.ok(choked.running && choked.rpm > unchoked.rpm + 400, 'fast-idle cam raises the cold idle');
  assert.ok(choked.choke > 0.3 && choked.choke <= 0.55, 'vacuum break holds the plate partly open');
  const deepCold = coldStart(true, -35);
  assert.ok(deepCold.running && deepCold.started < 1.2);
});

test('engines without distributor or choke data feed the cycle their settings unchanged', () => {
  const bench = new Bench(TEST_PRESET_ID);
  assert.equal(bench.cycleSettings(), bench.settings);
  assert.equal(bench.chokeClosure, 0);
  assert.equal(bench.distributorAdvance, 0);
});

test('the Chevette pedal opens a butterfly progressively and idles on its idle air', () => {
  const settings = presetSettings(CHEVETTE);
  const opening = throttle => throttleOpening({ ...settings, throttle });
  assert.equal(opening(0), 0);
  assert.equal(opening(100), 1);
  assert.ok(opening(20) > 0.05 && opening(20) < 0.12, 'a fifth of the pedal is a light cruise, not a closed plate');
  const at = throttle => {
    const bench = new Bench(CHEVETTE);
    bench.setContact(true);
    bench.engageStarter();
    advance(bench, 1.5);
    bench.releaseStarter();
    bench.set('autoChoke', false);
    bench.set('throttle', throttle);
    if (throttle === 0) bench.set('dynoMode', 'off');
    advance(bench, 5);
    return bench.readings();
  };
  const cruise = at(20);
  assert.ok(Math.abs(cruise.rpm - 3000) < 100 && cruise.brakeTorque > 4, `cruise ${cruise.brakeTorque.toFixed(1)} N·m`);
  const idle = at(0);
  assert.ok(idle.rpm > 750 && idle.rpm < 1400, `idle ${idle.rpm.toFixed(0)} rpm`);
});

test('each cylinder keeps its own state and combustion history, one firing interval apart', () => {
  const bench = new Bench(CHEVETTE);
  assert.deepEqual(bench.others.map(unit => unit.offset), [180, 360, 540]);
  bench.setContact(true);
  bench.engageStarter();
  advance(bench, 1.5);
  bench.releaseStarter();
  advance(bench, 2);
  const variations = [bench.cycle, ...bench.others.map(unit => unit.cycle)].map(cycle => cycle.variation);
  assert.equal(new Set(variations).size, 4, 'cycle-to-cycle variation differs between cylinders');
  // Whole-engine flows are the sum of the cylinders, not four copies of cylinder 1.
  const readings = bench.readings();
  const frequency = bench.rpm / 120;
  const sum = [bench.cycle, ...bench.others.map(unit => unit.cycle)].reduce((total, cycle) => total + cycle.admittedFuel, 0);
  assert.ok(Math.abs(readings.fuelFlow - sum * frequency * 3600) < 1e-9);
  bench.set('cylinders', 2);
  assert.equal(bench.cylinders, 2);
  assert.equal(bench.others[0].offset, 360);
  advance(bench, 1);
  assert.ok(bench.rpm > 0);
});

function drive(bench, seconds, shiftAt = 5600) {
  for (let t = 0; t < seconds; t += 1 / 60) {
    bench.step(1 / 60);
    if (bench.rpm > shiftAt && bench.settings.gear < bench.vehicle.gears) {
      bench.set('clutch', 0);
      bench.set('throttle', 0);
      bench.set('gear', bench.settings.gear + 1);
      for (let k = 1; k <= 24; k++) { bench.set('clutch', k * 100 / 24); bench.step(1 / 60); t += 1 / 60; }
      bench.set('throttle', 100);
    }
  }
}

test('in road mode the Chevette pulls away, accelerates like a 1970s economy car and stalls when braked in gear', () => {
  const bench = new Bench(CHEVETTE);
  bench.setContact(true);
  bench.engageStarter();
  advance(bench, 1.5);
  bench.releaseStarter();
  bench.set('autoChoke', false);
  bench.set('throttle', 0);
  advance(bench, 2);
  bench.set('dynoMode', 'road');
  bench.set('clutch', 0);
  bench.set('gear', 1);
  bench.set('throttle', 45);
  for (let k = 1; k <= 120; k++) { bench.set('clutch', k * 100 / 120); bench.step(1 / 120); }
  assert.ok(bench.vehicle.speed > 1 && bench.status === 'Running', 'pulls away without stalling');
  bench.set('throttle', 100);
  let elapsed = 1;
  while (bench.vehicle.speed * 3.6 < 100 && elapsed < 40) { drive(bench, 0.5); elapsed += 0.5; }
  // Period road tests put a 1.4 L manual Chevette at roughly 15–20 s to 100 km/h.
  assert.ok(elapsed > 12 && elapsed < 22, `0–100 km/h in ${elapsed.toFixed(1)} s`);
  assert.ok(bench.vehicle.locked);
  bench.set('throttle', 0);
  bench.set('roadBrake', 100);
  advance(bench, 8);
  assert.equal(bench.vehicle.speed, 0);
  assert.equal(bench.rpm, 0, 'braking to a stop with the clutch engaged stalls the engine');
});
