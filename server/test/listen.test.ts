import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { build } from 'esbuild';
import { connectionParameters } from '../db.js';
import { createTestDatabase, testDatabaseUrl } from './postgres.js';

/**
 * #73, SRV-8: the entry point itself, run as a child process on a fresh test
 * database. A `listen()` that fails ends the process with exit code 1 and one
 * fatal log line, not an uncaught exception with a stack trace.
 */

const entryPoint = resolve('.test-build/entry/index.mjs');

interface Run {
  code: number | null;
  lines: { level: number; msg: string; source?: string }[];
  stderr: string;
}

function runServer(config: string, directory: string): Promise<Run> {
  const configPath = join(directory, 'config.yaml');
  writeFileSync(configPath, config);
  const url = connectionParameters({ connectionString: testDatabaseUrl(), ssl: false });
  const child = spawn(process.execPath, [entryPoint], {
    env: {
      PATH: process.env.PATH,
      AGT_KNOWLEDGE_BASE_CONFIG_FILE: configPath,
      AGT_KNOWLEDGE_BASE_DB_PASSWORD: url.password,
      AGT_KNOWLEDGE_BASE_STATIC_DIR: directory,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  return new Promise((done, failed) => {
    child.on('error', failed);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, stderr, lines: stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)) });
    });
  });
}

describe('a listen() failure (#73, SRV-8)', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let directory: string;
  let baseConfig: string;

  before(async () => {
    await build({
      entryPoints: ['server/index.ts'],
      bundle: true,
      platform: 'node',
      target: 'node26',
      format: 'esm',
      packages: 'external',
      loader: { '.sql': 'text' },
      outfile: entryPoint,
      logLevel: 'error',
    });
    database = await createTestDatabase();
    directory = mkdtempSync(join(tmpdir(), 'agt-kb-listen-'));
    const url = connectionParameters({ connectionString: testDatabaseUrl(), ssl: false });
    baseConfig = [
      'database:',
      `  host: ${JSON.stringify(url.host)}`,
      `  port: ${url.port}`,
      `  name: ${database.name}`,
      `  user: ${JSON.stringify(url.user)}`,
      `  previewName: ${database.name}_preview`,
      'storage:',
      `  dataDir: ${JSON.stringify(join(directory, 'data'))}`,
      'server:',
      '  logLevel: info',
    ].join('\n');
  });

  after(async () => {
    await database?.drop();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  function assertOneFatalLine(run: Run, message: RegExp) {
    assert.equal(run.code, 1);
    assert.equal(run.stderr, '', 'no uncaught exception');
    const fatal = run.lines.filter((line) => line.level === 60);
    assert.equal(fatal.length, 1);
    assert.equal(fatal[0].source, 'startup');
    assert.match(fatal[0].msg, message);
    assert.equal(run.lines.at(-1), fatal[0], 'the fatal line is the last one');
    assert.ok(!run.lines.some((line) => /started on/.test(line.msg)));
  }

  it('stops with one line when the port is already in use', async () => {
    const blocker = createServer();
    await new Promise<void>((done) => blocker.listen(0, '127.0.0.1', done));
    try {
      const { port } = blocker.address() as AddressInfo;
      const run = await runServer(`${baseConfig}\n  host: 127.0.0.1\n  port: ${port}\n`, directory);
      assertOneFatalLine(run, new RegExp(`^Cannot listen on 127\\.0\\.0\\.1:${port}: the port is already in use by another process\\.`));
    } finally {
      await new Promise((done) => blocker.close(done));
    }
  });

  it('stops with one line when server.host is not an address of this machine (EADDRNOTAVAIL)', async () => {
    // 192.0.2.1 is TEST-NET-1 (RFC 5737): never an address of the test machine.
    const run = await runServer(`${baseConfig}\n  host: 192.0.2.1\n  port: 8081\n`, directory);
    assertOneFatalLine(run, /^Cannot listen on 192\.0\.2\.1:8081: 192\.0\.2\.1 is not an address of this machine or container\. .*in Docker, leave server\.host unset\.$/);
  });
});
