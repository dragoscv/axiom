/**
 * The extension is bundled as CommonJS, where `__dirname` is defined. The smoke test runs the
 * source under ESM, so a bare `__dirname` would be a ReferenceError; provide it on the global
 * object, pointing at this `test/` directory, so `dirname(__dirname)` is the package root and the
 * extension can read its own `package.json`. Test-only.
 */
import { fileURLToPath } from "node:url";

Object.defineProperty(globalThis, "__dirname", {
  value: fileURLToPath(new URL(".", import.meta.url)),
  configurable: true,
});
