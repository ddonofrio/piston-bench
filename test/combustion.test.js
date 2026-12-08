import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCycle, sampleCycle } from '../src/cycle.js';
import { defaultSettings } from '../src/settings.js';
import { flameBoundary, gasColor } from '../src/gas-view.js';
import { Bench } from '../src/bench.js';
import { TEST_PRESET_ID } from '../src/presets/index.js';

const settings = defaultSettings();
const cycle = (change = {}, spark = true, fuel = true, state = null, index = 0) =>
  calculateCycle({ ...settings, ...change }, 3000, spark, fuel, state, index);

test('with fuel and no spark the same fresh mixture passes through both valves', () => {
  const c = cycle({}, false);
  assert.ok(c.admittedFuel > 0 && c.rawExhaustFuel > 0);
  assert.equal(c.burnedFuel, 0);
  assert.equal(c.heat, 0);
  assert.equal(c.exhaust.co2, 0);
  assert.equal(c.exhaust.co, 0);
  assert.equal(c.exhaust.nox, 0);
  const intake = c.samples.find(p => p.intakeFlow > 0.001);
  const outflow = c.samples.filter(p => p.exhaustFlow > 0.001);
  assert.ok(outflow.length > 10);
  for (const p of c.samples) {
    assert.equal(p.burnedFuel, 0);
    assert.equal(p.burnRate, 0);
    assert.equal(p.products, 0);
    assert.equal(p.hotVolume, 0);
  }
  for (const p of outflow) {
    assert.ok(Math.abs(p.exhaustRaw - intake.intakeRaw) < 0.002);
    assert.equal(gasColor(p.exhaustProducts, p.exhaustRaw), gasColor(intake.intakeProducts, intake.intakeRaw));
    // Ambient air drawn back into the open tailpipe can dilute the tracer.
    assert.equal(p.runnerProducts, 0);
    assert.ok(p.runnerRaw > 0 && p.runnerRaw <= intake.intakeRaw + 0.002);
  }
  const air = cycle({}, true, false);
  assert.equal(air.burnedFuel, 0);
  assert.equal(air.rawExhaustFuel, 0);
  assert.equal(air.exhaust.hc, 0);
  assert.notEqual(gasColor(0, 0), gasColor(0, intake.intakeRaw));
});

test('charge, mixture and valve flow change fuel consumption and the projected flame', () => {
  const idle = cycle({ throttle: 8 });
  const loaded = cycle({ throttle: 90 });
  const normal = cycle();
  const lean = cycle({ lambda: 1.4 });
  const rich = cycle({ lambda: 0.88 });
  assert.ok(loaded.burnedFuel > 3 * idle.burnedFuel);
  assert.ok(normal.burnedFuel / normal.fuelAtSpark > 0.96);
  assert.ok(lean.burnedFuel / lean.fuelAtSpark < 0.65);
  assert.ok(lean.rawExhaustFuel > 12 * normal.rawExhaustFuel);
  assert.ok(lean.exhaust.hc > normal.exhaust.hc && rich.exhaust.co > normal.exhaust.co);
  const frontAt = c => sampleCycle(c, 368).newHotVolume;
  assert.ok(frontAt(normal) > frontAt(lean) + 0.3);
  assert.ok(frontAt(loaded) > frontAt(idle) + 0.05);
  assert.ok(sampleCycle(lean, 630).exhaustProducts < 0.75);
  const restricted = cycle({ intakeLift: 1.1 });
  assert.ok(restricted.burnedFuel < normal.burnedFuel);
});

test('fuel inventory closes and combustion only advances during flame propagation', () => {
  for (const lambda of [0.65, 0.8, 0.93, 1, 1.2, 1.4, 1.65]) {
    const c = cycle({ lambda });
    assert.ok(Math.abs(c.fuelBalanceError) < 1e-12);
    assert.ok(c.burnedFuel <= c.fuelAtSpark + 1e-14);
    let burned = 0;
    for (const p of c.samples) {
      assert.ok(p.rawFuel >= 0 && p.hotVolume >= 0 && p.hotVolume <= 1);
      assert.ok(p.burnedFuel >= burned);
      if (p.angle <= c.sparkAt || p.angle > c.sparkAt + c.burnDuration + 4) assert.equal(p.burnRate, 0);
      burned = p.burnedFuel;
    }
    assert.equal(burned, c.burnedFuel);
  }
});

test('cutting the spark stops new combustion while existing products clear the runner', () => {
  const firing = cycle();
  let c = cycle({}, false, true, firing.endState, 1);
  const first = sampleCycle(c, 630);
  assert.equal(c.samples[0].rawFuel, firing.samples.at(-1).rawFuel);
  assert.ok(first.exhaustProducts > 0.01 && first.runnerProducts > first.exhaustProducts);
  for (let i = 2; i <= 16; i++) {
    assert.equal(c.burnedFuel, 0);
    assert.ok(Math.abs(c.fuelBalanceError) < 1e-12);
    c = cycle({}, false, true, c.endState, i);
  }
  const cleared = sampleCycle(c, 630);
  assert.ok(cleared.runnerProducts < 0.001 && cleared.exhaustProducts < 0.001);
  assert.ok(cleared.exhaustRaw > 0.06);
  assert.equal(c.exhaustPortBurned + c.plumeBurned, 0);
  assert.ok(c.samples.every(p => p.headerGlow === 0 && p.tailGlow === 0 && p.outletFlame === 0));
});

