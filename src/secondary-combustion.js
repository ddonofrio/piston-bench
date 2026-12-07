import { STOICHIOMETRIC_AFR } from './settings.js';
import { CP, GAS_CONSTANT } from './gas.js';

// Metghalchi–Keck, indolene reference fit. Limit the correlation to its
// measured conditions. Diffusion competes with growth at the hot kernel.
export function kernelQuenchProbability(pressure, temperature, lambda, products, wetness, radius) {
  const phi = Math.min(1.5, Math.max(0.8, 1 / lambda));
  const flameK = Math.min(700, Math.max(350, temperature));
  const atm = Math.min(50, Math.max(1, pressure / 101325));
  const referenceSpeed = 0.2758 - 0.7834 * (phi - 1.13) ** 2;
  const laminarSpeed = referenceSpeed * (flameK / 298) ** (2.18 - 0.8 * (phi - 1)) * atm ** (-0.16 + 0.22 * (phi - 1));
  const growthSpeed = laminarSpeed * Math.max(0, 1 - 2.5 * products) * (1 - 0.75 * wetness);
  if (growthSpeed <= 0) return 1;
  const density = pressure / (GAS_CONSTANT * temperature);
  const diffusivity = 0.026 * (temperature / 300) ** 0.8 / (density * CP);
  // Spherical heat loss gives a decay rate of 3*alpha/r² during r/S growth.
  return -Math.expm1(-3 * diffusivity / (radius * growthSpeed));
}

// Douaud–Eyzat induction delay, with RON as the surrogate octane number.
// The correlation uses kelvin, absolute atmospheres and milliseconds.
export function ignitionDelay(octane, pressure, temperature) {
  return 0.01768 * (octane / 100) ** 3.402 * (pressure / 101325) ** -1.7 * Math.exp(3800 / temperature);
}

export function canPropagate(gas) {
  if (gas.fuel < 1e-10 || gas.air + gas.fuel < 0.13 * gas.mass) return false;
  const lambda = gas.air / (STOICHIOMETRIC_AFR * gas.fuel);
  return lambda > 0.60 && lambda < 1.65;
}

export function burnIntakeBackflow(gas, dt, flame) {
  if (!flame || !canPropagate(gas)) return 0;
  return gas.burn(gas.fuel * -Math.expm1(-dt / 0.0025), STOICHIOMETRIC_AFR, 0);
}
