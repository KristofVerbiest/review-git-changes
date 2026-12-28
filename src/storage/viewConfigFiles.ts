import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The folder in the root of a repository with all files of this extension. */
export const extensionFolder = '.review-git-changes';
/** The folder with view configs. */
export const viewConfigFolder = `${extensionFolder}/views`;
export const viewConfigExtension = '.jsonc';

/** Where view configs can be. Version 0.5.5 and older created them in the last one. */
const searchedFolders = [viewConfigFolder, extensionFolder];

/** Returns the names of the view configs in a repository. */
export async function listViewConfigs(repositoryPath: string): Promise<string[]> {
  const files = await Promise.all(searchedFolders.map((folder) =>
    ignoreMissing(readdir(path.join(repositoryPath, folder)))));
  const names = files
    .flatMap((found) => found ?? [])
    .filter((file) => file.endsWith(viewConfigExtension))
    .map((file) => file.slice(0, -viewConfigExtension.length));
  return [...new Set(names)].sort((left, right) => left.localeCompare(right));
}

/** Returns the text of a view config, or undefined when it does not exist. */
export async function readViewConfig(
  repositoryPath: string,
  name: string,
): Promise<string | undefined> {
  return ignoreMissing(readFile(await findViewConfig(repositoryPath, name), 'utf8'));
}

/** Creates a view config. Rejects when it already exists. */
export async function createViewConfig(
  repositoryPath: string,
  name: string,
  text: string,
): Promise<void> {
  await mkdir(path.join(repositoryPath, viewConfigFolder), { recursive: true });
  await writeFile(getPath(repositoryPath, viewConfigFolder, name), text, { flag: 'wx' });
}

/** Returns the full path of a view config. When it does not exist, that is where it would be. */
export async function findViewConfig(repositoryPath: string, name: string): Promise<string> {
  for (const folder of searchedFolders) {
    const filePath = getPath(repositoryPath, folder, name);
    if (await ignoreMissing(stat(filePath))) {
      return filePath;
    }
  }
  return getPath(repositoryPath, viewConfigFolder, name);
}

function getPath(repositoryPath: string, folder: string, name: string): string {
  return path.join(repositoryPath, folder, `${name}${viewConfigExtension}`);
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
