import { calculateCycle, clamp, torqueAt, wrapAngle } from './cycle.js';
import { PLUG_FOULING_MASS } from './fuel-film.js';
import { coldCylinderState, CylinderUnit } from './cylinder.js';
import { LHV } from './gas.js';
import { rotatingFriction } from './piston.js';
import { AutoChoke, chokedIntake } from './choke.js';
import { centrifugalAdvance, VacuumUnit } from './ignition.js';
import { Vehicle } from './vehicle.js';
import { settingSpecs, specFor } from './settings.js';
import { DEFAULT_PRESET_ID, getPreset, presetSettings } from './presets/index.js';

const FIRING_THRESHOLD_RPM = 120;
const RAD_PER_RPM = Math.PI / 30;
const DEG = Math.PI / 180;
export const combustionEvents = ['backfire', 'afterfire', 'knock', 'auto'];
export const soundEvents = ['blowdown', 'slap', 'knock', 'backfire', 'afterfire'];
// Sample field names, built once: the per-sample loops run thousands of times a second.
const combustionPulses = combustionEvents.map(name => [name, name + 'Pulse']);
const soundPulses = soundEvents.map(kind => [kind, kind + 'Pulse']);

export class Bench {
  constructor(presetId = DEFAULT_PRESET_ID) {
    this.preset = getPreset(presetId);
    this.reset();
  }

  loadPreset(presetId) {
    this.preset = getPreset(presetId);
    this.reset();
  }

  get cylinders() { return this.others.length + 1; }

  // Cylinders 2…N, each with its own state, one firing interval apart.
  buildOthers() {
    const count = Math.max(1, Math.round(this.settings.cylinders));
    const others = [];
    for (let number = 2; number <= count; number++) {
      const unit = new CylinderUnit(number, count, this.settings);
      // A cylinder added to a running engine starts at its neighbours' metal temperatures.
      const metal = this.cycleStart?.metal;
      if (metal) Object.assign(unit.cycleStart.metal, { head: metal.head, piston: metal.piston, block: metal.block });
      others.push(unit);
    }
    return others;
  }
  get dynoStopTorque() { return this.preset.dyno.stopTorque; }
  get dynoFullTorque() { return this.preset.dyno.fullTorque; }
  spec(name) { return specFor(name, this.preset.ranges); }

  // The speed-hold loop was tuned on the 0.070 kg·m² test rotor. Scaling its
  // gains with the preset's rotor keeps the same closed-loop response.
  get dynoGainScale() { return (this.preset.settings.inertia ?? settingSpecs.inertia.initial) / settingSpecs.inertia.initial; }

  reset() {
    this.settings = presetSettings(this.preset.id);
    this.vacuumUnit = new VacuumUnit(this.preset.ignition);
    this.autoChoke = new AutoChoke(this.preset.carburetor?.choke, this.settings.ambientTemp);
    this.vehicle = this.preset.vehicle ? new Vehicle(this.preset.vehicle) : null;
    this.rpm = 0;
    this.meanRpm = 0;
    this.angle = 68;
    this.rotation = 0;
    this.cycleIndex = 0;
    this.cycleStartedAt = 0;
    this.exhaustCurve = new Map();
    this.lastExhaustPoint = null;
    this.lastAutoCycle = null;
    this.autoEventLog = [];
    this.currentAutoEvent = null;
    this.autoAttempts = 0;
    this.autoMisses = 0;
    this.lastQuenchProbability = null;
    this.cycle = null;
    this.others = [];
    this.cycleStart = coldCylinderState(this.settings, Math.max(1, Math.round(this.settings.cylinders)));
    this.others = this.buildOthers();
    this.sparkDelivered = null;
    this.lastFireRotation = -Infinity;
    this.settingsRevision = 0;
    this.time = 0;
    this.starterEngagedAt = 0;
    this.starterHeld = false;
    this.pushStarted = -Infinity;
    this.lastCombustion = Object.fromEntries(combustionEvents.map(name => [name, { count: 0, time: -Infinity, rotation: -Infinity, strength: 0 }]));
    this.soundHistory = [];
    this.lastDischargeCycle = null;
    this.firedCycles = [];
    this.speedTrace = [{ time: 0, rpm: 0 }];
    this.contactOn = false;
    this.limiting = false;
    this.dynoTrim = 0;
    this.roll = 0;
    this.rollVelocity = 0;
    this.instantTorque = 0;
    this.instantFriction = 0;
    this.speedRipple = 0;
    this.cycleLow = Infinity;
    this.cycleHigh = 0;
    this.lastRollTrace = null;
    this.rollTrace = new Float32Array(181);
    this.fuelSchedule = { start: false, changes: [] };
    this.leakTime = 0;
    this.soakTime = 0;
    this.dirty = true;
    this.evaluate();
    this.shaftWork = this.cycle.work;
    this.thermalTrace = [];
    this.recordTemperatures();
  }

