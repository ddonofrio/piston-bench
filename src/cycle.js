import { CP, CV, GAMMA, GAS_CONSTANT, GasCharge, LHV } from './gas.js';
import { burnExhaustJet, burnOutletJet, ExhaustPressurePulse, ExhaustSection } from './exhaust.js';
import { FuelFilm } from './fuel-film.js';
import { pistonFriction, PistonSkirt } from './piston.js';
import { burnIntakeBackflow, canPropagate, ignitionDelay, kernelQuenchProbability } from './secondary-combustion.js';
import { ChamberMetal } from './thermal.js';
import { STOICHIOMETRIC_AFR } from './settings.js';

const NITROGEN_OXYGEN_RATIO = 3.76;
const CRITICAL_RATIO = (2 / (GAMMA + 1)) ** (GAMMA / (GAMMA - 1));
const FLOW_COEFFICIENT = 2 * GAMMA / (GAS_CONSTANT * (GAMMA - 1));
const CRANK_DEGREES = 720;
const ANGLE_STEP = 4;
const SAMPLE_COUNT = CRANK_DEGREES / ANGLE_STEP;
const RADIANS = Math.PI / 180;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const wrapAngle = (angle) => ((angle % CRANK_DEGREES) + CRANK_DEGREES) % CRANK_DEGREES;

export function dimensions(settings) {
  const bore = settings.bore / 1000;
  const stroke = settings.stroke / 1000;
  const area = Math.PI * bore ** 2 / 4;
  const swept = area * stroke;
  const cylinders = Math.max(1, Math.round(settings.cylinders ?? 1));
  return {
    bore, stroke, area, swept, cylinders,
    // Cylinders fire at an even interval. Each call integrates one cylinder;
    // the bench runs one per cylinder, each with its own state.
    totalSwept: swept * cylinders,
    firingInterval: 720 / cylinders,
    clearance: swept / (settings.compression - 1),
    crank: stroke / 2,
    rod: stroke * settings.rodRatio,
    intakeDiameter: (settings.intakeValveDiameter ?? 0.37 * settings.bore) / 1000,
    exhaustDiameter: (settings.exhaustValveDiameter ?? 0.31 * settings.bore) / 1000,
  };
}

function displacement(angle, geometry) {
  const radians = angle * RADIANS;
  const offset = geometry.crank * Math.sin(radians);
  return geometry.crank * (1 - Math.cos(radians)) + geometry.rod -
    Math.sqrt(geometry.rod ** 2 - offset ** 2);
}

function valveLift(angle, open, duration, maximum) {
  const fraction = wrapAngle(angle - open) / duration;
  return fraction < 1 ? maximum * Math.sin(Math.PI * fraction) ** 2 : 0;
}

function valveArea(lift, diameter) {
  return 0.66 * Math.PI * diameter * Math.min(lift / 1000, diameter / 4);
}

// Signed isentropic orifice flow, including the choked-flow limit.
function massFlow(area, pA, tA, pB, tB) {
  if (area === 0 || pA === pB) return 0;
  const forward = pA > pB;
  const upstreamPressure = forward ? pA : pB;
  const downstreamPressure = forward ? pB : pA;
  const upstreamTemp = forward ? tA : tB;
  const ratio = Math.max(CRITICAL_RATIO, downstreamPressure / upstreamPressure);
  const expansion = ratio ** (2 / GAMMA) - ratio ** ((GAMMA + 1) / GAMMA);
  return (forward ? 1 : -1) * area * upstreamPressure * Math.sqrt(FLOW_COEFFICIENT * expansion / upstreamTemp);
}

function smoothstep(low, high, value) {
  const fraction = clamp((value - low) / (high - low), 0, 1);
  return fraction * fraction * (3 - 2 * fraction);
}

// A healthy ring pack has a small effective leakage area. Escape to the
// crankcase carries the cylinder's own composition and enthalpy, both while
// rotating and while the shaft is stopped against a compression stroke.
function ringLeakage(gas, volume, temp, casePressure, area, dt) {
  const pressure = gas.mass * GAS_CONSTANT * temp / volume;
  if (pressure <= casePressure) return { temp, fraction: 0, fuel: 0 };
  const flow = massFlow(area, pressure, temp, casePressure, temp);
  const available = gas.mass * (1 - (casePressure / pressure) ** (1 / GAMMA));
  if (available < 1e-14) return { temp, fraction: 0, fuel: 0 };
  const lost = available * -Math.expm1(-flow * dt / available);
  const fraction = lost / gas.mass;
  const fuel = lost * gas.fuelFraction;
  gas.remove(lost);
  return { temp: temp * (1 - fraction) ** (GAMMA - 1), fraction, fuel };
}

// Dry engine-out composition from the gas actually leaving the exhaust runner.
// CH₂ represents gasoline's elemental ratio. HC is expressed as ppm carbon.
function exhaustAnalysis(gas, peakTemp, quality) {
  const allFuel = gas.fuel + gas.reactedFuel;
  if (allFuel < 1e-14) return { co2: 0, co: 0, o2: 100 / (1 + NITROGEN_OXYGEN_RATIO), hc: 0, nox: 0 };
  const lambda = (gas.mass - allFuel) / (STOICHIOMETRIC_AFR * allFuel);
  const fuelReacted = gas.reactedFuel / allFuel;
  const co = gas.coFuel / allFuel;
  const co2 = fuelReacted - co;
  const hc = gas.fuel / allFuel;
  const oxygenIn = 1.5 * lambda;
  const oxygenOut = Math.max(0, oxygenIn - 1.5 * fuelReacted + co / 2);
  const dryMoles = co2 + co + oxygenOut + oxygenIn * NITROGEN_OXYGEN_RATIO + hc / 8;
  const thermal = clamp((peakTemp - 1500) / 1150, 0, 1.25);
  const noEstimate = 2500 * thermal ** 1.65 * Math.exp(-((lambda - 1.08) ** 2) / 0.033) * quality;
  const no = Math.min(2 * oxygenOut, noEstimate * 1e-6 * dryMoles);
  return { co2: 100 * co2 / dryMoles, co: 100 * co / dryMoles, o2: 100 * (oxygenOut - no / 2) / dryMoles,
    hc: 1e6 * hc / dryMoles, nox: 1e6 * no / dryMoles };
}

function burnFraction(angle, sparkAt, duration) {
  const fraction = clamp((angle - sparkAt) / duration, 0, 1);
  return -Math.expm1(-5 * fraction ** 3) / -Math.expm1(-5);
}

// A repeatable perturbation of early flame development for each firing cycle.
function cycleVariation(index) {
  let bits = Math.imul(index + 1, 0x9e3779b1);
  bits = Math.imul(bits ^ (bits >>> 16), 0x21f0aaad);
  return ((bits ^ (bits >>> 15)) >>> 0) / 0x80000000 - 1;
}

