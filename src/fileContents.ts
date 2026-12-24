import { createReadStream } from 'node:fs';
import { lstat, readFile, readlink } from 'node:fs/promises';
import path from 'node:path';
import type { FileChange, FileSource } from './comparison';
import { ComparisonError, mapLimited, maximumFileSize, readBlobs, runGit } from './gitCommand';

/** Both sides of a change. A side is undefined when the file does not exist there. */
export interface FileContents {
  readonly previousContent: Buffer | undefined;
  readonly currentContent: Buffer | undefined;
  /** True when the current content is that of a normal file on disk. */
  readonly isRegularFile?: boolean;
  /** The version of the file on disk that was read. See {@link FileSource.version}. */
  readonly version?: string;
}

export type ReadContents = ReadonlyMap<FileChange, FileContents | ComparisonError>;

type WorkingFile = Required<Pick<FileSource, 'version' | 'size'>> & {
  readonly kind: 'file' | 'link';
};

/** Reads both sides of changes. The result has an error for each change that cannot be read. */
export async function readContents(
  repositoryRoot: string,
  changes: readonly FileChange[],
): Promise<ReadContents> {
  const blobs = await readBlobs(repositoryRoot, changes
    .flatMap(({ previous, current }) => [previous, current])
    .flatMap((source) => (source?.objectId && !source.isSubmodule ? [source.objectId] : [])));

  const readSide = async (
    change: FileChange,
    source: FileSource | undefined,
  ): Promise<{ content?: Buffer; version?: string; isRegularFile?: boolean }> => {
    if (!source) {
      return {};
    }
    if (source.isSubmodule) {
      return { content: await readSubmodule(repositoryRoot, change.path, source.objectId) };
    }
    if (!source.objectId) {
      return readWorkingFile(repositoryRoot, change.path);
    }
    const content = blobs.get(source.objectId);
    if (!content) {
      throw new ComparisonError('git-command', `Git cannot read the content of "${change.path}".`);
    }
    return { content };
  };

  return new Map(await mapLimited(changes, async (
    change,
  ): Promise<readonly [FileChange, FileContents | ComparisonError]> => {
    try {
      const previous = await readSide(change, change.previous);
      const { content, version, isRegularFile } = await readSide(change, change.current);
      return [change, {
        previousContent: previous.content,
        currentContent: content,
        isRegularFile,
        version,
      }];
    } catch (error) {
      if (error instanceof ComparisonError) {
        return [change, error];
      }
      throw error;
    }
  }));
}

/** Describes a file on disk without reading it. */
export async function getWorkingFile(
  repositoryRoot: string,
  filePath: string,
): Promise<WorkingFile> {
  const absolutePath = getWorkingPath(repositoryRoot, filePath);
  const info = await lstat(absolutePath)
    .catch((error: unknown) => { throw createReadError(filePath, error); });
  if (!info.isFile() && !info.isSymbolicLink()) {
    throw new ComparisonError('working-tree-changed', `"${filePath}" is not a file.`);
  }
  if (info.size > maximumFileSize) {
    throw new ComparisonError('working-tree-changed', `"${filePath}" is too large to read.`);
  }
  return {
    kind: info.isFile() ? 'file' : 'link',
    version: `${info.mtimeMs}:${info.size}`,
    size: info.size,
  };
}

/** Counts the lines of a file on disk without loading it as a whole. Binary files have none. */
export async function countLines(
  repositoryRoot: string,
  filePath: string,
): Promise<number | undefined> {
  const { kind } = await getWorkingFile(repositoryRoot, filePath);
  if (kind === 'link') {
    return 1;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let lines = 0;
  let lastByte = 0x0a;
  try {
    for await (const chunk of createReadStream(getWorkingPath(repositoryRoot, filePath))) {
      const bytes = chunk as Buffer;
      if (bytes.includes(0)) {
        return undefined;
      }
      decoder.decode(bytes, { stream: true });
      for (let index = bytes.indexOf(0x0a); index >= 0; index = bytes.indexOf(0x0a, index + 1)) {
        lines++;
      }
      lastByte = bytes[bytes.length - 1];
    }
    decoder.decode();
  } catch (error) {
    if (error instanceof TypeError) {
      return undefined;
    }
    throw createReadError(filePath, error);
  }
  return lastByte === 0x0a ? lines : lines + 1;
}

async function readWorkingFile(
  repositoryRoot: string,
  filePath: string,
): Promise<{ content: Buffer; version: string; isRegularFile: boolean }> {
  const absolutePath = getWorkingPath(repositoryRoot, filePath);
  const { kind, version } = await getWorkingFile(repositoryRoot, filePath);
  try {
    return {
      content: kind === 'link'
        ? Buffer.from(await readlink(absolutePath))
        : await readFile(absolutePath),
      version,
      isRegularFile: kind === 'file',
    };
  } catch (error) {
    throw createReadError(filePath, error);
  }
}

/** Describes the commit of a submodule in the same way as Git does in a diff. */
async function readSubmodule(
  repositoryRoot: string,
  filePath: string,
  objectId: string | undefined,
): Promise<Buffer> {
  if (objectId) {
    return Buffer.from(`Subproject commit ${objectId}\n`);
  }
  const diff = await runGit(repositoryRoot, [
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-color',
    '--submodule=short',
    '--',
    filePath,
  ]);
  const line = /^\+(Subproject commit .*)$/m.exec(diff.toString('utf8'))?.[1];
  if (!line) {
    throw new ComparisonError(
      'working-tree-changed',
      `Git cannot read the commit of submodule "${filePath}".`,
    );
  }
  return Buffer.from(`${line}\n`);
}

function getWorkingPath(repositoryRoot: string, filePath: string): string {
  const absolutePath = path.resolve(repositoryRoot, filePath);
  const relativePath = path.relative(repositoryRoot, absolutePath);
  if (relativePath === '..'
    || relativePath.startsWith(`..${path.sep}`)
    || path.isAbsolute(relativePath)) {
    throw new ComparisonError(
      'working-tree-changed',
      `Git returned a path outside the repository: "${filePath}".`,
    );
  }
  return absolutePath;
}

function createReadError(filePath: string, cause: unknown): ComparisonError {
  return new ComparisonError(
    'working-tree-changed',
    `Cannot read "${filePath}" from the working tree.`,
    undefined,
    { cause },
  );
}