  // Bring a stopped engine to thermal equilibrium at one temperature: air,
  // coolant, every cylinder's metal and plug, and the choke coil.
  soak(temperature) {
    this.settings.ambientTemp = this.settings.coolantTemp = temperature;
    for (const state of [this.cycleStart, ...this.others.map(unit => unit.cycleStart)]) {
      Object.assign(state.metal, { head: temperature, piston: temperature, block: temperature,
        hotSpot: temperature, deposit: temperature });
      state.film.tipTemp = temperature;
    }
    this.autoChoke.coil = temperature;
    this.settingsRevision++;
    this.evaluate(true);
    for (const unit of this.others) unit.evaluate(this.cycleSettings(), 280, false, this.fuelOn, this.angle, { newCycle: true });
  }

  bounds(name) {
    const { min, max } = this.spec(name);
    if (this.settings.dynoStop) {
      if (name === 'dynoTorque' || name === 'dynoLimit') return { min, max: this.dynoStopTorque };
      if (name === 'dynoSpeed') return { min: 800, max };
    }
    return { min, max };
  }

  set(name, value) {
    if (name === 'wallTemp') name = 'coolantTemp';
    if (name === 'cylinders') value = Math.round(value);
    if (this.spec(name)) {
      const { min, max } = this.bounds(name);
      value = clamp(value, min, max);
    }
    if (name === 'dynoMode' && value === 'hold' && this.settings.dynoStop) return;
    if (name === 'dynoMode' && value === 'road' && !this.hasVehicle) return;
    if (this.settings[name] === value) return;
    this.settings[name] = value;
    if (name === 'cylinders') this.others = this.buildOthers();
    if (name === 'revLimiterEnabled' && !value) this.limiting = false;
    if (['dynoMode', 'dynoSpeed', 'dynoStop'].includes(name)) this.dynoTrim = 0;
    if (name === 'dynoStop' && value) {
      if (this.settings.dynoMode === 'hold') {
        this.settings.dynoMode = 'torque';
        this.settings.dynoTorque = this.dynoStopTorque;
      }
      this.settings.dynoTorque = Math.min(this.settings.dynoTorque, this.dynoStopTorque);
      this.settings.dynoLimit = Math.min(this.settings.dynoLimit, this.dynoStopTorque);
      this.settings.dynoSpeed = Math.max(800, this.settings.dynoSpeed);
    }
    this.settingsRevision++;
    this.dirty = true;
  }

  setContact(on) {
    this.contactOn = on;
    this.dirty = true;
  }

  engageStarter() {
    if (this.starterHeld) return;
    this.starterHeld = true;
    this.starterEngagedAt = this.time;
    this.dirty = true;
  }

  releaseStarter() { this.starterHeld = false; }

  pushShaft() {
    if (this.time - this.pushStarted >= 0.75) this.pushStarted = this.time;
  }

  get pushTorque() {
    const phase = (this.time - this.pushStarted) / 0.75;
    if (phase >= 1) return 0;
    // A finite external torque pulse, coupled through an overrunning roller.
    return 52 * Math.sin(Math.PI * phase) * Math.max(0, 1 - this.rpm / 620);
  }

  get cranking() { return this.starterHeld; }
  get fuelOn() { return this.settings.fuel && !this.limiting && this.rpm >= 25; }
  get sparkOn() { return this.contactOn && this.settings.ignition && this.rpm >= FIRING_THRESHOLD_RPM; }
  get physicalIndex() { return Math.floor(this.angle * (this.cycle.samples.length - 1) / 720); }
  get physicalSample() { return this.cycle.samples[this.physicalIndex]; }
  get plugFouled() { return Boolean(this.physicalSample.plugFouled); }

  cleanChamber() {
    this.evaluate(false, true);
    this.settingsRevision++;
  }
  get hasVehicle() { return Boolean(this.vehicle); }
  get roadMode() { return this.hasVehicle && this.settings.dynoMode === 'road'; }

  get hasAdvanceCurve() { return Boolean(this.preset.ignition); }
  get hasChoke() { return Boolean(this.preset.carburetor?.choke); }

  // Distributor advance added to the static timing, in crank degrees.
  get distributorAdvance() {
    if (!this.hasAdvanceCurve || !this.settings.advanceCurve) return 0;
    return centrifugalAdvance(this.preset.ignition, this.meanRpm) + this.vacuumUnit.degrees;
  }

  get sparkAdvance() { return this.settings.advance + this.distributorAdvance; }

