// The built engine program, or undefined. Tests that need it are skipped without it, unless GK_ENGINE_REQUIRED is
// set, as it is in CI's engine job: there a missing engine is a failure.
import { findEngine } from '../src/find-engine.ts';

export const engineProgram: string | undefined = findEngine() ?? undefined;

if (!engineProgram && process.env.GK_ENGINE_REQUIRED) {
  throw new Error('GK_ENGINE_REQUIRED is set, but no built engine was found. Build it first: see engine/CMakeLists.txt.');
}
