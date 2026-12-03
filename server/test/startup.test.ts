import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseConfig } from '../config.js';
import { databaseSettings, envValue, isLoopbackHost, listenFailureMessage, loadStartup, StartupError } from '../startup.js';

function configFile(text: string) {
  const path = join(mkdtempSync(join(tmpdir(), 'agt-startup-')), 'config.yaml');
  writeFileSync(path, text);
  return path;
}

describe('environment variables (CFG-2)', () => {
  it('reads the AGT_KNOWLEDGE_BASE_ variables', () => {
    const startup = loadStartup({
      AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile('database:\n  user: kb\n  name: kb_data\n'),
      AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'db-secret',
      AGT_KNOWLEDGE_BASE_DATABASE_HOST: 'db',
      AGT_KNOWLEDGE_BASE_SERVER_HOST: '0.0.0.0',
      AGT_KNOWLEDGE_BASE_SETUP_PASSWORD: 'setup-secret',
    });
    assert.deepEqual(startup.warnings, []);
    assert.equal(startup.setupPassword, 'setup-secret');
    assert.equal(startup.configFile.config.server.host, '0.0.0.0');
    assert.deepEqual(startup.database, { host: 'db', port: 5432, database: 'kb_data', user: 'kb', password: 'db-secret', ssl: false });
  });

  it('uses the defaults: ./config.yaml, localhost, agt_knowledge_base', () => {
    const startup = loadStartup({ AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'db-secret', AGT_KNOWLEDGE_BASE_SETUP_PASSWORD: '' });
    assert.equal(startup.configFile.path, './config.yaml');
    assert.equal(startup.setupPassword, null);
    assert.deepEqual(startup.database, { host: 'localhost', port: 5432, database: 'agt_knowledge_base', user: 'agt_knowledge_base', password: 'db-secret', ssl: false });
  });

  it('refuses a preview database that is the app\'s own database, which every preview empties (BAK-3)', () => {
    assert.throws(
      () => loadStartup({ AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile('database:\n  name: kb\n  previewName: kb\n'), AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x' }),
      (error: unknown) => error instanceof StartupError && /database\.previewName \(kb\) must not be the app's database/.test(error.message),
    );
    assert.throws(
      () => loadStartup({ AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile('database:\n  previewName: kb\n'), DATABASE_URL: 'postgres://u:p@db:5432/kb' }),
      StartupError,
    );
  });

  it('lets config.yaml win over AGT_KNOWLEDGE_BASE_DATABASE_HOST', () => {
    const settings = databaseSettings(parseConfig('database:\n  host: from-file\n  ssl: true\n'), { AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x', AGT_KNOWLEDGE_BASE_DATABASE_HOST: 'from-env' }, []);
    assert.deepEqual(settings, { host: 'from-file', port: 5432, database: 'agt_knowledge_base', user: 'agt_knowledge_base', password: 'x', ssl: true });
  });

  it('requires the database password', () => {
    assert.throws(() => loadStartup({}), (error: unknown) => error instanceof StartupError && /AGT_KNOWLEDGE_BASE_DB_PASSWORD must be set/.test(error.message));
  });

  it('still accepts the 1.x variables until 3.0.0, with a warning for each (VER-10)', () => {
    const startup = loadStartup({
      CONFIG_FILE: configFile(''),
      AGT_SETUP_PASSWORD: 'old-setup',
      DB_HOST: 'postgres',
      DB_PORT: '5433',
      DB_NAME: 'old_db',
      DB_USER: 'postgres',
      DB_PASSWORD: 'old-secret',
      DATABASE_SSL: 'true',
      AUTH_MODE: 'local',
    });
    assert.equal(startup.setupPassword, 'old-setup');
    assert.deepEqual(startup.database, { host: 'postgres', port: 5433, database: 'old_db', user: 'postgres', password: 'old-secret', ssl: true });
    assert.equal(startup.warnings.length, 9);
    assert.ok(startup.warnings.includes('DB_USER is deprecated and will be removed in 3.0.0; set database.user in config.yaml.'));
    assert.ok(startup.warnings.includes('AGT_SETUP_PASSWORD is deprecated and will be removed in 3.0.0; rename it to AGT_KNOWLEDGE_BASE_SETUP_PASSWORD.'));
  });

  it('prefers the new names and config.yaml, so a 1.x variable that is not used gives no warning', () => {
    const startup = loadStartup({
      AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile('database:\n  user: kb\n'),
      AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'new',
      DB_PASSWORD: 'old',
      DB_USER: 'postgres',
      DATABASE_URL: 'postgresql://ignored',
    });
    assert.deepEqual(startup.warnings, []);
    assert.deepEqual(startup.database, { host: 'localhost', port: 5432, database: 'agt_knowledge_base', user: 'kb', password: 'new', ssl: false });
  });

  it('accepts the deprecated DATABASE_URL when no new password is set', () => {
    const warnings: string[] = [];
    assert.deepEqual(databaseSettings(parseConfig(''), { DATABASE_URL: 'postgresql://u:p@h/d' }, warnings), { connectionString: 'postgresql://u:p@h/d', ssl: false });
    assert.match(warnings[0], /^DATABASE_URL is deprecated/);
  });

  it('refuses an invalid deprecated port and any AUTH_MODE but local', () => {
    assert.throws(() => databaseSettings(parseConfig(''), { AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x', DB_PORT: 'abc' }, []), /DB_PORT must be a port number/);
    assert.throws(() => loadStartup({ AUTH_MODE: 'cognito', AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x' }), /AUTH_MODE must be local or unset/);
  });

  it('reads an app variable or its 1.x name', () => {
    const warnings: string[] = [];
    assert.equal(envValue({ AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'a', DB_PASSWORD: 'b' }, 'DB_PASSWORD', warnings, 'DB_PASSWORD'), 'a');
    assert.deepEqual(warnings, []);
    assert.equal(envValue({ DB_PASSWORD: 'b' }, 'DB_PASSWORD', warnings, 'DB_PASSWORD'), 'b');
    assert.equal(warnings.length, 1);
  });
});

describe('the listening address (#73, SRV-8)', () => {
  const docker = (host?: string) => loadStartup({
    AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile(host === undefined ? '' : `server:\n  host: ${JSON.stringify(host)}\n`),
    AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x',
    AGT_KNOWLEDGE_BASE_SERVER_HOST: '0.0.0.0',
  });

  it('warns when server.host in config.yaml puts the Docker image\'s 0.0.0.0 on loopback', () => {
    for (const host of ['127.0.0.1', '127.0.1.1', 'localhost', '::1']) {
      const startup = docker(host);
      assert.equal(startup.configFile.config.server.host, host, 'the file still wins (CFG-1)');
      assert.deepEqual(startup.warnings, [
        `server.host in config.yaml (${host}) overrides AGT_KNOWLEDGE_BASE_SERVER_HOST (0.0.0.0): the server listens only inside its own container, so the published port is unreachable. In Docker, remove server.host from config.yaml; Compose already publishes the port on 127.0.0.1 only.`,
      ], host);
    }
  });

  it('says nothing when server.host is unset or not loopback, or the variable is unset or loopback', () => {
    assert.deepEqual(docker().warnings, []);
    assert.deepEqual(docker('0.0.0.0').warnings, []);
    assert.deepEqual(docker('192.168.1.20').warnings, []);
    // The local installation: no variable, and 127.0.0.1 is the intended default.
    for (const text of ['', 'server:\n  host: 127.0.0.1\n']) {
      assert.deepEqual(loadStartup({ AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile(text), AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x' }).warnings, []);
    }
    assert.deepEqual(loadStartup({ AGT_KNOWLEDGE_BASE_CONFIG_FILE: configFile('server:\n  host: localhost\n'), AGT_KNOWLEDGE_BASE_DB_PASSWORD: 'x', AGT_KNOWLEDGE_BASE_SERVER_HOST: '127.0.0.1' }).warnings, []);
  });

  it('recognizes loopback hosts', () => {
    for (const host of ['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.255.0.9', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1']) assert.ok(isLoopbackHost(host), host);
    for (const host of ['0.0.0.0', '::', '192.168.1.20', '128.0.0.1', 'fe80::1', '::2', 'db', 'localhost.example.com']) assert.ok(!isLoopbackHost(host), host);
  });

  it('turns each listen() error into one line that names the cause', () => {
    const failure = (code: string) => Object.assign(new Error(`listen ${code}`), { code });
    assert.equal(listenFailureMessage(failure('EADDRNOTAVAIL'), '192.168.1.20', 8081), 'Cannot listen on 192.168.1.20:8081: 192.168.1.20 is not an address of this machine or container. Set server.host to one of its addresses; in Docker, leave server.host unset.');
    assert.match(listenFailureMessage(failure('EADDRINUSE'), '::1', 8081), /^Cannot listen on \[::1\]:8081: the port is already in use/);
    assert.match(listenFailureMessage(failure('EACCES'), '0.0.0.0', 80), /permission denied\. Ports below 1024/);
    assert.match(listenFailureMessage(failure('ENOTFOUND'), 'no-such-host', 8081), /no-such-host is not a known host name or address\. Check server\.host/);
    assert.match(listenFailureMessage(new Error('boom'), '0.0.0.0', 8081), /^Cannot listen on 0\.0\.0\.0:8081: boom\. Check server\.host/);
    for (const code of ['EADDRNOTAVAIL', 'EADDRINUSE', 'EACCES', 'ENOTFOUND', 'OTHER']) assert.doesNotMatch(listenFailureMessage(failure(code), 'h', 1), /\n/);
  });
});