  get chokeClosure() {
    if (!this.hasChoke) return 0;
    if (!this.settings.autoChoke) return this.settings.choke / 100;
    // The vacuum break holds the plate partly open whenever the engine turns
    // above cranking speed, whether or not the last cycle fired.
    return this.autoChoke.closure(this.meanRpm > 500);
  }

  // The settings the cylinder actually sees: the operator's controls after the
  // distributor and the carburetor choke have acted on them.
  cycleSettings() {
    if (!this.hasAdvanceCurve && !this.hasChoke) return this.settings;
    const s = this.settings;
    return { ...s, advance: this.sparkAdvance, ...chokedIntake(this.preset.carburetor?.choke, this.chokeClosure, s.throttle) };
  }

  get firing() {
    return this.rpm > 0 && this.rotation - this.lastFireRotation < 720;
  }

  get status() {
    if (this.rpm === 0 && this.dynoDemand > 0 && !this.settings.dynoStop && (this.cranking || this.settings.dynoMode === 'hold')) return 'Shaft held';
    if (this.plugFouled && !this.firing) return 'Flooded';
    if (this.cranking && !this.firing) return 'Cranking';
    if (this.cranking && this.firing && this.meanRpm < this.settings.starterSpeed * 1.3) return 'Catching';
    if (this.pushTorque > 0 && !this.firing) return 'Bump starting';
    if (this.limiting) return 'Rev limiter';
    const lastAuto = this.lastCombustion.auto;
    if (!this.sparkOn && this.rpm > 0 && this.time - lastAuto.time < 1 && this.rotation - lastAuto.rotation < 1440) return 'Running on';
    if (this.firing) return 'Running';
    return this.rpm > 0 ? 'Coasting' : 'Stopped';
  }

  get starterTorque() {
    if (!this.cranking) return 0;
    const reduction = clamp(1 - this.rpm / this.settings.starterSpeed, 0, 1);
    const engagement = -Math.expm1(-(this.time - this.starterEngagedAt) * 1000 / this.settings.starterRise);
    return this.settings.starterTorque * reduction * engagement;
  }

  // Bearing, valvetrain and windage drag for the whole engine.
  get bearingFriction() {
    const geometry = this.cycle.geometry;
    return rotatingFriction({ ...geometry, swept: geometry.totalSwept }, this.rpm, this.physicalSample.blockTemp);
  }

  get frictionTorque() {
    return this.bearingFriction + this.engineSum('rubbingWork') / (4 * Math.PI);
  }

  frictionAt(angle) {
    const drag = this.bearingFriction + this.engineSumAt(angle, 'rubbingTorque');
    return this.rpm > 0 ? drag : 1.18 * drag;
  }

  gasTorqueAt(angle) { return this.engineSumAt(angle, 'gasTorque'); }

  // Sum of a per-cylinder torque field over every cylinder at a crank angle.
  engineSumAt(angle, field) {
    let sum = torqueAt(this.cycle, angle, field);
    for (const unit of this.others) sum += torqueAt(unit.cycle, angle - unit.offset, field);
    return sum;
  }

  // Sum of a per-cycle quantity over every cylinder's current (or last completed) cycle.
  engineSum(field, completed = false) {
    let sum = (completed ? this.lastDischargeCycle : this.cycle)?.[field] ?? 0;
    for (const unit of this.others) sum += (completed ? unit.lastCycle : unit.cycle)?.[field] ?? 0;
    return sum;
  }

  // Indicated work of every cylinder over one four-stroke cycle.
  get engineWork() { return this.cylinders * this.shaftWork; }

  get shaftTorque() { return this.engineWork / (4 * Math.PI) - this.frictionTorque; }

  get dynoDemand() {
    const s = this.settings;
    if (s.dynoMode === 'off' || s.dynoMode === 'road') return 0;
    if (s.dynoMode === 'hold') return this.dynoFullTorque;
    if (s.dynoMode === 'torque') return s.dynoTorque;
    if (s.dynoSpeed === 0) return s.dynoLimit;
    return clamp(Math.max(0, this.shaftTorque) + 0.028 * this.dynoGainScale * (this.meanRpm - s.dynoSpeed) + this.dynoTrim, 0, s.dynoLimit);
  }

  get dynoTorque() {
    const demand = this.dynoDemand;
    if (this.settings.dynoStop && this.settings.dynoMode === 'torque') {
      // The stop withdraws brake torque as the kinetic energy available for
      // the next compression falls, including when a lighter rotor is fitted.
      const equivalentRpm = this.rpm * Math.sqrt(this.settings.inertia / 0.18);
      return demand * clamp((equivalentRpm - 280) / 420, 0, 1);
    }
    // At rest a passive absorber reacts only the positive torque actually applied.
    if (this.rpm === 0) return Math.min(demand, Math.max(0, this.gasTorqueAt(this.angle) +
      this.starterTorque + this.pushTorque - this.frictionAt(this.angle)));
    return demand;
  }

