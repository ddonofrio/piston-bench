import './style.css';
import { Bench, combustionEvents } from './bench.js';
import { clamp, sampleCycle, wrapAngle } from './cycle.js';
import { drawCombustionCurve, drawPressurePlot, drawTimeTrace } from './graphics.js';
import { drawEngine } from './engine-view.js';
import { STOICHIOMETRIC_AFR, settingSpecs } from './settings.js';
import { presets } from './presets/index.js';
import { EngineSound } from './sound.js';

const byId = (id) => document.getElementById(id);
const bench = new Bench();
const sound = new EngineSound();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const drawing = byId('engine-drawing');
const plot = byId('pressure-plot');
const angleInput = byId('crank-angle');
const afrInput = byId('afr');
const valvePhaseButtons = [...document.querySelectorAll('[data-stroke]')];
const modeButtons = [...document.querySelectorAll('[data-plot-mode]')];
const dynoSettings = [...document.querySelectorAll('[data-dyno-modes]')];
const setupButtons = [...document.querySelectorAll('[data-setup]')];
const settingsControls = new Map();
const toggles = [...document.querySelectorAll('[data-toggle]')];
const meters = [...document.querySelectorAll('[data-meter]')];
const LOG_LIMIT = 1500;
const log = [];

let viewAngle = bench.angle;
let inspecting = reducedMotion.matches;
let viewSpeed = Number(byId('view-speed').value);
let plotMode = 'speed';
let lastFrame;
let lastReading = -Infinity;
let lastLog = -Infinity;
let soundMutedByUser = false;
let soundOpening = false;
let chamberZoomed = false;
let displayedCycle = bench.cycle;
let displayedRpm = 0;
let displayedRevision = bench.settingsRevision;
let settlingUntil = 0;

