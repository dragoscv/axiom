/**
 * Minimal in-process stand-in for the `vscode` module, so `activate()` can be smoke-tested in
 * vitest without the real extension host. Only the surface the extension touches is provided.
 * Aliased in `vitest.config.ts`; never shipped.
 */
type Listener = (...args: unknown[]) => unknown;

class Disposable {
  dispose(): void {}
}

export class EventEmitter<T> {
  #listeners: Array<(e: T) => void> = [];
  readonly event = (listener: (e: T) => void): Disposable => {
    this.#listeners.push(listener);
    return new Disposable();
  };
  fire(data: T): void {
    for (const l of this.#listeners) l(data);
  }
}

export const StatusBarAlignment = { Left: 1, Right: 2 } as const;
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 } as const;

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  constructor(readonly id: string) {}
}

export class TreeItem {
  id?: string;
  description?: string;
  tooltip?: string;
  contextValue?: string;
  iconPath?: unknown;
  command?: { command: string; title: string; arguments?: unknown[] };
  constructor(
    readonly label: string,
    readonly collapsibleState: number,
  ) {}
}

interface StatusBarItemLike {
  id: string;
  name: string;
  text: string;
  tooltip: string;
  command?: string;
  backgroundColor?: unknown;
  accessibilityInformation?: { label: string; role?: string };
  show(): void;
  hide(): void;
  dispose(): void;
}

interface Folder {
  name: string;
  index: number;
  uri: { scheme: string; fsPath: string; toString(): string };
}

interface State {
  folders: Folder[];
  trusted: boolean;
  activeEditor: { document: { uri: { fsPath: string } } } | undefined;
  warningAnswer: string | undefined;
  quickPickAnswer: { label: string } | undefined;
}

const state: State = {
  folders: [],
  trusted: true,
  activeEditor: undefined,
  warningAnswer: undefined,
  quickPickAnswer: undefined,
};

export const __axiomTest = {
  state,
  commands: new Map<string, Listener>(),
  executedCommands: [] as string[],
  statusItems: [] as StatusBarItemLike[],
  treeViews: [] as Array<{ id: string; options: { treeDataProvider: unknown } }>,
  watchers: [] as string[],
  disposables: 0,
  reset(): void {
    state.folders = [];
    state.trusted = true;
    state.activeEditor = undefined;
    state.warningAnswer = undefined;
    state.quickPickAnswer = undefined;
    this.commands.clear();
    this.executedCommands = [];
    this.statusItems = [];
    this.treeViews = [];
    this.watchers = [];
    this.disposables = 0;
  },
  folder(fsPath: string, name = fsPath): Folder {
    return {
      name,
      index: state.folders.length,
      uri: { scheme: "file", fsPath, toString: () => `file://${fsPath}` },
    };
  },
};

function makeStatusBarItem(id: string): StatusBarItemLike {
  const item: StatusBarItemLike = {
    id,
    name: "",
    text: "",
    tooltip: "",
    show() {},
    hide() {},
    dispose() {
      __axiomTest.disposables++;
    },
  };
  __axiomTest.statusItems.push(item);
  return item;
}

export const commands = {
  registerCommand(id: string, cb: Listener): Disposable {
    __axiomTest.commands.set(id, cb);
    return new Disposable();
  },
  executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
    __axiomTest.executedCommands.push(id);
    const cb = __axiomTest.commands.get(id);
    return Promise.resolve(cb === undefined ? undefined : cb(...args));
  },
};

export const window = {
  get activeTextEditor(): State["activeEditor"] {
    return state.activeEditor;
  },
  createStatusBarItem(id: string): StatusBarItemLike {
    return makeStatusBarItem(id);
  },
  createOutputChannel(): { appendLine(s: string): void; show(): void; append(s: string): void } {
    return { appendLine() {}, show() {}, append() {} };
  },
  createTreeView(id: string, options: { treeDataProvider: unknown }): Disposable {
    __axiomTest.treeViews.push({ id, options });
    return new Disposable();
  },
  showWarningMessage(): Promise<string | undefined> {
    return Promise.resolve(state.warningAnswer);
  },
  showInformationMessage(): Promise<string | undefined> {
    return Promise.resolve(undefined);
  },
  showQuickPick(
    items: Array<{ label: string }> | Promise<Array<{ label: string }>>,
  ): Promise<unknown> {
    if (state.quickPickAnswer !== undefined) return Promise.resolve(state.quickPickAnswer);
    return Promise.resolve(Array.isArray(items) ? items[0] : undefined);
  },
  onDidChangeActiveTextEditor(): Disposable {
    return new Disposable();
  },
};

export const workspace = {
  get workspaceFolders(): Folder[] | undefined {
    return state.folders.length === 0 ? undefined : state.folders;
  },
  get isTrusted(): boolean {
    return state.trusted;
  },
  getConfiguration(): { get<T>(key: string, def?: T): T | undefined } {
    return {
      get<T>(key: string, def?: T): T | undefined {
        return key === "path" ? ("axiom-not-installed-xyz" as unknown as T) : def;
      },
    };
  },
  getWorkspaceFolder(uri: { fsPath: string }): Folder | undefined {
    return state.folders.find((f) => f.uri.fsPath === uri.fsPath);
  },
  createFileSystemWatcher(pattern: string): {
    pattern: string;
    onDidCreate(l: Listener): Disposable;
    onDidChange(l: Listener): Disposable;
    onDidDelete(l: Listener): Disposable;
    dispose(): void;
  } {
    __axiomTest.watchers.push(pattern);
    return {
      pattern,
      onDidCreate: () => new Disposable(),
      onDidChange: () => new Disposable(),
      onDidDelete: () => new Disposable(),
      dispose() {},
    };
  },
  onDidGrantWorkspaceTrust(): Disposable {
    return new Disposable();
  },
  onDidChangeConfiguration(): Disposable {
    return new Disposable();
  },
  onDidChangeWorkspaceFolders(): Disposable {
    return new Disposable();
  },
  onDidChangeActiveTextEditor(): Disposable {
    return new Disposable();
  },
};

export type ExtensionContext = {
  subscriptions: Array<unknown>;
};
export type StatusBarItem = StatusBarItemLike;
export type OutputChannel = { appendLine(s: string): void; show(): void; append(s: string): void };
export type QuickPickItem = { label: string; description?: string };
export type TreeDataProvider<T> = {
  getTreeItem(e: T): T;
  getChildren(e?: T): Promise<T[]>;
  onDidChangeTreeData?: unknown;
};
export type WorkspaceFolder = Folder;
