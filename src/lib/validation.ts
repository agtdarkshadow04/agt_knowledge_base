import { z } from 'zod';
import { isUuidV4, roles, type ArticleWrite, type ListArticlesQuery, type SecurityLevel, type TagWrite } from './api.js';
import { fieldErrorsFromIssues, type FieldError } from './errors.js';

// Zod's JIT probes `new Function` when it builds an object schema, which the
// browser reports as a CSP violation (SEC-1 has no 'unsafe-eval'). Jitless
// parsing never probes; it must be set before the first schema below.
z.config({ jitless: true });

const mdxStatement = /(^|\n)\s*(import|export)\s/m;
const htmlTag = /<\/?[A-Za-z][^>]*>/;

/** What the API refuses in article content (SEC-12): raw HTML or JSX tags, and MDX `import`/`export` statements. */
export interface UnsafeContent {
  fieldCode: 'html_not_allowed' | 'mdx_not_allowed';
  /** The tag (at most 60 characters) or the statement's keyword. */
  text: string;
  /** Its line, counted from 1. */
  line: number;
}

/** The first construct in `content` the API refuses, or `null` (#121: the editor says what and where). */
export function unsafeContent(content: string): UnsafeContent | null {
  const mdx = mdxStatement.exec(content);
  const html = htmlTag.exec(content);
  const mdxIndex = mdx ? mdx.index + mdx[0].length - 1 - mdx[2].length : Infinity;
  const htmlIndex = html ? html.index : Infinity;
  if (!mdx && !html) return null;
  const line = (index: number) => content.slice(0, index).split('\n').length;
  if (mdxIndex < htmlIndex) return { fieldCode: 'mdx_not_allowed', text: mdx![2], line: line(mdxIndex) };
  const tag = html![0];
  return { fieldCode: 'html_not_allowed', text: tag.length > 60 ? `${tag.slice(0, 59)}…` : tag, line: line(htmlIndex) };
}

const uuidSchema = z.string().refine(isUuidV4, 'Invalid UUID');

const tagIdsSchema = z.array(uuidSchema).max(12).superRefine((tagIds, context) => {
  if (new Set(tagIds).size !== tagIds.length) {
    context.addIssue({ code: 'custom', message: 'Tag IDs must not contain duplicates.' });
  }
});

export const visibilitySchema = z.union([
  z.enum(['Public', 'Internal', 'Admin']),
  z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
]);

/**
 * Bounds of the backup limits (`backup.*` in config.yaml and the dashboard).
 * The uncompressed size stays below 500 MB because the 1.x archive's
 * database.json is parsed as one string, which must fit V8's string limit.
 */
export const backupLimits = {
  maxZipBytes: { min: 1024, max: 2 * 1024 * 1024 * 1024 },
  maxUncompressedBytes: { min: 1024, max: 8 * 1024 * 1024 * 1024 },
  maxEntries: { min: 1, max: 100_000 },
} as const;

const articleSchema = z.object({
  title: z.string().trim().min(3).max(180),
  content: z.string().min(20).max(250_000).superRefine((content, context) => {
    const found = unsafeContent(content);
    if (!found) return;
    // The message stays generic: what the content holds goes only in params, never into logs (LOG-9).
    context.addIssue({
      code: 'custom',
      message: found.fieldCode === 'html_not_allowed' ? 'Raw HTML is not allowed.' : 'MDX import and export statements are not allowed.',
      params: found.fieldCode === 'html_not_allowed'
        ? { fieldCode: found.fieldCode, tag: found.text, line: found.line }
        : { fieldCode: found.fieldCode, statement: found.text, line: found.line },
    });
  }),
  tagIds: tagIdsSchema,
  visibility: visibilitySchema.optional(),
  /** Step 2 of the 3.1.0 plan: an uploaded image of the article or the member, or `null` for none. Lowercase. */
  thumbnailImageId: uuidSchema.transform((value) => value.toLowerCase()).nullable().optional(),
  version: z.number().int().positive().optional(),
}).strict();

const protectionSchema = z.object({
  isProtected: z.boolean(),
  version: z.number().int().positive(),
}).strict();

const pinSchema = z.object({
  isPinned: z.boolean(),
  version: z.number().int().positive(),
}).strict();

const verificationSchema = z.object({
  isVerified: z.boolean(),
  version: z.number().int().positive(),
}).strict();

const restoreSchema = z.object({
  currentVersion: z.number().int().positive(),
}).strict();

