export const STOICHIOMETRIC_AFR = 14.7;
export const DYNO_STOP_TORQUE = 25;
export const DYNO_FULL_TORQUE = 100;

export const settingSpecs = {
  throttle: { label: 'Throttle opening', unit: '%', min: 0, max: 100, step: 1, initial: 38 },
  idleBypass: { label: 'Idle air bypass area', unit: 'mm²', min: 0, max: 8, step: 0.1, initial: 0 },
  lambda: { label: 'Mixture (lambda)', unit: 'λ', min: 0.65, max: 1.65, step: 0.01, initial: 1 },
  advance: { label: 'Spark timing', unit: '°', min: -360, max: 360, step: 1, initial: 22 },
  octane: { label: 'Fuel octane', unit: 'RON', min: 60, max: 110, step: 1, initial: 95 },
  intakeLift: { label: 'Maximum lift', unit: 'mm', min: 0, max: 10, step: 0.1, initial: 7 },
  intakeOpen: { label: 'Intake valve opens', unit: '° BTDC', min: 0, max: 50, step: 1, initial: 12 },
  intakeClose: { label: 'Intake valve closes', unit: '° ABDC', min: 0, max: 80, step: 1, initial: 38 },
  exhaustLift: { label: 'Maximum lift', unit: 'mm', min: 0, max: 10, step: 0.1, initial: 6.5 },
  exhaustOpen: { label: 'Exhaust valve opens', unit: '° BBDC', min: 0, max: 80, step: 1, initial: 42 },
  exhaustClose: { label: 'Exhaust valve closes', unit: '° ATDC', min: 0, max: 50, step: 1, initial: 12 },
  backPressure: { label: 'Exhaust back pressure', unit: 'kPa(g)', min: 0, max: 75, step: 1, initial: 4 },
  dynoSpeed: { label: 'Dyno speed setpoint', unit: 'rpm', min: 0, max: 8500, step: 50, initial: 3000 },
  dynoTorque: { label: 'Dyno brake load', unit: 'N·m', min: 0, max: DYNO_FULL_TORQUE, step: 0.1, initial: 4 },
  dynoLimit: { label: 'Speed-control torque limit', unit: 'N·m', min: 0, max: DYNO_FULL_TORQUE, step: 0.5, initial: 22 },
  starterTorque: { label: 'Starter stall torque', unit: 'N·m', min: 0, max: 60, step: 0.1, initial: 36 },
  starterSpeed: { label: 'Starter no-load speed', unit: 'rpm', min: 250, max: 1200, step: 10, initial: 480 },
  starterRise: { label: 'Starter torque rise time', unit: 'ms', min: 30, max: 300, step: 5, initial: 200 },
  bore: { label: 'Cylinder bore', unit: 'mm', min: 50, max: 95, step: 0.1, initial: 72 },
  stroke: { label: 'Piston stroke', unit: 'mm', min: 40, max: 85, step: 0.1, initial: 61.4 },
  compression: { label: 'Compression ratio', unit: ':1', min: 6, max: 14, step: 0.1, initial: 9.5 },
  rodRatio: { label: 'Rod-length / stroke', unit: ':1', min: 1.4, max: 2.4, step: 0.05, initial: 1.8 },
  skirtClearance: { label: 'Cold diametral skirt clearance', unit: 'µm', min: 20, max: 140, step: 1, initial: 65 },
  inertia: { label: 'Flywheel and coupling inertia', unit: 'kg·m²', min: 0.015, max: 0.35, step: 0.001, initial: 0.070 },
  blockInertia: { label: 'Block roll inertia', unit: 'kg·m²', min: 0.08, max: 1.5, step: 0.01, initial: 0.28 },
  mountStiffness: { label: 'Mount roll stiffness', unit: 'N·m/°', min: 4, max: 48, step: 0.5, initial: 14 },
  mountDamping: { label: 'Mount roll damping', unit: 'N·m·s/rad', min: 1, max: 28, step: 0.5, initial: 5.5 },
  ambientPressure: { label: 'Ambient pressure', unit: 'kPa(a)', min: 70, max: 115, step: 0.1, initial: 101.3 },
  ambientTemp: { label: 'Intake air temperature', unit: '°C', min: -50, max: 150, step: 1, initial: 22 },
  coolantTemp: { label: 'Coolant inlet temperature', unit: '°C', min: -40, max: 210, step: 1, initial: 85 },
  blockMass: { label: 'Effective block mass', unit: 'kg', min: 2, max: 20, step: 0.1, initial: 6 },
  hotSpotTemp: { label: 'Hot spot heater setpoint', unit: '°C', min: 0, max: 1100, step: 5, initial: 0 },
  kernelRadius: { label: 'Initial thermal kernel radius', unit: 'mm', min: 0.25, max: 2, step: 0.05, initial: 0.9 },
  revLimit: { label: 'Rev limiter', unit: 'rpm', min: 3000, max: 9000, step: 50, initial: 7500 },
};

export function defaultSettings() {
  return {
    ...Object.fromEntries(Object.entries(settingSpecs).map(([name, spec]) => [name, spec.initial])),
    ignition: true,
    fuel: true,
    revLimiterEnabled: true,
    dynoMode: 'speed',
    dynoStop: true,
  };
}
