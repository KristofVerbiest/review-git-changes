import { TextDecoder } from 'node:util';

export class DiffContentStore {
  private readonly contentByUri = new Map<string, string>();

  register(uri: string, filePath: string, content: Buffer | undefined): void {
    const bytes = content ?? Buffer.alloc(0);
    if (bytes.includes(0)) {
      throw new UnsupportedDiffContentError(filePath);
    }

    try {
      this.contentByUri.set(
        uri,
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      );
    } catch (error) {
      if (error instanceof UnsupportedDiffContentError) {
        throw error;
      }
      throw new UnsupportedDiffContentError(filePath, { cause: error });
    }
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

export class UnsupportedDiffContentError extends Error {
  constructor(filePath: string, options?: ErrorOptions) {
    super(`Cannot open a text diff for binary or non-UTF-8 file "${filePath}".`, options);
    this.name = 'UnsupportedDiffContentError';
  }
}