const tagSchema = z.object({
  name: z.string().trim().min(1).max(40),
  color: z.string().regex(/^#[0-9A-F]{6}$/, 'Color must use canonical #RRGGBB format.'),
}).strict();

const tagListSchema = z.object({
  search: z.string().trim().max(40).default(''),
});

const usernameSchema = z.string().trim().toLowerCase().regex(
  /^[a-z0-9_.-]{3,64}$/,
  'Username must be 3-64 lowercase letters, numbers, dots, underscores, or hyphens.',
);
const displayNameSchema = z.string().trim().min(1).max(120);
const emailSchema = z.union([
  z.literal(''),
  z.string().trim().toLowerCase().email().max(254),
]).transform((value) => value || undefined);
const passwordSchema = z.string().min(12).max(1024)
  .regex(/[a-z]/, 'Password must include a lowercase letter.')
  .regex(/[A-Z]/, 'Password must include an uppercase letter.')
  .regex(/[0-9]/, 'Password must include a number.')
  .regex(/[^A-Za-z0-9]/, 'Password must include a symbol.');

/** AUTH-3: the Admin username is trimmed, then 1–64 Unicode code points, and stored as entered. */
const adminUsernameSchema = z.string().trim()
  .refine((value) => value.length > 0, 'Username is required.')
  .refine((value) => [...value].length <= 64, 'Username must be at most 64 characters.');

/** A confirmation is optional in the API (AUTH-5); when sent it must match. */
const confirmed = <T extends { password: string; passwordConfirmation?: string }>(value: T) => (
  value.passwordConfirmation === undefined || value.password === value.passwordConfirmation
);

const adminSetupSchema = z.object({
  setupPassword: z.string().min(1).max(1024),
  username: adminUsernameSchema,
  password: passwordSchema,
  passwordConfirmation: z.string().optional(),
}).strict().refine(confirmed, {
  message: 'Passwords do not match.',
  path: ['passwordConfirmation'],
});

const credentialsSchema = z.object({
  username: z.string().max(254),
  password: z.string().max(1024),
}).strict();

/** A member's sign-in also takes Keep me signed in on this device (MEM-11); the Admin's never does. */
const memberCredentialsSchema = credentialsSchema.extend({ rememberMe: z.boolean().optional() }).strict();

/**
 * An AGT IAM credential (issue #30): 1-42 Unicode code points, any character
 * but control characters (so no CR or LF). Quotes, commas, plus signs and
 * backslashes are accepted as they are; the value is sent as JSON, unchanged.
 */
const iamCredential = (requireVisible: boolean) => z.string()
  .refine((value) => value.length > 0 && (!requireVisible || /\S/u.test(value)), { message: 'Required.', params: { fieldCode: 'required' } })
  .refine((value) => [...value].length <= 42, { message: 'At most 42 characters.', params: { fieldCode: 'too_long', max: 42 } })
  .refine((value) => !/\p{Cc}/u.test(value), { message: 'Control characters such as line breaks are not allowed.', params: { fieldCode: 'invalid_format' } });

const iamCredentialsSchema = z.object({
  travellerName: iamCredential(true),
  password: iamCredential(false),
  rememberMe: z.boolean().optional(),
}).strict();

/**
 * Replacing an AGT member in the admin panel: the same fields as for a local
 * member, but the name is the Traveller Name; the server accepts only a change
 * of `isActive` (`409 managed_by_iam` otherwise).
 */
const adminIamUserUpdateSchema = z.object({
  username: z.string().max(42 * 2),
  displayName: z.string().max(120),
  email: z.string().max(254).optional(),
  role: z.string().max(20),
  securityLevel: z.number().optional(),
  isActive: z.boolean(),
}).strict();

const adminAccountPasswordSchema = z.object({
  currentPassword: z.string().max(1024),
  password: passwordSchema,
  passwordConfirmation: z.string().optional(),
}).strict().refine(confirmed, {
  message: 'Passwords do not match.',
  path: ['passwordConfirmation'],
});

/** A member's security level (#70): an integer 0-5. */
const securityLevelSchema = z.number().int().min(0).max(5).transform((level) => level as SecurityLevel);

const adminUserCreateSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  email: emailSchema.optional(),
  role: z.enum(roles),
  securityLevel: securityLevelSchema.optional(),
  password: passwordSchema,
}).strict();

const adminUserUpdateSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  email: emailSchema.optional(),
  role: z.enum(roles),
  securityLevel: securityLevelSchema.optional(),
  isActive: z.boolean(),
}).strict();

const adminPasswordSchema = z.object({ password: passwordSchema }).strict();

/**
 * `PUT /api/admin/members/{id}` (spec MEM-7): `role` and `isActive`, plus the fields the Admin also manages here.
 * A left-out field keeps its current value; an empty `email` removes the address.
 */
const memberUpdateSchema = z.object({
  username: usernameSchema.optional(),
  displayName: displayNameSchema.optional(),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email().max(254)]).optional(),
  role: z.enum(roles),
  securityLevel: securityLevelSchema.optional(),
  isActive: z.boolean(),
}).strict();

