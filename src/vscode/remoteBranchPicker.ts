import * as vscode from 'vscode';
import type { RemoteBranch } from '../git/branchBase';

/** An item without a branch fetches again. */
interface BranchItem extends vscode.QuickPickItem {
  readonly ref?: string;
}

/**
 * Lets the user pick a remote branch. Shows the known branches at once, and fetches in the
 * meantime to add new ones. That does not ask to sign in, unless the user tries again.
 *
 * @returns The full name of the branch, or undefined when the user cancels.
 */
export async function pickRemoteBranch(
  listBranches: () => Promise<readonly RemoteBranch[]>,
  fetchBranches: (silent: boolean) => Promise<void>,
): Promise<string | undefined> {
  for (let silent = true; ; silent = false) {
    const picked = await showPicker(listBranches, () => fetchBranches(silent));
    if (!picked || picked.ref !== undefined) {
      return picked?.ref;
    }
  }
}

async function showPicker(
  listBranches: () => Promise<readonly RemoteBranch[]>,
  fetchBranches: () => Promise<void>,
): Promise<BranchItem | undefined> {
  const picker = vscode.window.createQuickPick<BranchItem>();
  let closed = false;
  const picked = new Promise<BranchItem | undefined>((resolve) => {
    picker.onDidAccept(() => {
      const [item] = picker.selectedItems;
      if (item) {
        resolve(item);
      }
    });
    picker.onDidHide(() => resolve(undefined));
  });

  const showBranches = async (fetchError?: string): Promise<void> => {
    const branches = await listBranches();
    if (closed) {
      return;
    }
    // Keep the selected row, because the user can already be choosing.
    const active = picker.activeItems[0]?.ref;
    const items: BranchItem[] = branches.map(({ ref, name, lastAuthor, lastCommitAge }) => ({
      ref,
      label: name,
      description: [lastAuthor, lastCommitAge].filter(Boolean).join(', '),
    }));
    if (fetchError !== undefined) {
      items.push({
        label: '$(warning) Could not fetch. Try again',
        detail: fetchError,
        alwaysShow: true,
      });
    }
    picker.items = items;
    const activeItem = items.find(({ ref }) => ref !== undefined && ref === active);
    if (activeItem) {
      picker.activeItems = [activeItem];
    }
  };

  const load = async (): Promise<void> => {
    await showBranches();
    let fetchError: string | undefined;
    try {
      await fetchBranches();
    } catch (error) {
      fetchError = error instanceof Error ? error.message : String(error);
    }
    if (closed) {
      return;
    }
    await showBranches(fetchError);
    picker.busy = false;
    picker.placeholder = picker.items.length > 0 ? 'Remote branch to review' : 'No remote branches';
  };

  picker.placeholder = 'Remote branch to review';
  picker.matchOnDescription = true;
  // Signing in can take the focus.
  picker.ignoreFocusOut = true;
  picker.keepScrollPosition = true;
  picker.busy = true;
  picker.show();
  try {
    // Loading only ends this early when it fails.
    return await Promise.race([picked, load().then(() => picked)]);
  } finally {
    closed = true;
    picker.dispose();
  }
}
