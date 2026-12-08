import test from 'node:test';
import assert from 'node:assert/strict';
import { Bench } from '../src/bench.js';
import { TEST_PRESET_ID } from '../src/presets/index.js';
import { torqueAt } from '../src/cycle.js';
import { EngineAudioSignal } from '../src/audio-signal.js';
import { readFileSync } from 'node:fs';
import { settingSpecs } from '../src/settings.js';

test('every panel control has model metadata and all named startup elements exist', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const ui = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const controls = [...html.matchAll(/data-control="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(controls.sort(), Object.keys(settingSpecs).sort());
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  for (const [, id] of ui.matchAll(/byId\('([^']+)'\)/g)) assert.ok(ids.has(id), 'Missing panel element ' + id);
});

function advance(bench, seconds) {
  for (let i = 0; i < Math.round(120 * seconds); i++) bench.step(1 / 120);
}

function runningBench() {
  const b = new Bench(TEST_PRESET_ID);
  b.setContact(true);
  b.engageStarter();
  advance(b, 1);
  b.releaseStarter();
  advance(b, 6);
  assert.ok(b.firing);
  return b;
}

test('starter, metering and ignition use independent switches', () => {
  const b = new Bench(TEST_PRESET_ID);
  b.setContact(true);
  advance(b, 0.3);
  assert.equal(b.rpm, 0);
  b.setContact(false);
  b.set('fuel', false);
  b.engageStarter();
  advance(b, 0.25);
  assert.ok(b.starterTorque > 0 && b.rpm > 50);
  assert.ok(!b.sparkOn && !b.fuelOn && !b.firing);
  b.setContact(true);
  b.setContact(false);
  b.set('fuel', true);
  advance(b, 1);
  assert.ok(b.cranking && b.fuelOn && !b.sparkOn && !b.firing);
  assert.ok(b.readings().fuelFlow > 0);
  b.releaseStarter();
  assert.equal(b.starterTorque, 0);
  assert.ok(!b.cranking && b.rpm > 0);
});

test('closed throttle with no idle passage stalls; opening the bypass sustains idle', () => {
  const b = runningBench();
  b.set('throttle', 0);
  advance(b, 0.5);
  assert.equal(b.readings().freshAirFlow, 0);
  assert.ok(b.rpm > 1000);
  advance(b, 34);
  assert.equal(b.rpm, 0);
  const idle = runningBench();
  idle.set('idleBypass', 1.5);
  idle.set('throttle', 0);
  advance(idle, 40);
  assert.ok(idle.firing && idle.meanRpm > 700 && idle.meanRpm < 1100);
  assert.ok(idle.readings().idleAirFlow > 0);
  assert.equal(idle.readings().idleAirFlow, idle.readings().freshAirFlow);
  const lowIdle = idle.meanRpm;
  idle.set('idleBypass', 2);
  advance(idle, 12);
  assert.ok(idle.meanRpm > lowIdle + 100);
});

test('the dynamometer stop limits actual travel and can be removed to reach standstill', () => {
  const b = runningBench();
  b.set('dynoMode', 'off');
  advance(b, 0.08);
  assert.equal(b.dynoTorque, 0);
  b.set('dynoMode', 'hold');
  assert.equal(b.settings.dynoMode, 'off');
  b.set('dynoMode', 'torque');
  b.set('dynoTorque', 100);
  assert.equal(b.settings.dynoTorque, 25);
  advance(b, 10);
  assert.ok(b.meanRpm > 200 && b.meanRpm < 850);
  b.set('dynoStop', false);
  b.set('dynoTorque', 100);
  advance(b, 1);
  assert.equal(b.rpm, 0);
  assert.equal(b.readings().dynoPower, 0);
  b.set('dynoMode', 'hold');
  b.engageStarter();
  advance(b, 0.8);
  assert.equal(b.rpm, 0);
  assert.ok(b.dynoTorque > 20 && b.dynoTorque < b.dynoDemand);
  const applied = b.starterTorque + torqueAt(b.cycle, b.angle) - b.frictionAt(b.angle);
  assert.ok(Math.abs(b.dynoTorque - applied) < 0.001);
  b.set('dynoStop', true);
  assert.equal(b.settings.dynoMode, 'torque');
  assert.equal(b.settings.dynoTorque, 25);
  b.set('dynoMode', 'off');
  assert.equal(b.dynoTorque, 0);
  advance(b, 1.2);
  assert.ok(b.rpm > 100);
});

test('pressure pulses produce crank speed ripple and a damped rolling block', () => {
  const b = runningBench();
  assert.ok(b.speedRipple > 25);
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < 80; i++) {
    b.step(0.001);
    low = Math.min(low, b.roll);
    high = Math.max(high, b.roll);
  }
  assert.ok(high - low > 0.003);
  assert.ok(b.cycle.rollTrace.some(a => Math.abs(a) > 0.001));
  b.set('dynoStop', false);
  b.set('dynoMode', 'hold');
  b.setContact(false);
  advance(b, 2);
  assert.equal(b.rpm, 0);
  assert.ok(Math.abs(b.roll) < 0.0001);
});

test('audio slows its firing cadence and starter pitch and is silent on pause', () => {
  const sampleRate = 12000;
  function run(rate) {
    const sound = new EngineAudioSignal(sampleRate);
    const packet = { rpm: 2400, starterSpeed: 850, combustion: 0.85, starter: 1, exhaust: 0.7, playback: rate };
    sound.set(packet);
    sound.rpm = packet.rpm;
    sound.firePhase = 0.25;
    const chunk = new Float32Array(10);
    let pulses = 0;
    let rotorTurns = 0;
    let energy = 0;
    for (let i = 0; i < 1200; i++) {
      const phase = sound.firePhase;
      const rotor = sound.motorPhase;
      sound.render(chunk);
      if (sound.firePhase < phase) pulses++;
      rotorTurns += (sound.motorPhase - rotor + 1) % 1;
      energy += chunk.reduce((a, x) => a + x * x, 0);
    }
    assert.ok(energy > 4);
    sound.set({ ...packet, playback: 0 });
    sound.render(chunk);
    assert.ok(chunk.every(x => x === 0));
    return { pulses, rotorTurns };
  }
  const fast = run(1);
  const slow = run(0.25);
  assert.ok(Math.abs(fast.pulses - slow.pulses * 4) <= 3);
  assert.ok(fast.pulses >= 19 && slow.pulses >= 4);
  // The maximum step for the rotor phase must stay below one turn for counting.
  const starterPitch = 121 + 0.54 * 850;
  assert.ok(Math.abs(slow.rotorTurns - starterPitch * 0.25) < 0.01);
  assert.ok(Math.abs(fast.rotorTurns - slow.rotorTurns * 4) < 0.01);
});