const operatingGroups = {
  'Cylinder and combustion': [
    ['pistonTemperature', 'Piston crown temperature', '°C', 1],
    ['chamberTemperature', 'Chamber wall temperature at the cylinder head', '°C', 1],
    ['blockTemperature', 'Engine block temperature', '°C', 1],
    ['coolantTemperature', 'Coolant inlet temperature', '°C', 1],
    ['inletTemperature', 'Intake air temperature', '°C', 1],
    ['blockHeatCapacity', 'Effective block heat capacity', 'kJ/K', 2],
    ['peakPressure', 'Peak cylinder pressure', 'bar(a)', 1],
    ['peakTemp', 'Peak cylinder temperature', '°C', 0],
    ['cylinderTemperature', 'Cylinder temperature', '°C', 0],
    ['meanPistonSpeed', 'Mean piston speed', 'm/s', 2],
    ['pistonPosition', 'Piston position below TDC', 'mm', 1],
    ['firingRate', 'Firing cycles', 'Hz', 1],
    ['burnDuration', 'Modeled burn duration', '°CA', 1],
    ['fuelBurnedAtAngle', 'Fuel burned this cycle at displayed angle', 'mg', 2],
    ['cylinderRawFuel', 'Unburned fuel vapor in cylinder at angle', 'mg', 2],
    ['currentBurnPercent', 'Trapped fuel burned at angle', '%', 1],
    ['fuelBurnedPerCycle', 'Fuel burned per cycle', 'mg/cyc', 2],
    ['reactedPercent', 'Trapped fuel burned per cycle', '%', 1],
    ['rodLength', 'Connecting rod length', 'mm', 1],
    ['overlap', 'Valve overlap', '°CA', 0],
    ['sparkAdvance', 'Total spark advance', '° BTDC', 1],
    ['distributorAdvance', 'Distributor advance added to static timing', '°CA', 1],
    ['vacuumAdvance', 'Vacuum advance', '°CA', 1],
    ['vacuumSignal', 'Vacuum advance signal', 'kPa', 1],
    ['chokeClosure', 'Choke plate closure', '%', 0],
    ['chokeCoilTemperature', 'Choke bimetal coil temperature', '°C', 0],
    ['knockIntegral', 'End-gas autoignition integral', '', 2],
    ['knockCount', 'Knock events', '', 0],
    ['preignitionCount', 'Autoignition events without spark', '', 0],
    ['autoAttempts', 'Thermal kernels formed', '', 0],
    ['autoMisses', 'Thermal kernels quenched', '', 0],
    ['autoQuenchPercent', 'Last kernel quench probability', '%', 2],
    ['autoPeakKW', 'Last thermal firing · peak heat-release rate', 'kW', 1],
    ['autoEnergyJ', 'Last thermal firing · released energy', 'J', 1],
    ['autoWorkJ', 'Last thermal firing cycle · indicated work', 'J', 1],
    ['autoIndicatedKW', 'Last thermal firing cycle · mean indicated power', 'kW', 2],
    ['hotSpotTemperature', 'Actual heater surface temperature', '°C', 0],
    ['depositTemperature', 'Combustion chamber deposit temperature', '°C', 0],
  ],
  'Gas exchange and fuel': [
    ['wallFilmMass', 'Liquid fuel on chamber walls and crown', 'mg', 2],
    ['plugFilmMass', 'Liquid fuel on spark plug', 'mg', 3],
    ['plugWetness', 'Plug wetting relative to fouling threshold', '%', 0],
    ['plugTemperature', 'Spark plug tip temperature, estimated', '°C', 0],
    ['freshAirFlow', 'Atmospheric air through throttle and bypass', 'g/s', 3],
    ['idleAirFlow', 'Fresh air through idle bypass', 'g/s', 3],
    ['intakePortFlow', 'Intake port flow', 'g/s', 2],
    ['exhaustPortFlow', 'Exhaust port flow', 'g/s', 2],
    ['backfireCount', 'Intake backfires', '', 0],
    ['afterfireCount', 'Exhaust afterfires', '', 0],
    ['intakePortBurned', 'Fuel burned in the intake port', 'mg/cyc', 3],
    ['exhaustPortBurned', 'Fuel burned in the exhaust runner', 'mg/cyc', 3],
    ['plumeBurned', 'Fuel burned outside the tailpipe', 'mg/cyc', 3],
    ['headerFuelMass', 'Unburned fuel in exhaust header', 'mg', 3],
    ['tailpipeFuelMass', 'Unburned fuel in tailpipe', 'mg', 3],
    ['exhaustPulseKPa', 'Afterfire source overpressure', 'kPa', 3],
    ['cycleExhaustPeakKPa', 'Last cycle · peak afterfire overpressure', 'kPa', 3],
    ['plenumGasTemperature', 'Intake plenum gas temperature', '°C', 0],
    ['pipeTemperature', 'Exhaust header wall temperature', '°C', 0],
    ['headerGasTemperature', 'Exhaust header gas temperature', '°C', 0],
    ['outletGasTemperature', 'Tailpipe gas temperature', '°C', 0],
    ['headerProducts', 'Burned gas in the header', '% mass', 1],
    ['outletProducts', 'Burned gas at the tailpipe outlet', '% mass', 1],
    ['intakeJet', 'Intake jet velocity', 'm/s', 1],
    ['chargeSpeed', 'Bulk charge speed estimate', 'm/s', 1],
    ['airFlow', 'Intake air mass flow', 'g/s', 2],
    ['fuelFlow', 'Fuel consumption', 'kg/h', 3],
    ['charge', 'Trapped air per cycle', 'mg', 1],
    ['fuelPerCycle', 'Trapped fuel per cycle', 'mg', 2],
    ['rawExhaustFuel', 'Net unburned fuel to exhaust', 'mg/cyc', 2],
    ['exhaustProductPercent', 'Burned gas at exhaust valve during outflow', '% mass', 1],
    ['lambda', 'Charge lambda', 'λ', 3],
    ['actualAfr', 'Charge air–fuel ratio', ':1', 2],
    ['ve', 'Volumetric efficiency', '%', 1],
    ['backPressure', 'Exhaust manifold pressure', 'kPa(a)', 1],
  ],
  'Vehicle (road mode)': [
    ['vehicleSpeed', 'Road speed', 'km/h', 1],
    ['gear', 'Selected gear', '', 0],
    ['clutchTorque', 'Torque through the clutch', 'N·m', 1],
    ['clutchSlip', 'Clutch slip, engine minus gearbox input', 'rpm', 0],
    ['wheelPower', 'Power at the wheels', 'kW', 2],
    ['roadLoad', 'Aerodynamic and grade resistance', 'N', 0],
    ['tripDistance', 'Distance travelled', 'km', 3],
  ],
  'Shaft output and efficiency': [
    ['instantRpm', 'Instantaneous shaft speed', 'rpm', 0],
    ['speedRipple', 'Speed variation per cycle, peak to peak', 'rpm', 0],
    ['instantTorque', 'Instantaneous gas torque', 'N·m', 2],
    ['instantFriction', 'Instantaneous mechanical drag', 'N·m', 2],
    ['compressionWork', 'Work absorbed by gas on compression', 'J/cyc', 1],
    ['expansionWork', 'Work delivered by gas on expansion', 'J/cyc', 1],
    ['pumpingLoss', 'Mean gas-exchange drag torque', 'N·m', 2],
    ['overrunTorque', 'Net engine braking torque before dynamometer', 'N·m', 2],
    ['shaftEnergy', 'Stored shaft kinetic energy', 'J', 0],
    ['mountAngle', 'Block roll about crank axis', '°', 2],
    ['pistonSideForce', 'Piston side thrust, positive to the right', 'N', 0],
    ['skirtClearance', 'Running diametral skirt clearance', 'µm', 1],
    ['skirtOffset', 'Lateral skirt displacement', 'µm', 1],
    ['dynoDemand', 'Dynamometer torque command', 'N·m', 2],
    ['indicatedTorque', 'Indicated torque', 'N·m', 2],
    ['indicatedPower', 'Indicated power', 'kW', 2],
    ['frictionTorque', 'Friction torque', 'N·m', 2],
    ['starterTorque', 'Starter torque at crank', 'N·m', 2],
    ['pushTorque', 'Bump-start torque at the crankshaft', 'N·m', 2],
    ['rpm', 'Filtered crankshaft speed', 'rpm', 0],
    ['dynoPower', 'Dynamometer absorbed power', 'kW', 2],
    ['imep', 'Indicated mean effective pressure', 'bar', 2],
    ['bmep', 'Brake mean effective pressure', 'bar', 2],
    ['pmep', 'Pumping mean effective pressure', 'bar', 2],
    ['efficiency', 'Brake thermal efficiency', '%', 1],
    ['bsfc', 'Brake specific fuel consumption', 'g/kWh', 0],
  ],
};

