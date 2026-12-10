// Temperatures are °C, thermal capacities J/K, conductances W/K. The three
// nodes represent the head fire deck, piston crown and jacketed block.
export const ALUMINUM_SPECIFIC_HEAT = 900;

// The block's outer surface loses heat to the room by free convection and
// radiation. Exposed area per cylinder for the 72 mm reference bore, m², and
// the emissivity of an oxidized or painted casting are estimates.
const SURFACE_AREA = 0.2;
const EMISSIVITY = 0.8;
const STEFAN_BOLTZMANN = 5.67e-8;

// Surface heat-transfer coefficient to still room air, W/(m²·K): turbulent free
// convection from a vertical surface, h = 1.31 ΔT^⅓ (McAdams), plus linearized
// grey-body radiation to surroundings at the room temperature.
export function surfaceCoefficient(surface, room) {
  const ts = surface + 273.15, ta = room + 273.15;
  const convection = 1.31 * Math.cbrt(Math.abs(surface - room));
  const radiation = EMISSIVITY * STEFAN_BOLTZMANN * (ts * ts + ta * ta) * (ts + ta);
  return convection + radiation;
}

export class ChamberMetal {
  // blockMass is this cylinder's share of the block; specificHeat in J/(kg·K).
  constructor(bore, blockMass, initial, state, specificHeat = ALUMINUM_SPECIFIC_HEAT) {
    this.head = state?.head ?? initial;
    this.piston = state?.piston ?? initial;
    this.block = state?.block ?? initial;
    this.hotSpot = state?.hotSpot ?? this.head;
    this.deposit = state?.deposit ?? this.head;
    this.blockCapacity = blockMass * specificHeat;
    this.areaScale = (bore / 0.072) ** 2;
    // Outside air around the engine, °C. Set from the bench settings.
    this.outside = initial;
    this.surfaceLoss = 0;
  }

  advance(dt, coolant, headHeat = 0, pistonHeat = 0) {
    const scale = this.areaScale;
    const rings = 5.3 * scale * (this.piston - this.block) * dt;
    const deck = 18 * scale * (this.head - this.block) * dt;
    const headJacket = 7 * scale * (this.head - coolant) * dt;
    const blockJacket = 34 * scale * (this.block - coolant) * dt;
    this.head += (headHeat - deck - headJacket) / (680 * scale);
    this.piston += (pistonHeat - rings) / (165 * scale);
    this.block += (rings + deck - blockJacket) / this.blockCapacity;
    // Relax toward the room exponentially so long soaks never overshoot it.
    const conductance = surfaceCoefficient(this.block, this.outside) * SURFACE_AREA * scale;
    const toRoom = (this.block - this.outside) * -Math.expm1(-conductance * dt / this.blockCapacity);
    this.block -= toRoom;
    this.surfaceLoss = dt > 0 ? toRoom * this.blockCapacity / dt : 0;
  }

  heatSpot(dt, setpoint, heatJ = 0, gasK = 273.15 + this.head) {
    // Combustion heats a small, poorly conducting deposit. A separate bench
    // heater lets the operator impose a fault while the natural surface cools.
    const surfaceK = this.deposit + 273.15, headK = this.head + 273.15;
    const coolingRate = 1 / 15 + 2.8e-12 * (surfaceK + headK) * (surfaceK ** 2 + headK ** 2);
    const flameGradient = Math.max(0, Math.min(1, (gasK - surfaceK) / Math.max(1, gasK - headK)));
    this.deposit += (this.head - this.deposit) * -Math.expm1(-dt * coolingRate) + 0.0065 * heatJ * flameGradient;
    const target = Math.max(this.head, setpoint);
    this.hotSpot += (target - this.hotSpot) * -Math.expm1(-dt / (setpoint > this.head ? 13 : 7));
  }
}
