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
