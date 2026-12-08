// Liquid inventories are kg. The effective wet-fouling threshold and transfer
// coefficients describe this generic plug and gasoline blend, not a factory calibration.
export const PLUG_FOULING_MASS = 1.5e-6;
const unit = value => Math.max(0, Math.min(1, value));

export class FuelFilm {
  constructor(ambientTemp, state) {
    this.wall = state?.wall ?? 0;
    this.plug = state?.plug ?? 0;
    this.tipTemp = state?.tipTemp ?? ambientTemp;
    this.fouled = state?.fouled ?? false;
  }

  get mass() { return this.wall + this.plug; }
  get wetness() { return unit(this.plug / PLUG_FOULING_MASS); }

  dry() {
    const removed = this.mass;
    this.wall = 0;
    this.plug = 0;
    this.fouled = false;
    return removed;
  }

  // plugExposure scales the plug's share of the liquid. Wetted chamber area
  // grows with bore² while the plug stays the same size.
  deposit(injectedFuel, wallTemp, inletTemp, rpm, lambda, plugExposure = 1) {
    const slow = unit((2300 - rpm) / 1700);
    const coldWall = unit((135 - wallTemp) / 110);
    const rich = unit((1 - lambda) / 0.32);
    const coldAir = unit((40 - inletTemp) / 45);
    const fraction = 0.002 + slow * (0.10 + 0.16 * coldWall + 0.035 * coldAir) +
      rich * (0.055 + 0.14 * slow + 0.10 * coldWall);
    const liquid = injectedFuel * fraction;
    const plugShare = plugExposure * (0.008 + 0.040 * slow + 0.022 * rich) * unit((200 - this.tipTemp) / 115);
    const onPlug = liquid * plugShare;
    this.wall += liquid - onPlug;
    this.plug += onPlug;
    return liquid;
  }

  evaporate(dt, wallTemp, airTurnover, burnedShare, heatJ) {
    this.tipTemp += (wallTemp - this.tipTemp) * -Math.expm1(-dt / 20) + heatJ * 0.0016;
    const wallRate = 0.07 + 1.55 * unit((wallTemp - 15) / 135) ** 2;
    const plugRate = 0.025 + 3.2 * unit((this.tipTemp - 20) / 220) ** 2;
    const wallVapor = this.wall * -Math.expm1(-wallRate * dt - 0.030 * airTurnover - 0.22 * burnedShare);
    const plugVapor = this.plug * -Math.expm1(-plugRate * dt - 0.014 * airTurnover - 0.50 * burnedShare);
    this.wall -= wallVapor;
    this.plug -= plugVapor;
    if (this.plug >= PLUG_FOULING_MASS) this.fouled = true;
    return wallVapor + plugVapor;
  }

  canSpark(command, variation) {
    // A wet insulator can misfire before the severe service fault is latched.
    const missProbability = unit((this.wetness - 0.42) / 0.58);
    return command && !this.fouled && (variation + 1) / 2 >= missProbability;
  }
}
