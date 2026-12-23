import { TextDecoder } from 'node:util';

export class DiffContentStore {
  private readonly contentByUri = new Map<string, string>();

  register(uri: string, filePath: string, content: Buffer | undefined): void {
    const text = decodeText(content);
    if (text === undefined) {
      throw new UnsupportedDiffContentError(filePath);
    }
    this.contentByUri.set(uri, text);
  }

  get(uri: string): string {
    const content = this.contentByUri.get(uri);
    if (content === undefined) {
      throw new Error('The requested review diff content is no longer available.');
    }
    return content;
  }

  release(uri: string): void {
    this.contentByUri.delete(uri);
  }
}

export class DiffContentSession {
  private readonly uris = new Set<string>();

  constructor(private readonly store: DiffContentStore) {}

  register(uri: string, filePath: string, content: Buffer | undefined): void {
    this.store.register(uri, filePath, content);
    this.uris.add(uri);
  }

  releaseAll(): void {
    this.uris.forEach((uri) => this.store.release(uri));
    this.uris.clear();
  }
}

export function isDiffContentSupported(content: Buffer | undefined): boolean {
  return decodeText(content) !== undefined;
}

/** Returns undefined for binary or non-UTF-8 content. */
export function decodeText(content: Buffer | undefined): string | undefined {
  const bytes = content ?? Buffer.alloc(0);
  if (bytes.includes(0)) {
    return undefined;
  }

  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    if (error instanceof TypeError) {
      return undefined;
    }
    throw error;
  }
}

export class UnsupportedDiffContentError extends Error {
  constructor(filePath: string, options?: ErrorOptions) {
    super(`Cannot open a text diff for binary or non-UTF-8 file "${filePath}".`, options);
    this.name = 'UnsupportedDiffContentError';
  }
}
