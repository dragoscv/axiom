import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Only the pure logic (`src/status.ts`) is unit-tested; `extension.ts` needs the VS Code host.
export default defineConfig({
  resolve: {
    // The extension imports the VS Code host modules; the smoke test drives `activate()` against
    // in-process stubs so it runs under plain vitest (no extension host, no window).
    alias: [
      {
        find: /^vscode-languageclient\/node$/,
        replacement: fileURLToPath(new URL("./test/languageclient-stub.ts", import.meta.url)),
      },
      {
        find: /^vscode$/,
        replacement: fileURLToPath(new URL("./test/vscode-stub.ts", import.meta.url)),
      },
    ],
  },
  test: {
    name: "vscode-axm",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    environment: "node",
    setupFiles: ["./test/setup.ts"],
  },
});