/** A member changes their own password (spec MEM-6): the current one, and a new one by the AUTH-3 rules. */
const memberLogoutSchema = z.object({ allDevices: z.boolean().optional() }).strict();

const memberPasswordChangeSchema = z.object({
  currentPassword: z.string().max(1024),
  password: passwordSchema,
  passwordConfirmation: z.string().optional(),
}).strict().refine(confirmed, {
  message: 'Passwords do not match.',
  path: ['passwordConfirmation'],
});

/** The Members tab's list (spec MEM-7, API-8). */
const memberListSchema = z.object({
  q: z.string().trim().max(200).default(''),
  role: z.enum(['all', ...roles]).default('all'),
  active: z.enum(['all', 'active', 'inactive']).default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(1000).default(''),
});

/** The Images tab's list (spec UPL-4). */
const adminImageListSchema = z.object({
  unused: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  uploader: z.string().refine((value) => value === '' || isUuidV4(value), 'A member ID is a UUID.').default('').transform((value) => value.toLowerCase()),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(1000).default(''),
});

const userListSchema = z.object({
  search: z.string().trim().max(200).default(''),
  role: z.enum(['all', ...roles]).default('all'),
  active: z.enum(['all', 'active', 'inactive']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export function parseArticleWrite(value: unknown): ArticleWrite {
  return articleSchema.parse(value);
}

export function parseProtectionWrite(value: unknown) {
  return protectionSchema.parse(value);
}

/** #88: a member's "Was this helpful?" answer. */
const voteSchema = z.object({ value: z.enum(['yes', 'no']) }).strict();

export function parseVoteWrite(value: unknown) {
  return voteSchema.parse(value);
}

/** #88: the Moderators' Feedback list (API-8). */
const feedbackListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(1000).default(''),
});

export function parseFeedbackListQuery(query: Record<string, string | string[] | undefined>) {
  return feedbackListSchema.parse({ limit: first(query.limit), cursor: first(query.cursor) });
}

export function parsePinWrite(value: unknown) {
  return pinSchema.parse(value);
}

export function parseVerificationWrite(value: unknown) {
  return verificationSchema.parse(value);
}

export function parseRestoreWrite(value: unknown) {
  return restoreSchema.parse(value);
}

export function parseTagWrite(value: unknown): TagWrite {
  return tagSchema.parse(value);
}

/** A page of an article's revisions (#86, API-8). */
export function parseRevisionListQuery(query: Record<string, string | string[] | undefined>) {
  return z.object({
    limit: z.coerce.number().int().min(1).max(200).default(20),
    cursor: z.string().max(200).default(''),
  }).parse({ limit: first(query.limit), cursor: first(query.cursor) });
}

export function parseTagListQuery(query: Record<string, string | string[] | undefined>) {
  return tagListSchema.parse({ search: first(query.search) });
}

export function parseAdminSetup(value: unknown) {
  return adminSetupSchema.parse(value);
}

/** A member's sign-out: without a body only this session ends; `allDevices` ends every session (#79). */
export function parseMemberLogout(value: unknown) {
  return { allDevices: value === undefined || value === null ? false : memberLogoutSchema.parse(value).allDevices === true };
}

/** Username and password for member or Admin sign-in. */
export function parseCredentials(value: unknown) {
  return credentialsSchema.parse(value);
}

/** Username or email, password and Keep me signed in for member sign-in (MEM-11). */
export function parseMemberCredentials(value: unknown) {
  return memberCredentialsSchema.parse(value);
}

/** Traveller Name and password for AGT sign-in. */
export function parseIamCredentials(value: unknown) {
  return iamCredentialsSchema.parse(value);
}

export function parseAdminIamUserUpdate(value: unknown) {
  return adminIamUserUpdateSchema.parse(value);
}

export function parseAdminAccountPassword(value: unknown) {
  return adminAccountPasswordSchema.parse(value);
}

export function parseAdminUserCreate(value: unknown) {
  return adminUserCreateSchema.parse(value);
}

export function parseAdminUserUpdate(value: unknown) {
  return adminUserUpdateSchema.parse(value);
}

export function parseAdminPasswordWrite(value: unknown) {
  return adminPasswordSchema.parse(value);
}

export function parseMemberUpdate(value: unknown) {
  return memberUpdateSchema.parse(value);
}

export function parseMemberPasswordChange(value: unknown) {
  return memberPasswordChangeSchema.parse(value);
}

export function parseMemberListQuery(query: Record<string, string | string[] | undefined>) {
  return memberListSchema.parse({
    q: first(query.q),
    role: first(query.role),
    active: first(query.active),
    limit: first(query.limit),
    cursor: first(query.cursor),
  });
}

export function parseAdminImageListQuery(query: Record<string, string | string[] | undefined>) {
  return adminImageListSchema.parse({
    unused: first(query.unused),
    uploader: first(query.uploader),
    limit: first(query.limit),
    cursor: first(query.cursor),
  });
}

export function parseMemberImageListQuery(query: Record<string, string | string[] | undefined>) {
  return adminImageListSchema.omit({ uploader: true }).parse({
    unused: first(query.unused),
    limit: first(query.limit),
    cursor: first(query.cursor),
  });
}

export function parseUserListQuery(query: Record<string, string | string[] | undefined>) {
  return userListSchema.parse({
    search: first(query.search),
    role: first(query.role),
    active: first(query.active),
    page: first(query.page),
    pageSize: first(query.pageSize),
  });
}

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export function parseListQuery(query: Record<string, string | string[] | undefined>): ListArticlesQuery {
  return z.object({
    search: z.string().trim().max(200).default(''),
    tagId: z.union([z.literal(''), uuidSchema]).default(''),
    visibility: z.enum(['all', 'public', 'internal', 'admin', '0', '1', '2', '3', '4', '5']).default('all'),
    pinned: z.enum(['all', 'pinned']).default('all'),
    protection: z.enum(['all', 'protected', 'unprotected']).default('all'),
    verification: z.enum(['all', 'verified', 'unverified']).default('all'),
    sort: z.enum(['createdAt', 'modifiedAt', 'title', 'relevance']).default('modifiedAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().max(1000).default(''),
  }).superRefine((list, context) => {
    // #82: relevance ranks the matches of a search, so it needs one.
    if (list.sort === 'relevance' && !list.search) {
      context.addIssue({ code: 'custom', path: ['sort'], message: 'Sorting by relevance needs a search term.', params: { fieldCode: 'not_allowed' } });
    }
  }).parse({
    search: first(query.search),
    tagId: first(query.tagId),
    visibility: first(query.visibility),
    pinned: first(query.pinned),
    protection: first(query.protection),
    verification: first(query.verification),
    sort: first(query.sort),
    direction: first(query.direction),
    limit: first(query.limit),
    cursor: first(query.cursor),
  });
}

// --- Logs (LOG-18) -------------------------------------------------------------

const optionalText = (max: number) => z.string().trim().max(max).optional().transform((value) => value || undefined);
const optionalTime = z.string().optional().transform((value, context) => {
  if (!value) return undefined;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) {
    context.addIssue({ code: 'custom', message: 'Use an ISO 8601 date and time.' });
    return z.NEVER;
  }
  return time;
});
const logPage = {
  from: optionalTime,
  to: optionalTime,
  q: optionalText(200),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).default(''),
};
const exportFormat = z.enum(['jsonl', 'csv']).default('jsonl');

