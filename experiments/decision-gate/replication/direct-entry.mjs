import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** True for direct CLI invocation, including symlinked temporary paths such as macOS `/var/folders`. */
export function isDirectExecution(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(importMetaUrl));
  } catch {
    return false;
  }
}
