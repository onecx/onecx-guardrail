import { fanOut } from './fanout';
import { fanOutLimit } from './files';
import { parse } from './function-refs';
import { collectFunctions } from './functions';
import { ModuleReader } from './modules';
import { exceedsSignature } from './signature';
import { GuardrailConfig } from './types';

/**
 * Whether a file that is the same as in HEAD can violate a limit that it did not violate there. Only
 * the fan-out (barrels are looked through) and the callback contracts depend on other files.
 */
export function dependsOnOtherFiles(file: string, source: { config: GuardrailConfig; read: ModuleReader }): boolean {
  const { thresholds } = source.config;
  const sf = parse(file, source.read(file) ?? '');
  return fanOut(sf, source.read, file) > fanOutLimit(file, source.config) ||
    collectFunctions(sf).some((found) => exceedsSignature(found, thresholds));
}
