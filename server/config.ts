import { readFileSync, statSync } from 'node:fs';
import { Type, type Static, type TSchema } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';
import { parse as parseYaml } from 'yaml';
import { backupLimits } from '../src/lib/validation.js';

/**
 * `config.yaml`: its TypeBox schema (CFG-3), the standard keys (CFG-5) and the
 * dashboard-editable settings (CFG-6). Only `server/startup.ts` decides where
 * the file lives; nothing here reads the environment (SRV-1).
 */

/** Where the server looks for its configuration file unless AGT_KNOWLEDGE_BASE_CONFIG_FILE says otherwise. */
export const defaultConfigPath = './config.yaml';

/** SEC-9: no uploaded image is larger than 10 MB, whatever `uploads.maxImageBytes` says. */
export const maxImageBytes = 10 * 1024 * 1024;

/** The default listen port, from the spec's app registry (§2.1). */
export const defaultPort = 8081;

const nonBlank = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '\\S' });
const integer = (minimum: number, maximum: number) => Type.Integer({ minimum, maximum });

const Visibility = Type.Union([
  Type.Literal('Public'),
  Type.Literal('Internal'),
  Type.Literal('Admin'),
  Type.Literal(0),
  Type.Literal(1),
  Type.Literal(2),
  Type.Literal(3),
  Type.Literal(4),
  Type.Literal(5),
]);

interface EditableSetting<T extends TSchema = TSchema> {
  schema: T;
  default: Static<T>;
  description: string;
}

const editable = <T extends TSchema>(schema: T, defaultValue: Static<T>, description: string): EditableSetting<T> => ({
  schema,
  default: defaultValue,
  description,
});

/**
 * Settings the Admin can change in the dashboard (CFG-6), by dotted key. Only
 * these keys are stored in the `settings` table, and each `schema` validates
 * both the dashboard value and the same key in `config.yaml`, which wins (CFG-7).
 */
export const EDITABLE_SETTINGS = {
  'site.title': editable(nonBlank(100), 'AGT Knowledge Base', 'Name shown in the header and the browser title.'),
  'site.subtitle': editable(
    nonBlank(240),
    'Field-tested guides, community procedures, and traveller intelligence.',
    'Subtitle shown under the name on the home page.',
  ),
  'site.supportUrl': editable(
    Type.String({ maxLength: 2000, pattern: '^https?://[^\\s/?#]+[^\\s]*$' }),
    'https://www.nms-agt.com/support',
    'Support link: an absolute http: or https: URL.',
  ),
  'articles.defaultVisibility': editable(
    Visibility,
    'Internal',
    'Visibility of new articles: Public, Internal, Admin (legacy) or 0-5.',
  ),
  'access.allowPublicBrowsing': editable(Type.Boolean(), true, 'Whether visitors who are not signed in can browse public articles.'),
  'uploads.maxImageBytes': editable(
    integer(1024, maxImageBytes),
    maxImageBytes,
    'Largest image a member may upload into an article, in bytes (at most 10 MB, SEC-9).',
  ),
  'uploads.membersManage': editable(Type.Boolean(), true, 'Whether members may list and delete their own uploaded images (My images, UPL-5).'),
  'backup.maxZipBytes': editable(
    integer(backupLimits.maxZipBytes.min, backupLimits.maxZipBytes.max),
    200 * 1024 * 1024,
    'Largest backup upload in bytes.',
  ),
  'backup.maxUncompressedBytes': editable(
    integer(backupLimits.maxUncompressedBytes.min, backupLimits.maxUncompressedBytes.max),
    1024 * 1024 * 1024,
    'Largest total uncompressed size of an uploaded backup, in bytes.',
  ),
  'backup.maxEntries': editable(
    integer(backupLimits.maxEntries.min, backupLimits.maxEntries.max),
    10_000,
    'Most entries an uploaded backup archive may contain.',
  ),
  'logs.serverRetentionDays': editable(integer(1, 3650), 30, 'Days the server log keeps an entry.'),
  'logs.serverMaxEntries': editable(integer(1000, 10_000_000), 100_000, 'Most entries the server log keeps; the oldest go first.'),
  // LOG-16: at least 30 days, so recent audit history cannot be erased by shortening retention.
  'logs.auditRetentionDays': editable(integer(30, 3650), 365, 'Days the audit log keeps an entry (at least 30).'),
  'logs.auditMaxEntries': editable(
    integer(10_000, 10_000_000),
    1_000_000,
    'Most entries the audit log keeps; the oldest failures go first, then the oldest successes.',
  ),
  'session.rememberMe': editable(
    Type.Boolean(),
    false,
    'Whether members may choose Keep me signed in on this device at sign-in (Remember me, MEM-11).',
  ),
  'session.rememberMeDays': editable(
    integer(1, 90),
    30,
    'Days a remembered sign-in lasts (1-90): from the last use for local members, from the sign-in for AGT members.',
  ),
  'iam.enabled': editable(
    Type.Boolean(),
    false,
    'Whether members can sign in with their AGT account (AGT IAM); needs iam.baseUrl, iam.appId and the API key.',
  ),
} satisfies Record<string, EditableSetting>;