const serverLogQuerySchema = z.object({
  level: z.enum(['info', 'warn', 'error', 'fatal']).optional(),
  source: optionalText(50),
  ...logPage,
});

const auditLogQuerySchema = z.object({
  actorType: z.enum(['admin', 'member', 'anonymous']).optional(),
  action: optionalText(100),
  outcome: z.enum(['success', 'denied', 'rate_limited', 'failure']).optional(),
  targetType: optionalText(50),
  targetId: optionalText(100),
  ...logPage,
});

type Query = Record<string, string | string[] | undefined>;
const firstOf = (query: Query) => Object.fromEntries(Object.entries(query).map(([key, value]) => [key, first(value)]));

/** `GET /api/admin/logs/server` filters (LOG-18). */
export function parseServerLogQuery(query: Query) {
  return serverLogQuerySchema.parse(firstOf(query));
}

/** `GET /api/admin/logs/audit` filters (LOG-18). */
export function parseAuditLogQuery(query: Query) {
  return auditLogQuerySchema.parse(firstOf(query));
}

/** The `format` of a log export (LOG-22). */
export function parseExportFormat(query: Query) {
  return exportFormat.parse(first(query.format));
}

export type Validation<T> = { ok: true; value: T } | { ok: false; fields: FieldError[] };

/**
 * Runs one of the parsers above in a form (FE-6): the same rules, field names
 * and field codes the server answers with, mapped as `server/http.ts` maps them.
 */
export function validate<T>(parse: (value: unknown) => T, value: unknown): Validation<T> {
  try {
    return { ok: true, value: parse(value) };
  } catch (error) {
    if (error instanceof z.ZodError) return { ok: false, fields: fieldErrorsFromIssues(error.issues) };
    throw error;
  }
}

/** The first message for each field, keyed by field name (`tagIds.2` counts as `tagIds`). */
export function fieldMessages(fields: readonly FieldError[]): Record<string, string> {
  const messages: Record<string, string> = {};
  for (const error of fields) {
    const name = error.field.split('.')[0] || '_';
    messages[name] ??= error.message;
  }
  return messages;
}