  evaluate(newCycle = false, clean = false) {
    const rpm = this.meanRpm || this.rpm || 280;
    const spark = this.rpm > 0 && (this.sparkDelivered ?? this.sparkOn);
    const fuel = this.fuelOn;
    const changes = this.fuelSchedule.changes;
    if (fuel !== (changes.at(-1)?.on ?? this.fuelSchedule.start)) {
      if (changes.at(-1)?.angle === this.angle) changes.pop();
      changes.push({ angle: this.angle, on: fuel });
    }
    const previous = newCycle ? null : this.cycle;
    // Resume at the last physically reached grid point. A map refresh, paused
    // display or a dry-service operation must never replay past fuel delivery.
    const replay = { previous, index: previous ? this.physicalIndex : 0, clean, leakTime: this.leakTime, soakTime: this.soakTime };
    this.leakTime = 0;
    this.soakTime = 0;
    const settings = this.cycleSettings();
    this.cycle = calculateCycle(settings, rpm, spark, this.fuelSchedule, this.cycleStart, this.cycleIndex, replay);
    // Cylinder 1 rolling over leaves the others mid-cycle; they roll over on their own.
    if (!newCycle) {
      for (const unit of this.others) {
        unit.evaluate(settings, rpm, this.rpm > 0 && (unit.sparkDelivered ?? this.sparkOn), fuel, this.angle, replay);
      }
    }
    this.cycle.rollTrace = this.lastRollTrace;
    this.mapRpm = this.meanRpm;
    this.mapTime = this.time;
    this.wasFuelOn = fuel;
    this.wasSparkOn = this.sparkOn;
    this.dirty = false;
  }

  step(dt, exhaustExposure) {
    let remaining = dt;
    let travel = 0;
    // Resolve each pressure pulse and mount oscillation even at a slow render rate.
    do {
      const h = Math.min(remaining, 0.002, 1 / Math.max(1, this.rpm));
      travel += this.integrate(h, exhaustExposure);
      remaining -= h;
    } while (remaining > 1e-10);
    return travel;
  }

