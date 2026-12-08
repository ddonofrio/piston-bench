// Temperatures are °C, thermal capacities J/K, conductances W/K. The three
// nodes represent the head fire deck, piston crown and jacketed block.
export const ALUMINUM_SPECIFIC_HEAT = 900;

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
