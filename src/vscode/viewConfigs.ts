import * as vscode from 'vscode';
import { exampleViewConfig, parseViewConfig, type GroupRule } from '../core/viewConfig';
import type { ReviewStorage } from '../storage/reviewStorage';
import {
  createViewConfig,
  getFreeName,
  getNameProblem,
  getViewConfigPath,
  listViewConfigs,
  readViewConfig,
  viewConfigExtension,
  viewConfigFolder,
} from '../storage/viewConfigFiles';

export interface ActiveViewConfig {
  /** Empty for the default view. */
  readonly groups: readonly GroupRule[];
  /** The name of the active view config, when its file cannot be used. */
  readonly invalidName?: string;
}

/** What the user chose in the list. Without a name, it is the default view. */
type Choice =
  | { readonly action: 'use'; readonly name?: string }
  | { readonly action: 'edit'; readonly name: string }
  | { readonly action: 'create' };

type ChoiceItem = vscode.QuickPickItem & { readonly choice?: Choice };

/** Lets the user choose, create and open view configs, and reads the active one. */
export class ViewConfigs {
  constructor(private readonly storage: ReviewStorage) {}

  /** Reads the active view config. Without a file, that is the default view. */
  async load(repositoryPath: string): Promise<ActiveViewConfig> {
    const name = this.storage.getActiveViewConfig(repositoryPath);
    if (name === undefined) {
      return { groups: [] };
    }
    try {
      const text = await readViewConfig(repositoryPath, name);
      if (text === undefined) {
        return { groups: [] };
      }
      const config = parseViewConfig(text);
      return config ?? { groups: [], invalidName: name };
    } catch {
      return { groups: [], invalidName: name };
    }
  }

  /** Calls back when a view config was saved, added or deleted, also when Git ignores it. */
  watch(repositoryPath: string, onDidChange: () => void): vscode.Disposable {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(
      vscode.Uri.file(repositoryPath),
      `${viewConfigFolder}/*${viewConfigExtension}`,
    ));
    watcher.onDidChange(onDidChange);
    watcher.onDidCreate(onDidChange);
    watcher.onDidDelete(onDidChange);
    return watcher;
  }

  /** Shows the list of view configs. Calls back when another one becomes active. */
  async choose(repositoryPath: string, onDidActivate: () => Promise<void>): Promise<void> {
    const names = await listViewConfigs(repositoryPath);
    const choice = await showList(names, this.storage.getActiveViewConfig(repositoryPath));
    switch (choice?.action) {
      case 'use':
        await this.storage.saveActiveViewConfig(repositoryPath, choice.name);
        await onDidActivate();
        return;
      case 'edit':
        await this.open(repositoryPath, choice.name);
        return;
      case 'create': {
        const name = await askName(names);
        if (name === undefined) {
          return;
        }
        await createViewConfig(repositoryPath, name, exampleViewConfig);
        await this.storage.saveActiveViewConfig(repositoryPath, name);
        await onDidActivate();
        await this.open(repositoryPath, name);
      }
    }
  }

  /** Opens the file of a view config in the editor. */
  async open(repositoryPath: string, name: string): Promise<void> {
    await vscode.commands.executeCommand(
      'vscode.open',
      vscode.Uri.file(getViewConfigPath(repositoryPath, name)),
    );
  }
}

function showList(names: readonly string[], active: string | undefined): Promise<Choice | undefined> {
  // The file of the active view config can be gone.
  const current = names.find((name) => name === active);
  const createItem = (label: string, name?: string): ChoiceItem => ({
    label,
    description: name === current ? 'Current' : undefined,
    buttons: name === undefined
      ? []
      : [{ iconPath: new vscode.ThemeIcon('edit'), tooltip: 'Edit' }],
    choice: { action: 'use', name },
  });
  const views = [createItem('Default view'), ...names.map((name) => createItem(name, name))];

  return new Promise((resolve) => {
    const list = vscode.window.createQuickPick<ChoiceItem>();
    const finish = (choice: Choice | undefined) => {
      resolve(choice);
      list.hide();
    };
    list.placeholder = 'Select a view config';
    list.items = [
      ...views,
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      { label: '$(add) New view config...', choice: { action: 'create' } },
    ];
    list.activeItems = views.filter(({ description }) => description !== undefined);
    list.onDidAccept(() => finish(list.selectedItems[0]?.choice));
    list.onDidTriggerItemButton(({ item: { choice } }) => {
      if (choice?.action === 'use' && choice.name !== undefined) {
        finish({ action: 'edit', name: choice.name });
      }
    });
    list.onDidHide(() => {
      resolve(undefined);
      list.dispose();
    });
    list.show();
  });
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
