const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const sourceRoot = path.join(__dirname, '..', 'src');

// Everything outside these places must work without VS Code, also through what it imports.
const isVscodeLayer = (file) => file === 'extension' || file === 'extension.ts' || file.startsWith('vscode/');

// Reads the source instead of the compiled code, because that leaves out type imports.
function getImports(source) {
  const pattern = /\b(?:from|import|require)\s*\(?\s*['"]([^'"]+)['"]/g;
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

function findForbiddenImports(file, source) {
  return getImports(source).filter((specifier) => {
    if (!specifier.startsWith('.')) {
      return specifier === 'vscode';
    }
    return isVscodeLayer(path.posix.join(path.posix.dirname(file), specifier));
  });
}

test('only the VS Code layer depends on VS Code', () => {
  const files = readdirSync(sourceRoot, { recursive: true })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts') && !isVscodeLayer(file));
  assert.ok(files.length > 0);

  const violations = files.flatMap((file) =>
    findForbiddenImports(file, readFileSync(path.join(sourceRoot, file), 'utf8'))
      .map((specifier) => `src/${file} imports ${specifier}`));

  assert.deepEqual(violations, []);
});

test('recognizes every way to import VS Code', () => {
  for (const source of [
    "import * as vscode from 'vscode';",
    "import type { Uri } from 'vscode';",
    "import {\n  Uri,\n} from 'vscode';",
    "import 'vscode';",
    "export { Uri } from 'vscode';",
    "const vscode = require('vscode');",
    "const vscode = await import('vscode');",
    "import { getWebviewHtml } from '../vscode/webview';",
    "import { activate } from '../extension';",
  ]) {
    assert.equal(findForbiddenImports('git/example.ts', source).length, 1, source);
  }
  assert.deepEqual(findForbiddenImports('git/example.ts', "import path from 'node:path';\nimport { runGit } from './gitCommand';"), []);
});
