export const GAS_CONSTANT = 287;
export const GAMMA = 1.34;
export const CV = GAS_CONSTANT / (GAMMA - 1);
export const CP = CV + GAS_CONSTANT;
export const LHV = 43e6;

// All inventories are in kg. reactedFuel and coFuel trace the original fuel mass
// in the products. They are already included in mass, never additional mass.
export class GasCharge {
  constructor(mass = 0) {
    this.mass = mass;
    this.air = mass;
    this.fuel = 0;
    this.reactedFuel = 0;
    this.coFuel = 0;
  }

  get productFraction() {
    return this.reactedFuel > 0 ? Math.max(0, 1 - (this.air + this.fuel) / this.mass) : 0;
  }

  get fuelFraction() {
    return this.mass > 0 ? this.fuel / this.mass : 0;
  }

  addFrom(donor, amount) {
    if (amount <= 0) return;
    const share = amount / donor.mass;
    this.mass += amount;
    this.air += donor.air * share;
    this.fuel += donor.fuel * share;
    this.reactedFuel += donor.reactedFuel * share;
    this.coFuel += donor.coFuel * share;
  }

  remove(amount) {
    const keep = Math.max(0, 1 - amount / this.mass);
    this.mass -= amount;
    this.air *= keep;
    this.fuel *= keep;
    this.reactedFuel *= keep;
    this.coFuel *= keep;
  }

  transferTo(receiver, amount) {
    receiver.addFrom(this, amount);
    this.remove(amount);
  }

  burn(requestedFuel, airPerFuel, coShare) {
    const reacted = Math.min(requestedFuel, this.fuel, this.air / airPerFuel);
    this.fuel -= reacted;
    this.air = Math.max(0, this.air - reacted * airPerFuel);
    this.reactedFuel += reacted;
    this.coFuel += reacted * coShare;
    return reacted;
  }

  copy() {
    const copy = new GasCharge(this.mass);
    copy.air = this.air;
    copy.fuel = this.fuel;
    copy.reactedFuel = this.reactedFuel;
    copy.coFuel = this.coFuel;
    return copy;
  }
}
