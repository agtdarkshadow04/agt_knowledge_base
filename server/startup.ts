import { isIP } from 'node:net';
import { defaultConfigPath, loadConfigFile, type AppConfig, type LoadedConfig } from './config.js';
import { connectionParameters, type DatabaseSettings } from './db.js';

/**
 * Turns the process environment into what an entry point needs (CFG-1,
 * CFG-2). The entry point (`server/index.ts`) passes `process.env`; nothing
 * else reads it (SRV-1). Only `AGT_KNOWLEDGE_BASE_*` variables and `PATH` are
 * read: 3.0.0 stopped reading the 1.x names (VER-10, #66).
 */

export type Env = Readonly<Record<string, string | undefined>>;

/** The prefix of every variable the app reads (NAME-2, CFG-2). */
export const envPrefix = 'AGT_KNOWLEDGE_BASE_';

export class StartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StartupError';
  }
}

/** Reads `AGT_KNOWLEDGE_BASE_<name>`; empty values count as unset. */
export function envValue(env: Env, name: string): string | undefined {
  return env[`${envPrefix}${name}`] || undefined;
}

/** How to reach PostgreSQL: `database.*` in config.yaml, AGT_KNOWLEDGE_BASE_DATABASE_HOST and AGT_KNOWLEDGE_BASE_DB_PASSWORD. */
export function databaseSettings(config: AppConfig, env: Env): DatabaseSettings {
  const { database } = config;
  const password = envValue(env, 'DB_PASSWORD');
  if (!password) throw new StartupError(`${envPrefix}DB_PASSWORD must be set (in .env) to the database password.`);
  return {
    host: database.host ?? envValue(env, 'DATABASE_HOST') ?? 'localhost',
    port: database.port ?? 5432,
    database: database.name ?? 'agt_knowledge_base',
    user: database.user ?? 'agt_knowledge_base',
    password,
    ssl: database.ssl ?? false,
  };
}

/** Whether `host` names the loopback interface: `localhost`, 127.0.0.0/8 or `::1` (with or without brackets). */
export function isLoopbackHost(host: string): boolean {
  const name = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  const ipv4 = name.startsWith('::ffff:') ? name.slice('::ffff:'.length) : name;
  if (isIP(ipv4) === 4) return ipv4.startsWith('127.');
  return isIP(name) === 6 && /^(0{0,4}:){2,7}0{0,3}1$/.test(name);
}

/**
 * #73: the launcher (the Docker image's AGT_KNOWLEDGE_BASE_SERVER_HOST=0.0.0.0)
 * expects the server on every interface, but `server.host` in config.yaml,
 * which wins (CFG-1), names the loopback interface. Inside a container the
 * published port then reaches nothing, while the healthcheck, which runs in the
 * container, still passes. Returns the warning, or null.
 */
export function loopbackHostWarning(env: Env, host: string): string | null {
  const launcherHost = env[`${envPrefix}SERVER_HOST`];
  if (!launcherHost || isLoopbackHost(launcherHost) || !isLoopbackHost(host)) return null;
  return `server.host in config.yaml (${host}) overrides ${envPrefix}SERVER_HOST (${launcherHost}): the server listens only inside its own container, so the published port is unreachable. In Docker, remove server.host from config.yaml; Compose already publishes the port on 127.0.0.1 only.`;
}

/** The one fatal line for a failed `listen()` (SRV-8, #73), instead of an uncaught exception. */
export function listenFailureMessage(error: unknown, host: string, port: number): string {
  const address = isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
  const code = (error as { code?: unknown } | null)?.code;
  const where = `Check server.host and server.port in config.yaml (server.host defaults to ${envPrefix}SERVER_HOST, 0.0.0.0 in the Docker image).`;
  switch (code) {
    case 'EADDRNOTAVAIL':
      return `Cannot listen on ${address}: ${host} is not an address of this machine or container. Set server.host to one of its addresses; in Docker, leave server.host unset.`;
    case 'EADDRINUSE':
      return `Cannot listen on ${address}: the port is already in use by another process. Stop that process, or set another server.port in config.yaml.`;
    case 'EACCES':
      return `Cannot listen on ${address}: permission denied. Ports below 1024 need extra privileges; set server.port to 1024 or higher.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EAI_FAIL':
      return `Cannot listen on ${address}: ${host} is not a known host name or address. ${where}`;
    default:
      return `Cannot listen on ${address}: ${error instanceof Error ? error.message : String(error)}. ${where}`;
  }
}

export interface Startup {
  configFile: LoadedConfig;
  database: DatabaseSettings;
  /** AGT_KNOWLEDGE_BASE_SETUP_PASSWORD, or null when unset or empty. */
  setupPassword: string | null;
  /** Settings that cannot work as meant (#73); the entry point logs each one. */
  warnings: string[];
  /** AGT_KNOWLEDGE_BASE_IAM_API_KEY, the AGT IAM API access key, or null when unset or empty (SEC-8). */
  iamApiKey: string | null;
  /** `PATH`, where the backup child processes find `pg_dump` and `pg_restore` (BAK-6). */
  toolPath: string;
}

/** Loads config.yaml and the environment for an entry point. Throws with one clear message (SRV-8). */
export function loadStartup(env: Env): Startup {
  const warnings: string[] = [];
  const path = envValue(env, 'CONFIG_FILE') ?? defaultConfigPath;
  const configFile = loadConfigFile(path, { defaultHost: envValue(env, 'SERVER_HOST') });
  const hostWarning = loopbackHostWarning(env, configFile.config.server.host);
  if (hostWarning) warnings.push(hostWarning);
  const database = databaseSettings(configFile.config, env);
  // Every restore preview empties the preview database (BAK-3), so it can never be the app's own.
  const previewName = configFile.config.database.previewName;
  if (connectionParameters(database).database === previewName) {
    throw new StartupError(`database.previewName (${previewName}) must not be the app's database: every restore preview empties it. Set a separate database.`);
  }
  const setupPassword = envValue(env, 'SETUP_PASSWORD') ?? null;
  const iamApiKey = envValue(env, 'IAM_API_KEY') ?? null;
  const toolPath = env.PATH || '/usr/local/bin:/usr/bin:/bin';
  return { configFile, database, setupPassword, iamApiKey, warnings, toolPath };
}
