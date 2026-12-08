// The generic single-cylinder research engine the bench was first built
// around. The test suite is calibrated against it; keep its values stable.
export default {
  id: 'test-single-cylinder',
  name: 'Generic single-cylinder test engine',
  summary: '250 cm³ four-stroke single, two valves, aluminium block',
  engine: { layout: 'Single cylinder', firingOrder: [1] },
  dyno: { stopTorque: 25, fullTorque: 100 },
  gauges: { torque: 45, power: 20 },
  ranges: {},
  settings: {},
  estimated: [],
  sources: [],
};
