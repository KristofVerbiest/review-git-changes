import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

/** The folder in the root of a repository with all files of this extension. */
export const extensionFolder = '.review-git-changes';
/** The folder with view configs. */
export const viewConfigFolder = `${extensionFolder}/views`;
export const viewConfigExtension = '.jsonc';
/** Long enough for VS Code to start watching a new folder. */
const watchDelayMilliseconds = 200;

/** Returns the names of the view configs in a repository. */
export async function listViewConfigs(repositoryPath: string): Promise<string[]> {
  const files = await ignoreMissing(readdir(path.join(repositoryPath, viewConfigFolder))) ?? [];
  return files
    .filter((file) => file.endsWith(viewConfigExtension))
    .map((file) => file.slice(0, -viewConfigExtension.length))
    .sort((left, right) => left.localeCompare(right));
}

/** Returns the text of a view config, or undefined when it does not exist. */
export function readViewConfig(repositoryPath: string, name: string): Promise<string | undefined> {
  return ignoreMissing(readFile(getViewConfigPath(repositoryPath, name), 'utf8'));
}

/** Creates a view config. Rejects when it already exists. */
export async function createViewConfig(
  repositoryPath: string,
  name: string,
  text: string,
): Promise<void> {
  await createExtensionFolder(repositoryPath, viewConfigFolder);
  await writeFile(getViewConfigPath(repositoryPath, name), text, { flag: 'wx' });
}

/**
 * Creates a folder in {@link extensionFolder}. On Linux, VS Code can miss a folder that is created together
 * with the one that it is in, and then never reports the files in it. So wait in between.
 */
export async function createExtensionFolder(repositoryPath: string, folder: string): Promise<void> {
  const created = await mkdir(path.join(repositoryPath, extensionFolder), { recursive: true });
  if (created) {
    await delay(watchDelayMilliseconds);
  }
  await mkdir(path.join(repositoryPath, folder), { recursive: true });
}

export function getViewConfigPath(repositoryPath: string, name: string): string {
  return path.join(repositoryPath, viewConfigFolder, `${name}${viewConfigExtension}`);
}

/** Adds a number to a name when it is taken. */
export function getFreeName(name: string, existing: readonly string[]): string {
  let free = name;
  for (let number = 2; isTaken(free, existing); number++) {
    free = `${name} ${number}`;
  }
  return free;
}

/** Says why a new view config cannot have this name, or returns undefined when it can. */
export function getNameProblem(name: string, existing: readonly string[]): string | undefined {
  if (!name) {
    return 'Enter a name';
  }
  // The same on every platform, because the file can be shared.
  if (/[<>:"/\\|?*\u0000-\u001f]|^\.|\.$|^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) {
    return 'This name cannot be used for a file';
  }
  return isTaken(name, existing) ? `"${name}" already exists` : undefined;
}

/** Ignores case, because file systems can do that too. */
function isTaken(name: string, existing: readonly string[]): boolean {
  return existing.some((other) => other.toLowerCase() === name.toLowerCase());
}

/** Returns undefined when the file or folder does not exist. */
export async function ignoreMissing<T>(result: Promise<T>): Promise<T | undefined> {
  try {
    return await result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}
