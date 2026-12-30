import type { BranchSummary } from '../git/branchBase';
import type { ComparisonMode, FileChangeStatus, StagingState } from '../git/comparison';
import type { getRenameAction, splitRename } from '../git/renames';
import type { CommentCount, CommentLine } from '../review/commentSummary';
import type { ThreadRow } from '../review/threadList';
import type { ReviewOptions, ReviewSessionState } from '../review/reviewSession';
import type { WorkspaceNotice } from '../review/workspaceDifference';
import type { ReviewTarget } from '../storage/reviewIdentity';

// The messages between the extension and media/review.js, which is checked against these
// types too. Do not import vscode here, because the script does not have it.

export interface ViewControls extends ReviewTarget, Omit<ReviewOptions, 'branches' | 'lastActiveBranch'> {
  readonly type: 'controls';
  /** The name to show for the target branch. */
  readonly targetBranchName?: string;
}

/** What a branch is chosen for: to review it, or to compare the reviewed branch with it. */
export type BranchPurpose = 'review' | 'base';

/** The branches to choose from. Sent when the user asks for them, and after fetching. */
export interface BranchList {
  readonly type: 'branchList';
  readonly purpose: BranchPurpose;
  readonly branches: readonly BranchSummary[];
  /** True while new branches can still be added. */
  readonly fetching: boolean;
  /** Says why fetching failed. */
  readonly error?: string;
}

export interface ViewNodes {
  readonly type: 'nodes';
  readonly nodes: readonly SerializedTreeNode[];
  /** The comment threads that are not on one of these files. */
  readonly otherThreads: readonly ThreadRow[];
}

export interface ViewStatus {
  readonly type: 'status';
  readonly message: string;
  readonly warning?: ReviewSessionState['warning'];
  /** Says how the workspace differs from the review. */
  readonly workspaceNotice?: WorkspaceNotice;
  /** The name of the view config, when it is chosen but cannot be used. */
  readonly invalidViewConfig?: string;
}

/** The lines about comments. Each one is only there when there is something to say. */
export interface ViewComments {
  readonly type: 'comments';
  /**
   * The comments in the repository, which all belong to the review. Not there when there are none, so
   * that people who do not comment notice nothing of it.
   */
  readonly review?: CommentCount;
  /** Says what to do with the path that was just copied from the menu. */
  readonly copied?: CommentLine;
  /** Says that the review switched to another branch while there were comments. */
  readonly switched?: CommentLine;
  /** What could not be read, with paths in the repository. */
  readonly unreadable: readonly {
    readonly path: string;
    readonly name: string;
    /** False for the folder with comments, which cannot be opened as text. */
    readonly canOpen: boolean;
  }[];
  /** The comments that were deleted last, which can be undone. */
  readonly deleted?: CommentLine;
}

export interface ViewConfigList {
  readonly type: 'viewConfigs';
  readonly names: readonly string[];
  /** The view config that is used, or undefined for the default view. */
  readonly active?: string;
}

/** Opens the menu with view configs, or closes it. Sent when the user clicks its icon in the title bar. */
export interface ToggleViewConfigMenu {
  readonly type: 'toggleViewConfigMenu';
}

/** What the extension sends to the view. */
export type ViewMessage =
  | BranchList
  | ToggleViewConfigMenu
  | ViewComments
  | ViewControls
  | ViewConfigList
  | ViewNodes
  | ViewStatus;

/** What the view sends to the extension. */
export type WebviewMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'mode'; readonly mode: ComparisonMode }
  | { readonly type: 'target'; readonly targetBranch?: string }
  /** Asks for a list of branches. The user is only asked to sign in when that is allowed. */
  | { readonly type: 'listBranches'; readonly purpose: BranchPurpose; readonly signIn: boolean }
  /** Without a full name, the base is determined automatically. */
  | { readonly type: 'chooseBase'; readonly ref?: string }
  | { readonly type: 'useViewConfig'; readonly name?: string }
  | { readonly type: 'openViewConfig'; readonly name: string }
  | { readonly type: 'createViewConfig' }
  | { readonly type: 'copyCommentsPath' }
  | { readonly type: 'deleteAll' }
  | { readonly type: 'openThread'; readonly id: string; readonly pinned: boolean }
  | { readonly type: 'copyThreadPath'; readonly id: string }
  | { readonly type: 'resolveThread'; readonly id: string; readonly resolved: boolean }
  | { readonly type: 'deleteThread'; readonly id: string }
  /** Hides the line about the copied path. */
  | { readonly type: 'dismissCopied' }
  /** Hides the line about switching to another review. */
  | { readonly type: 'dismissSwitch' }
  | { readonly type: 'undoDelete' }
  /** Hides the line about deleted comments, which can then no longer be undone. */
  | { readonly type: 'dismissDeleted' }
  | { readonly type: 'openUnreadableComment'; readonly path: string }
  | { readonly type: 'open'; readonly id: string; readonly pinned: boolean }
  | { readonly type: 'openFile'; readonly id: string }
  | { readonly type: 'openDirectory'; readonly id: string }
  | { readonly type: 'check'; readonly id: string; readonly checked: boolean };

export type SerializedTreeNode =
  | {
    /** Changed files that belong together according to the view config. */
    readonly kind: 'group';
    readonly id: string;
    readonly label: string;
    /** Whether the group is closed until the user opens it. */
    readonly collapsed: boolean;
    readonly fileCount: number;
    readonly checked: boolean;
    readonly children: readonly SerializedTreeNode[];
  }
  | {
    readonly kind: 'directory';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    readonly checked: boolean;
    readonly children: readonly SerializedTreeNode[];
  }
  | {
    readonly kind: 'file';
    readonly id: string;
    readonly label: string;
    readonly path: string;
    /** The old and the new path of a renamed file. */
    readonly rename?: ReturnType<typeof splitRename> & {
      readonly action: ReturnType<typeof getRenameAction>;
      /** The old name or folder, to show next to the file name. */
      readonly oldName: string;
      readonly edited: boolean;
      /** True when the rename is staged, but the edits are not. */
      readonly onlyEditsUnstaged: boolean;
    };
    readonly checked: boolean;
    readonly status: FileChangeStatus;
    readonly stagingState?: StagingState;
    /** True when the file is listed twice, with staged and with unstaged changes. */
    readonly showStagingState: boolean;
    readonly addedLines?: number;
    readonly removedLines?: number;
    /** Says why no diff can be shown. */
    readonly warning?: string;
    /** False when there is no file to open, such as for a submodule. */
    readonly canOpenFile: boolean;
    /** The comment threads on this file, from top to bottom. */
    readonly threads: readonly ThreadRow[];
  };