  integrate(dt, exhaustExposure) {
    this.time += dt;
    this.limiting = this.settings.revLimiterEnabled && this.contactOn && this.settings.ignition && this.settings.fuel &&
      this.meanRpm >= this.settings.revLimit - (this.limiting ? 220 : 0);
    const speedChanged = Math.abs(this.meanRpm - this.mapRpm) >= 55 && this.time - this.mapTime > 0.07;
    // Below the angular solver's speed floor, add only dwell that has not
    // already been charged to the moving ring-leakage model.
    if (this.rpm < 180 && this.physicalSample.pressure > this.settings.ambientPressure * 1000) {
      this.leakTime += dt * Math.max(0, 1 - this.rpm / Math.max(180, this.cycle.rpm));
    }
    if (this.rpm === 0) this.soakTime += dt;
    if (this.dirty || speedChanged || this.leakTime >= 0.08 || this.soakTime >= 0.25 || this.fuelOn !== this.wasFuelOn || this.sparkOn !== this.wasSparkOn) this.evaluate();

    this.shaftWork += (this.engineSum('work') / this.cylinders - this.shaftWork) * -Math.expm1(-dt / 0.12);
    const vacuum = this.rpm > 0 ? this.settings.ambientPressure - this.cycle.map / 1000 : 0;
    this.vacuumUnit.advance(dt, vacuum, this.settings.throttle);
    this.autoChoke.advance(dt, this.physicalSample.blockTemp, this.contactOn);
    const oldRpm = this.rpm;
    const oldAngle = this.angle;
    const oldRoll = this.roll;
    const starter = this.starterTorque;
    const push = this.pushTorque;
    const moving = oldRpm > 0;
    if (moving && this.settings.dynoMode === 'speed' && this.settings.dynoSpeed > 0) {
      const error = this.meanRpm - this.settings.dynoSpeed;
      const demand = this.dynoDemand;
      if ((demand > 0 || error > 0) && (demand < this.settings.dynoLimit || error < 0)) {
        this.dynoTrim = clamp(this.dynoTrim + 0.012 * this.dynoGainScale * error * dt, -this.settings.dynoLimit, this.settings.dynoLimit);
      }
    }
    const midAngle = oldAngle + oldRpm * 3 * dt;
    const gas = this.gasTorqueAt(midAngle);
    const friction = this.frictionAt(midAngle);
    this.instantTorque = gas;
    this.instantFriction = moving ? friction : 0;
    // In road mode the clutch couples the crankshaft to the car instead of the dynamometer.
    const s = this.settings;
    const clutch = this.roadMode ? this.vehicle.couple(dt, oldRpm * RAD_PER_RPM, gas + starter + push - friction,
      s.inertia, { gear: s.gear, clutch: s.clutch / 100, brake: s.roadBrake / 100, grade: s.roadGrade }) : 0;
    if (moving || this.cranking || push > 0 || clutch !== 0) {
      const brake = this.dynoTorque;
      const accel = (gas + starter + push - friction - brake - clutch) / s.inertia;
      this.rpm = Math.max(0, oldRpm + accel * dt / RAD_PER_RPM);
      if (this.roadMode) this.vehicle.follow(this.rpm * RAD_PER_RPM, s.gear);
    }
    this.meanRpm += (this.rpm - this.meanRpm) * -Math.expm1(-dt / 0.12);
    if (this.time - this.speedTrace.at(-1).time >= 0.010) {
      this.speedTrace.push({ time: this.time, rpm: this.rpm });
      if (this.speedTrace[0].time < this.time - 6.1) this.speedTrace.shift();
    }
    if (this.time - this.thermalTrace.at(-1).time >= 0.5) this.recordTemperatures();

    // Block reaction about the crank axis, opposed by elastic mounts and damping.
    const stiffness = this.settings.mountStiffness / DEG;
    const bump = Math.sign(this.roll) * Math.max(0, Math.abs(this.roll) - 6 * DEG);
    const reaction = moving ? -gas - starter + friction : Math.min(friction, starter + push) - starter;
    const acceleration = (reaction - stiffness * (this.roll + 12 * bump) -
      this.settings.mountDamping * this.rollVelocity) / this.settings.blockInertia;
    this.rollVelocity += acceleration * dt;
    this.roll += this.rollVelocity * dt;

    if (this.rpm === 0 && moving) {
      this.meanRpm = 0;
      this.speedRipple = 0;
      this.lastFireRotation = -Infinity;
      this.dirty = true;
    }
    const advance = (oldRpm + this.rpm) * 3 * dt;
    if (advance <= 0) return 0;
    const end = oldAngle + advance;
    this.rotation += advance;
    if (oldAngle <= this.cycle.sparkAt && end > this.cycle.sparkAt) {
      this.sparkDelivered = this.cycle.ignition;
    }
    this.angle = wrapAngle(end);
    this.cycleLow = Math.min(this.cycleLow, this.rpm);
    this.cycleHigh = Math.max(this.cycleHigh, this.rpm);
    for (let bin = Math.floor(oldAngle / 4) + 1; bin * 4 <= end; bin++) {
      const roll = oldRoll + (this.roll - oldRoll) * (bin * 4 - oldAngle) / advance;
      if (bin <= 180) {
        this.rollTrace[bin] = roll;
        this.recordSample(this.cycle.samples[bin], exhaustExposure);
      }
    }
    for (const unit of this.others) this.advanceCylinder(unit, oldAngle, advance);
    if (end >= 720) {
      this.lastDischargeCycle = this.cycle;
      this.recordCompletedCycle();
      this.currentAutoEvent = null;
      this.cycleStartedAt = this.time;
      this.firedCycles.push(this.cycle.heat > 1 ? 1 : 0);
      if (this.firedCycles.length > 12 * this.cylinders) this.firedCycles.shift();
      this.lastRollTrace = this.rollTrace;
      this.rollTrace = new Float32Array(181);
      this.rollTrace[0] = this.lastRollTrace[180];
      if (this.angle >= 4) this.rollTrace[1] = this.roll;
      this.speedRipple = this.cycleHigh - this.cycleLow;
      this.cycleLow = this.cycleHigh = this.rpm;
      this.cycleStart = this.cycle.endState;
      this.fuelSchedule = { start: this.fuelOn, changes: [] };
      this.cycleIndex++;
      this.sparkDelivered = null;
      this.evaluate(true);
      if (this.angle >= this.cycle.sparkAt && this.cycle.sparkAt < 4) this.sparkDelivered = this.cycle.ignition;
      if (this.angle >= 4) this.recordSample(this.cycle.samples[1], exhaustExposure);
    }
    return advance;
  }

