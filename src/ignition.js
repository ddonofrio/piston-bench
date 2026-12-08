// Distributor spark advance. Curves are degrees of crank advance added to the
// static timing that the operator sets on the bench. A preset without an
// `ignition` table has fixed timing.

// Piecewise-linear lookup in [[x, y], ...] sorted by x, clamped at both ends.
export function interpolate(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [x1, y1] = table[i];
    if (x <= x1) {
      const [x0, y0] = table[i - 1];
      return y0 + (y1 - y0) * (x - x0) / (x1 - x0);
    }
  }
  return table.at(-1)[1];
}

export function centrifugalAdvance(curve, rpm) {
  return curve?.centrifugal ? interpolate(curve.centrifugal, rpm) : 0;
}

// A ported source sits just above the closed throttle plate, so it reads
// almost no vacuum at idle and full manifold vacuum once the plate opens.
export function vacuumSignal(curve, vacuumKPa, throttle) {
  if (!curve?.vacuum) return 0;
  if (!curve.vacuumPorted) return Math.max(0, vacuumKPa);
  const exposure = Math.min(1, Math.max(0, (throttle - 2) / 6));
  return Math.max(0, vacuumKPa) * exposure;
}

// The diaphragm follows its signal through a bleed with a first-order lag.
export class VacuumUnit {
  constructor(curve) {
    this.curve = curve;
    this.signal = 0;
  }

  advance(dt, vacuumKPa, throttle) {
    if (!this.curve?.vacuum) return;
    const target = vacuumSignal(this.curve, vacuumKPa, throttle);
    this.signal += (target - this.signal) * -Math.expm1(-dt / (this.curve.vacuumTimeConstant ?? 0.3));
  }

  get degrees() {
    return this.curve?.vacuum ? interpolate(this.curve.vacuum, this.signal) : 0;
  }
}