const displayPrecision = {
  rpm: 0, brakeTorque: 1, brakePower: 2, map: 1, dynoTorque: 1, dynoPower: 2,
  exhaustTemp: 0, exhaustFlow: 2, co2: 2, co: 2, o2: 2, hc: 0, nox: 0,
  cylinderPressure: 2, cylinderVolume: 1, intakeValve: 2, exhaustValve: 2,
};
const formatters = [0, 1, 2, 3].map((digits) => new Intl.NumberFormat('en', {
  minimumFractionDigits: digits,
  maximumFractionDigits: digits,
}));

for (const [heading, rows] of Object.entries(operatingGroups)) {
  for (const [key, , , precision] of rows) displayPrecision[key] = precision;
  const body = rows.map(([key, label, unit]) => (
    `<div><dt>${label}</dt><dd><span data-value="${key}">—</span> <small>${unit}</small></dd></div>`
  )).join('');
  byId('operating-data').insertAdjacentHTML('beforeend', `<section><h4>${heading}</h4><dl>${body}</dl></section>`);
}
const readingsElements = [...document.querySelectorAll('[data-value]')];

function showValue(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function showGauge(element, fraction) {
  const sweep = 270 * clamp(fraction, 0, 1);
  element.style.setProperty('--arc', `${sweep}deg`);
  element.style.setProperty('--progress', `${clamp(fraction, 0, 1) * 100}%`);
  element.style.setProperty('--needle', `${sweep - 135}deg`);
}

function updateSettingsFields(name, source) {
  const spec = bench.bounds(name);
  const value = bench.settings[name];
  for (const { number, range } of settingsControls.get(name)) {
    range.min = number.min = String(spec.min);
    range.max = number.max = String(spec.max);
    if (number !== source) number.value = String(Number(value.toFixed(name === 'lambda' ? 3 : 4)));
    if (range !== source) range.value = String(value);
    showGauge(range.closest('.dial'), (value - spec.min) / (spec.max - spec.min));
  }
  if (name === 'lambda') {
    if (source !== afrInput) afrInput.value = (value * STOICHIOMETRIC_AFR).toFixed(2);
    const mixture = Math.abs(value - 1) < 0.005 ? 'Stoichiometric' : value < 1 ? 'Rich' : 'Lean';
    byId('mixture-type').dataset.mixture = mixture.toLowerCase();
    showValue(byId('mixture-type'), mixture);
  }
  if (name === 'advance') {
    const timing = byId('timing-slider');
    timing.value = String(value);
    const degrees = Math.abs(value);
    const position = value === 0 ? 'Compression TDC' : degrees + (value > 0 ? '° BTDC' : '° ATDC');
    showValue(byId('timing-position'), position);
    const description = value === 0 ? 'At compression top dead center' :
      degrees + '° ' + (value > 0 ? 'before' : 'after') + ' compression top dead center';
    timing.setAttribute('aria-valuetext', description);
    timing.closest('.timing-scale').dataset.nominal = String(value >= 5 && value <= 35);
  }
}

function editSetting(name, input, commit) {
  const spec = bench.bounds(name);
  const inputValue = input.valueAsNumber;
  if (!Number.isFinite(inputValue)) {
    if (commit) updateSettingsFields(name);
    return;
  }
  const value = input === afrInput ? inputValue / STOICHIOMETRIC_AFR : inputValue;
  if (!commit && (value < spec.min || value > spec.max)) return;
  if (name === 'dynoTorque') {
    bench.set('dynoMode', 'torque');
    updateDynoMode();
  }
  bench.set(name, clamp(value, spec.min, spec.max));
  updateSettingsFields(name, commit ? undefined : input);
  if (name === 'cylinders') showPreset();
  lastReading = -Infinity;
}

function bindDial(dial, range, name) {
  let drag = null;
  dial.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    range.focus({ preventScroll: true });
    dial.setPointerCapture(event.pointerId);
    dial.dataset.dragging = '';
    drag = { startX: event.clientX, startY: event.clientY, value: range.valueAsNumber };
    event.preventDefault();
  });
  dial.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const { min, max } = bench.bounds(name);
    const distance = event.clientX - drag.startX + drag.startY - event.clientY;
    range.value = String(clamp(drag.value + distance * (max - min) / 150, min, max));
    editSetting(name, range, false);
  });
  dial.addEventListener('lostpointercapture', () => {
    drag = null;
    delete dial.dataset.dragging;
  });
}

