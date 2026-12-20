/**
 * In-process stand-in for `vscode-languageclient/node`, aliased in `vitest.config.ts` so the
 * extension-host smoke test never loads the real client (which needs the VS Code host). Never
 * shipped.
 */
export const TransportKind = { stdio: 0, ipc: 1, pipe: 2, socket: 3 } as const;

export class LanguageClient {
  constructor(
    readonly id: string,
    readonly name: string,
    readonly serverOptions: unknown,
    readonly clientOptions: unknown,
  ) {}
  start(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
}

export type ServerOptions = unknown;
