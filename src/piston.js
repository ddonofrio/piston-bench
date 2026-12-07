// Mean bearing, valvetrain and windage torque. Block temperature is used as
// a proxy for bulk oil temperature; ring and skirt loads are resolved by angle.
export function rotatingFriction(geometry, rpm, blockTemp) {
  const meanSpeed = geometry.stroke * rpm / 30;
  const viscosity = Math.max(0.75, Math.min(2.2, Math.exp((85 - blockTemp) / 110)));
  const fmep = (0.46 + 0.043 * viscosity * meanSpeed + 0.0021 * meanSpeed ** 2) * 1e5;
  return fmep * geometry.swept / (4 * Math.PI);
}

export function pistonFriction(geometry, frame, pressureAboveCase, sideThrust) {
  const ringPreload = 18 * geometry.bore / 0.072;
  const gasLoad = Math.PI * geometry.bore * 0.0015 * Math.max(0, pressureAboveCase);
  const slidingForce = ringPreload + 0.065 * gasLoad + 0.032 * Math.abs(sideThrust);
  return slidingForce * Math.abs(frame.volumeDerivative) / geometry.area;
}

// Reduced lateral skirt motion in an iron liner. SI units internally, positive
// displacement toward the right wall in the cutaway.
export class PistonSkirt {
  constructor(geometry, state) {
    this.bore = geometry.bore;
    this.mass = 0.23 * (geometry.bore / 0.072) ** 2 * (geometry.stroke / 0.0614) ** 0.4;
    this.offset = state?.offset ?? 0;
    this.speed = state?.speed ?? 0;
    this.side = state?.side ?? 0;
    this.contact = state?.contact ?? 0;
    this.impact = state?.impact ?? 0;
    this.clearance = state?.clearance ?? 0;
    this.force = state?.force ?? 0;
  }

  advance(dt, frame, netGasForce, rpm, metal, coldClearance) {
    const linerTemp = metal.block + 0.26 * (metal.head - metal.block);
    const skirtTemp = metal.block + 0.12 * (metal.piston - metal.block);
    this.clearance = Math.max(8e-6, coldClearance * 1e-6 + this.bore *
      (11e-6 * (linerTemp - 20) - 17e-6 * (skirtTemp - 20)));
    const limit = this.clearance / 2;
    this.offset = Math.max(-limit, Math.min(limit, this.offset));
    const axialInertia = this.mass * frame.travelCurvature * (rpm * Math.PI / 30) ** 2;
    this.force = -(netGasForce - axialInertia) * frame.rodTangent;
    this.impact *= Math.exp(-dt / 0.0025);
    if (this.contact && this.contact * this.force >= 0) {
      this.offset = this.contact * limit;
      return 0;
    }
    this.contact = 0;

    // Oil resists approach to the liner. Integrate the damped flight and find
    // first contact inside the angular step before removing normal velocity.
    const tau = 0.0007 * Math.min(1.7, (this.clearance / 65e-6) ** 1.5);
    const terminal = this.force * tau / this.mass;
    const delta = this.speed - terminal;
    const positionAt = t => this.offset + terminal * t - delta * tau * Math.expm1(-t / tau);
    const end = positionAt(dt);
    if (Math.abs(end) < limit) {
      this.offset = end;
      this.speed = terminal + delta * Math.exp(-dt / tau);
      return 0;
    }
    const side = Math.sign(end);
    let lo = 0, hi = dt;
    for (let i = 0; i < 10; i++) {
      const mid = (lo + hi) / 2;
      if (side * positionAt(mid) < limit) lo = mid;
      else hi = mid;
    }
    const velocity = terminal + delta * Math.exp(-hi / tau);
    const energy = 0.5 * this.mass * velocity ** 2;
    const strength = -Math.expm1(-energy / 0.025);
    this.offset = side * limit;
    this.speed = 0;
    this.side = side;
    this.contact = side;
    this.impact = strength;
    return strength;
  }
}
