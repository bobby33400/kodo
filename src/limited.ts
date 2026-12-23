/**
 * Stops a calculation that takes too long. A search pattern the model has
 * written can need years for one ordinary line, e.g. /^(\w+\s*)+;$/, and as
 * long as it runs, not even Esc works.
 */
import vm from "node:vm";

const box = vm.createContext({ work: null });
const script = new vm.Script("work()");

export class TookTooLong extends Error {}

/** Result of `work`, or TookTooLong after `ms`. Nothing else happens in kodo meanwhile, so keep it short. */
export function limited<T>(work: () => T, ms: number): T {
  box.work = work;
  try {
    return script.runInContext(box, { timeout: Math.ceil(ms) }) as T;
  } catch (e) {
    throw (e as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? new TookTooLong() : e;
  } finally {
    box.work = null;
  }
}
