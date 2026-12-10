import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const packageDirectory = resolve(fileURLToPath(new URL("../", import.meta.url)));
export const { version } = createRequire(import.meta.url)("../package.json") as { version: string };