function ignitionCharge(gas, rpm, chargeSpeed, variation, enabled, referenceAirMass, admittedFuel, inletLambda) {
  const fuel = gas.fuel;
  const lambda = fuel > 1e-12 ? gas.air / (fuel * STOICHIOMETRIC_AFR) : null;
  const result = { fuel, lambda, target: 0, airPerFuel: STOICHIOMETRIC_AFR, coShare: 0, quality: 0, duration: 0 };
  if (!enabled || lambda === null) return result;
  // Near the rich limit the mixture at the electrodes varies between cycles.
  // The actual bulk oxygen and fuel inventories still bound every burn.
  const richLimit = 1 - smoothstep(0.66, 0.87, lambda);
  const lightFill = 1 - smoothstep(0.10, 0.34, gas.air / referenceAirMass);
  // On overrun, air drawn back through the exhaust can make the bulk charge
  // leaner than the fresh metered jet which passes the plug.
  const unmixed = lightFill * Math.min(1, admittedFuel / fuel) * (0.47 + 0.28 * variation);
  const kernelLambda = lambda - unmixed * Math.max(0, lambda - inletLambda) + 0.058 * richLimit * variation;
  const bulkLimit = smoothstep(0.65, 0.87, lambda) + 0.025 * richLimit;
  const flammability = Math.min(bulkLimit, smoothstep(0.65, 0.87, kernelLambda)) * (1 - smoothstep(1.20, 1.60, kernelLambda));
  if ((variation + 1) / 2 < 0.40 * richLimit ** 2) return result;
  const dilution = smoothstep(0.13, 0.67, 1 - gas.productFraction);
  const margin = 1 - flammability * dilution;
  // Wall quenching and weak flame development leave some original charge unreacted.
  const quench = 0.005 + 0.018 * gas.productFraction + 0.024 * Math.min(1, Math.abs(lambda - 0.98) * 2);
  const variationLoss = (0.002 + 0.10 * margin) * (1 - variation) / 2;
  // Slow flame development in a lightly filled, residual-diluted cylinder.
  // Its extra physical time can carry the flame into the exhaust stroke at speed.
  const lightLoad = lightFill * smoothstep(0.12, 0.35, gas.productFraction);
  const slowFlame = lightLoad * (0.18 + 0.82 * smoothstep(-0.15, 0.90, variation));
  const quality = flammability * dilution * (1 - quench - variationLoss) * (1 - 0.32 * slowFlame ** 2);
  const reacted = Math.min(quality, 1.5 * lambda);
  if (reacted <= 0) return result;
  const carbonCO = clamp(Math.max(0.002 * reacted, 3 * (reacted - lambda)), 0, reacted);
  const coShare = carbonCO / reacted;
  result.target = reacted * fuel;
  result.coShare = coShare;
  result.airPerFuel = STOICHIOMETRIC_AFR * Math.max(lambda, 1 - coShare / 3);
  result.duration = clamp((67 + 92 * Math.abs(lambda - 0.92) + 0.0015 * rpm - 1.20 * chargeSpeed) *
    (1 + (0.02 + 0.17 * margin) * variation) + 32 * richLimit * (1 - flammability), 30, 165) +
    6 * rpm * (0.0015 * lightLoad + 0.021 * slowFlame ** 2);
  result.quality = quality;
  return result;
}

// Fraction of the bore the throttle exposes at a given pedal position. With
// a closed-plate angle, the pedal turns a butterfly linearly from that angle
// to fully open, and the gap grows as 1 − cos φ / cos φ₀. Without one, a power
// law stands in for the generic bench's throttle.
export function throttleOpening(settings) {
  const pedal = clamp(settings.throttle / 100, 0, 1);
  if (settings.throttleClosedAngle === undefined) return pedal ** 2.6;
  if (pedal >= 1) return 1;
  const closed = settings.throttleClosedAngle * RADIANS;
  const plate = closed + (Math.PI / 2 - closed) * pedal;
  return 1 - Math.cos(plate) / Math.cos(closed);
}

// Kinematics and valve areas depend only on geometry and cam settings, yet
// the bench re-evaluates the cycle many times a second. Keep a few recent
// tables so a speed or throttle change does not rebuild them.
const frameCache = new Map();
const FRAME_CACHE_SIZE = 8;

function crankFrames(settings, geometry, intakeDuration, exhaustDuration) {
  const key = [settings.bore, settings.stroke, settings.compression, settings.rodRatio, geometry.intakeDiameter,
    geometry.exhaustDiameter, settings.intakeOpen, settings.intakeClose, settings.intakeLift,
    settings.exhaustOpen, settings.exhaustClose, settings.exhaustLift].join('|');
  const cached = frameCache.get(key);
  if (cached) return cached;
  const built = Array.from({ length: SAMPLE_COUNT + 1 }, (_, index) => {
    const angle = index * ANGLE_STEP;
    const position = displacement(angle, geometry);
    const intake = valveLift(angle, -settings.intakeOpen, intakeDuration, settings.intakeLift);
    const exhaust = valveLift(angle, 540 - settings.exhaustOpen, exhaustDuration, settings.exhaustLift);
    const middle = angle - ANGLE_STEP / 2;
    const theta = angle * RADIANS;
    const offset = geometry.crank * Math.sin(theta);
    const rodProjection = Math.sqrt(geometry.rod ** 2 - offset ** 2);
    const crankHeight = geometry.crank * Math.cos(theta);
    const travelDerivative = offset * (1 + crankHeight / rodProjection);
    const travelCurvature = crankHeight + (crankHeight ** 2 - offset ** 2) / rodProjection +
      (offset * crankHeight) ** 2 / rodProjection ** 3;
    return {
      angle, position, intake, exhaust, travelCurvature, rodTangent: offset / rodProjection, volumeDerivative: geometry.area * travelDerivative,
      volume: geometry.clearance + geometry.area * position,
      surface: 2 * geometry.area + Math.PI * geometry.bore * (position + geometry.clearance / geometry.area),
      intakeArea: valveArea(valveLift(middle, -settings.intakeOpen, intakeDuration, settings.intakeLift), geometry.intakeDiameter),
      exhaustArea: valveArea(valveLift(middle, 540 - settings.exhaustOpen, exhaustDuration, settings.exhaustLift), geometry.exhaustDiameter),
    };
  });

  Object.freeze(built);
  frameCache.set(key, built);
  if (frameCache.size > FRAME_CACHE_SIZE) frameCache.delete(frameCache.keys().next().value);
  return built;
}