for (const [index, holder] of [...document.querySelectorAll('[data-control]')].entries()) {
  const name = holder.dataset.control;
  const spec = settingSpecs[name];
  const title = holder.dataset.shortLabel ?? spec.label;
  const label = name === 'intakeLift' ? 'Intake maximum lift' : name === 'exhaustLift' ? 'Exhaust maximum lift' : spec.label;
  const numberId = `${name}-${index}-value`;
  holder.classList.add('setting');
  holder.innerHTML = `
    <label class="dial-label" for="${numberId}" title="${label}">${title}</label>
    <div class="dial-io">
      <div class="dial" title="Drag or use the arrow keys to adjust ${label.toLowerCase()}"><i aria-hidden="true"></i>
        <input class="sr-only" type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}" aria-label="${label}">
      </div>
      <span class="number-field"><input id="${numberId}" type="number" min="${spec.min}" max="${spec.max}" step="any" inputmode="decimal" aria-label="${label} in ${spec.unit}"><span>${spec.unit}</span></span>
    </div>
  `;
  const number = holder.querySelector('input[type="number"]');
  const range = holder.querySelector('input[type="range"]');
  if (!settingsControls.has(name)) settingsControls.set(name, []);
  settingsControls.get(name).push({ number, range });
  number.addEventListener('input', () => editSetting(name, number, false));
  number.addEventListener('change', () => editSetting(name, number, true));
  range.addEventListener('input', () => editSetting(name, range, false));
  bindDial(holder.querySelector('.dial'), range, name);
}

afrInput.min = (STOICHIOMETRIC_AFR * settingSpecs.lambda.min).toFixed(2);
afrInput.max = (STOICHIOMETRIC_AFR * settingSpecs.lambda.max).toFixed(2);
afrInput.addEventListener('input', () => editSetting('lambda', afrInput, false));
afrInput.addEventListener('change', () => editSetting('lambda', afrInput, true));
for (const input of toggles) input.addEventListener('change', () => bench.set(input.dataset.toggle, input.checked));
byId('timing-slider').addEventListener('input', event => editSetting('advance', event.target, false));

function updateDynoMode() {
  const mode = bench.settings.dynoMode;
  byId('dyno-mode').value = mode;
  const limited = bench.settings.dynoStop;
  byId('dyno-mode').querySelector('[value="hold"]').disabled = limited;
  byId('load-gauge').dataset.limited = String(limited);
  byId('dyno-stop').setAttribute('aria-pressed', String(limited));
  showValue(byId('limit-label'), limited ? `Stop on · ${bench.dynoStopTorque} N·m` : `Stop off · ${bench.dynoFullTorque} N·m`);
  for (const element of dynoSettings) element.dataset.modeActive = String(element.dataset.dynoModes === mode);
}
byId('dyno-mode').addEventListener('change', (event) => {
  bench.set('dynoMode', event.target.value);
  updateDynoMode();
  lastReading = -Infinity;
});
function selectSetup(name) {
  for (const option of setupButtons) option.setAttribute('aria-pressed', String(option.dataset.setup === name));
  for (const panel of document.querySelectorAll('[data-setup-panel]')) {
    panel.dataset.visible = String(name === 'all' || panel.dataset.setupPanel === name);
  }
}
for (const option of setupButtons) option.addEventListener('click', () => selectSetup(option.dataset.setup));
byId('dyno-stop').addEventListener('click', () => {
  bench.set('dynoStop', !bench.settings.dynoStop);
  for (const name of ['dynoTorque', 'dynoSpeed', 'dynoLimit']) updateSettingsFields(name);
  updateDynoMode();
  lastReading = -Infinity;
});
byId('load-demand').addEventListener('input', (event) => {
  bench.set('dynoMode', 'torque');
  bench.set('dynoTorque', event.target.valueAsNumber);
  event.target.value = String(bench.settings.dynoTorque);
  updateSettingsFields('dynoTorque');
  updateDynoMode();
  lastReading = -Infinity;
});

function syncControls() {
  showPreset();
  for (const name of settingsControls.keys()) updateSettingsFields(name);
  for (const input of toggles) input.checked = bench.settings[input.dataset.toggle];
  updateDynoMode();
}

