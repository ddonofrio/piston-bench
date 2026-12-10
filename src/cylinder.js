import { calculateCycle, wrapAngle } from './cycle.js';
import { FuelFilm } from './fuel-film.js';
import { ChamberMetal } from './thermal.js';

const CRANK_DEGREES = 720;

// Cylinder-variation seeds are spaced far apart so that no two cylinders
// share a combustion history.
const SEED_SPACING = 100003;

// A starting state for one cylinder: a motored cycle from metal soaked at the
// outside air temperature.
export function coldCylinderState(settings, cylinders, metalTemp = settings.outsideTemp ?? 22) {
  const state = calculateCycle(settings, 280, false, false).endState;
  state.film = new FuelFilm(settings.ambientTemp);
  state.metal = new ChamberMetal(settings.bore / 1000, settings.blockMass / cylinders, metalTemp,
    undefined, settings.blockSpecificHeat);
  return state;
}

// One of cylinders 2…N. Each carries its own gas, film, metal, exhaust and
// combustion history and runs one firing interval behind the previous one.
// The bench drives cylinder 1 itself, with the cutaway, replay of the
// displayed angle and the full set of event logs.
export class CylinderUnit {
  constructor(number, cylinders, settings) {
    this.number = number;
    this.offset = (number - 1) * CRANK_DEGREES / cylinders;
    this.cycleIndex = (number - 1) * SEED_SPACING;
    this.cycleStart = coldCylinderState(settings, cylinders);
    this.cycle = null;
    this.lastCycle = null;
    this.fuelSchedule = { start: false, changes: [] };
    this.sparkDelivered = null;
  }

  localAngle(crankAngle) { return wrapAngle(crankAngle - this.offset); }

  physicalIndex(crankAngle) {
    return Math.floor(this.localAngle(crankAngle) * (this.cycle.samples.length - 1) / CRANK_DEGREES);
  }

  // Recompute this cylinder's cycle from its last physically reached grid point.
  evaluate(settings, rpm, spark, fuel, crankAngle, { newCycle = false, clean = false, leakTime = 0, soakTime = 0 } = {}) {
    const local = this.localAngle(crankAngle);
    const changes = this.fuelSchedule.changes;
    if (fuel !== (changes.at(-1)?.on ?? this.fuelSchedule.start)) {
      if (changes.at(-1)?.angle === local) changes.pop();
      changes.push({ angle: local, on: fuel });
    }
    const previous = newCycle || !this.cycle ? null : this.cycle;
    const replay = { previous, index: previous ? this.physicalIndex(crankAngle) : 0, clean, leakTime, soakTime };
    this.cycle = calculateCycle(settings, rpm, spark, this.fuelSchedule, this.cycleStart, this.cycleIndex, replay);
  }

  // Close the finished cycle and start the next one from its end state.
  rollOver(fuelOn) {
    this.lastCycle = this.cycle;
    this.cycleStart = this.cycle.endState;
    this.fuelSchedule = { start: fuelOn, changes: [] };
    this.cycleIndex++;
    this.sparkDelivered = null;
  }
}