export function calculateCycle(settings, rpm, ignition, fuel, initialState = null, cycleIndex = 0, replay = null) {
  const geometry = dimensions(settings);
  const outletArea = Math.PI * geometry.exhaustDiameter ** 2 / 4;
  const ringArea = 0.19e-6 * geometry.bore / 0.072;
  const inletTemp = settings.ambientTemp + 273.15;
  const coolant = settings.wallTemp ?? settings.coolantTemp;
  const ambient = settings.ambientPressure * 1000;
  const referenceAirMass = ambient * geometry.swept / (GAS_CONSTANT * inletTemp);
  const exhaustPressure = ambient + settings.backPressure * 1000;
  const dt = ANGLE_STEP / (6 * Math.max(rpm, 180));
  // A carburetor choke enriches metering beyond the operator's mixture setting.
  const meteredLambda = settings.lambda * (settings.chokeFactor ?? 1);
  const meteringRatio = 1 / (STOICHIOMETRIC_AFR * meteredLambda);
  const fuelChanges = typeof fuel === 'boolean' ? [] : fuel.changes;
  const resumeIndex = replay?.index ?? 0;
  const prior = replay?.previous?.checkpoints?.[resumeIndex];
  const state = prior ?? initialState;
  const metal = new ChamberMetal(geometry.bore, (settings.blockMass ?? 6) / geometry.cylinders, coolant, state?.metal,
    settings.blockSpecificHeat);
  metal.outside = settings.outsideTemp ?? coolant;
  const sparkAt = prior?.sparkSeen ? prior.sparkAt : wrapAngle(360 - settings.advance);
  const plenumVolume = 3 * geometry.swept;
  // The throttle and bypass feed every cylinder. Each cylinder's plenum sees
  // its share of the total effective area.
  const throttleDiameter = (settings.throttleDiameter ?? 400 * geometry.bore) / 1000;
  const bypassArea = (settings.idleBypass ?? 0) * 1e-6 / geometry.cylinders;
  const throttleArea = Math.PI * throttleDiameter ** 2 / 4 * 0.77 * throttleOpening(settings) / geometry.cylinders + bypassArea;
  const intakeDuration = 180 + settings.intakeOpen + settings.intakeClose;
  const exhaustDuration = 180 + settings.exhaustOpen + settings.exhaustClose;
  const intakeSeatArea = 0.66 * Math.PI * geometry.intakeDiameter ** 2 / 4;
  const intakePortMass = ambient / (GAS_CONSTANT * inletTemp) * Math.PI * geometry.intakeDiameter ** 2 / 4 * geometry.bore;
  // The film model's plug coefficients were set for a 72 mm bore.
  const plugExposure = Math.min(1, (0.072 / geometry.bore) ** 2);
  const frames = crankFrames(settings, geometry, intakeDuration, exhaustDuration);

  let volume = prior ? frames[resumeIndex].volume : geometry.clearance;
  let temp = state?.temp ?? metal.head + 273.15;
  const pipeInitialTemp = metal.head + 273.15;
  const pipeMass = exhaustPressure * geometry.swept / (GAS_CONSTANT * pipeInitialTemp);
  const header = new ExhaustSection(0.42 * pipeMass, pipeInitialTemp, state?.header);
  const tail = new ExhaustSection(0.58 * pipeMass, pipeInitialTemp, state?.tail);
  const exhaustPulse = new ExhaustPressurePulse(state?.exhaustPulse);
  const ambientAir = new GasCharge(1);
  const skirt = new PistonSkirt(geometry, state?.skirt);
  let carryFlame = initialState?.carryFlame ?? null;
  let intakeGlow = state?.intakeGlow ?? 0;
  let exhaustGlow = state?.exhaustGlow ?? 0;
  let chargeSpeed = state?.chargeSpeed ?? 0;
  const cylinder = state?.cylinder.copy() ?? new GasCharge(ambient * volume / (GAS_CONSTANT * temp));
  let plenumTemp = state?.plenumTemp ?? inletTemp;
  const plenum = state?.plenum.copy() ?? new GasCharge(ambient * plenumVolume / (GAS_CONSTANT * plenumTemp));
  // Air which has crossed the throttle or bypass but has yet to pass the
  // intake valve. Returning cylinder gas must not earn a second fuel dose.
  let plenumFreshAir = state?.plenumFreshAir ?? plenum.air;
  const film = new FuelFilm(settings.ambientTemp, state?.film);
  const passes = state ? 1 : 7;
  const samples = prior ? replay.previous.samples.slice(0, resumeIndex + 1) : [];
  const checkpoints = prior ? replay.previous.checkpoints.slice(0, resumeIndex + 1) : [];
  let summary;

  for (let pass = 0; pass < passes; pass += 1) {
    const collect = pass === passes - 1;
    const cycleNumber = cycleIndex + pass - passes + 1;
    const variation = cycleVariation(cycleNumber);
    const kernelVariation = (1 + cycleVariation(cycleNumber + 983)) / 2;
    const kernelContact = smoothstep(0.12, 0.76, (1 + cycleVariation(cycleNumber + 179)) / 2);
    const exhausted = prior?.exhausted.copy() ?? new GasCharge();
    const startFuel = prior?.startFuel ?? (cylinder.fuel + film.mass + header.gas.fuel + tail.gas.fuel);
    let cleanedFuel = prior?.cleanedFuel ?? 0;
    let blowbyFuel = prior?.blowbyFuel ?? 0;
    let intakeFuelNet = prior?.intakeFuelNet ?? 0;
    let intakePortBurned = prior?.intakePortBurned ?? 0;
    let exhaustPortBurned = prior?.exhaustPortBurned ?? 0;
    let plumeBurned = prior?.plumeBurned ?? 0;
    let work = prior?.work ?? 0;
    let pumpWork = prior?.pumpWork ?? 0;
    let compressionWork = prior?.compressionWork ?? 0;
    let expansionWork = prior?.expansionWork ?? 0;
    let rubbingWork = prior?.rubbingWork ?? 0;
    let heat = prior?.heat ?? 0;
    let airAtSpark = prior?.airAtSpark ?? 0;
    let burn = prior?.burn ?? null;
    let flame = prior ? prior.flame : carryFlame;
    let sparkSeen = prior?.sparkSeen ?? false;
    let induction = prior?.induction ?? 0;
    let hotDwell = prior?.hotDwell ?? 0;
    let compressionDwell = prior?.compressionDwell ?? 0;
    let knockBurn = prior?.knockBurn ?? null;
    let knockAt = prior?.knockAt ?? null;
    let autoAt = prior?.autoAt ?? null;
    let autoFailureProbability = prior?.autoFailureProbability ?? null;
    let effectiveSpark = prior?.effectiveSpark ?? false;
    let burnedFuel = prior?.burnedFuel ?? 0;
    let newProducts = prior?.newProducts ?? 0;
    let admittedFuel = prior?.admittedFuel ?? 0;
    const chargeAtIgnition = enabled => ignitionCharge(cylinder, rpm, chargeSpeed, variation, enabled, referenceAirMass, admittedFuel, meteredLambda);
    let netExhaust = prior?.netExhaust ?? 0;
    let exhaustTemperature = prior?.exhaustTemperature ?? 0;
    let blowdownSeen = prior?.blowdownSeen ?? false;
    let peakTemp = prior?.peakTemp ?? 0;
    let peakPressure = prior?.peakPressure ?? 0;
    let mapSum = prior?.mapSum ?? 0;
    let intakeMass = prior?.intakeMass ?? 0;
    let freshAir = prior?.freshAir ?? 0;
    let intakeTravel = prior?.intakeTravel ?? 0;
    let exhaustTravel = prior?.exhaustTravel ?? 0;
    let metering = typeof fuel === 'boolean' ? fuel : fuel.start;
    let changeIndex = 0;

    if (prior) {
      if (replay.soakTime > 0) {
        const elapsed = replay.soakTime;
        const vapor = film.evaporate(elapsed, metal.head, 0, 0, 0);
        cylinder.fuel += vapor;
        cylinder.mass += vapor;
        const gasCooling = (temp - metal.head - 273.15) * -Math.expm1(-elapsed / 3);
        temp -= gasCooling;
        metal.advance(elapsed, coolant, gasCooling * cylinder.mass * CV - vapor * 340000);
        metal.heatSpot(elapsed, settings.hotSpotTemp);
        const inletWall = inletTemp + 0.12 * (metal.head - settings.ambientTemp);
        plenumTemp += (inletWall - plenumTemp) * -Math.expm1(-elapsed / 0.18);
        for (const section of [header, tail]) {
          section.cool(elapsed);
          section.kernels *= Math.exp(-elapsed / 0.0035);
          section.induction *= Math.exp(-elapsed / 0.006);
          section.light = 0;
        }
        exhaustPulse.advance(elapsed, 0, 0, geometry.swept, outletArea, geometry.exhaustDiameter, header.temp, tail.temp);
        hotDwell = compressionDwell = induction = 0;
        flame = knockBurn = null;
        skirt.speed = skirt.impact = 0;
        intakeGlow *= Math.exp(-elapsed / 0.007);
        exhaustGlow *= Math.exp(-elapsed / 0.012);
      }
      if (replay.clean) cleanedFuel += film.dry();
      if (replay.leakTime > 0) {
        const leak = ringLeakage(cylinder, volume, temp, ambient, ringArea, replay.leakTime);
        blowbyFuel += leak.fuel;
        newProducts *= 1 - leak.fraction;
        temp = leak.temp;
      }
      const current = frames[resumeIndex];
      const pressure = cylinder.mass * GAS_CONSTANT * temp / current.volume;
      samples[resumeIndex] = { ...samples[resumeIndex], volume, pressure, temp, intakeGlow, exhaustGlow, induction,
        rubbingTorque: pistonFriction(geometry, current, pressure - ambient, skirt.force),
        headerGlow: header.light, tailGlow: tail.light, pipeWallTemp: header.wall, runnerTemp: header.temp, outletTemp: tail.temp,
        hotSpotTemp: metal.hotSpot, depositTemp: metal.deposit, skirtImpact: skirt.impact, plenumTemp,
        tipTemp: film.tipTemp, pistonTemp: metal.piston, headTemp: metal.head, blockTemp: metal.block, blockSurfaceLoss: metal.surfaceLoss, position: current.position,
        intake: current.intake, exhaust: current.exhaust, gasTorque: (pressure - ambient) * current.volumeDerivative,
        mass: cylinder.mass, rawFuel: cylinder.fuel, fuelFraction: cylinder.fuelFraction, wallFilm: film.wall, plugFilm: film.plug, plugFouled: Number(film.fouled) };
      if (replay.soakTime > 0) Object.assign(samples[resumeIndex], { outletFlame: 0, burnRate: 0, knockPulse: 0, autoPulse: 0, slapPulse: 0,
        autoAttemptPulse: 0, autoMissPulse: 0, autoPowerKW: 0, autoHeatJ: 0, afterfirePulse: 0, exhaustPressurePa: exhaustPulse.pressure });
      checkpoints[resumeIndex] = { ...prior, film: { ...film }, metal: { ...metal }, cylinder: cylinder.copy(), temp,
        header: header.copy(), tail: tail.copy(), exhaustPulse: { ...exhaustPulse }, skirt: { ...skirt }, plenumTemp, hotDwell, compressionDwell, induction, flame, knockBurn,
        intakeGlow, exhaustGlow, cleanedFuel, blowbyFuel, newProducts };
    }

    // Per-step quantities shared by the stages below.
    let index, frame, pistonShare, wallTemp, fuelRatio, intakeFlow, exhaustFlow, intakeJet, fuelBurnStep,
      heatStep, airTurnover, inletReaction, outletReaction, portJetBurned, afterfirePulse, knockPulse,
      autoPulse, autoAttemptPulse, autoMissPulse, autoHeatJ, slapPulse, outletFlame, jetReaction,
      blowdownPulse, blowdownMuffle, outletProducts, outletRaw, liveFlame, injectionRatio, intakeProducts,
      intakeRaw, exhaustProducts, exhaustRaw, pressure;

    // Compress or expand the trapped gas to the new volume, then pass air across the throttle and idle bypass into the plenum.
    function admitAir() {
      const adiabaticTemp = temp * (volume / frame.volume) ** (GAMMA - 1);
      temp = adiabaticTemp;
      volume = frame.volume;

      const inletWall = inletTemp + 0.12 * (metal.head - settings.ambientTemp);
      plenumTemp += (inletWall - plenumTemp) * -Math.expm1(-dt / 0.18);
      let map = plenum.mass * GAS_CONSTANT * plenumTemp / plenumVolume;
      const throttleLimit = (ambient - map) * plenumVolume / (GAMMA * GAS_CONSTANT * (ambient >= map ? inletTemp : plenumTemp));
      const throttleMass = massFlow(throttleArea, ambient, inletTemp, map, plenumTemp) * dt;
      const throughThrottle = clamp(throttleMass, Math.min(0, throttleLimit), Math.max(0, throttleLimit));
      if (throughThrottle > 0) {
        freshAir += throughThrottle;
        plenumFreshAir += throughThrottle;
        const energy = plenum.mass * CV * plenumTemp + throughThrottle * CP * inletTemp;
        plenum.mass += throughThrottle;
        plenum.air += throughThrottle;
        plenumTemp = energy / (plenum.mass * CV);
      } else {
        const energy = plenum.mass * CV * plenumTemp + throughThrottle * CP * plenumTemp;
        plenumFreshAir *= 1 + throughThrottle / plenum.mass;
        plenum.remove(-throughThrottle);
        plenumTemp = energy / (plenum.mass * CV);
      }

    }

    // Flow through the intake valve: metered charge into the cylinder, or reversion that may carry a flame back to the plenum.
    function exchangeIntake() {
      const map = plenum.mass * GAS_CONSTANT * plenumTemp / plenumVolume;
      pressure = cylinder.mass * GAS_CONSTANT * temp / volume;
      const intakeTemp = map >= pressure ? plenumTemp : temp;
      const intakeStiffness = GAMMA * GAS_CONSTANT * intakeTemp / volume;
      const plenumStiffness = GAMMA * GAS_CONSTANT * intakeTemp / plenumVolume;
      injectionRatio = fuelRatio * plenumFreshAir / plenum.mass;
      const intakeLimit = (map - pressure) / (plenumStiffness + intakeStiffness * (map >= pressure ? 1 + injectionRatio : 1));
      const intakeTransfer = massFlow(frame.intakeArea, map, plenumTemp, pressure, temp) * dt;
      const intakeDelta = clamp(intakeTransfer, Math.max(-cylinder.mass * 0.65, Math.min(0, intakeLimit)), Math.min(plenum.mass * 0.8, Math.max(0, intakeLimit)));
      if (intakeDelta > 0) {
        const meteredFuel = intakeDelta * injectionRatio;
        plenumFreshAir *= 1 - intakeDelta / plenum.mass;
        const charge = intakeDelta + meteredFuel;
        const liquid = film.deposit(meteredFuel, wallTemp - 273.15, settings.ambientTemp, rpm, settings.lambda, plugExposure);
        const vaporFuel = meteredFuel - liquid;
        const energy = cylinder.mass * CV * temp + (charge - liquid) * CP * plenumTemp;
        const intakeEnergy = plenum.mass * CV * plenumTemp - intakeDelta * CP * plenumTemp;
        intakeProducts = plenum.productFraction * intakeDelta / charge;
        intakeRaw = (plenum.fuelFraction * intakeDelta + meteredFuel) / charge;
        intakeFuelNet += intakeRaw * charge;
        intakeMass += intakeDelta * plenum.air / plenum.mass;
        plenum.transferTo(cylinder, intakeDelta);
        cylinder.mass += vaporFuel;
        cylinder.fuel += vaporFuel;
        airTurnover = intakeDelta / cylinder.mass;
        admittedFuel += meteredFuel;
        intakeJet = intakeDelta * GAS_CONSTANT * plenumTemp / (dt * frame.intakeArea * map);
        plenumTemp = intakeEnergy / (plenum.mass * CV);
        const bulkSpeed = 0.38 * intakeJet * frame.intakeArea / intakeSeatArea;
        chargeSpeed += (bulkSpeed - chargeSpeed) * charge / cylinder.mass;
        temp = energy / (cylinder.mass * CV);
        intakeFlow = charge / dt;
      } else if (intakeDelta < 0) {
        const fraction = -intakeDelta / cylinder.mass;
        intakeMass += intakeDelta * cylinder.air / cylinder.mass;
        newProducts *= 1 - fraction;
        const returning = new GasCharge();
        cylinder.transferTo(returning, -intakeDelta);
        inletReaction = burnIntakeBackflow(returning, dt, liveFlame && temp > 650);
        intakeRaw = returning.fuelFraction;
        intakeProducts = returning.productFraction;
        intakeFuelNet += intakeDelta * intakeRaw;
        intakePortBurned += inletReaction;
        const intakeEnergy = plenum.mass * CV * plenumTemp + returning.mass * CP * temp + 0.8 * LHV * inletReaction;
        plenum.addFrom(returning, returning.mass);
        plenumTemp = intakeEnergy / (plenum.mass * CV);
        temp *= (1 - GAMMA * fraction) / (1 - fraction);
        intakeFlow = intakeDelta / dt;
      }

    }

    // Flow through the exhaust valve, the runner and tailpipe reactions, the afterfire pressure pulse and port travel.
    function exchangeExhaust() {
      pressure = cylinder.mass * GAS_CONSTANT * temp / volume;
      const portPressure = exhaustPressure + exhaustPulse.pipe;
      const outgoingTemp = pressure >= portPressure ? temp : header.temp;
      const exhaustStiffness = GAMMA * GAS_CONSTANT * outgoingTemp / volume;
      const exhaustLimit = (pressure - portPressure) / exhaustStiffness;
      const exhaustTransfer = massFlow(frame.exhaustArea, pressure, temp, portPressure, header.temp) * dt;
      const exhaustDelta = clamp(exhaustTransfer, Math.min(0, exhaustLimit), Math.min(cylinder.mass * 0.65, Math.max(0, exhaustLimit)));
      if (exhaustDelta > 0) {
        if (!blowdownSeen && heat > 0 && burn?.fuel > 0 && frame.angle >= 540 - settings.exhaustOpen && exhaustDelta > 0.0015 * cylinder.mass) {
          blowdownSeen = true;
          // Both the pressure release and expulsion of a hot burned charge
          // excite the same exhaust. Weak firings have a softer attack.
          const pressureImpulse = Math.sqrt(clamp((pressure / portPressure - 1) / 2, 0, 1));
          const thermalImpulse = smoothstep(310, 580, temp);
          // A low-load cylinder may start discharging only as the piston
          // rises. The expelled hot gas still excites the exhaust resonance.
          const acousticEnergy = heat * (0.30 + 0.42 * pressureImpulse + 0.28 * thermalImpulse);
          blowdownPulse = Math.min(1, (acousticEnergy / 620) ** 0.38);
          const reacted = clamp(burnedFuel / burn.fuel, 0, 1);
          blowdownMuffle = (1 - smoothstep(0.73, 0.95, burn.lambda)) * (1 - 0.46 * reacted);
        }
        exhaustRaw = cylinder.fuelFraction;
        exhaustProducts = cylinder.productFraction;
        const fraction = exhaustDelta / cylinder.mass;
        const flameAtValve = liveFlame && burnedFuel > 0 && temp > 650 && cylinder.fuel > 1e-10;
        // A hot blowdown pulse can ignite a rich previous discharge as the
        // two mix. Reactivity travels and decays with the gases in the pipe.
        const hotProducts = burnedFuel > 0 ? cylinder.productFraction * smoothstep(995, 1390, temp) : 0;
        const activity = flameAtValve ? 1 : hotProducts;
        let stream = cylinder;
        let streamTemp = temp;
        if (flameAtValve) {
          stream = new GasCharge();
          stream.addFrom(cylinder, exhaustDelta);
          const velocity = exhaustDelta * GAS_CONSTANT * temp / (dt * frame.exhaustArea * pressure);
          const residence = geometry.exhaustDiameter / Math.max(3, velocity);
          const flameFraction = 1 - burnFraction(frame.angle - ANGLE_STEP / 2, flame.start, flame.duration);
          portJetBurned = burnExhaustJet(stream, residence, flameFraction);
          streamTemp += 0.8 * LHV * portJetBurned / (CP * exhaustDelta);
        }
        const front = header.exchange(stream, exhaustDelta, streamTemp, activity);
        const out = tail.exchange(front.gas, exhaustDelta, front.temp, front.kernels);
        exhausted.addFrom(out.gas, exhaustDelta);
        exhaustTemperature += exhaustDelta * out.temp;
        outletRaw = out.gas.fuelFraction;
        outletProducts = out.gas.productFraction;
        const outletSpeed = exhaustDelta / dt * GAS_CONSTANT * out.temp / (exhaustPressure * outletArea);
        jetReaction = burnOutletJet(out, ambientAir, outletSpeed, geometry.exhaustDiameter);
        plumeBurned += jetReaction;
        outletFlame = Math.min(1, jetReaction * LHV / (dt * 2000));
        newProducts *= 1 - fraction;
        cylinder.remove(exhaustDelta);
        temp *= (1 - GAMMA * fraction) / (1 - fraction);
      } else if (exhaustDelta < 0) {
        const amount = -exhaustDelta;
        const back = tail.exchange(ambientAir, amount, inletTemp, 0);
        const intoCylinder = header.exchange(back.gas, amount, back.temp, back.kernels);
        const energy = cylinder.mass * CV * temp + amount * CP * intoCylinder.temp;
        cylinder.addFrom(intoCylinder.gas, amount);
        exhaustRaw = intoCylinder.gas.fuelFraction;
        exhaustProducts = intoCylinder.gas.productFraction;
        temp = energy / (cylinder.mass * CV);
      }
      outletReaction = portJetBurned + header.react(dt) + tail.react(dt);
      header.light = Math.max(header.light, Math.min(1, portJetBurned * LHV / (dt * 4000)));
      exhaustPortBurned += outletReaction;
      const inletOnset = intakeGlow < 0.07;
      intakeGlow = Math.max(intakeGlow * Math.exp(-dt / 0.007), clamp(inletReaction * LHV / 1.7, 0, 1));
      exhaustGlow = Math.max(exhaustGlow * Math.exp(-dt / 0.012), header.light, tail.light, outletFlame);
      if (!inletOnset || intakeGlow < 0.07) inletReaction = 0;
      afterfirePulse = exhaustPulse.advance(dt, outletReaction, jetReaction, geometry.swept, outletArea,
        geometry.exhaustDiameter, 0.42 * header.temp + 0.58 * tail.temp, tail.temp);
      netExhaust += exhaustDelta;
      exhaustFlow = exhaustDelta / dt;
      intakeTravel += intakeFlow * dt / intakePortMass;
      const exhaustPortMass = exhaustPressure / (GAS_CONSTANT * header.temp) * Math.PI * geometry.exhaustDiameter ** 2 / 4 * geometry.bore;
      exhaustTravel += exhaustDelta / exhaustPortMass;
      chargeSpeed *= Math.exp(-dt * (14 + 0.002 * rpm));

    }

    // Spark, end-gas knock and sparkless thermal ignition.
    function igniteCharge() {
      pressure = cylinder.mass * GAS_CONSTANT * temp / volume;
      const start = frame.angle - ANGLE_STEP;
      let lightAt = null;
      if (!sparkSeen && frame.angle > sparkAt && start <= sparkAt) {
        sparkSeen = true;
        effectiveSpark = film.canSpark(ignition, variation);
        if (!burn?.target) {
          airAtSpark = cylinder.air;
          burn = chargeAtIgnition(effectiveSpark);
          if (burn.target > 0) lightAt = sparkAt;
        }
      }
      // The end-gas integral predicts knock only while a propagating flame
      // compresses an appreciable remaining charge. Sparkless ignition has
      // separate hot-surface and exceptional hot-compression induction paths.
      if (frame.angle > 180 + settings.intakeClose && frame.angle < 540 - settings.exhaustOpen &&
          pressure > 1.8e5 && knockAt === null && (!flame || liveFlame) && canPropagate(cylinder)) {
        const endTemp = liveFlame ? wallTemp + (flame.refTemp * (pressure / flame.refPressure) ** ((GAMMA - 1) / GAMMA) -
          wallTemp) * Math.exp(-(frame.angle - flame.start) / (6 * Math.max(rpm, 180) * 0.020)) : temp;
        induction += dt / ignitionDelay(settings.octane, pressure, endTemp);
        if (liveFlame && burnedFuel > 0 && induction >= 1 + 0.20 * variation) {
          const residual = 1 - burnFraction(start, flame.start, flame.duration);
          if (residual > 0.08 && endTemp > 700) {
            const share = clamp(0.10 + 0.42 * residual * smoothstep(680, 1020, endTemp), 0.10, 0.52);
            knockAt = start;
            knockBurn = { start, duration: Math.max(4, 6 * rpm * 0.00055), target: flame.target * residual * share };
            flame = { ...flame, target: flame.target * (1 - share) };
            const pressureRise = (GAMMA - 1) * 0.8 * LHV * knockBurn.target / volume;
            knockPulse = Math.min(1, 0.24 * pressureRise / 2.5e5);
          }
        } else if (!flame && lightAt === null && autoFailureProbability === null) {
          const surface = Math.max(film.tipTemp, metal.hotSpot, metal.deposit);
          const fresh = 1 - cylinder.productFraction;
          const wetting = 1 - 0.75 * film.wetness;
          const exposure = fresh ** 2 * wetting * smoothstep(2.5e5, 12e5, pressure);
          const gradient = Math.max(0, surface + 273.15 - temp);
          const boundaryTemp = temp + 0.45 * gradient;
          const boundaryRate = smoothstep(405, 665, surface) * smoothstep(600, 745, boundaryTemp) /
            (0.0009 + ignitionDelay(settings.octane, pressure, boundaryTemp));
          const incandescentRate = smoothstep(900, 1040, surface) * smoothstep(450, 680, temp) / 0.0025;
          const hotCoverage = smoothstep(830, 1030, surface) * smoothstep(590, 795, temp);
          const contact = kernelContact + (1 - kernelContact) * hotCoverage;
          hotDwell += dt * exposure * contact * Math.max(boundaryRate, incandescentRate);
          compressionDwell += dt * exposure * contact * smoothstep(655, 845, temp) *
            smoothstep(85, 155, metal.head) / (0.002 + ignitionDelay(settings.octane, pressure, temp));
          // Heat exchange depends on time and temperature difference at the
          // patch. Both a miss and a firing charge can cool the surface.
          const surfaceHeat = 0.040 * contact * exposure * dt * gradient;
          if (surface === metal.deposit) metal.deposit -= surfaceHeat / 0.035;
          else if (surface === metal.hotSpot) metal.hotSpot -= surfaceHeat / 0.16;
          else film.tipTemp -= surfaceHeat / 0.20;
          temp += surfaceHeat / (CV * cylinder.mass);
          const required = 0.16 + 1.40 * kernelVariation ** 1.4;
          if (Math.max(hotDwell, compressionDwell) >= required) {
            const charge = chargeAtIgnition(true);
            if (charge.target > 0) {
              autoFailureProbability = kernelQuenchProbability(pressure, boundaryTemp, charge.lambda,
                cylinder.productFraction, film.wetness, (settings.kernelRadius ?? 0.9) / 1000);
              autoAttemptPulse = 1;
              autoMissPulse = Number((cycleVariation(cycleNumber + 104729) + 1) / 2 < autoFailureProbability);
            }
            if (autoAttemptPulse && !autoMissPulse) {
              const mixing = 0.82 + 0.18 * smoothstep(0, 9, chargeSpeed);
              const survival = (0.27 + 0.47 * smoothstep(680, 1030, boundaryTemp)) *
                (0.86 + 0.14 * variation) * fresh * wetting * mixing;
              burn = { ...charge, target: charge.target * survival, quality: charge.quality * survival,
                duration: charge.duration * (1.14 + 0.62 * (1 - survival)) };
              airAtSpark = cylinder.air;
              autoAt = lightAt = start;
              induction = 0;
            }
          }
        }
      }
      if (lightAt !== null) flame = { ...burn, start: lightAt, refPressure: pressure, refTemp: temp, thermal: autoAt === lightAt };
    }

    // Heat release from the propagating flame and any knocking end gas.
    function burnCharge() {
      const start = frame.angle - ANGLE_STEP;
      if (flame && (start < flame.start + flame.duration || (knockBurn && start < knockBurn.start + knockBurn.duration))) {
        const increment = burnFraction(frame.angle, flame.start, flame.duration) -
          burnFraction(start, flame.start, flame.duration);
        const abrupt = knockBurn ? knockBurn.target * (burnFraction(frame.angle, knockBurn.start, knockBurn.duration) -
          burnFraction(start, knockBurn.start, knockBurn.duration)) : 0;
        fuelBurnStep = cylinder.burn(flame.target * increment + abrupt, flame.airPerFuel, flame.coShare);
        burnedFuel += fuelBurnStep;
        newProducts += fuelBurnStep * (1 + flame.airPerFuel);
        const chemicalHeat = LHV * fuelBurnStep * (1 - 0.44 * flame.coShare);
        if (flame.thermal) {
          autoHeatJ = chemicalHeat;
          if (autoAttemptPulse) {
            const referencePower = ambient * geometry.swept * Math.max(rpm, 180) / 120;
            autoPulse = autoHeatJ / (autoHeatJ + referencePower * dt);
          }
        }
        heatStep = 0.8 * chemicalHeat;
        heat += heatStep;
        temp += heatStep / (cylinder.mass * CV);
      }
    }

    // Fuel film, wall heat transfer, metal temperatures, ring blow-by and skirt motion.
    function exchangeHeat() {
      const vapor = film.evaporate(dt, wallTemp - 273.15, airTurnover, burn?.fuel ? fuelBurnStep / burn.fuel : 0, heatStep);
      cylinder.fuel += vapor;
      cylinder.mass += vapor;
      temp += (wallTemp - temp) * vapor / cylinder.mass;
      const wallCoefficient = 62 + 0.009 * rpm + 29 * Math.sqrt(pressure / ambient);
      const exchange = cylinder.mass * CV * -Math.expm1(-wallCoefficient * frame.surface * dt / (cylinder.mass * CV));
      const pistonHeat = exchange * pistonShare * (temp - metal.piston - 273.15);
      const headHeat = exchange * (1 - pistonShare) * (temp - metal.head - 273.15);
      temp -= (pistonHeat + headHeat) / (cylinder.mass * CV);
      // Of the chemical heat, 80% entered the gas. Direct flame-wall loss
      // supplies a further 12% to the metal. Evaporating the film draws latent heat.
      const direct = 0.15 * heatStep - 340000 * vapor;
      metal.advance(dt, coolant, headHeat + 0.58 * direct, pistonHeat + 0.42 * direct);
      metal.heatSpot(dt, settings.hotSpotTemp, heatStep, temp);
      const leak = ringLeakage(cylinder, volume, temp, ambient, ringArea, dt);
      blowbyFuel += leak.fuel;
      newProducts *= 1 - leak.fraction;
      temp = leak.temp;
      const netGasForce = (cylinder.mass * GAS_CONSTANT * temp / volume - ambient) * geometry.area;
      slapPulse = skirt.advance(dt, frame, netGasForce, rpm, metal, settings.skirtClearance ?? 65);
      mapSum += plenum.mass * GAS_CONSTANT * plenumTemp / plenumVolume;
    }

    // Integrate cycle work and record the crank-angle sample and, for replays, a checkpoint.
    function recordSample() {
      const pressure = cylinder.mass * GAS_CONSTANT * temp / volume;
      const gasTorque = (pressure - ambient) * frame.volumeDerivative;
      const rubbingTorque = pistonFriction(geometry, frame, pressure - ambient, skirt.force);
      if (index > 0) {
        // Integrate the same phase-resolved torque trace the shaft actually
        // follows. Absolute cylinder work also includes crankcase displacement.
        const previous = samples.at(-1);
        const shaftWork = 0.5 * (previous.gasTorque + gasTorque) * ANGLE_STEP * RADIANS;
        const gasWork = shaftWork + ambient * (volume - previous.volume);
        work += shaftWork;
        if (frame.angle <= 180 || frame.angle > 540) pumpWork += shaftWork;
        else if (frame.angle <= 360) compressionWork -= gasWork;
        else expansionWork += gasWork;
        rubbingWork += 0.5 * (previous.rubbingTorque + rubbingTorque) * ANGLE_STEP * RADIANS;
      }
      peakTemp = Math.max(peakTemp, temp);
      peakPressure = Math.max(peakPressure, pressure);
      const products = cylinder.productFraction;
      // The unburned zone follows its isentrope during flame travel at common pressure.
      let hotVolume = products;
      if (flame && newProducts > 0 && frame.angle < 540 - settings.exhaustOpen) {
        const unburnedTemp = flame.refTemp * (pressure / flame.refPressure) ** ((GAMMA - 1) / GAMMA);
        hotVolume = clamp(1 - (1 - products) * unburnedTemp / temp, products, 1);
      }
      samples.push({
        angle: frame.angle, pressure, temp, volume, gasTorque, rubbingTorque,
        intakeFlow, exhaustFlow, intakeJet, chargeSpeed,
        position: frame.position, intake: frame.intake, exhaust: frame.exhaust,
        mass: cylinder.mass, rawFuel: cylinder.fuel, burnedFuel, products, hotVolume,
        wallFilm: film.wall, plugFilm: film.plug, plugFouled: Number(film.fouled), tipTemp: film.tipTemp,
        pistonTemp: metal.piston, headTemp: metal.head, blockTemp: metal.block, blockSurfaceLoss: metal.surfaceLoss,
        intakeGlow, exhaustGlow, headerGlow: header.light, tailGlow: tail.light, outletFlame, blowdownPulse, blowdownMuffle,
        runnerTemp: header.temp, outletTemp: tail.temp, pipeWallTemp: header.wall, hotSpotTemp: metal.hotSpot, depositTemp: metal.deposit, plenumTemp,
        induction, knockPulse, autoPulse, autoAttemptPulse, autoMissPulse, autoFailureProbability: autoFailureProbability ?? 0,
        autoHeatJ, autoPowerKW: autoHeatJ / (dt * 1000), thermalOrigin: Number(Boolean(flame?.thermal)),
        exhaustPressurePa: exhaustPulse.pressure, exhaustFuelMg: (header.gas.fuel + tail.gas.fuel) * 1e6, afterfireHz: exhaustPulse.resonance,
        skirtOffset: skirt.offset, skirtClearance: skirt.clearance, sideForce: skirt.force, skirtSide: skirt.side, skirtImpact: skirt.impact, slapPulse,
        backfirePulse: Math.min(1, inletReaction * LHV / 1.7), afterfirePulse,
        newHotVolume: products > 1e-9 ? hotVolume * clamp(newProducts / (products * cylinder.mass), 0, 1) : 0,
        fuelFraction: cylinder.fuelFraction, intakeProducts, intakeRaw, exhaustProducts, exhaustRaw,
        intakeTravel, exhaustTravel, headerProducts: header.gas.productFraction, headerRaw: header.gas.fuelFraction,
        runnerProducts: outletProducts, runnerRaw: outletRaw,
        burned: burn?.fuel > 0 ? burnedFuel / burn.fuel : 0, burnRate: fuelBurnStep / ANGLE_STEP,
      });
      if (replay) {
        checkpoints.push({
          cylinder: cylinder.copy(), plenum: plenum.copy(), plenumFreshAir, header: header.copy(), tail: tail.copy(), exhaustPulse: { ...exhaustPulse }, exhausted: exhausted.copy(),
          film: { ...film }, metal: { ...metal }, skirt: { ...skirt }, temp, plenumTemp, chargeSpeed, intakeGlow, exhaustGlow,
          startFuel, cleanedFuel, blowbyFuel, intakeFuelNet, intakePortBurned, exhaustPortBurned, plumeBurned,
          work, pumpWork, compressionWork, expansionWork, rubbingWork, heat, airAtSpark, burn, flame, effectiveSpark, sparkSeen, sparkAt, burnedFuel, newProducts,
          induction, hotDwell, compressionDwell, knockAt, knockBurn, autoAt, autoFailureProbability,
          admittedFuel, netExhaust, exhaustTemperature, blowdownSeen, peakTemp, peakPressure, mapSum, intakeMass, freshAir, intakeTravel, exhaustTravel,
        });
      }
    }

    for (index = prior ? resumeIndex + 1 : 0; index <= SAMPLE_COUNT; index += 1) {
      frame = frames[index];
      pistonShare = geometry.area / frame.surface;
      wallTemp = 273.15 + metal.piston * pistonShare + metal.head * (1 - pistonShare);
      while (changeIndex < fuelChanges.length && frame.angle - ANGLE_STEP / 2 >= fuelChanges[changeIndex].angle) {
        metering = fuelChanges[changeIndex++].on;
      }
      fuelRatio = metering ? meteringRatio : 0;
      intakeFlow = 0;
      exhaustFlow = 0;
      intakeJet = 0;
      fuelBurnStep = 0;
      heatStep = 0;
      airTurnover = 0;
      inletReaction = 0;
      outletReaction = 0;
      portJetBurned = 0;
      afterfirePulse = 0;
      knockPulse = 0;
      autoPulse = 0;
      autoAttemptPulse = 0;
      autoMissPulse = 0;
      autoHeatJ = 0;
      slapPulse = 0;
      outletFlame = 0;
      jetReaction = 0;
      blowdownPulse = 0;
      blowdownMuffle = 0;
      outletProducts = tail.gas.productFraction;
      outletRaw = tail.gas.fuelFraction;
      liveFlame = flame && frame.angle > flame.start && frame.angle < flame.start + flame.duration;
      injectionRatio = fuelRatio * plenumFreshAir / plenum.mass;
      intakeProducts = plenum.productFraction / (1 + injectionRatio);
      intakeRaw = (plenum.fuelFraction + injectionRatio) / (1 + injectionRatio);
      exhaustProducts = header.gas.productFraction;
      exhaustRaw = header.gas.fuelFraction;

      if (index > 0) {
        admitAir();
        exchangeIntake();
        exchangeExhaust();
        igniteCharge();
        burnCharge();
        exchangeHeat();
      }
      if (collect) recordSample();
    }

    carryFlame = flame && flame.start + flame.duration > 720 ? { ...flame, start: flame.start - 720 } : null;
    if (collect) {
      burn ??= chargeAtIgnition(false);
      summary = {
        work, pumpWork, compressionWork, expansionWork, rubbingWork, intakeMass, freshAir, idleAir: throttleArea > 0 ? freshAir * (bypassArea / throttleArea) : 0,
        airAtSpark, fuelAtSpark: burn.fuel, admittedFuel, netExhaust,
        burnedFuel, rawExhaustFuel: exhausted.fuel, intakePortBurned, exhaustPortBurned, plumeBurned, knockAt, autoAt,
        cleanedFuel, blowbyFuel, fuelBalanceError: startFuel + intakeFuelNet - intakePortBurned - exhaustPortBurned -
          burnedFuel - exhausted.fuel - header.gas.fuel - tail.gas.fuel - cylinder.fuel - film.mass - cleanedFuel - blowbyFuel,
        quality: burn.quality, actualLambda: burn.lambda, heat, sparkAt, peakTemp, peakPressure, burnDuration: burn.duration,
        variation, ignition: effectiveSpark, map: mapSum / SAMPLE_COUNT,
        volumetricEfficiency: clamp(airAtSpark / referenceAirMass, 0, 1.5),
        exhaustTemperature: exhausted.mass > 1e-9 ? exhaustTemperature / exhausted.mass : null,
        exhaust: exhaustAnalysis(exhausted, peakTemp, burn.quality),
      };
    }
  }

  return { geometry, rpm, samples, checkpoints, ...summary, endState: {
    cylinder, plenum, plenumFreshAir, plenumTemp, header, tail, exhaustPulse, temp, chargeSpeed, carryFlame, intakeGlow, exhaustGlow, film, metal, skirt,
  } };
}

