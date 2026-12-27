// Runs suite.cjs inside a real VS Code. Usage: node tests/vscode/run.cjs [version]
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');
const { createRepository } = require('../helpers/gitRepository.cjs');
const { DevTools } = require('./devtools.cjs');

async function main() {
  // Set when this runs from VS Code itself, and would make the new VS Code start wrongly.
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('VSCODE_') || name === 'ELECTRON_RUN_AS_NODE') {
      delete process.env[name];
    }
  }

  const cleanups = [];
  const profile = mkdtempSync(path.join(os.tmpdir(), 'rgc-'));
  cleanups.push(() => rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }));
  try {
    const repository = createRepository({ after: (cleanup) => cleanups.push(cleanup) });
    repository.write('src/a.txt', 'one\ntwo\nthree\n');
    repository.write('unchanged.txt', 'text\n');
    repository.commitAll('First');
    // Someone else published a branch that was not fetched yet.
    const remote = createRepository({ after: (cleanup) => cleanups.push(cleanup) });
    remote.git('fetch', repository.root, 'main');
    remote.git('switch', '-c', 'feature', 'FETCH_HEAD');
    remote.write('src/published.txt', 'published\n');
    remote.commitAll('Published');
    repository.git('remote', 'add', 'origin', remote.root);
    repository.write('src/a.txt', 'one\nchanged\nthree\n');

    mkdirSync(path.join(profile, 'User'));
    writeFileSync(path.join(profile, 'User', 'settings.json'), JSON.stringify({
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
      // The chat would take the focus.
      'workbench.secondarySideBar.defaultVisibility': 'hidden',
      'workbench.startupEditor': 'none',
    }));

    const port = await getFreePort();
    const devTools = new DevTools(port);
    const relay = await startRelay(devTools);
    cleanups.push(() => relay.close(), () => devTools.close());
    await runTests({
      version: process.argv[2] ?? 'stable',
      // Outside the project, because it is large.
      cachePath: path.join(os.tmpdir(), 'review-git-changes-vscode'),
      extensionDevelopmentPath: path.join(__dirname, '..', '..'),
      extensionTestsPath: path.join(__dirname, 'suite.cjs'),
      extensionTestsEnv: { REVIEW_TEST_RELAY: `http://127.0.0.1:${relay.address().port}` },
      launchArgs: [
        repository.root,
        '--disable-extensions',
        '--disable-workspace-trust',
        `--extensions-dir=${path.join(profile, 'extensions')}`,
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
      ],
    });
  } finally {
    for (const cleanup of cleanups.reverse()) {
      try {
        cleanup();
      } catch (error) {
        console.warn(`Could not clean up: ${error.message}`);
      }
    }
  }
}

/** Lets the suite use DevTools. The Node.js inside older versions of VS Code has no WebSocket. */
function startRelay(devTools) {
  const server = http.createServer(async (request, response) => {
    try {
      const { method, args } = JSON.parse(Buffer.concat(await request.toArray()).toString());
      response.end(JSON.stringify({ result: await devTools[method](...args) }));
    } catch (error) {
      response.end(JSON.stringify({ error: error.message }));
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function getFreePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
