import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const file = fileURLToPath(import.meta.url);
const source = dirname(file);
const build = join(source, 'build');

export function options(args) {
  const { values } = parseArgs({ args, options: {
    sdk: { type: 'string' },
    runtime: { type: 'string' },
    scene: { type: 'string' },
    frames: { type: 'string', default: '90' },
    distance: { type: 'string', default: '3' },
    interactive: { type: 'boolean' },
  } });
  if (!values.sdk || !values.runtime || !values.scene?.toLowerCase().endsWith('.ply')) {
    throw new Error('Supply --sdk <loader folder> --runtime <simulator JSON> --scene <Photo.ply> [--frames 90] [--distance 3] [--interactive]');
  }
  const frames = Number(values.frames);
  const distance = Number(values.distance);
  if (!Number.isInteger(frames) || frames < 1 || frames > 3600) throw new Error('Expected 1–3600 frames');
  if (!(distance > 0.05 && distance < 100)) throw new Error('Expected a camera distance between 0.05 and 100');
  return { sdk: resolve(values.sdk), runtime: resolve(values.runtime), scene: resolve(values.scene),
    frames, distance, interactive: Boolean(values.interactive) };
}

// The Khronos loader reads this variable from the test child. Leave the
// developer's registered runtime, parent process and Tauri app alone.
export function simulatorEnv(env, config, manifest) {
  if (manifest?.file_format_version !== '1.0.0' || manifest.runtime?.name !== 'OpenXR Simulator' ||
      !/^(?:\.[\\/])?openxr_simulator\.dll$/i.test(manifest.runtime.library_path)) {
    throw new Error('Expected the x64 OpenXR Simulator manifest with its adjacent DLL');
  }
  return { ...env, XR_RUNTIME_JSON: config.runtime, OPENXR_SIM_FRAME_TIMELINE: '0',
    SIMXR_AUTOMATION_ONLY: config.interactive ? '0' : '1' };
}

function run(command, args, env = process.env, timeout = 180000) {
  const result = spawnSync(command, args, { env, stdio: 'inherit', timeout });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(command + ' failed (' + (result.signal ?? result.status) + ')');
}

function main() {
  const config = options(process.argv.slice(2));
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Run the OpenXR Simulator launcher in x64 Windows. Use IWER for WebXR.');
  }
  const manifest = JSON.parse(readFileSync(config.runtime, 'utf8'));
  const env = simulatorEnv(process.env, config, manifest);
  for (const path of [join(dirname(config.runtime), 'openxr_simulator.dll'), config.scene,
    join(config.sdk, 'x64/bin/openxr_loader.dll'), join(config.sdk, 'include/openxr/openxr.h')]) {
    if (!statSync(path).isFile()) throw new Error('Missing input file ' + path);
  }
  run('cmake', ['-S', source, '-B', build, '-A', 'x64', '-DOPENXR_SDK=' + config.sdk]);
  run('cmake', ['--build', build, '--config', 'Release']);
  run('ctest', ['--test-dir', build, '-C', 'Release', '--output-on-failure']);
  run(join(build, 'Release/photo-xr.exe'),
    [config.scene, String(config.frames), String(config.distance)], env, 30000 + config.frames * 200);
}

if (process.argv[1] && resolve(process.argv[1]) === file) {
  try { main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
