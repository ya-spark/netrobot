import { Calculator, type SheetEngine } from '@netrobot/api';
import address from '@ironcalc/wasm/wasm_bg.wasm?url';

let loaded: Promise<SheetEngine> | undefined;

/** The same engine as on the server, so that numbers change while they are typed. */
export async function calculator(): Promise<Calculator> {
  loaded ??= import('@ironcalc/wasm').then(async ({ default: init, Model }) => {
    await init({ module_or_path: address });
    return Model as unknown as SheetEngine;
  });
  try {
    return new Calculator(await loaded);
  } catch (error) {
    // The next one tries again.
    loaded = undefined;
    throw error;
  }
}
