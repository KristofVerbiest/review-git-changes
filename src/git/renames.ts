import path from 'node:path';
import type { FileChange } from './comparison';
import { normalizeLineEndings } from '../core/diffContent';
import type { FileContents } from './fileContents';

/** Like Git, treat a file as renamed when at least half of its content is the same. */
const minimumSimilarity = 0.5;
/** Comparing more pairs than this takes too long. Identical files are still matched. */
const maximumPairs = 10_000;

/**
 * Combines files that were renamed without telling Git. Git reports these as a deleted
 * file and an untracked one. Only files with known contents are combined.
 */
export function combineRenames(
  files: readonly FileChange[],
  contents: ReadonlyMap<FileChange, FileContents>,
): FileChange[] {
  const normalized = new Map([...contents].map(([file, { beforeContent, afterContent }]) => [file, {
    before: beforeContent && normalizeLineEndings(beforeContent),
    after: afterContent && normalizeLineEndings(afterContent),
  }]));
  const getBefore = (file: FileChange): Buffer | undefined => normalized.get(file)?.before;
  const getAfter = (file: FileChange): Buffer | undefined => normalized.get(file)?.after;
  const deleted = files.filter((file) =>
    file.stagingState === 'unstaged' && file.status === 'deleted' && getBefore(file)?.length);
  const added = files.filter((file) =>
    file.stagingState === 'untracked' && getAfter(file)?.length);
  const compareLines = deleted.length * added.length <= maximumPairs;

  const linesByContent = new Map<Buffer, ReadonlyMap<string, number>>();
  const getLines = (content: Buffer): ReadonlyMap<string, number> => {
    const lines = linesByContent.get(content) ?? countLines(content);
    linesByContent.set(content, lines);
    return lines;
  };
  const pairs = deleted.flatMap((deletedFile) => added.map((addedFile) => {
    const [first, second] = [getBefore(deletedFile)!, getAfter(addedFile)!];
    return {
      deletedFile,
      addedFile,
      similarity: first.equals(second)
        ? 1
        : compareLines && canBeSimilar(first.length, second.length)
          // Identical files come first, also when only the order of the lines differs.
          ? Math.min(0.99, getSimilarity(getLines(first), getLines(second), first, second))
          : 0,
      hasSameName: path.posix.basename(deletedFile.path) === path.posix.basename(addedFile.path),
    };
  })).filter(({ similarity }) => similarity >= minimumSimilarity)
    .sort((left, right) => right.similarity - left.similarity
      || Number(right.hasSameName) - Number(left.hasSameName));

  const matched = new Set<FileChange>();
  const renames = new Map<FileChange, FileChange>();
  for (const { deletedFile, addedFile, similarity } of pairs) {
    if (!matched.has(deletedFile) && !matched.has(addedFile)) {
      matched.add(deletedFile).add(addedFile);
      renames.set(addedFile, {
        path: addedFile.path,
        previousPath: deletedFile.path,
        status: 'renamed',
        stagingState: 'unstaged',
        before: deletedFile.before,
        after: addedFile.after,
        lineChanges: similarity === 1 ? { added: 0, removed: 0 } : undefined,
        unsupported: deletedFile.unsupported || addedFile.unsupported,
        isImage: deletedFile.unsupported && addedFile.isImage,
      });
    }
  }
  return files.flatMap((file) => renames.get(file) ?? (matched.has(file) ? [] : file));
}

/**
 * Combines a staged rename, such as after `git mv`, with the unstaged changes of the same
 * file. A rename with staged edits stays separate, because those edits can be reviewed.
 */
export function combineStagedRenames(files: readonly FileChange[]): FileChange[] {
  const stagedRenames = new Map(files
    .filter((file) => file.stagingState === 'staged' && file.status === 'renamed'
      && file.before?.objectId && file.after?.objectId === file.before.objectId)
    .map((file) => [file.path, file]));

  const combined = new Set<FileChange>();
  const changes = files.map((file): FileChange => {
    if (file.stagingState !== 'unstaged' || (file.status !== 'modified' && file.status !== 'renamed')) {
      return file;
    }
    const staged = stagedRenames.get(file.previousPath ?? file.path);
    // A file that was moved back to where it came from is not renamed.
    if (!staged || staged.previousPath === file.path) {
      return file;
    }
    combined.add(staged);
    return {
      ...file,
      status: 'renamed',
      previousPath: staged.previousPath,
      stagedPath: staged.path,
    };
  });
  return changes.filter((file) => !combined.has(file));
}

/** Says whether the folder of a file changed, its name, or both. */
export function getRenameAction(
  before: string,
  after: string,
): 'moved' | 'renamed' | 'moved and renamed' {
  if (path.posix.basename(before) === path.posix.basename(after)) {
    return 'moved';
  }
  return path.posix.dirname(before) === path.posix.dirname(after) ? 'renamed' : 'moved and renamed';
}

/** Returns only the part of the old path that is needed next to the new file name. */
export function getOldName(before: string, after: string): string {
  switch (getRenameAction(before, after)) {
    case 'moved':
      return `${path.posix.dirname(before)}/`;
    case 'renamed':
      return path.posix.basename(before);
    case 'moved and renamed':
      return before;
  }
}

/** Says whether a renamed file has other changes too. */
export function hasEdits({ lineChanges, before, after }: FileChange): boolean {
  return lineChanges
    ? lineChanges.added + lineChanges.removed > 0
    : before?.objectId !== after?.objectId;
}

/** A path, split into the part that a rename changed and what is around it. */
export interface RenamedPath {
  readonly start: string;
  readonly changed: string;
  readonly end: string;
}

/** Finds which part of a path differs, in whole words and folder names. */
export function splitRename(
  before: string,
  after: string,
): { readonly before: RenamedPath; readonly after: RenamedPath } {
  const [first, second] = [before, after].map((value) => value.split(/(?<=[/._\- ])|(?=[/._\- ])/));
  const shortest = Math.min(first.length, second.length);
  let startCount = 0;
  while (startCount < shortest && first[startCount] === second[startCount]) {
    startCount++;
  }
  let endCount = 0;
  while (endCount < shortest - startCount && first.at(-1 - endCount) === second.at(-1 - endCount)) {
    endCount++;
  }
  const split = (parts: readonly string[]): RenamedPath => ({
    start: parts.slice(0, startCount).join(''),
    changed: parts.slice(startCount, parts.length - endCount).join(''),
    end: parts.slice(parts.length - endCount).join(''),
  });
  return { before: split(first), after: split(second) };
}

/** Says whether files with these sizes can have enough in common. */
function canBeSimilar(first: number, second: number): boolean {
  return Math.min(first, second) >= minimumSimilarity * Math.max(first, second);
}

/** Like {@link canBeSimilar}, for sizes that can still include line endings of two bytes. */
export function canBeSimilarOnDisk(first: number, second: number): boolean {
  const largest = Math.max(first, second);
  return Math.min(first, second) >= minimumSimilarity * largest / 2;
}

/** Returns which part of the largest file consists of lines that are in both. */
function getSimilarity(
  firstLines: ReadonlyMap<string, number>,
  secondLines: ReadonlyMap<string, number>,
  first: Buffer,
  second: Buffer,
): number {
  let sameLength = 0;
  for (const [line, count] of firstLines) {
    sameLength += line.length * Math.min(count, secondLines.get(line) ?? 0);
  }
  return sameLength / Math.max(first.length, second.length);
}

function countLines(content: Buffer): Map<string, number> {
  const lines = new Map<string, number>();
  for (const line of content.toString('latin1').match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    lines.set(line, (lines.get(line) ?? 0) + 1);
  }
  return lines;
}