  recordSample(sample, exhaustExposure) {
    if (sample.burnRate > 1e-8) this.lastFireRotation = this.rotation;
    if (sample.autoAttemptPulse) {
      this.autoAttempts++;
      this.autoMisses += sample.autoMissPulse;
      this.lastQuenchProbability = sample.autoFailureProbability;
      this.currentAutoEvent = { time: this.time, angle: sample.angle - 4, rpm: this.rpm,
        chance: 100 * sample.autoFailureProbability, result: sample.autoMissPulse ? 'Quenched' : 'Fired',
        energyJ: 0, peakKW: 0, workJ: null, indicatedKW: null };
      this.autoEventLog.push(this.currentAutoEvent);
      if (this.autoEventLog.length > 4096) this.autoEventLog.shift();
    }
    if (this.currentAutoEvent && sample.autoHeatJ > 0) {
      this.currentAutoEvent.energyJ += sample.autoHeatJ;
      this.currentAutoEvent.peakKW = Math.max(this.currentAutoEvent.peakKW, sample.autoPowerKW);
    }
    if (exhaustExposure) {
      exhaustExposure.headerGlow = Math.max(exhaustExposure.headerGlow, sample.headerGlow);
      exhaustExposure.tailGlow = Math.max(exhaustExposure.tailGlow, sample.tailGlow);
      exhaustExposure.outletFlame = Math.max(exhaustExposure.outletFlame, sample.outletFlame);
    }
    for (const [name, pulse] of combustionPulses) {
      const strength = sample[pulse];
      if (strength > 0) {
        const event = this.lastCombustion[name];
        event.count++;
        event.time = this.time;
        event.rotation = this.rotation;
        event.strength = strength;
      }
    }
    this.recordSoundEvents(sample);
  }

  // Move one of cylinders 2…N through its own crank angle: spark delivery,
  // firing, combustion events and sound, and the roll-over into its next cycle.
  advanceCylinder(unit, oldAngle, advance) {
    const start = unit.localAngle(oldAngle);
    const end = start + advance;
    if (start <= unit.cycle.sparkAt && end > unit.cycle.sparkAt) unit.sparkDelivered = unit.cycle.ignition;
    for (let bin = Math.floor(start / 4) + 1; bin * 4 <= end && bin <= 180; bin++) this.recordCylinderSample(unit.cycle.samples[bin]);
    if (end < 720) return;
    unit.rollOver(this.fuelOn);
    this.firedCycles.push(unit.lastCycle.heat > 1 ? 1 : 0);
    if (this.firedCycles.length > 12 * this.cylinders) this.firedCycles.shift();
    const rpm = this.meanRpm || this.rpm || 280;
    unit.evaluate(this.cycleSettings(), rpm, this.rpm > 0 && this.sparkOn, this.fuelOn, this.angle, { newCycle: true });
    const local = unit.localAngle(this.angle);
    if (local >= unit.cycle.sparkAt && unit.cycle.sparkAt < 4) unit.sparkDelivered = unit.cycle.ignition;
    for (let bin = 1; bin * 4 <= local && bin <= 180; bin++) this.recordCylinderSample(unit.cycle.samples[bin]);
  }

  // Firing, combustion counters and sound from a cylinder other than cylinder 1.
  recordCylinderSample(sample) {
    if (sample.burnRate > 1e-8) this.lastFireRotation = this.rotation;
    for (const [name, pulse] of combustionPulses) {
      const strength = sample[pulse];
      if (strength > 0) {
        const event = this.lastCombustion[name];
        event.count++;
        event.time = this.time;
        event.rotation = this.rotation;
        event.strength = strength;
      }
    }
    this.recordSoundEvents(sample);
  }

  recordSoundEvents(sample) {
    for (const [kind, pulse] of soundPulses) {
      const strength = sample[pulse];
      if (strength > 0.006) this.soundHistory.push({ kind, strength, time: this.time,
        muffle: sample.blowdownMuffle, toneHz: kind === 'afterfire' ? sample.afterfireHz : undefined });
    }
    while (this.soundHistory.length && this.soundHistory[0].time < this.time - 0.18) this.soundHistory.shift();
  }

  recordCompletedCycle() {
    if (this.cycleIndex === 0) return;
    const samples = this.cycle.samples;
    let fuelMg = 0, pressureKPa = 0;
    for (const p of samples) {
      fuelMg = Math.max(fuelMg, p.exhaustFuelMg);
      pressureKPa = Math.max(pressureKPa, p.exhaustPressurePa / 1000);
    }
    this.lastExhaustPoint = { x: fuelMg, y: pressureKPa };
    // Display resolution only. Every completed cycle, including misses, counts.
    const bin = Math.round(fuelMg / 0.25);
    const group = this.exhaustCurve.get(bin) ?? { count: 0, x: 0, y: 0, peak: 0 };
    group.count++;
    group.x += (fuelMg - group.x) / group.count;
    group.y += (pressureKPa - group.y) / group.count;
    group.peak = Math.max(group.peak, pressureKPa);
    this.exhaustCurve.set(bin, group);
    if (this.currentAutoEvent?.result === 'Fired') {
      const points = samples.map(p => ({ x: p.angle, y: p.autoPowerKW }));
      this.currentAutoEvent.workJ = this.cycle.work;
      this.currentAutoEvent.indicatedKW = this.cycle.work / (1000 * (this.time - this.cycleStartedAt));
      this.lastAutoCycle = { ...this.currentAutoEvent, points };
    }
  }

