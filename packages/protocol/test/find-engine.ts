// Where the built engine program is. Tests that need it are skipped when it has not been built, unless
// GK_ENGINE_REQUIRED is set, as it is in CI's engine job: there a missing engine is a failure.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const name = process.platform === 'win32' ? 'groovekeeper-engine.exe' : 'groovekeeper-engine';
const places = [process.env.GK_ENGINE, `engine/build/Release/${name}`, `engine/build/${name}`, `engine/build/Debug/${name}`];

export const engineProgram: string | undefined = places
  .filter((place): place is string => !!place)
  .map((place) => resolve(root, place))
  .find((place) => existsSync(place));

/** The folder that holds "GK Test Gain.vst3", the plugin built from engine/tests/test_plugin. */
export const testPluginFolder: string | undefined = [
  process.env.GK_TEST_PLUGIN_FOLDER,
  'engine/build/tests/test_plugin/gk_test_gain_artefacts/Release/VST3',
  'engine/build/tests/test_plugin/gk_test_gain_artefacts/Debug/VST3',
  'engine/build/tests/test_plugin/gk_test_gain_artefacts/VST3',
]
  .filter((place): place is string => !!place)
  .map((place) => resolve(root, place))
  .find((place) => existsSync(resolve(place, 'GK Test Gain.vst3')));

if (engineProgram && !testPluginFolder && process.env.GK_ENGINE_REQUIRED) {
  throw new Error('GK_ENGINE_REQUIRED is set, but the test plugin was not found. It is built with the engine.');
}

if (!engineProgram && process.env.GK_ENGINE_REQUIRED) {
  throw new Error('GK_ENGINE_REQUIRED is set, but no built engine was found. Build it first: see engine/CMakeLists.txt.');
}
