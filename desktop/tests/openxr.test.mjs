import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAbsolute } from 'node:path';
import { options, simulatorEnv } from '../openxr/run.mjs';

const args = ['--sdk', 'Khronos SDK', '--runtime', 'Simulator/openxr_simulator.json',
  '--scene', 'exports/first photo.ply'];
const manifest = {
  file_format_version: '1.0.0',
  runtime: { name: 'OpenXR Simulator', library_path: '.\\openxr_simulator.dll' },
};

test('selects the simulator in a child environment and leaves the parent unchanged', () => {
  const parent = Object.freeze({ PATH: 'keep', XR_RUNTIME_JSON: 'headset.json' });
  const config = options(args);
  const child = simulatorEnv(parent, config, manifest);
  assert.equal(child.XR_RUNTIME_JSON, config.runtime);
  assert.ok(isAbsolute(child.XR_RUNTIME_JSON) && isAbsolute(config.sdk) && isAbsolute(config.scene));
  assert.equal(child.PATH, 'keep');
  assert.equal(child.SIMXR_AUTOMATION_ONLY, '1');
  assert.equal(parent.XR_RUNTIME_JSON, 'headset.json');
  assert.equal(simulatorEnv({}, options([...args, '--interactive']), manifest).SIMXR_AUTOMATION_ONLY, '0');
});

test('rejects missing scene, invalid frame budgets and invalid camera distances', () => {
  assert.throws(() => options(args.slice(0, -2)), /--scene/);
  for (const bad of ['-3', '0', '1.2', '3601', 'nan']) {
    assert.throws(() => options([...args, '--frames=' + bad]));
  }
  for (const bad of ['0', 'Infinity', '100', '3m']) {
    assert.throws(() => options([...args, '--distance=' + bad]));
  }
});

test('rejects other runtimes, 32-bit DLLs and references outside the simulator folder', () => {
  for (const change of [
    { name: 'Hardware runtime' }, { library_path: 'openxr_simulator-32.dll' },
    { library_path: '..\\openxr_simulator.dll' }, { library_path: 'C:\\openxr_simulator.dll' },
  ]) {
    assert.throws(() => simulatorEnv({}, options(args),
      { ...manifest, runtime: { ...manifest.runtime, ...change } }), /x64 OpenXR Simulator/);
  }
});
