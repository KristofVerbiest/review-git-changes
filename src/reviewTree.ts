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
}

export type ReviewTreeNode = DirectoryNode | FileNode;

export interface ReviewCheckState {
  readonly checked: boolean;
  readonly indeterminate: boolean;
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

  changes.forEach((change, index) => {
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

    parent.files.push({
      kind: 'file',
      id: `${change.path}:${change.layer ?? 'revision'}:${index}`,
      label: filename,
      path: change.path,
      change,
    });
  });

  return toSortedNodes(root);
}

export function getReviewFileKey(node: FileNode): string {
  return JSON.stringify([node.path, node.change.layer ?? 'revision']);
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
      const key = getReviewFileKey(node);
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
  return {
    checked,
    indeterminate: !checked && children.some((child) => child.checked || child.indeterminate),
  };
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
