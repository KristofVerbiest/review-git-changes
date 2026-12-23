import { createHash } from 'node:crypto';
import type { FileChange } from './comparison';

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
  /** Identifies this change of the file. It differs when the content changes. */
  readonly reviewedKey: string;
}

export type ReviewTreeNode = DirectoryNode | FileNode;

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

export function buildReviewTree(changes: readonly FileChange[]): ReviewTreeNode[] {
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

  return toSortedNodes(root);
}

export function createFileNode(change: FileChange, label: string): FileNode {
  return {
    kind: 'file',
    id: `file:${change.layer ?? change.status}:${change.path}`,
    label,
    path: change.path,
    change,
    reviewedKey: getReviewedFileKey(change),
  };
}

/**
 * Staging a file does not change its key, because the change stays the same. Line
 * endings are ignored, because Git can convert them while staging.
 */
export function getReviewedFileKey(change: FileChange): string {
  const hash = createHash('sha256');
  for (const content of [change.previousContent, change.currentContent]) {
    const normalized = content && !content.includes(0)
      ? Buffer.from(content.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
      : content;
    hash.update(normalized ? `${normalized.length}:` : 'none:');
    if (normalized) {
      hash.update(normalized);
    }
  }
  return JSON.stringify([change.path, hash.digest('hex')]);
}

export function getFileNodes(nodes: readonly ReviewTreeNode[]): FileNode[] {
  return nodes.flatMap((node) => (node.kind === 'file' ? [node] : getFileNodes(node.children)));
}

export function setReviewedFiles(
  nodes: readonly ReviewTreeNode[],
  nodeId: string,
  checkedFileKeys: ReadonlySet<string>,
  checked: boolean,
): Set<string> {
  const updated = new Set(checkedFileKeys);
  const setDescendants = (node: ReviewTreeNode): void => {
    if (node.kind === 'file') {
      const key = node.reviewedKey;
      if (checked) {
        updated.add(key);
      } else {
        updated.delete(key);
      }
      return;
    }

    node.children.forEach(setDescendants);
  };
  const updateMatchingNode = (treeNodes: readonly ReviewTreeNode[]): boolean => {
    for (const node of treeNodes) {
      if (node.id === nodeId) {
        setDescendants(node);
        return true;
      }
      if (node.kind === 'directory' && updateMatchingNode(node.children)) {
        return true;
      }
    }
    return false;
  };

  if (nodeId === allChangesNodeId) {
    nodes.forEach(setDescendants);
  } else if (!updateMatchingNode(nodes)) {
    throw new Error('That review item is no longer in the active review.');
  }

  return updated;
}

export function getDirectoryCheckState(
  children: readonly ReviewCheckState[],
): ReviewCheckState {
  const checked = children.length > 0 && children.every((child) => child.checked);
  return { checked };
}

function toSortedNodes(directory: MutableDirectory): ReviewTreeNode[] {
  const directories = [...directory.directories.values()]
    .map((child): DirectoryNode => ({
      kind: 'directory',
      id: `directory:${child.path}`,
      label: child.label,
      path: child.path,
      children: toSortedNodes(child),
    }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const files = directory.files.sort((left, right) => left.label.localeCompare(right.label));
  return [...directories, ...files];
}
