import { CP, GAMMA, GAS_CONSTANT, GasCharge, LHV } from './gas.js';
import { canPropagate } from './secondary-combustion.js';
import { STOICHIOMETRIC_AFR } from './settings.js';

// The unburned side of a late flame reaches the port before its contents mix
// with the whole runner. Only fuel and oxygen in this outgoing parcel can react.
export function burnExhaustJet(parcel, residence, flameFraction) {
  const consumed = -Math.expm1(-residence / 0.0025);
  return parcel.burn(parcel.fuel * flameFraction * consumed, STOICHIOMETRIC_AFR, 0);
}

// Vented ideal-gas control volume, with an outgoing-wave boundary at the lip.
// dp/dt + (A*c/V)*p = (gamma-1)*Qdot/V. Integrate exactly at constant Qdot.
export function exhaustPressureStep(previous, heatJ, dt, volume, area, soundSpeed) {
  const vent = area * soundSpeed;
  const source = (GAMMA - 1) * heatJ / (dt * vent);
  return previous + (source - previous) * -Math.expm1(-dt * vent / volume);
}

export class ExhaustPressurePulse {
  constructor(state) {
    this.pipe = state?.pipe ?? 0;
    this.jet = state?.jet ?? 0;
    this.peak = state?.peak ?? 0;
    this.emitted = state?.emitted ?? false;
    this.resonance = state?.resonance ?? 0;
  }

  get pressure() { return this.pipe + this.jet; }

  advance(dt, pipeFuel, jetFuel, volume, area, diameter, pipeK, jetK) {
    const previous = this.pressure;
    const c = Math.sqrt(GAMMA * GAS_CONSTANT * pipeK);
    this.pipe = exhaustPressureStep(this.pipe, 0.8 * LHV * pipeFuel, dt, volume, area, c);
    // The outlet mixing region extends one diameter. Sound also escapes
    // through its cylindrical sides and end, a total radiating area of 5A.
    const jetSpeed = Math.sqrt(GAMMA * GAS_CONSTANT * jetK);
    this.jet = exhaustPressureStep(this.jet, 0.8 * LHV * jetFuel, dt, area * diameter, 5 * area, jetSpeed);
    this.resonance = c / (4 * (volume / area + 0.3 * diameter));
    const pressure = this.pressure;
    if (pressure < Math.max(4, 0.045 * this.peak)) {
      this.peak = 0;
      this.emitted = false;
    }
    if (pressure > previous) this.peak = Math.max(this.peak, pressure);
    // Only the event counter and audio transducer need a detection floor (20 Pa).
    // The pressure trace retains all points, including sub-threshold reactions.
    if (this.emitted || this.peak < 20 || pressure >= 0.88 * this.peak) return 0;
    this.emitted = true;
    return Math.sqrt(this.peak / (this.peak + 1000));
  }
}

// Two stirred volumes in series. The same displaced mass crosses both sections
// in either direction. A section retains species, enthalpy and short-lived flame kernels.
export class ExhaustSection {
  constructor(mass, temperature, state) {
    this.gas = state?.gas.copy() ?? new GasCharge(mass);
    this.temp = state?.temp ?? temperature;
    this.wall = state?.wall ?? temperature;
    this.kernels = state?.kernels ?? 0;
    this.induction = state?.induction ?? 0;
    this.light = state?.light ?? 0;
  }

  copy() { return new ExhaustSection(0, 0, this); }

  exchange(source, amount, temp, kernels) {
    const mixed = -Math.expm1(-amount / this.gas.mass);
    const retained = this.gas.mass * mixed;
    const oldShare = retained / amount;
    const gas = new GasCharge();
    gas.addFrom(this.gas, retained);
    gas.addFrom(source, amount - retained);
    const discharge = { gas, temp: temp + oldShare * (this.temp - temp),
      kernels: kernels + oldShare * (this.kernels - kernels) };
    this.gas.remove(retained);
    this.gas.addFrom(source, retained);
    this.temp += (temp - this.temp) * mixed;
    this.kernels += (kernels - this.kernels) * mixed;
    this.induction *= 1 - mixed;
    return discharge;
  }

  react(dt) {
    this.kernels *= Math.exp(-dt / 0.0035);
    const flammable = canPropagate(this.gas);
    // A passing raw charge needs time against genuinely hot metal. Gas exchange
    // flushes this exposure. Below the threshold the boundary layer cools again.
    if (flammable && this.wall > 1000 && this.temp > 625) {
      const boundary = 0.65 * this.wall + 0.35 * this.temp;
      this.induction += dt / (0.055 * Math.exp(14000 * (1 / boundary - 1 / 1000)));
      if (this.induction >= 1) {
        this.kernels = 1;
        this.induction = 0;
      }
    } else {
      this.induction *= Math.exp(-dt / 0.006);
    }
    const burned = flammable && this.kernels > 0.012
      ? this.gas.burn(this.gas.fuel * -Math.expm1(-dt * this.kernels / 0.0016), STOICHIOMETRIC_AFR, 0) : 0;
    this.light = Math.min(1, burned * LHV / (dt * 16000));
    this.temp += 0.8 * LHV * burned / (this.gas.mass * CP);
    this.cool(dt);
    return burned;
  }

  cool(dt) {
    const room = 295.15;
    const gasCapacity = this.gas.mass * CP;
    const wallCapacity = 45;
    const energy = gasCapacity * (this.temp - this.wall) * -Math.expm1(-dt / 0.085);
    this.temp -= energy / gasCapacity;
    this.wall += energy / wallCapacity;
    const loss = 0.14 + 1.4e-10 * (this.wall + room) * (this.wall ** 2 + room ** 2);
    this.wall += (room - this.wall) * -Math.expm1(-dt * loss / wallCapacity);
  }
}

// The core retains pipe gas while the outer shear layer entrains room air.
// Both are downstream of the analyser and can consume only discharged fuel.
export function burnOutletJet(discharge, roomAir, speed, diameter) {
  if (discharge.kernels < 0.006) return 0;
  const core = discharge.gas;
  const edge = new GasCharge();
  core.transferTo(edge, 0.45 * core.mass);
  edge.addFrom(roomAir, 0.18 * edge.mass);
  const residence = diameter / Math.max(3, speed);
  const fraction = -Math.expm1(-discharge.kernels * residence / 0.0016);
  let burned = 0;
  for (const parcel of [core, edge]) {
    if (canPropagate(parcel)) burned += parcel.burn(parcel.fuel * fraction, STOICHIOMETRIC_AFR, 0);
  }
  return burned;
}