function inspect(angle, paused = true) {
  inspecting = paused;
  viewAngle = angle;
  showValue(byId('inspect'), paused ? 'Resume view' : 'Pause view');
  byId('inspect').setAttribute('aria-pressed', String(paused));
  lastReading = -Infinity;
}

byId('inspect').addEventListener('click', () => inspect(viewAngle, !inspecting));
byId('zoom-chamber').addEventListener('click', (event) => {
  chamberZoomed = !chamberZoomed;
  event.currentTarget.setAttribute('aria-pressed', String(chamberZoomed));
  showValue(event.currentTarget, chamberZoomed ? 'Full engine' : 'Zoom chamber');
});
angleInput.addEventListener('input', () => inspect(angleInput.valueAsNumber));
byId('step-back').addEventListener('click', () => inspect(wrapAngle(viewAngle - 15)));
byId('step-forward').addEventListener('click', () => inspect(wrapAngle(viewAngle + 15)));
byId('view-speed').addEventListener('change', (event) => {
  viewSpeed = Number(event.target.value);
  inspect(viewAngle, reducedMotion.matches);
});
for (const button of valvePhaseButtons) button.addEventListener('click', () => inspect(Number(button.dataset.viewAngle)));
for (const button of modeButtons) button.addEventListener('click', () => {
  plotMode = button.dataset.plotMode;
  for (const option of modeButtons) option.setAttribute('aria-pressed', String(option === button));
  byId('thermal-legend').hidden = plotMode !== 'thermal';
  const plots = {
    speed: ['Shaft speed', 'Instantaneous crankshaft speed over the last six seconds.'],
    thermal: ['Temperatures', 'Block, cylinder head, piston and coolant temperatures over the last two minutes.'],
    burn: ['Fuel burned', 'Percentage of trapped fuel consumed over crank angle.'],
    torque: ['Gas torque', 'Gas torque versus crank angle. Negative torque slows the crankshaft.'],
    exhaust: ['Exhaust afterfire', 'Mean and maximum source overpressure in kilopascals against stored exhaust fuel in milligrams.'],
    auto: ['Autoignition power', 'Last thermal firing heat-release rate in kilowatts versus crank angle.'],
  };
  const [title, description] = plots[plotMode] ?? ['Cylinder pressure', 'Cylinder pressure over the four-stroke cycle.'];
  showValue(byId('pressure-title'), title);
  plot.setAttribute('aria-label', description);
  lastReading = -Infinity;
});

const starter = byId('starter');
let heldBy = null;
function switchgear() {
  byId('contact').setAttribute('aria-pressed', String(bench.contactOn));
  showValue(byId('contact-state'), bench.contactOn ? 'ON' : 'OFF');
  starter.setAttribute('aria-pressed', String(bench.cranking));
}
function releaseStarter() {
  heldBy = null;
  bench.releaseStarter();
  switchgear();
}
function holdStarter(source) {
  if (heldBy !== null) return;
  heldBy = source;
  bench.engageStarter();
  switchgear();
  if (!soundMutedByUser && !sound.enabled) void enableSound();
}
byId('contact').addEventListener('click', () => {
  bench.setContact(!bench.contactOn);
  if (bench.contactOn && !soundMutedByUser && !sound.enabled) void enableSound();
  switchgear();
});
byId('push-shaft').addEventListener('click', () => {
  bench.pushShaft();
  if (!soundMutedByUser && !sound.enabled) void enableSound();
});
starter.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary) return;
  starter.setPointerCapture(event.pointerId);
  holdStarter(event.pointerId);
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  starter.addEventListener(type, (event) => { if (heldBy === event.pointerId) releaseStarter(); });
}
starter.addEventListener('keydown', (event) => {
  if (event.key !== ' ' && event.key !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) holdStarter(event.key);
});
window.addEventListener('keyup', (event) => { if (heldBy === event.key) releaseStarter(); });
starter.addEventListener('blur', () => { if (typeof heldBy === 'string') releaseStarter(); });
window.addEventListener('blur', releaseStarter);
window.addEventListener('pagehide', releaseStarter);
byId('dry-chamber').addEventListener('click', () => {
  bench.cleanChamber();
  displayedCycle = bench.cycle;
  lastReading = -Infinity;
});
function showPreset() {
  const { preset } = bench;
  const full = bench.dynoFullTorque;
  const demand = byId('load-demand');
  demand.max = String(full);
  const marks = [0, 0.25, 0.5, 0.75, 1].map(share => String(Math.round(full * share)));
  marks[4] += ' N·m';
  byId('load-scale').replaceChildren(...marks.map(text => Object.assign(document.createElement('span'), { textContent: text })));
  byId('load-gauge').style.setProperty('--stop-share', `${100 * bench.dynoStopTorque / full}%`);
  byId('engine-preset').value = preset.id;
  const order = preset.engine.firingOrder.length > 1 ? ` · firing order ${preset.engine.firingOrder.join('-')}` : '';
  showValue(byId('preset-summary'), preset.summary + order);
  for (const element of document.querySelectorAll('[data-needs]')) {
    const needs = element.dataset.needs;
    element.hidden = needs === 'choke' ? !bench.hasChoke : needs === 'vehicle' ? !bench.hasVehicle : !bench.hasAdvanceCurve;
  }
  byId('fuel-knobs').className = `knob-grid ${bench.hasChoke ? 'six' : 'five'}`;
  if (bench.hasVehicle) {
    const { spec } = bench.vehicle;
    showValue(byId('vehicle-summary'), `${Math.round(spec.mass)} kg · ${spec.gearRatios.length} speeds ` +
      `${spec.gearRatios.map(ratio => ratio.toFixed(2)).join(' / ')} · final drive ${spec.finalDrive.toFixed(2)}`);
  }
  const cylinders = bench.cylinders;
  const layout = cylinders === 1 ? 'Single cylinder' : `${cylinders} cylinders`;
  showValue(byId('engine-description'), `${layout} · Four-stroke gasoline · `);
  showValue(byId('cutaway-title'), cylinders === 1 ? 'Cylinder cutaway' : `Cylinder 1 of ${cylinders} · cutaway`);
}

