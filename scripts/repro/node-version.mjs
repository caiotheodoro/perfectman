/** Shared Node runtime guard for the reproduction path. */
export function assertNode22(version = process.version) {
  const match = /^v(\d+)\./.exec(version);
  if (!match || Number(match[1]) !== 22) {
    throw new Error(`perfectman reproduction requires Node 22.x (see .nvmrc); current runtime is ${version}. Use Node 22 rather than continuing into native-module build or runtime failure.`);
  }
}
