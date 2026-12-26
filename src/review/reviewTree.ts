import { createHash } from 'node:crypto';
import type { FileChange } from '../git/comparison';
import { normalizeLineEndings } from '../core/diffContent';
import type { FileContents } from '../git/fileContents';

export interface DirectoryNode {
  readonly kind: 'directory';
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly children: readonly ReviewTreeNode[];
}

export interface FileNode {
  readonly kind: 'file';
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly change: FileChange;
}

/** Changed files that belong together, in their original folders. */
export interface GroupNode {
  readonly kind: 'group';
  readonly id: string;
  readonly label: string;
  /** Whether the group is closed until the user opens it. */
  readonly collapsed: boolean;
  readonly children: readonly ReviewTreeNode[];
}

export type ReviewTreeNode = GroupNode | DirectoryNode | FileNode;

export interface ReviewCheckState {
  readonly checked: boolean;
}

export const allChangesNodeId = 'directory:all-changes';

interface MutableDirectory {
  readonly label: string;
  readonly path: string;
  readonly directories: Map<string, MutableDirectory>;
  readonly files: FileNode[];
}

/**
 * Orders files in their folders. A folder can be in several groups, so the ID of the group
 * becomes part of the IDs of its folders.
 */
export function buildReviewTree(
  changes: readonly FileChange[],
  groupId?: string,
): ReviewTreeNode[] {
  const root: MutableDirectory = {
    label: '',
    path: '',
    directories: new Map(),
    files: [],
  };

  changes.forEach((change) => {
    const parts = change.path.split('/');
    const filename = parts.pop();
    if (!filename) {
      return;
    }

    let parent = root;
    for (const part of parts) {
      const directoryPath = parent.path ? `${parent.path}/${part}` : part;
      let directory = parent.directories.get(part);
      if (!directory) {
        directory = {
          label: part,
          path: directoryPath,
          directories: new Map(),
          files: [],
        };
        parent.directories.set(part, directory);
      }
      parent = directory;
    }

    parent.files.push(createFileNode(change, filename));
  });

  return toSortedNodes(root, groupId === undefined ? '' : `${groupId}/`);
}

export function createFileNode(change: FileChange, label: string): FileNode {
  return {
    kind: 'file',
    id: `file:${change.stagingState ?? change.status}:${change.path}`,
    label,
    path: change.path,
    change,
  };
}

/**
 * Identifies a change of a file, to remember that it was reviewed. Without contents, the
 * key is that of a file that cannot be read.
 *
 * Staging a file does not change its key, because the change stays the same. Line
 * endings are ignored, because Git can convert them while staging.
 */
export function getReviewedFileKey(
  { path }: Pick<FileChange, 'path'>,
  contents: FileContents | undefined,
): string {
  if (!contents) {
    return JSON.stringify([path, 'unreadable']);
  }
  const hash = createHash('sha256');
  for (const content of [contents.beforeContent, contents.afterContent]) {
    const normalized = content && normalizeLineEndings(content);
    hash.update(normalized ? `${normalized.length}:` : 'none:');
    if (normalized) {
      hash.update(normalized);
    }
  }
  return JSON.stringify([path, hash.digest('hex')]);
}

export function getFileNodes(nodes: readonly ReviewTreeNode[]): FileNode[] {
  return nodes.flatMap((node) => (node.kind === 'file' ? [node] : getFileNodes(node.children)));
}

/** Returns the path of the file that a key belongs to. */
export function getReviewedFilePath(key: string): string {
  return (JSON.parse(key) as [string])[0];
}

/** Returns the group, directory or file with this ID. */
export function findNode(
  nodes: readonly ReviewTreeNode[],
  nodeId: string,
): ReviewTreeNode | undefined {
  for (const node of nodes) {
    const found = node.id === nodeId
      ? node
      : node.kind === 'file' ? undefined : findNode(node.children, nodeId);
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** Returns the file with this ID, or all files in the group or directory with this ID. */
export function findFileNodes(nodes: readonly ReviewTreeNode[], nodeId: string): FileNode[] {
  if (nodeId === allChangesNodeId) {
    return getFileNodes(nodes);
  }
  const node = findNode(nodes, nodeId);
  if (!node) {
    throw new Error('Item is no longer in the review');
  }
  return getFileNodes([node]);
}

export function getDirectoryCheckState(
  children: readonly ReviewCheckState[],
): ReviewCheckState {
  const checked = children.length > 0 && children.every((child) => child.checked);
  return { checked };
}

function toSortedNodes(directory: MutableDirectory, idPrefix: string): ReviewTreeNode[] {
  const directories = [...directory.directories.values()]
    .map((child): DirectoryNode => ({
      kind: 'directory',
      id: `${idPrefix}directory:${child.path}`,
      label: child.label,
      path: child.path,
      children: toSortedNodes(child, idPrefix),
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const files = directory.files.sort((left, right) => left.label.localeCompare(right.label));
  return [...directories, ...files];
}