  recordTemperatures() {
    const sample = this.physicalSample;
    this.thermalTrace.push({ time: this.time, block: sample.blockTemp, head: sample.headTemp,
      piston: sample.pistonTemp, coolant: this.settings.coolantTemp });
    if (this.thermalTrace[0].time < this.time - 121) this.thermalTrace.shift();
  }

  readings() {
    const moving = this.rpm > 0;
    const angularSpeed = this.rpm * RAD_PER_RPM;
    const frequency = this.rpm / 120;
    const cycle = this.cycle;
    const discharge = this.lastDischargeCycle;
    const physical = this.physicalSample;
    const runner = cycle.checkpoints[this.physicalIndex];
    const brakeTorque = moving ? this.shaftTorque : 0;
    const brakePower = brakeTorque * angularSpeed;
    // Flows and work are per cylinder in the cycle; the engine has `cylinders` of them.
    const cylinders = this.cylinders;
    const engineFrequency = frequency * cylinders;
    const fuel = moving ? this.engineSum('admittedFuel') * frequency : 0;
    const exhaustFlow = moving && discharge ? Math.max(0, this.engineSum('netExhaust', true) * frequency) : 0;
    const canSampleExhaust = exhaustFlow > 0.00002 * cylinders;
    return {
      time: this.time,
      wallFilmMass: physical.wallFilm * 1e6, plugFilmMass: physical.plugFilm * 1e6,
      plugWetness: 100 * clamp(physical.plugFilm / PLUG_FOULING_MASS, 0, 1),
      plugTemperature: physical.tipTemp, plugFouled: Boolean(physical.plugFouled),
      pistonTemperature: physical.pistonTemp, chamberTemperature: physical.headTemp,
      blockTemperature: physical.blockTemp, blockHeatCapacity: this.settings.blockMass * this.settings.blockSpecificHeat / 1000,
      coolantTemperature: this.settings.coolantTemp, inletTemperature: this.settings.ambientTemp,
      knockCount: this.lastCombustion.knock.count, preignitionCount: this.lastCombustion.auto.count,
      autoAttempts: this.autoAttempts, autoMisses: this.autoMisses,
      autoQuenchPercent: this.lastQuenchProbability === null ? null : 100 * this.lastQuenchProbability,
      autoPeakKW: this.lastAutoCycle?.peakKW ?? null, autoEnergyJ: this.lastAutoCycle?.energyJ ?? null,
      autoWorkJ: this.lastAutoCycle?.workJ ?? null, autoIndicatedKW: this.lastAutoCycle?.indicatedKW ?? null,
      exhaustPulseKPa: physical.exhaustPressurePa / 1000, cycleExhaustPeakKPa: this.lastExhaustPoint?.y ?? null,
      backfireCount: this.lastCombustion.backfire.count, afterfireCount: this.lastCombustion.afterfire.count,
      knockIntegral: physical.induction, pipeTemperature: physical.pipeWallTemp - 273.15,
      hotSpotTemperature: physical.hotSpotTemp, depositTemperature: physical.depositTemp, plenumGasTemperature: physical.plenumTemp - 273.15,
      headerGasTemperature: physical.runnerTemp - 273.15,
      outletGasTemperature: physical.outletTemp - 273.15,
      headerFuelMass: runner.header.gas.fuel * 1e6, tailpipeFuelMass: runner.tail.gas.fuel * 1e6,
      headerProducts: physical.headerProducts * 100, outletProducts: physical.runnerProducts * 100,
      skirtClearance: physical.skirtClearance * 1e6, skirtOffset: physical.skirtOffset * 1e6,
      pistonSideForce: moving ? physical.sideForce : 0,
      intakePortBurned: moving && discharge ? discharge.intakePortBurned * 1e6 : 0,
      exhaustPortBurned: moving && discharge ? discharge.exhaustPortBurned * 1e6 : 0,
      plumeBurned: moving && discharge ? discharge.plumeBurned * 1e6 : 0,
      pushTorque: this.pushTorque,
      rpm: moving ? this.meanRpm : 0, instantRpm: this.rpm, speedRipple: this.speedRipple,
      instantTorque: this.instantTorque, mountAngle: this.roll / DEG, dynoDemand: this.dynoDemand,
      instantFriction: this.instantFriction, shaftEnergy: 0.5 * this.settings.inertia * angularSpeed ** 2,
      compressionWork: moving && discharge ? discharge.compressionWork : null,
      expansionWork: moving && discharge ? discharge.expansionWork : null,
      pumpingLoss: moving && discharge ? -this.engineSum('pumpWork', true) / (4 * Math.PI) : null,
      overrunTorque: moving && discharge ? Math.max(0, this.frictionTorque - this.engineSum('work', true) / (4 * Math.PI)) : null,
      freshAirFlow: moving ? this.engineSum('freshAir') * frequency * 1000 : 0, idleAirFlow: moving ? this.engineSum('idleAir') * frequency * 1000 : 0,
      brakeTorque,
      brakePower: brakePower / 1000,
      map: moving ? cycle.map / 1000 : this.settings.ambientPressure,
      backPressure: this.settings.ambientPressure + this.settings.backPressure,
      dynoTorque: this.dynoTorque,
      dynoPower: this.dynoTorque * angularSpeed / 1000,
      cylinders,
      vehicleSpeed: this.vehicle ? this.vehicle.speed * 3.6 : null,
      gear: this.vehicle ? this.settings.gear : null,
      clutchTorque: this.roadMode ? this.vehicle.clutchTorque : null,
      clutchSlip: this.roadMode ? this.vehicle.slip / RAD_PER_RPM : null,
      wheelPower: this.roadMode ? this.vehicle.clutchTorque * this.rpm * RAD_PER_RPM * this.vehicle.spec.drivetrainEfficiency / 1000 : null,
      roadLoad: this.roadMode ? this.vehicle.roadForce : null,
      tripDistance: this.vehicle ? this.vehicle.distance / 1000 : null,
      sparkAdvance: this.sparkAdvance, distributorAdvance: this.distributorAdvance,
      vacuumAdvance: this.hasAdvanceCurve && this.settings.advanceCurve ? this.vacuumUnit.degrees : 0,
      vacuumSignal: this.vacuumUnit.signal,
      chokeClosure: 100 * this.chokeClosure, chokeCoilTemperature: this.hasChoke ? this.autoChoke.coil : null,
      starterTorque: this.starterTorque,
      indicatedTorque: moving ? this.engineWork / (4 * Math.PI) : 0,
      indicatedPower: moving ? this.engineWork * frequency / 1000 : 0,
      frictionTorque: moving ? this.frictionTorque : 0,
      imep: moving ? this.shaftWork / cycle.geometry.swept / 1e5 : null,
      bmep: moving ? brakeTorque * 4 * Math.PI / cycle.geometry.totalSwept / 1e5 : null,
      pmep: moving ? cycle.pumpWork / cycle.geometry.swept / 1e5 : null,
      bsfc: fuel > 0 && brakePower > 50 ? fuel * 3.6e9 / brakePower : null,
      efficiency: fuel > 0 && brakePower > 0 ? 100 * brakePower / (fuel * LHV) : null,
      meanPistonSpeed: 2 * cycle.geometry.stroke * this.rpm / 60,
      airFlow: moving ? Math.max(0, this.engineSum('intakeMass') * frequency * 1000) : 0,
      fuelFlow: fuel * 3600,
      exhaustFlow: exhaustFlow * 1000,
      peakPressure: moving ? cycle.peakPressure / 1e5 : null,
      peakTemp: moving ? cycle.peakTemp - 273.15 : null,
      charge: moving ? cycle.airAtSpark * 1e6 : null,
      fuelPerCycle: moving ? cycle.fuelAtSpark * 1e6 : null,
      fuelBurnedPerCycle: moving ? cycle.burnedFuel * 1e6 : 0,
      rawExhaustFuel: canSampleExhaust ? discharge.rawExhaustFuel * 1e6 : null,
      reactedPercent: moving && cycle.fuelAtSpark > 1e-12 ? 100 * cycle.burnedFuel / cycle.fuelAtSpark : null,
      ve: moving ? cycle.volumetricEfficiency * 100 : null,
      lambda: moving ? cycle.actualLambda : null,
      burnDuration: this.firing ? cycle.burnDuration : null,
      firingRate: this.firedCycles.length ? engineFrequency * this.firedCycles.reduce((a, b) => a + b) / this.firedCycles.length : 0,
      exhaustTemp: canSampleExhaust && discharge.exhaustTemperature !== null ? discharge.exhaustTemperature - 273.15 : null,
      co2: canSampleExhaust ? discharge.exhaust.co2 : null,
      co: canSampleExhaust ? discharge.exhaust.co : null,
      o2: canSampleExhaust ? discharge.exhaust.o2 : null,
      hc: canSampleExhaust ? discharge.exhaust.hc : null,
      nox: canSampleExhaust ? discharge.exhaust.nox : null,
    };
  }
}
