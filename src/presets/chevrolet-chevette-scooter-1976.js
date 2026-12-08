// 1976 Chevrolet Chevette Scooter, North American market, base 1.4 L engine.
//
// Published figures: 1,398 cm³ inline-four, 82.0 mm bore × 66.2 mm stroke,
// belt-driven single overhead camshaft, two valves per cylinder, firing order
// 1-3-4-2, single-barrel carburetor, 52 hp (39 kW) SAE net and 95 N·m.
// Sources disagree on the compression ratio of the federal 1.4 L engine; the
// value below is the one given for the 1976 car. Every key in `estimated` has
// no published figure and was chosen to be typical of a 1970s emissions-era
// economy engine, then tuned so a warm full-throttle dynamometer sweep gives
// about 97 N·m at 2,500 rpm and 39 kW at 5,500–6,000 rpm. The test suite keeps it there.
export default {
  id: 'chevrolet-chevette-scooter-1976',
  name: 'Chevrolet Chevette Scooter (1976)',
  summary: '1.4 L SOHC inline-four, 8 valves, single-barrel carburetor, cast-iron block',
  engine: {
    layout: 'Inline four, front longitudinal, rear-wheel drive',
    firingOrder: [1, 3, 4, 2],
    displacementCm3: 1398,
    ratedPowerKW: 39,
    ratedTorqueNm: 95,
  },
  // Distributor curves, crank degrees added to the static timing. Mechanical
  // weights by engine speed (rpm); ported vacuum by kPa below ambient.
  ignition: {
    centrifugal: [[900, 0], [1400, 3], [2400, 10], [3400, 16], [4400, 20]],
    vacuum: [[10, 0], [25, 8], [45, 14]],
    vacuumPorted: true,
    vacuumTimeConstant: 0.4,
  },
  // Automatic choke: bimetal coil on the block with an electric heater.
  carburetor: {
    choke: {
      enrichment: 0.32, fastIdleThrottle: 10, closedBelowC: 5, openAboveC: 70,
      heaterRiseC: 45, coilTimeS: 50, pullOff: 0.45,
    },
  },
  // Car for road mode. Curb mass is the lightest published Chevette figure
  // (1,843 lb) plus a 75 kg driver. Every other value is estimated: a
  // 4-speed manual, 155/80 R13 tires and a small 1970s hatchback body.
  vehicle: {
    mass: 836 + 75,
    rotatingMassFactor: 1.04,
    gearRatios: [3.75, 2.16, 1.38, 1.0],
    finalDrive: 3.7,
    tireRadius: 0.289,
    drivetrainEfficiency: 0.92,
    clutchTorque: 180,
    dragCoefficient: 0.4,
    frontalArea: 1.75,
    rollingResistance: 0.013,
    maxBrakeDeceleration: 8,
  },
  dyno: { stopTorque: 120, fullTorque: 250 },
  gauges: { torque: 120, power: 50 },
  ranges: {
    idleBypass: { max: 60 },
    dynoTorque: { max: 250 },
    dynoLimit: { max: 250 },
    starterTorque: { max: 200 },
    blockMass: { max: 200 },
    blockInertia: { max: 4 },
    mountStiffness: { max: 200 },
    mountDamping: { max: 80 },
    gear: { max: 4 },
  },
  settings: {
    cylinders: 4,
    bore: 82,
    stroke: 66.2,
    compression: 8,
    rodRatio: 1.95,
    intakeValveDiameter: 32,
    exhaustValveDiameter: 27,
    intakeLift: 7.5,
    exhaustLift: 7.5,
    intakeOpen: 16,
    intakeClose: 52,
    exhaustOpen: 54,
    exhaustClose: 14,
    throttleDiameter: 31,
    throttle: 25,
    // Butterfly closed-plate angle and the idle air that sets about 1,100 rpm.
    throttleClosedAngle: 7,
    idleBypass: 13.5,
    advance: 10,
    octane: 91,
    backPressure: 8,
    revLimit: 6200,
    inertia: 0.11,
    blockMass: 40,
    blockSpecificHeat: 460,
    coolantTemp: 88,
    starterTorque: 90,
    starterSpeed: 420,
    starterRise: 150,
    blockInertia: 1.2,
    mountStiffness: 60,
    mountDamping: 20,
    dynoTorque: 15,
    dynoLimit: 120,
  },
  // Besides the keys below, both distributor curves and every choke value are estimated.
  estimated: [
    'rodRatio', 'intakeValveDiameter', 'exhaustValveDiameter', 'intakeLift', 'exhaustLift',
    'intakeOpen', 'intakeClose', 'exhaustOpen', 'exhaustClose', 'throttleDiameter', 'throttleClosedAngle', 'idleBypass', 'advance',
    'backPressure', 'revLimit', 'inertia', 'blockMass', 'starterTorque', 'starterSpeed',
    'blockInertia', 'mountStiffness', 'mountDamping',
  ],
  sources: [
    { label: 'Wikipedia · Chevrolet Chevette (curb weight, transmissions)', url: 'https://en.wikipedia.org/wiki/Chevrolet_Chevette' },
    { label: 'GM Heritage · 1976 Chevrolet Chevette', url: 'https://www.gm.com/heritage/collection/chevrolet/1976-chevrolet-chevette' },
    { label: 'Automobile-catalog · 1976 Chevette Scooter', url: 'https://www.automobile-catalog.com/car/1976/187670/chevrolet_chevette_scooter.html' },
    { label: 'Metro Moulded Parts · 1976 Chevette guide', url: 'https://metroparts.com/Classic-Car-Guides-Ratings-Features/Chevrolet/1976-Chevrolet-Chevette-Catalog/' },
    { label: 'Chevettemaniac · 1.4 engine data', url: 'http://www.chevettemaniac.com/ficha.html' },
    { label: 'Toca do Chevette · engine family', url: 'https://tocadochevette.blogspot.com/2022/10/motor-do-chevette-o-que-cada-cor.html' },
  ],
};
