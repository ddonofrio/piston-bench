// Carburetor choke. The plate enriches the mixture by restricting air above
// the fuel jets, and its fast-idle cam holds the throttle partly open. An
// automatic choke is driven by a bimetal coil warmed by the engine and an
// electric heater; once the engine runs, a vacuum break pulls the plate
// partly open. A preset without a `carburetor.choke` table has no choke.
const unit = value => Math.max(0, Math.min(1, value));

export class AutoChoke {
  constructor(spec, temperature) {
    this.spec = spec;
    this.coil = temperature;
  }

  // engineTemp is the block temperature in °C; heated is the heater circuit.
  advance(dt, engineTemp, heated) {
    if (!this.spec) return;
    const target = engineTemp + (heated ? this.spec.heaterRiseC : 0);
    this.coil += (target - this.coil) * -Math.expm1(-dt / this.spec.coilTimeS);
  }

  // Plate closure from 0 (open) to 1 (closed) for the current coil temperature.
  closure(running) {
    if (!this.spec) return 0;
    const { closedBelowC, openAboveC, pullOff } = this.spec;
    const closed = unit((openAboveC - this.coil) / (openAboveC - closedBelowC));
    return running ? Math.min(closed, 1 - pullOff) : closed;
  }
}

// Fuel factor and throttle the engine actually receives for a plate closure.
// The extra fuel is drawn through the restricted venturi at high jet vacuum,
// so it arrives finely atomized: it scales metering, not the operator's
// mixture setting that the wall-film model reads.
export function chokedIntake(spec, closure, throttle) {
  if (!spec || closure <= 0) return { chokeFactor: 1, throttle };
  return {
    chokeFactor: 1 - spec.enrichment * closure,
    throttle: Math.max(throttle, spec.fastIdleThrottle * closure),
  };
}