const presetSelect = byId('engine-preset');
presetSelect.replaceChildren(...presets.map(({ id, name }) => new Option(name, id)));

function restartBench(presetId) {
  if (presetId) bench.loadPreset(presetId);
  else bench.reset();
  releaseStarter();
  displayedCycle = bench.cycle;
  displayedRpm = 0;
  settlingUntil = 0;
  log.length = 0;
  lastLog = -Infinity;
  viewSpeed = 1;
  byId('view-speed').value = String(viewSpeed);
  inspect(bench.angle, reducedMotion.matches);
  syncControls();
}

byId('reset').addEventListener('click', () => restartBench());
presetSelect.addEventListener('change', () => restartBench(presetSelect.value));

const soundButton = byId('sound');
async function enableSound() {
  if (soundOpening) return;
  soundOpening = true;
  showValue(byId('sound-label'), 'Opening sound…');
  try {
    const enabled = await sound.enable();
    soundButton.setAttribute('aria-pressed', String(enabled));
    byId('volume-control').hidden = !enabled;
    showValue(byId('sound-label'), enabled ? 'Mute sound' : 'Enable sound');
  } catch {
    showValue(byId('sound-label'), 'Retry sound');
  } finally {
    soundOpening = false;
  }
}

soundButton.addEventListener('click', () => {
  if (sound.enabled) {
    soundMutedByUser = true;
    sound.mute();
    soundButton.setAttribute('aria-pressed', 'false');
    byId('volume-control').hidden = true;
    showValue(byId('sound-label'), 'Enable sound');
  } else {
    soundMutedByUser = false;
    void enableSound();
  }
});
byId('volume').addEventListener('input', (event) => sound.updateVolume(Number(event.target.value) / 100));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { releaseStarter(); sound.silence(); }
});
byId('model-notes').addEventListener('click', () => byId('model-dialog').showModal());
byId('show-data').addEventListener('click', () => byId('data-dialog').showModal());

function readingsFor(sample, cycle = bench.cycle) {
  const readings = bench.readings();
  const moving = bench.rpm > 0;
  return {
    ...readings,
    fuelBurnedAtAngle: sample.burnedFuel * 1e6,
    cylinderRawFuel: sample.rawFuel * 1e6,
    currentBurnPercent: cycle.fuelAtSpark > 1e-12 ? sample.burned * 100 : null,
    exhaustProductPercent: moving && sample.exhaustFlow > 0.00003 ? sample.exhaustProducts * 100 : null,
    actualAfr: readings.lambda === null ? null : readings.lambda * STOICHIOMETRIC_AFR,
    cylinderPressure: sample.pressure / 1e5,
    cylinderTemperature: sample.temp - 273.15,
    cylinderVolume: sample.volume * 1e6,
    intakeValve: sample.intake,
    exhaustValve: sample.exhaust,
    intakePortFlow: moving ? sample.intakeFlow * 1000 : 0,
    exhaustPortFlow: moving ? sample.exhaustFlow * 1000 : 0,
    intakeJet: moving ? sample.intakeJet : 0,
    chargeSpeed: moving ? sample.chargeSpeed : 0,
    pistonPosition: sample.position * 1000,
    rodLength: bench.cycle.geometry.rod * 1000,
    overlap: bench.settings.intakeOpen + bench.settings.exhaustClose,
    displacement: bench.cycle.geometry.totalSwept * 1e6,
  };
}

