import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);

/** Files that are larger than this are not read. */
export const maximumFileSize = 256 * 1024 * 1024;

export type ComparisonErrorCode =
  | 'git-command'
  | 'invalid-branch'
  | 'invalid-commit'
  | 'no-merge-base'
  | 'unmerged-conflicts'
  | 'unsupported-change-status'
  | 'working-tree-changed';

export class ComparisonError extends Error {
  constructor(
    readonly code: ComparisonErrorCode,
    message: string,
    readonly exitCode?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ComparisonError';
  }
}

/** Runs Git and returns its output. */
export async function runGit(
  directory: string,
  args: readonly string[],
  input = '',
): Promise<Buffer> {
  try {
    const running = executeFile('git', [...args], {
      cwd: directory,
      encoding: 'buffer',
      env: getEnvironment(),
      maxBuffer: maximumFileSize,
      windowsHide: true,
    });
    // Git can stop before it has read its input. Its exit code then tells what is wrong.
    running.child.stdin?.on('error', () => undefined);
    running.child.stdin?.end(input);
    return (await running).stdout;
  } catch (error) {
    const details = getStderr(error) || (error instanceof Error ? error.message : String(error));
    throw new ComparisonError(
      'git-command',
      `Git command failed: git ${args.join(' ')}${details ? `: ${details}` : ''}`,
      getExitCode(error),
      { cause: error },
    );
  }
}

/** Reads objects with a single Git process. Objects that cannot be read are left out. */
export async function readBlobs(
  directory: string,
  objectIds: Iterable<string>,
): Promise<Map<string, Buffer>> {
  const blobs = new Map<string, Buffer>();
  let remaining = [...new Set(objectIds)];
  while (remaining.length > 0) {
    const answered = await readBlobBatch(directory, remaining, blobs);
    // Git stopped at an object that it cannot handle, so continue after that one.
    remaining = remaining.slice(answered + 1);
  }
  return blobs;
}

/** Adds the objects to the map, and returns for how many of them Git gave an answer. */
function readBlobBatch(
  directory: string,
  objectIds: readonly string[],
  blobs: Map<string, Buffer>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['cat-file', '--batch'], {
      cwd: directory,
      env: getEnvironment(),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let answered = 0;
    let header = '';
    /** The object that is being received. Without a buffer, it is too large to keep. */
    let current: { readonly content?: Buffer; readonly size: number; received: number } | undefined;

    child.stdout.on('data', (chunk: Buffer) => {
      let offset = 0;
      while (offset < chunk.length) {
        if (!current) {
          const end = chunk.indexOf(0x0a, offset);
          header += chunk.toString('latin1', offset, end < 0 ? chunk.length : end);
          if (end < 0) {
            return;
          }
          offset = end + 1;
          const size = /^\S+ \S+ (\d+)$/.exec(header)?.[1];
          header = '';
          if (size === undefined) {
            answered++;
          } else {
            current = {
              content: Number(size) <= maximumFileSize ? Buffer.alloc(Number(size)) : undefined,
              size: Number(size),
              received: 0,
            };
          }
          continue;
        }
        // A line feed follows the content.
        const length = Math.min(chunk.length - offset, current.size + 1 - current.received);
        current.content?.set(
          chunk.subarray(offset, offset + Math.min(length, current.size - current.received)),
          current.received,
        );
        current.received += length;
        offset += length;
        if (current.received > current.size) {
          if (current.content) {
            blobs.set(objectIds[answered], current.content);
          }
          answered++;
          current = undefined;
        }
      }
    });
    child.stdin.on('error', () => undefined);
    child.on('error', (error) => reject(new ComparisonError(
      'git-command',
      `Cannot run Git: ${error.message}`,
      undefined,
      { cause: error },
    )));
    child.on('close', () => resolve(answered));
    child.stdin.end(objectIds.map((objectId) => `${objectId}\n`).join(''));
  });
}

/** Like `Promise.all`, but only runs a few tasks at the same time. */
export async function mapLimited<T, R>(
  items: readonly T[],
  task: (item: T) => Promise<R>,
  limit = 8,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  }));
  return results;
}

export function splitIntoChunks<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size));
}

function getEnvironment(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
}

function getExitCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error
    && typeof error.code === 'number') {
    return error.code;
  }
  return undefined;
}

function getStderr(error: unknown): string {
  return typeof error === 'object' && error !== null && 'stderr' in error
    && Buffer.isBuffer(error.stderr)
    ? error.stderr.toString('utf8').trim()
    : '';
}
