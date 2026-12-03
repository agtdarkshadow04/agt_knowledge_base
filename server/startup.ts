import { isIP } from 'node:net';
import { defaultConfigPath, loadConfigFile, type AppConfig, type LoadedConfig } from './config.js';
import { connectionParameters, type DatabaseSettings } from './db.js';

/**
 * Turns the process environment into what an entry point needs (CFG-1,
 * CFG-2). The entry point (`server/index.ts`) passes `process.env`; nothing
 * else reads it (SRV-1). The 1.x variable names still work until
 * 3.0.0, each with a warning (VER-10).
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

/**
 * Reads `AGT_KNOWLEDGE_BASE_<name>`, or else the deprecated 1.x variable, with
 * a warning. Empty values count as unset.
 */
export function envValue(env: Env, name: string, warnings: string[], deprecated?: string): string | undefined {
  const value = env[`${envPrefix}${name}`];
  if (value) return value;
  const legacy = deprecated === undefined ? undefined : env[deprecated];
  if (!legacy) return undefined;
  warnings.push(`${deprecated} is deprecated and will be removed in 3.0.0; rename it to ${envPrefix}${name}.`);
  return legacy;
}

/**
 * A database setting: config.yaml, then (for `host`) AGT_KNOWLEDGE_BASE_DATABASE_HOST,
 * then the deprecated 1.x variable, then the default.
 */
function databaseValue<T>(
  fromConfig: T | undefined,
  env: Env,
  warnings: string[],
  legacy: { name: string; key: string; parse: (value: string) => T },
  fallback: T,
): T {
  if (fromConfig !== undefined) return fromConfig;
  const value = env[legacy.name];
  if (!value) return fallback;
  warnings.push(`${legacy.name} is deprecated and will be removed in 3.0.0; set ${legacy.key} in config.yaml.`);
  return legacy.parse(value);
}

function port(name: string) {
  return (value: string) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < 1 || number > 65_535) throw new StartupError(`${name} must be a port number.`);
    return number;
  };
}

/** How to reach PostgreSQL: `database.*` in config.yaml and AGT_KNOWLEDGE_BASE_DB_PASSWORD. */
export function databaseSettings(config: AppConfig, env: Env, warnings: string[]): DatabaseSettings {
  const { database } = config;
  const ssl = databaseValue(database.ssl, env, warnings, { name: 'DATABASE_SSL', key: 'database.ssl', parse: (value) => value === 'true' }, false);
  let password = env[`${envPrefix}DB_PASSWORD`] || undefined;
  if (!password && env.DATABASE_URL) {
    warnings.push(`DATABASE_URL is deprecated and will be removed in 3.0.0; set database.* in config.yaml and ${envPrefix}DB_PASSWORD.`);
    return { connectionString: env.DATABASE_URL, ssl };
  }
  password ??= envValue(env, 'DB_PASSWORD', warnings, 'DB_PASSWORD');
  if (!password) throw new StartupError(`${envPrefix}DB_PASSWORD must be set (in .env) to the database password.`);

  return {
    host: database.host ?? (env[`${envPrefix}DATABASE_HOST`] || undefined)
      ?? databaseValue(undefined, env, warnings, { name: 'DB_HOST', key: `database.host (or ${envPrefix}DATABASE_HOST)`, parse: String }, 'localhost'),
    port: databaseValue(database.port, env, warnings, { name: 'DB_PORT', key: 'database.port', parse: port('DB_PORT') }, 5432),
    database: databaseValue(database.name, env, warnings, { name: 'DB_NAME', key: 'database.name', parse: String }, 'agt_knowledge_base'),
    user: databaseValue(database.user, env, warnings, { name: 'DB_USER', key: 'database.user', parse: String }, 'agt_knowledge_base'),
    password,
    ssl,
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
  /** Deprecated keys and variables in use, and settings that cannot work as meant (#73); the entry point logs each one. */
  warnings: string[];
  /** AGT_KNOWLEDGE_BASE_IAM_API_KEY, the AGT IAM API access key, or null when unset or empty (SEC-8). */
  iamApiKey: string | null;
  /** `PATH`, where the backup child processes find `pg_dump` and `pg_restore` (BAK-6). */
  toolPath: string;
}

/** Loads config.yaml and the environment for an entry point. Throws with one clear message (SRV-8). */
export function loadStartup(env: Env): Startup {
  const warnings: string[] = [];
  if (env.AUTH_MODE !== undefined) {
    if (env.AUTH_MODE !== 'local') throw new StartupError('AUTH_MODE must be local or unset. Cognito authentication is no longer supported.');
    warnings.push('AUTH_MODE is deprecated and will be removed in 3.0.0; remove it, local accounts are the only mode.');
  }
  const path = envValue(env, 'CONFIG_FILE', warnings, 'CONFIG_FILE') ?? defaultConfigPath;
  const configFile = loadConfigFile(path, { defaultHost: env[`${envPrefix}SERVER_HOST`] || undefined });
  warnings.push(...configFile.warnings);
  const hostWarning = loopbackHostWarning(env, configFile.config.server.host);
  if (hostWarning) warnings.push(hostWarning);
  const database = databaseSettings(configFile.config, env, warnings);
  // Every restore preview empties the preview database (BAK-3), so it can never be the app's own.
  const previewName = configFile.config.database.previewName;
  if (connectionParameters(database).database === previewName) {
    throw new StartupError(`database.previewName (${previewName}) must not be the app's database: every restore preview empties it. Set a separate database.`);
  }
  const setupPassword = envValue(env, 'SETUP_PASSWORD', warnings, 'AGT_SETUP_PASSWORD') ?? null;
  const iamApiKey = env[`${envPrefix}IAM_API_KEY`] || null;
  const toolPath = env.PATH || '/usr/local/bin:/usr/bin:/bin';
  return { configFile, database, setupPassword, iamApiKey, warnings, toolPath };
}