function showReadings(values, sample) {
  byId('export-thermal').disabled = bench.autoEventLog.length === 0;
  for (const node of readingsElements) {
    const name = node.dataset.value;
    const value = values[name];
    const precision = displayPrecision[name];
    const rounded = value !== null && Math.abs(value) < 0.5 * 10 ** -precision ? 0 : value;
    showValue(node, value === null ? '—' : formatters[precision].format(rounded));
  }

  const speedScale = bench.settings.revLimiterEnabled ? bench.settings.revLimit : Math.max(10000, Math.ceil(values.rpm / 2000) * 2000);
  const max = { rpm: speedScale, brakeTorque: bench.preset.gauges.torque, brakePower: bench.preset.gauges.power, map: 115,
    dynoTorque: bench.settings.dynoStop ? bench.dynoStopTorque : bench.dynoFullTorque, exhaustTemp: 1100 };
  for (const meter of meters) {
    const key = meter.dataset.meter;
    showGauge(meter, (key === 'rpm' ? values.instantRpm : values[key]) / max[key]);
  }

  const status = bench.status;
  showValue(byId('engine-status'), status);
  byId('engine-status').dataset.state = status.toLowerCase().replace(' ', '-');
  const names = { backfire: 'Intake backfire', afterfire: 'Exhaust afterfire', knock: 'Engine knock', auto: 'Autoignition without spark' };
  const recent = combustionEvents.filter(key => bench.time - bench.lastCombustion[key].time < 1.2);
  const alert = byId('combustion-alert');
  alert.hidden = recent.length === 0;
  showValue(alert, recent.map(key => names[key]).join(' · '));
  const plugState = values.plugFouled ? 'Fouled plug' : values.plugWetness >= 15 ? 'Wet plug' : 'Dry plug';
  showValue(byId('plug-condition'), plugState);
  const service = byId('dry-chamber');
  service.dataset.fouled = String(values.plugFouled);
  service.style.setProperty('--wet-level', values.plugWetness.toFixed(1) + '%');
  service.title = plugState + ' · ' + values.plugWetness.toFixed(0) + '% wetting · Chamber fuel film ' + values.wallFilmMass.toFixed(2) + ' mg';
  if (bench.hasAdvanceCurve) {
    showValue(byId('timing-total'), bench.settings.advanceCurve ? `total ${values.sparkAdvance.toFixed(0)}°` : 'curve off');
  }
  if (bench.hasVehicle) {
    const gear = bench.settings.gear === 0 ? 'neutral' : `gear ${bench.settings.gear}`;
    const mode = bench.roadMode ? (bench.vehicle.locked ? 'clutch locked' : bench.settings.gear ? 'clutch slipping' : '') : 'select Road mode to drive';
    showValue(byId('vehicle-state'), `${values.vehicleSpeed.toFixed(0)} km/h · ${gear}${mode ? ' · ' + mode : ''}`);
  }
  showValue(byId('brake-command'), values.dynoDemand.toFixed(1) + ' N·m');
  byId('load-demand').value = String(values.dynoDemand);
  byId('load-demand').setAttribute('aria-valuetext', values.dynoDemand.toFixed(1) + ' N·m');
  byId('load-gauge').style.setProperty('--measured', Math.min(100, 100 * values.dynoTorque / bench.dynoFullTorque) + '%');
  showValue(byId('displacement'), `${values.displacement.toFixed(1)} cm³`);
  const captions = {
    thermal: 'Last 2 min · °C', speed: 'Instantaneous · last 6 s', burn: 'Trapped fuel · %',
    torque: 'Negative torque slows the shaft', exhaust: 'Mean (green) · maximum (copper) · 0.25 mg bins',
    auto: bench.lastAutoCycle ? `Last firing · ${bench.lastAutoCycle.peakKW.toFixed(1)} kW peak` : 'Waiting for a thermal firing',
  };
  showValue(byId('pressure-caption'), captions[plotMode] ?? (values.rpm === 0 ? 'Motored reference' : 'Absolute pressure'));
  showValue(byId('view-angle'), `${String(Math.round(viewAngle)).padStart(3, '0')}°`);
  angleInput.value = String(Math.round(viewAngle));
  const phase = Math.floor(viewAngle % 720 / 180);
  for (const button of valvePhaseButtons) button.setAttribute('aria-pressed', String(Number(button.dataset.stroke) === phase));
  if (plotMode === 'thermal') drawTimeTrace(plot, bench.thermalTrace, bench.time, true);
  else if (plotMode === 'speed') drawTimeTrace(plot, bench.speedTrace, bench.time, false);
  else if (plotMode === 'exhaust' || plotMode === 'auto') drawCombustionCurve(plot, bench, plotMode === 'exhaust');
  else drawPressurePlot(plot, displayedCycle, sample, plotMode);
}