test('drawn front covers the requested chamber area in a near-TDC and an expanded cylinder', () => {
  const roof = [[0, 18], [15, 18], [41, 0], [59, 0], [85, 18], [100, 18]];
  for (const crown of [20, 86]) {
    for (const fraction of [0.006, 0.12, 0.45, 0.87, 0.99]) {
      const { stations, front } = flameBoundary(roof, crown, fraction, 10, 0.3);
      let hot = 0;
      let total = 0;
      for (let i = 1; i < stations.length; i++) {
        const [x0, y0] = stations[i - 1];
        const [x1, y1] = stations[i];
        hot += (x1 - x0) * (front[i - 1][1] - y0 + front[i][1] - y1) / 2;
        total += (x1 - x0) * (2 * crown - y0 - y1) / 2;
      }
      assert.ok(Math.abs(hot / total - fraction) < 0.002);
    }
  }
});

test('the starter brings the shaft up to speed and inertia carries it after ignition cut', () => {
  const bench = new Bench(TEST_PRESET_ID);
  bench.setContact(true);
  bench.engageStarter();
  function advance(seconds) { for (let i = 0; i < Math.round(seconds * 120); i++) bench.step(1 / 120); }
  advance(0.5);
  assert.ok(bench.rpm > 25 && bench.rpm < 500 && bench.cranking);
  advance(0.5);
  bench.releaseStarter();
  advance(6);
  assert.ok(Math.abs(bench.meanRpm - 3000) < 65 && bench.firing && !bench.cranking);
  bench.set('ignition', false);
  advance(1);
  assert.ok(!bench.firing && bench.rpm > 2400 && bench.rpm < 3000);
  assert.equal(bench.readings().fuelBurnedPerCycle, 0);
  assert.ok(bench.readings().rawExhaustFuel > 1);
  assert.equal(bench.cycle.exhaustPortBurned + bench.cycle.plumeBurned, 0);
  const speed = bench.rpm;
  advance(2);
  assert.ok(bench.rpm > 1500 && bench.rpm < speed);
});

test('exhaust afterfire travels from header to tailpipe and produces an external flame only during outflow', () => {
  const c = calculateCycle({ ...settings, advance: -150 }, 750, true, true);
  const onset = key => c.samples.find(p => p[key] > 0.025)?.angle;
  assert.ok(onset('headerGlow') < onset('tailGlow') && onset('tailGlow') < onset('outletFlame'));
  assert.ok(c.plumeBurned > 0 && c.plumeBurned <= c.rawExhaustFuel && c.exhaustPortBurned > 0);
  assert.ok(c.samples.every(p => p.outletFlame === 0 || p.exhaustFlow > 0));
  assert.ok(Math.abs(c.fuelBalanceError) < 1e-12);
  const next = calculateCycle({ ...settings, advance: -150 }, 750, false, true, c.endState, 1);
  assert.equal(next.burnedFuel, 0);
  assert.equal(next.samples.at(-1).outletFlame + next.samples.at(-1).tailGlow, 0);
});

test('a free shaft sheds energy on compression, recovers part on expansion and dissipates real cycle work', () => {
  const b = new Bench(TEST_PRESET_ID);
  b.setContact(true);
  b.engageStarter();
  const run = t => { for (let i = 0; i < Math.round(t * 120); i++) b.step(1 / 120); };
  run(1.3);
  b.releaseStarter();
  run(9);
  b.set('dynoMode', 'off');
  b.setContact(false);
  run(0.6);
  const cycle = b.lastDischargeCycle;
  assert.ok(cycle.compressionWork > 50 && cycle.expansionWork > 0 && cycle.expansionWork < cycle.compressionWork);
  assert.ok(Math.abs(cycle.work - (cycle.expansionWork - cycle.compressionWork + cycle.pumpWork)) < 1e-8);
  const start = b.readings().shaftEnergy;
  let work = 0, compressionDrag = 0, compressionSpeedDrop = 0, entrySpeed = null;
  const dt = 1 / 18000;
  for (let i = 0; i < 1800; i++) {
    const rpm = b.rpm;
    b.step(dt);
    work += (b.instantTorque - b.instantFriction) * (rpm + b.rpm) * Math.PI / 60 * dt;
    if (b.angle > 300 && b.angle < 355) {
      entrySpeed ??= rpm;
      compressionDrag = Math.max(compressionDrag, -b.instantTorque);
      compressionSpeedDrop = Math.max(compressionSpeedDrop, entrySpeed - b.rpm);
    } else entrySpeed = null;
  }
  assert.ok(compressionDrag > 30 && compressionSpeedDrop > 10);
  assert.ok(work < 0 && Math.abs(b.readings().shaftEnergy - start - work) < 1e-6);
});

test('coast-down on the free shaft responds to throttle and stored inertia without dynamometer assistance', () => {
  function coast(throttle, inertia) {
    const b = new Bench(TEST_PRESET_ID);
    b.set('inertia', inertia);
    b.setContact(true);
    b.engageStarter();
    for (let i = 0; i < 1200; i++) { b.step(1 / 120); if (i === 155) b.releaseStarter(); }
    assert.ok(Math.abs(b.meanRpm - 3000) < 100);
    b.set('dynoMode', 'off');
    b.set('throttle', throttle);
    b.setContact(false);
    let seconds = 0, pumping;
    while (b.rpm > 0 && seconds < 40) {
      b.step(1 / 120);
      seconds += 1 / 120;
      if (pumping === undefined && seconds > 1) pumping = b.readings().pumpingLoss;
    }
    assert.equal(b.rpm, 0);
    assert.equal(b.dynoTorque, 0);
    return { seconds, pumping, angle: b.angle };
  }
  const closed = coast(0, settings.inertia), open = coast(38, settings.inertia), heavy = coast(38, 0.18);
  assert.ok(closed.seconds > 3 && closed.seconds < 9 && closed.seconds < open.seconds);
  assert.ok(closed.pumping > open.pumping + 0.7);
  assert.ok(heavy.seconds > 1.8 * open.seconds);
  assert.ok(open.angle > 280 && open.angle < 360);
});