export function torqueAt(cycle, angle, field = 'gasTorque') {
  const index = wrapAngle(angle) / ANGLE_STEP;
  const i = Math.floor(index);
  const lo = cycle.samples[i][field];
  return lo + (cycle.samples[i + 1][field] - lo) * (index - i);
}

export const gasTorqueAt = torqueAt;

export function sampleCycle(cycle, angle) {
  const exact = clamp(angle, 0, CRANK_DEGREES) / ANGLE_STEP;
  const index = Math.floor(exact);
  const left = cycle.samples[index];
  const right = cycle.samples[Math.min(index + 1, SAMPLE_COUNT)];
  const fraction = exact - index;
  const point = {};
  for (const key of Object.keys(left)) point[key] = left[key] + (right[key] - left[key]) * fraction;
  return point;
}

// Whole-engine trace of a per-cylinder field: the sum over every cylinder,
// each lagging the previous by one firing interval. Sampled on the cycle grid.
export function engineTrace(cycle, field, cylinders = cycle.geometry.cylinders) {
  const trace = new Float64Array(SAMPLE_COUNT + 1);
  const interval = CRANK_DEGREES / cylinders;
  for (let index = 0; index <= SAMPLE_COUNT; index += 1) {
    let sum = 0;
    for (let k = 0; k < cylinders; k += 1) sum += torqueAt(cycle, index * ANGLE_STEP - k * interval, field);
    trace[index] = sum;
  }
  return trace;
}

export function traceAt(trace, angle) {
  const index = wrapAngle(angle) / ANGLE_STEP;
  const i = Math.floor(index);
  return trace[i] + (trace[i + 1] - trace[i]) * (index - i);
}