function storeReading() {
  if (log.length >= LOG_LIMIT) log.shift();
  log.push({ ...readingsFor(sampleCycle(bench.cycle, bench.angle)), crankAngle: bench.angle,
    contactOn: bench.contactOn, starterHeld: bench.cranking, fuelOn: bench.fuelOn, sparkOn: bench.sparkOn,
    status: bench.status, ...prefixedSettings() });
}

function prefixedSettings() {
  return Object.fromEntries(Object.entries(bench.settings).map(([name, value]) => [`setting_${name}`, value]));
}

const csvUnits = {
  ...Object.fromEntries(Object.values(operatingGroups).flat().map(([name, , unit]) => [name, unit])),
  ...Object.fromEntries(Object.entries(settingSpecs).map(([name, spec]) => [`setting_${name}`, spec.unit])),
  time: 's', rpm: 'rpm', brakeTorque: 'N·m', brakePower: 'kW', map: 'kPa(a)', dynoTorque: 'N·m', dynoPower: 'kW',
  exhaustTemp: '°C', exhaustFlow: 'g/s', co2: 'vol%', co: 'vol%', o2: 'vol%', hc: 'ppmC', nox: 'ppm',
  cylinderPressure: 'bar(a)', cylinderTemperature: '°C', cylinderVolume: 'cm³', intakeValve: 'mm', exhaustValve: 'mm',
  displacement: 'cm³', crankAngle: '°CA',
};

function downloadCSV(filename, headers, records) {
  const rows = records.map(row => row.map(value => {
    if (Number.isFinite(value)) return Number(value.toFixed(5));
    return value ?? '';
  }).join(','));
  const url = URL.createObjectURL(new Blob(['\uFEFF', headers.join(','), '\r\n', rows.join('\r\n'), '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

byId('export-log').addEventListener('click', () => {
  if (!log.length) storeReading();
  const columns = Object.keys(log[0]);
  const headers = columns.map((key) => {
    const name = key.replace(/([a-z])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase();
    return csvUnits[key] ? `${name} (${csvUnits[key]})` : name;
  });
  downloadCSV('piston-bench-log.csv', headers, log.map(row => columns.map(key => row[key])));
});

byId('export-thermal').addEventListener('click', () => {
  const headers = ['Time (s)', 'Onset (deg CA)', 'Speed (rpm)', 'Quench probability (%)', 'Result',
    'Heat released (J)', 'Peak heat-release rate (kW)', 'Indicated cycle work (J)', 'Mean indicated cycle power (kW)'];
  downloadCSV('thermal-ignition-events.csv', headers, bench.autoEventLog.map(e =>
    [e.time, e.angle, e.rpm, e.chance, e.result, e.energyJ, e.peakKW, e.workJ, e.indicatedKW]));
});

function frame(now) {
  const dt = lastFrame === undefined ? 0 : Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  const steps = Math.max(1, Math.ceil(dt * 90));
  let shaftTravel = 0;
  const liveView = !inspecting && viewSpeed === 1;
  const exhaustExposure = liveView ? { headerGlow: 0, tailGlow: 0, outletFlame: 0 } : null;
  for (let index = 0; index < steps; index += 1) shaftTravel += bench.step(dt / steps, exhaustExposure);
  const angularSweep = inspecting ? 0 : shaftTravel * viewSpeed;
  const previousAngle = viewAngle;
  if (!inspecting) {
    viewAngle = viewSpeed === 1 ? bench.angle : wrapAngle(viewAngle + angularSweep);
  }

  if (displayedRevision !== bench.settingsRevision) {
    displayedRevision = bench.settingsRevision;
    settlingUntil = now + 350;
  }
  // Keep one coherent firing trace for a slow or paused visual cycle. Live
  // changes to the charge and the clearing of residual gases still appear.
  if (viewAngle < previousAngle || (!inspecting && viewSpeed === 1) || !bench.firing || !displayedCycle.ignition ||
    now < settlingUntil || Math.abs(bench.rpm - displayedRpm) > 180) {
    displayedCycle = bench.cycle;
    displayedRpm = bench.rpm;
  }
  const sample = sampleCycle(displayedCycle, viewAngle);
  drawEngine(drawing, sample, bench, angularSweep, displayedCycle, chamberZoomed, liveView, exhaustExposure);
  sound.update(bench, inspecting ? 0 : viewSpeed, viewAngle, displayedCycle);

  if (now - lastReading >= 85) {
    showReadings(readingsFor(sample, displayedCycle), sample);
    lastReading = now;
  }
  if (bench.time - lastLog >= 0.196) {
    storeReading();
    lastLog = bench.time;
  }
  window.requestAnimationFrame(frame);
}

syncControls();
selectSetup('ambient');
switchgear();
inspect(viewAngle, inspecting);
window.requestAnimationFrame(frame);