export type SettingKey = keyof typeof EDITABLE_SETTINGS;
export type SettingValues = { -readonly [Key in SettingKey]: Static<typeof EDITABLE_SETTINGS[Key]['schema']> };
export const settingKeys = Object.keys(EDITABLE_SETTINGS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(EDITABLE_SETTINGS, key);
}

/** Whether `value` is allowed for `key` (CFG-6). */
export function validSetting(key: SettingKey, value: unknown) {
  return Value.Check(EDITABLE_SETTINGS[key].schema, value);
}

const optional = <T extends TSchema>(schema: T) => Type.Optional(schema);
const group = <T extends Record<string, TSchema>>(properties: T) => Type.Object(properties, { additionalProperties: false, default: {} });
const fileSetting = <Key extends SettingKey>(key: Key) => optional(EDITABLE_SETTINGS[key].schema as typeof EDITABLE_SETTINGS[Key]['schema']);
const rateLimit = (max: number, windowMinutes: number) => Type.Object({
  max: Type.Integer({ minimum: 1, maximum: 100_000, default: max }),
  windowMinutes: Type.Integer({ minimum: 1, maximum: 1440, default: windowMinutes }),
}, { additionalProperties: false, default: {} });
const TrustProxy = Type.Union([
  Type.Boolean(),
  Type.String({ minLength: 1 }),
  Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
]);

/**
 * The configuration file schema. Every key is optional. Dashboard-editable
 * keys have no default here: `undefined` means "not set in the file", and
 * `settingStates()` falls back to the dashboard value or the default.
 */
