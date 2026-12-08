import chevetteScooter1976 from './chevrolet-chevette-scooter-1976.js';
import testSingleCylinder from './test-single-cylinder.js';
import { settingsFrom, specFor } from '../settings.js';

// A preset is plain data: engine metadata, dynamometer capacity, gauge
// scales, control range overrides and setting overrides. Register each engine
// here so the simulation can work with any preset.
export const presets = [chevetteScooter1976, testSingleCylinder];
export const DEFAULT_PRESET_ID = chevetteScooter1976.id;
export const TEST_PRESET_ID = testSingleCylinder.id;

export function getPreset(id = DEFAULT_PRESET_ID) {
  const preset = presets.find(candidate => candidate.id === id);
  if (!preset) throw new Error(`Unknown engine preset: ${id}`);
  return preset;
}

export function presetSettings(id = DEFAULT_PRESET_ID) {
  return settingsFrom(getPreset(id).settings);
}

export function presetSpec(id, name) {
  return specFor(name, getPreset(id).ranges);
}
