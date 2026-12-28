import path from 'node:path';
import * as vscode from 'vscode';
import { exampleViewConfig, parseViewConfig, type GroupRule } from '../core/viewConfig';
import type { ReviewStorage } from '../storage/reviewStorage';
import {
  createViewConfig,
  extensionFolder,
  findViewConfig,
  getFreeName,
  getNameProblem,
  listViewConfigs,
  readViewConfig,
  viewConfigExtension,
  viewConfigFolder,
} from '../storage/viewConfigFiles';
import { watchFiles } from './fileWatcher';

/** The view configs of a repository, and what the active one contains. */
export interface LoadedViewConfigs {
  readonly names: readonly string[];
  /** The name of the active view config, or undefined for the default view. */
  readonly active?: string;
  /** Empty for the default view, and when the file cannot be used. */
  readonly groups: readonly GroupRule[];
  readonly isInvalid?: boolean;
}

/** Reads, creates and opens view configs, and remembers which one is active. */
export class ViewConfigs {
  constructor(private readonly storage: ReviewStorage) {}

  async load(repositoryPath: string): Promise<LoadedViewConfigs> {
    const names = await listViewConfigs(repositoryPath);
    const chosen = this.storage.getActiveViewConfig(repositoryPath);
    // The file can be gone, for example on another branch.
    const active = names.find((name) => name === chosen);
    if (active === undefined) {
      return { names, groups: [] };
    }
    const text = await readViewConfig(repositoryPath, active).catch(() => undefined);
    const config = text === undefined ? undefined : parseViewConfig(text);
    return { names, active, groups: config?.groups ?? [], isInvalid: !config };
  }

  /** Remembers which view config is active. Without a name, that is the default view. */
  async use(repositoryPath: string, name: string | undefined): Promise<void> {
    await this.storage.saveActiveViewConfig(repositoryPath, name);
  }

  /** Asks for a name, creates that view config and uses it. Returns undefined when cancelled. */
  async create(repositoryPath: string): Promise<string | undefined> {
    const name = await askName(await listViewConfigs(repositoryPath));
    if (name !== undefined) {
      await createViewConfig(repositoryPath, name, exampleViewConfig);
      await this.use(repositoryPath, name);
    }
    return name;
  }

  /** Calls back when a view config was saved, added or deleted, also when Git ignores it. */
  watch(repositoryPath: string, onDidChange: () => void): vscode.Disposable {
    // Everything in the folder, because deleting that is not reported for each file in it.
    const folder = path.posix.basename(viewConfigFolder);
    const pattern = `${extensionFolder}/{*${viewConfigExtension},${folder}/**}`;
    return watchFiles(repositoryPath, pattern, onDidChange);
  }

  /** Opens the file of a view config in the editor. */
  async open(repositoryPath: string, name: string): Promise<void> {
    await vscode.commands.executeCommand(
      'vscode.open',
      vscode.Uri.file(await findViewConfig(repositoryPath, name)),
    );
  }
}

/** Proposes a name, so that the user only has to confirm it. */
async function askName(existing: readonly string[]): Promise<string | undefined> {
  const name = await vscode.window.showInputBox({
    prompt: `Name of the view config. Its file is added to ${viewConfigFolder} in the repository.`,
    value: getFreeName('Custom view', existing),
    validateInput: (value) => getNameProblem(value.trim(), existing),
  });
  return name?.trim();
}
