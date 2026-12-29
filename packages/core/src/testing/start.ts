import {
  type DataFolder,
  NetroRuntime,
  type NetroRuntimeOptions,
  productFolder,
} from '@netrobot/core/runtime';

/** A data folder for a test of the runtime by itself. */
export const testFolder = (root: string): DataFolder => productFolder('test', root);

/** The runtime by itself, as a product starts it. */
export async function startRuntime(options: NetroRuntimeOptions): Promise<NetroRuntime> {
  const runtime = await NetroRuntime.open(options);
  try {
    await runtime.start();
    return runtime;
  } catch (error) {
    await runtime.close();
    throw error;
  }
}

export async function stopRuntime(runtime: NetroRuntime | undefined): Promise<void> {
  await runtime?.stop();
  await runtime?.close();
}