export const ConfigSchema = Type.Object({
  server: group({
    host: optional(Type.String({ minLength: 1 })),
    port: Type.Integer({ minimum: 1, maximum: 65_535, default: defaultPort }),
    trustProxy: Type.Union(TrustProxy.anyOf, { default: false }),
    logLevel: Type.Union(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'].map((level) => Type.Literal(level)), { default: 'info' }),
  }),
  storage: group({
    dataDir: Type.String({ minLength: 1, default: 'data' }),
    backupsDir: Type.String({ minLength: 1, default: 'backups' }),
    /** Uploaded images (DATA-9), relative to dataDir. */
    uploadsDir: Type.String({ minLength: 1, default: 'uploads' }),
  }),
  database: group({
    host: optional(Type.String({ minLength: 1 })),
    port: optional(integer(1, 65_535)),
    name: optional(Type.String({ minLength: 1 })),
    previewName: Type.String({ minLength: 1, default: 'agt_knowledge_base_preview' }),
    user: optional(Type.String({ minLength: 1 })),
    ssl: optional(Type.Boolean()),
  }),
  session: group({
    ttlHours: Type.Number({ minimum: 1, maximum: 168, default: 12 }),
    secureCookie: optional(Type.Union([Type.Literal('auto'), Type.Boolean()])),
    rememberMe: fileSetting('session.rememberMe'),
    rememberMeDays: fileSetting('session.rememberMeDays'),
  }),
  rateLimits: group({
    login: rateLimit(10, 15),
    setup: rateLimit(10, 15),
    adminUploads: rateLimit(120, 15),
    /** Members' image uploads (#74), a counter of its own. */
    imageUploads: rateLimit(120, 15),
    /** Members' "Was this helpful?" answers (#88). */
    votes: rateLimit(120, 15),
  }),
  site: group({
    title: fileSetting('site.title'),
    subtitle: fileSetting('site.subtitle'),
    supportUrl: fileSetting('site.supportUrl'),
  }),
  uploads: group({ maxImageBytes: fileSetting('uploads.maxImageBytes'), membersManage: fileSetting('uploads.membersManage') }),
  backup: group({
    maxZipBytes: fileSetting('backup.maxZipBytes'),
    maxUncompressedBytes: fileSetting('backup.maxUncompressedBytes'),
    maxEntries: fileSetting('backup.maxEntries'),
    preRestore: group({
      /** Unset keeps every pre-restore backup. */
      keep: optional(integer(1, 10_000)),
    }),
  }),
  articles: group({ defaultVisibility: fileSetting('articles.defaultVisibility') }),
  access: group({ allowPublicBrowsing: fileSetting('access.allowPublicBrowsing') }),
  logs: group({
    serverRetentionDays: fileSetting('logs.serverRetentionDays'),
    serverMaxEntries: fileSetting('logs.serverMaxEntries'),
    auditRetentionDays: fileSetting('logs.auditRetentionDays'),
    auditMaxEntries: fileSetting('logs.auditMaxEntries'),
  }),
  /** AGT IAM sign-in for members; the API key is AGT_KNOWLEDGE_BASE_IAM_API_KEY in .env, never a key here (SEC-8). */
  iam: group({
    enabled: fileSetting('iam.enabled'),
    /** https://, or http:// only to a loopback host (checked in readConfig). */
    baseUrl: optional(Type.String({ maxLength: 2000, pattern: '^https?://[^\\s/?#]+(/[^\\s?#]*)?$' })),
    appId: optional(Type.String({ minLength: 1, maxLength: 200, pattern: '^\\S+$' })),
    timeoutSeconds: Type.Integer({ minimum: 1, maximum: 30, default: 10 }),
    defaultRole: Type.Union([Type.Literal('Editor'), Type.Literal('Moderator')], { default: 'Editor' }),
    roleMap: Type.Record(
      Type.String({ minLength: 1, maxLength: 200 }),
      Type.Union([Type.Literal('Editor'), Type.Literal('Moderator')]),
      { default: {} },
    ),
  }),
}, { additionalProperties: false });

type ParsedConfig = Static<typeof ConfigSchema>;

/** The validated configuration with every default applied; `server.host` and `session.secureCookie` are always resolved. */
export type AppConfig = ParsedConfig & {
  server: ParsedConfig['server'] & { host: string };
  session: ParsedConfig['session'] & { secureCookie: 'auto' | boolean };
};

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * The 1.x keys removed in 3.0.0 (VER-10, #66). They fail like any unknown key,
 * but the error names what replaces them.
 */
const removedKeys: Record<string, string> = {
  'site.applicationName': 'use site.title',
  'site.applicationSubtitle': 'use site.subtitle',
  'backup.maxBytes': 'use backup.maxZipBytes',
  'adminSession.secureCookie': 'use session.secureCookie',
  'adminSession.ttlHours': 'use session.ttlHours',
  'rateLimits.adminLogin': 'use rateLimits.login',
  'rateLimits.adminPassword': 'use rateLimits.login',
  'server.frontendOrigin': 'remove it; session cookies are marked Secure when the request arrives over HTTPS, as a trusted proxy reports it, or with session.secureCookie: true',
};

type Tree = Record<string, unknown>;

function isTree(value: unknown): value is Tree {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getPath(tree: Tree, key: string): unknown {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (!isTree(node)) return undefined;
    node = node[part];
  }
  return node;
}

/** The value `config.yaml` sets for a key, or undefined. */
export function configValue(config: AppConfig, key: string): unknown {
  return getPath(config as unknown as Tree, key);
}

/**
 * Treats `key:` with no value (YAML null), as left by a section whose keys are
 * all commented out, the same as an absent key.
 */
function withoutNulls(value: unknown): unknown {
  if (value === null) return undefined;
  if (Array.isArray(value) || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Tree)
    .map(([key, entry]) => [key, withoutNulls(entry)] as const)
    .filter(([, entry]) => entry !== undefined));
}

function describeErrors(value: unknown) {
  const messages = new Map<string, string>();
  for (const error of Value.Errors(ConfigSchema, value)) {
    const path = error.path.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~')).join('.') || '(root)';
    // A union reports each branch; the first message for a key is enough.
    if (!messages.has(path)) messages.set(path, error.message);
  }
  return [...messages].map(([path, message]) => `${path}: ${message}`).join('; ');
}

export interface ConfigOptions {
  /** Names the file in error messages. */
  source?: string;
  /** `server.host` when the file does not set it (AGT_KNOWLEDGE_BASE_SERVER_HOST, CFG-2). */
  defaultHost?: string;
}

export interface ParsedConfigResult {
  config: AppConfig;
}

/**
 * Validates configuration file text (CFG-3). An empty file means "all
 * defaults". Unknown keys and invalid values throw a `ConfigError` naming the
 * key, e.g. `Invalid config.yaml: server.prot: Unexpected property`.
 */
export function readConfig(text: string, options: ConfigOptions = {}): ParsedConfigResult {
  const source = options.source ?? 'configuration file';
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    throw new ConfigError(`${source} is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  const tree = withoutNulls(raw) ?? {};
  if (!isTree(tree)) throw new ConfigError(`Invalid ${source}: (root): Expected object`);

  const removed = Object.entries(removedKeys)
    .filter(([key]) => getPath(tree, key) !== undefined)
    .map(([key, advice]) => `${key}: Unexpected property (removed in 3.0.0; ${advice})`);
  if (typeof getPath(tree, 'server.trustProxy') === 'number') {
    removed.push('server.trustProxy: a number of proxy hops is no longer accepted (removed in 3.0.0); set it to the address the proxy connects from (127.0.0.1, or the Docker network\'s gateway), or false without a proxy');
  }
  if (removed.length > 0) throw new ConfigError(`Invalid ${source}: ${removed.join('; ')}`);

  // Defaults fill only absent keys; every value the file sets is then checked.
  const withDefaults = Value.Default(ConfigSchema, structuredClone(tree));
  if (!Value.Check(ConfigSchema, withDefaults)) throw new ConfigError(`Invalid ${source}: ${describeErrors(withDefaults)}`);
  const parsed = withDefaults as ParsedConfig;
  const iamBaseUrl = parsed.iam.baseUrl;
  if (iamBaseUrl !== undefined && !allowedIamUrl(iamBaseUrl)) {
    throw new ConfigError(`Invalid ${source}: iam.baseUrl: must be an https:// URL (http:// only to localhost or a loopback address)`);
  }
  const config: AppConfig = {
    ...parsed,
    server: { ...parsed.server, host: parsed.server.host ?? options.defaultHost ?? '127.0.0.1' },
    session: { ...parsed.session, secureCookie: parsed.session.secureCookie ?? 'auto' },
  };
  return { config };
}

/** IAM credentials travel only over HTTPS, except to a loopback host (development and tests). */
function allowedIamUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

/** `readConfig()`'s configuration, for tests and tools. */
export function parseConfig(text: string, options: ConfigOptions = {}): AppConfig {
  return readConfig(text, options).config;
}

export interface LoadedConfig extends ParsedConfigResult {
  path: string;
  /** The raw file text, or null when no file exists (all defaults). */
  text: string | null;
}

export function loadConfigFile(path: string, options: Omit<ConfigOptions, 'source'> = {}): LoadedConfig {
  let text: string;
  try {
    if (statSync(path).isDirectory()) {
      throw new ConfigError(`${path} is a directory. Create the configuration file, for example with: cp config.example.yaml config.yaml`);
    }
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { path, text: null, ...readConfig('', options) };
    throw error;
  }
  return { path, text, ...readConfig(text, { ...options, source: path }) };
}
