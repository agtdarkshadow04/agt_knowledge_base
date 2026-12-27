import { Type, type TSchema } from '@sinclair/typebox';

/**
 * TypeBox schemas of every route (API-10). Request schemas describe the shape
 * (types, required properties, no extra properties); the semantic rules
 * (lengths, formats, cross-field checks) run afterwards in the shared Zod
 * validators of `src/lib/validation.ts`. Response schemas must list every
 * field a route returns: Fastify's serializer drops undeclared ones.
 */

const object = <T extends Parameters<typeof Type.Object>[0]>(properties: T, options?: string | { description: string; deprecated?: boolean }) =>
  Type.Object(properties, { additionalProperties: false, ...(typeof options === 'string' ? { description: options } : options ?? {}) });

const nullable = <T extends TSchema>(schema: T) => Type.Union([schema, Type.Null()]);

export const Timestamp = Type.String({ format: 'date-time', description: 'ISO 8601 UTC, ending in Z.' });
const Id = Type.String({ description: 'Lowercase UUID. A malformed ID answers 404 (API-5).' });

// --- Errors (API-6) -------------------------------------------------------

export const errorCodes = [
  'invalid_request', 'validation_failed', 'unknown_setting',
  'invalid_setting', 'no_changes', 'tag_not_orphaned', 'file_required',
  'unauthorized', 'invalid_credentials', 'invalid_setup_password',
  'csrf', 'forbidden', 'public_browsing_closed', 'member_images_closed',
  'not_found',
  'conflict', 'image_in_use', 'defined_in_config', 'setup_complete',
  'setup_password_missing',
  'file_too_large', 'body_too_large',
  'multipart_required',
  'archive_rejected', 'image_rejected',
  'iam_disabled', 'app_access_denied', 'managed_by_iam',
  'iam_unavailable', 'iam_bad_gateway', 'iam_timeout',
  'rate_limited',
  'internal',
  'maintenance',
] as const;

const fieldCodes = [
  'required', 'too_long', 'too_short', 'out_of_range', 'too_many', 'invalid_format', 'invalid_url', 'not_allowed',
  'duplicate', 'mismatch', 'same_as_setup_password', 'email_not_allowed', 'html_not_allowed', 'mdx_not_allowed',
];

const Params = Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), {
  description: 'Values the translated message needs, e.g. `{ retryAfterSeconds }`, `{ maxBytes }` or `{ key }`.',
});

export const FieldErrorSchema = Type.Object({
  field: Type.String({ description: 'The request property, dotted for nested ones (e.g. `tagIds.2`).' }),
  code: Type.String({ description: `One of: ${fieldCodes.map((code) => `\`${code}\``).join(', ')}. \`not_allowed\` for \`content\` showing an image the writer may not use has \`params.reason: 'image_unavailable'\` (deprecated, removed in 4.0.0).` }),
  message: Type.String(),
  params: Type.Optional(Params),
}, { $id: 'FieldError' });

export const ErrorBodySchema = Type.Object({
  error: Type.String({ description: `Stable snake_case code. One of: ${errorCodes.map((code) => `\`${code}\``).join(', ')}.` }),
  message: Type.String({ description: 'English text for humans and logs.' }),
  params: Type.Optional(Params),
  fields: Type.Optional(Type.Array(Type.Ref('FieldError'))),
}, { $id: 'ErrorBody' });

// --- Shared resources -----------------------------------------------------

export const Visibility = Type.Union([
  Type.Literal('Public'), Type.Literal('Internal'), Type.Literal('Admin'),
  Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Literal(3), Type.Literal(4), Type.Literal(5),
], { description: 'Legacy text level or AGT numeric level 0–5.' });

const Role = Type.Union([Type.Literal('Editor'), Type.Literal('Moderator')]);

export const Tag = object({ id: Id, name: Type.String(), color: Type.String({ description: '`#RRGGBB`' }) });

const articleFields = {
  id: Id,
  title: Type.String(),
  tags: Type.Array(Tag),
  visibility: Visibility,
  isPinned: Type.Boolean(),
  isProtected: Type.Boolean(),
  isVerified: Type.Boolean(),
  createdAt: Timestamp,
  createdBy: Type.String(),
  createdByName: Type.String(),
  modifiedAt: Timestamp,
  modifiedBy: Type.String(),
  modifiedByName: Type.String(),
  version: Type.Integer({ minimum: 1 }),
  thumbnail: nullable(Type.String({ description: 'The thumbnail image\'s URL path, `/api/images/{id}`; null without one, or once its image was deleted.' })),
};

export const ArticleSummary = object({ ...articleFields, excerpt: Type.String() });
export const Article = object({ ...articleFields, content: Type.String({ description: 'Markdown, stored exactly as written.' }) });

const articleList = (summary: typeof ArticleSummary | typeof PublicArticleSummary) => object({
  items: Type.Array(summary),
  nextCursor: nullable(Type.String({ description: 'Pass as `cursor` to get the next page; null on the last page.' })),
  total: Type.Integer({ minimum: 0, description: 'How many articles match the filters.' }),
});

/**
 * What visitors read (API-3): the serializer drops every field these schemas
 * do not list. `createdBy` and `modifiedBy` are member user IDs, deprecated
 * here in 3.0.0 and removed from public responses in 4.0.0 (VER-10, #66).
 */
const publicArticleFields = {
  ...articleFields,
  createdBy: Type.String({ deprecated: true, description: 'Deprecated: a member user ID. Removed from public responses in 4.0.0; use `createdByName`.' }),
  modifiedBy: Type.String({ deprecated: true, description: 'Deprecated: a member user ID. Removed from public responses in 4.0.0; use `modifiedByName`.' }),
};
export const PublicArticleSummary = object({ ...publicArticleFields, excerpt: Type.String() });
export const PublicArticle = object({ ...publicArticleFields, content: Type.String({ description: 'Markdown, stored exactly as written.' }) });

export const ArticleList = articleList(ArticleSummary);
export const PublicArticleList = articleList(PublicArticleSummary);

export const Revision = object({
  articleId: Id,
  title: Type.String(),
  content: Type.String(),
  tags: Type.Array(Tag),
  visibility: Visibility,
  isPinned: Type.Boolean(),
  isProtected: Type.Boolean(),
  isVerified: Type.Boolean(),
  revisedAt: Timestamp,
  revisedBy: Type.String(),
  revisedByName: Type.String(),
  version: Type.Integer({ minimum: 1 }),
  thumbnail: nullable(Type.String({ description: 'This revision\'s thumbnail, as on the article.' })),
});

export const TagOrphan = object({
  articleId: Id,
  articleTitle: Type.String(),
  version: Type.Integer({ minimum: 1 }),
  missingTagIds: Type.Array(Id),
});

export const PublicSettings = object({
  site: object({ title: Type.String(), subtitle: Type.String(), supportUrl: Type.String() }),
  articles: object({ defaultVisibility: Visibility }),
  access: object({ allowPublicBrowsing: Type.Boolean() }),
  iam: object({
    signIn: Type.Boolean({ description: 'Members can sign in with their AGT account: `iam.enabled` is on and AGT IAM is configured.' }),
    url: Type.Optional(Type.String({ description: 'AGT IAM\'s address (`iam.baseUrl`), where travellers manage their AGT password; present only while `signIn` is true (IAM-10).' })),
  }),
  uploads: object({
    maxImageBytes: Type.Integer({ description: 'The largest image, in bytes, a member may upload into an article (`uploads.maxImageBytes`).' }),
    membersManage: Type.Boolean({ description: 'Members may list and delete their own images on My images (`uploads.membersManage`, UPL-5).' }),
  }),
  rememberMe: object({
    enabled: Type.Boolean({ description: 'The sign-in page offers Keep me signed in on this device (`session.rememberMe`, MEM-11).' }),
    days: Type.Integer({ description: 'Days a remembered sign-in lasts (`session.rememberMeDays`).' }),
  }),
});

const SecurityLevel = Type.Integer({
  minimum: 0,
  maximum: 5,
  description: 'Security level on the AGT scale (#70): the member reads and may assign article visibility levels up to this one (legacy Public 0, Internal 1, Admin 5).',
});

const AuthSource = Type.Union([Type.Literal('local'), Type.Literal('agt_iam')], {
  description: '`local`: a username or email and a password; `agt_iam`: the member\'s AGT account.',
});

export const MemberUser = object({
  id: Id,
  sub: Type.String({ deprecated: true, description: 'The same as `id`. Deprecated since 2.2.0, use `id`; removed in 4.0.0 (VER-10).' }),
  username: Type.String({ description: 'The local username, or the Traveller Name of an AGT member.' }),
  displayName: Type.String(),
  email: Type.Optional(Type.String()),
  role: Role,
  securityLevel: SecurityLevel,
  authSource: AuthSource,
});

export const SetupStatus = object({
  adminExists: Type.Boolean(),
  setupPasswordConfigured: Type.Boolean({ description: 'AGT_KNOWLEDGE_BASE_SETUP_PASSWORD is set (AUTH-5).' }),
});

export const AdminSession = object({
  username: Type.String(),
  setupPasswordStillSet: Type.Boolean({ description: 'AGT_KNOWLEDGE_BASE_SETUP_PASSWORD is still set and should be removed (AUTH-6).' }),
  version: Type.String({ description: 'The app version (VER-2).' }),
});

export const LocalUser = object({
  id: Id,
  username: Type.String({ description: 'The local username, or the Traveller Name of an AGT member.' }),
  displayName: Type.String(),
  email: Type.Optional(Type.String()),
  role: Role,
  securityLevel: SecurityLevel,
  isActive: Type.Boolean(),
  authSource: AuthSource,
  passwordResetRequired: Type.Boolean({ description: 'A local member whose stored password hash can no longer verify (such as a 1.x one, AUTH-2): they cannot sign in until their password is reset.' }),
  agtTravellerId: Type.Optional(Type.String({ description: 'The AGT traveller ID of an AGT member.' })),
  iamPermission: Type.Optional(Type.String({ description: 'The AGT IAM permission tier at the member\'s last sign-in.' })),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});

export const MemberList = object({
  items: Type.Array(LocalUser),
  nextCursor: Type.Union([Type.String(), Type.Null()], { description: 'The cursor of the next page, or null on the last page (API-8).' }),
});

export const MemberResult = object({
  member: LocalUser,
  notices: Type.Array(Type.Ref('FieldError')),
});

export const LocalUserList = object({
  items: Type.Array(LocalUser),
  page: Type.Integer(),
  pageSize: Type.Integer(),
  total: Type.Integer(),
  totalPages: Type.Integer(),
});

export const AdminStats = object({
  totalArticles: Type.Integer(),
  publicArticles: Type.Integer(),
  internalArticles: Type.Integer(),
  adminArticles: Type.Integer(),
  pinnedArticles: Type.Integer(),
  protectedArticles: Type.Integer(),
  verifiedArticles: Type.Integer(),
  articleRevisions: Type.Integer(),
  canonicalTags: Type.Integer(),
  orphanedTagReferences: Type.Integer(),
});

const SettingValue = Type.Union([Type.String(), Type.Number(), Type.Boolean()]);

export const SettingState = object({
  key: Type.String({ description: 'Dotted key, as in config.yaml (`site.title`).' }),
  value: SettingValue,
  source: Type.Union([Type.Literal('config'), Type.Literal('dashboard'), Type.Literal('default')]),
  locked: Type.Boolean({ description: 'Set in config.yaml, so the dashboard cannot change it.' }),
  default: SettingValue,
  description: Type.String(),
});

export const AdminSettings = object({
  states: Type.Array(SettingState, { description: 'Every dashboard setting with its effective value and source (CFG-7).' }),
  iam: object({
    enabled: Type.Boolean({ description: 'The effective `iam.enabled` setting.' }),
    available: Type.Boolean({ description: 'Enabled and configured: members can sign in with their AGT account.' }),
    missing: Type.Array(Type.Union([Type.Literal('baseUrl'), Type.Literal('appId'), Type.Literal('apiKey')]), {
      description: 'What AGT sign-in still needs: `iam.baseUrl`, `iam.appId` in config.yaml, or AGT_KNOWLEDGE_BASE_IAM_API_KEY.',
    }),
  }, 'AGT IAM sign-in status.'),
});

const DiffLine = object({ kind: Type.Union([Type.Literal(' '), Type.Literal('-'), Type.Literal('+')]), text: Type.String() });

const restorePreviewFields = {
  createdAt: Timestamp,
  appVersion: Type.String(),
  formatVersion: Type.Integer({ description: 'The archive format version (BAK-7).' }),
  schemaVersion: object({
    backup: Type.Integer({ description: 'The schema version of the backup; older ones are migrated by the restore.' }),
    current: Type.Integer({ description: 'This installation\'s schema version.' }),
  }),
  counts: Type.Record(Type.String(), Type.Integer()),
  config: object({
    included: Type.Boolean(),
    content: nullable(Type.String()),
    diff: nullable(Type.Array(DiffLine)),
    identical: Type.Boolean(),
  }),
  ignoredSettings: Type.Array(Type.String(), { description: 'Dashboard settings in the backup that config.yaml defines; a restore drops them.' }),
  warnings: Type.Array(Type.String(), { description: 'English text of each warning.' }),
  warningCodes: Type.Array(Type.Union([Type.Literal('log_tables_ignored'), Type.Literal('no_admin'), Type.Literal('uploads_left_behind')]), { description: 'The warnings as codes, for translation: `log_tables_ignored`, `no_admin`, and after a restore `uploads_left_behind` (the previous image files could not be deleted).' }),
};

export const RestorePreview = object(restorePreviewFields);
export const RestoreReport = object({
  ...restorePreviewFields,
  preRestoreBackup: nullable(Type.String({ description: 'The pre-restore backup in `storage.backupsDir`; null for a recovery restore.' })),
});

export const Health = object({ status: Type.Union([Type.Literal('ok'), Type.Literal('maintenance')], { description: '`maintenance` while a restore runs or has failed (BAK-8).' }) });

const binary = { schema: { type: 'string', format: 'binary' } };

// --- Logs (LOG-7, LOG-10, LOG-18) -------------------------------------------------

const Details = Type.Record(Type.String(), Type.Unknown(), { description: 'A JSON summary; never secrets or bulk content (LOG-9, LOG-14).' });

export const ServerLogEntry = object({
  id: Id,
  at: Timestamp,
  level: Type.Union(['info', 'warn', 'error', 'fatal'].map((level) => Type.Literal(level))),
  source: Type.String({ description: 'The subsystem: `startup`, `shutdown`, `config`, `migrations`, `retention`, `uploads`, `backup`, `http`, `auth`, `security` or `server`.' }),
  message: Type.String(),
  requestId: nullable(Type.String()),
  details: Details,
});

export const AuditLogEntry = object({
  id: Id,
  at: Timestamp,
  lastAt: Timestamp,
  count: Type.Integer({ description: 'Identical failures within 60 seconds are counted in one entry (LOG-11).' }),
  actorType: Type.Union([Type.Literal('admin'), Type.Literal('member'), Type.Literal('anonymous')]),
  actor: nullable(Type.String()),
  ipHash: nullable(Type.String({ description: 'Pseudonymous client address (LOG-12); never the raw IP.' })),
  client: Type.Union([Type.Literal('web'), Type.Literal('api')]),
  action: Type.String({ description: 'The route\'s operationId.' }),
  method: Type.String(),
  route: Type.String(),
  targetType: nullable(Type.String()),
  targetId: nullable(Type.String()),
  outcome: Type.Union(['success', 'denied', 'rate_limited', 'failure'].map((outcome) => Type.Literal(outcome))),
  statusCode: Type.Integer(),
  requestId: nullable(Type.String()),
  details: Details,
});

const nextCursor = nullable(Type.String({ description: 'Pass as `cursor` to get the next page; null on the last page.' }));
export const ServerLogList = object({ items: Type.Array(ServerLogEntry), nextCursor });
export const AuditLogList = object({ items: Type.Array(AuditLogEntry), nextCursor });
export const RevisionPage = object({ items: Type.Array(Revision), nextCursor });
export const ServerLogSummary = object({
  unseenWarnings: Type.Integer(),
  unseenErrors: Type.Integer({ description: 'Unseen `error` and `fatal` entries.' }),
});

const logPageQuery = {
  from: Type.Optional(Type.String({ description: 'ISO 8601; entries at or after.' })),
  to: Type.Optional(Type.String({ description: 'ISO 8601; entries before.' })),
  q: Type.Optional(Type.String({ description: 'Text to search for.' })),
  limit: Type.Optional(Type.String({ description: '1–200, default 50.' })),
  cursor: Type.Optional(Type.String()),
};
const formatQuery = { format: Type.Optional(Type.String({ description: '`jsonl` (default) or `csv`.' })) };
const serverLogFilters = {
  level: Type.Optional(Type.String({ description: 'Minimum level: `info`, `warn`, `error` or `fatal`.' })),
  source: Type.Optional(Type.String()),
  ...logPageQuery,
};
const auditLogFilters = {
  actorType: Type.Optional(Type.String({ description: '`admin`, `member` or `anonymous`.' })),
  action: Type.Optional(Type.String()),
  outcome: Type.Optional(Type.String({ description: '`success`, `denied`, `rate_limited` or `failure`.' })),
  targetType: Type.Optional(Type.String()),
  targetId: Type.Optional(Type.String()),
  ...logPageQuery,
};
export const ServerLogQuery = object(serverLogFilters);
export const ServerLogExportQuery = object({ ...serverLogFilters, ...formatQuery });
export const AuditLogQuery = object(auditLogFilters);
export const AuditLogExportQuery = object({ ...auditLogFilters, ...formatQuery });

/** A log export: JSON Lines or CSV, streamed (LOG-22). */
export const LogExport = {
  description: 'The log entries as JSON Lines or CSV.',
  content: { 'application/x-ndjson': binary, 'text/csv': binary },
} as unknown as TSchema;

export const NoContent = Type.Null({ description: 'No content.' });


/** A backup download: the ZIP archive, not JSON. */
export const BackupArchive = { description: 'The backup ZIP archive.', content: { 'application/zip': binary } } as unknown as TSchema;

/**
 * The restore upload (BAK-1): `multipart/form-data` with the `backup` file and
 * `action`. The parts are read as a stream, so Fastify validates no parsed
 * body; `RestoreUploadDocument` is what the OpenAPI document shows.
 */
export const RestoreUpload = {
  description: 'The backup ZIP archive and the action.',
  content: { 'multipart/form-data': { schema: {} } },
} as unknown as TSchema;

export const RestoreUploadDocument = {
  description: 'The backup ZIP archive and the action.',
  required: true,
  content: {
    'multipart/form-data': {
      schema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['preview', 'restore'], description: '`preview` validates only; `restore` replaces the data.' },
          backup: { type: 'string', format: 'binary', description: 'The backup ZIP archive, at most `backup.maxZipBytes`.' },
        },
        required: ['action', 'backup'],
      },
    },
  },
};

/** An article image (#74): the file with its detected type, never JSON. */
export const ImageFile = {
  description: 'The image file, with the type its contents were detected as.',
  content: { 'image/png': binary, 'image/jpeg': binary, 'image/webp': binary, 'image/gif': binary },
} as unknown as TSchema;

/** An image upload (#74, SEC-9): `multipart/form-data` with the `image` file; `ImageUploadDocument` is what the OpenAPI document shows. */
export const ImageUpload = {
  description: 'The image file.',
  content: { 'multipart/form-data': { schema: {} } },
} as unknown as TSchema;

export const ImageUploadDocument = {
  description: 'The image file.',
  required: true,
  content: {
    'multipart/form-data': {
      schema: {
        type: 'object',
        properties: {
          image: { type: 'string', format: 'binary', description: 'A PNG, JPEG, WebP or GIF image, at most `uploads.maxImageBytes`. Its contents decide the type; a file name or declared type that names another type is refused.' },
        },
        required: ['image'],
      },
    },
  },
};

export const UploadedImage = object({
  id: Id,
  url: Type.String({ description: 'The path to put in article Markdown: `/api/images/{id}`.' }),
  mimeType: Type.Union(['image/png', 'image/jpeg', 'image/webp', 'image/gif'].map((type) => Type.Literal(type))),
  size: Type.Integer({ description: 'Bytes.' }),
});

/** One use of an upload in the Images tab (spec UPL-4): the content that shows it. */
export const ImageUse = object({
  targetType: Type.Literal('article', { description: 'The kind of content: `article` (an article, its content or a kept revision).' }),
  targetId: Id,
  title: Type.String({ description: 'The article\'s current title.' }),
  url: Type.String({ description: 'The article\'s page in the member UI: `/?article={id}`.' }),
});

/** An upload as the Admin sees it (spec UPL-4), whatever its visibility. */
export const AdminImage = object({
  id: Id,
  mimeType: Type.Union(['image/png', 'image/jpeg', 'image/webp', 'image/gif'].map((type) => Type.Literal(type))),
  sizeBytes: Type.Integer({ description: 'Bytes.' }),
  sha256: Type.String({ description: 'The SHA-256 of the file, lowercase hex.' }),
  createdAt: Timestamp,
  unusedSince: Type.Union([Timestamp, Type.Null()], { description: 'Since when the upload is unused, or null while it is used. An unused upload is deleted 24 hours after this time (UPL-3).' }),
  uploader: object({
    type: Type.Union(['admin', 'member', 'anonymous', 'deleted_member'].map((type) => Type.Literal(type))),
    id: Type.Optional(Type.String({ description: 'The member\'s ID, for `member`.' })),
    username: Type.Optional(Type.String({ description: 'The member\'s username, or the Traveller Name of an AGT member, for `member`.' })),
  }),
  useCount: Type.Integer({ description: 'The number of uses.' }),
  uses: Type.Array(ImageUse, { description: 'At most 20 uses.' }),
});

/** An upload on the member's My images page (spec UPL-5). */
export const MemberImage = object({
  id: Id,
  mimeType: Type.Union(['image/png', 'image/jpeg', 'image/webp', 'image/gif'].map((type) => Type.Literal(type))),
  sizeBytes: Type.Integer({ description: 'Bytes.' }),
  createdAt: Timestamp,
  unusedSince: Type.Union([Timestamp, Type.Null()], { description: 'Since when the upload is unused, or null while it is used. An unused upload is deleted 24 hours after this time (UPL-3).' }),
  inUse: Type.Boolean({ description: 'Whether any article uses the image, including ones the member may not read.' }),
  uses: Type.Array(ImageUse, { description: 'At most 20 uses, only in articles the member may read (SEC-9), so `inUse` can be true while this is empty.' }),
});
export const MemberImageList = object({
  items: Type.Array(MemberImage),
  nextCursor: Type.Union([Type.String(), Type.Null()], { description: 'The cursor of the next page, or null on the last page (API-8).' }),
});
export const AdminImageList = object({
  items: Type.Array(AdminImage),
  nextCursor: Type.Union([Type.String(), Type.Null()], { description: 'The cursor of the next page, or null on the last page (API-8).' }),
});

export const AdminImageSummary = object({
  count: Type.Integer(),
  totalBytes: Type.Integer(),
  unusedCount: Type.Integer(),
  unusedBytes: Type.Integer(),
});

export const ImageCleanupResult = object({
  deleted: Type.Integer({ description: 'How many uploads were deleted.' }),
  bytes: Type.Integer({ description: 'Their total size.' }),
});

// --- Requests -------------------------------------------------------------

const text = (description?: string) => Type.String(description ? { description } : {});

export const IdParams = object({ id: Id });
export const TagIdParams = object({ tagId: Id });
export const ArticleTagParams = object({ id: Id, tagId: Id });
export const RevisionParams = object({ id: Id, version: Type.String({ description: 'A revision version, a positive integer.' }) });
export const UserIdParams = object({ userId: Id });
export const MemberIdParams = object({ id: Id });

// AUTH-5: passwords at most 1024 characters, usernames at most 64 (254 for a member's email address).
const password = (description?: string) => Type.String({ maxLength: 1024, ...(description ? { description } : {}) });
export const Credentials = object({ username: Type.String({ maxLength: 254, description: 'The Admin username, or a member\'s username or email address.' }), password: password() });
// Issue #30: AGT IAM allows 42 characters each; the shared validator counts code points.
const rememberMe = Type.Optional(Type.Boolean({ description: 'Keep me signed in on this device (MEM-11); treated as `false` while `session.rememberMe` is off. Default `false`.' }));
export const MemberCredentials = object({ username: Type.String({ maxLength: 254, description: 'The member\'s username or email address.' }), password: password(), rememberMe });
export const IamCredentials = object({
  travellerName: Type.String({ maxLength: 84, description: 'The AGT Traveller Name, 1–42 characters.' }),
  password: Type.String({ maxLength: 84, description: 'The AGT password, 1–42 characters; sent only to AGT IAM, never stored.' }),
  rememberMe,
});
export const AdminSetupBody = object({
  setupPassword: password('AGT_KNOWLEDGE_BASE_SETUP_PASSWORD.'),
  username: Type.String({ maxLength: 64, description: '1–64 characters after trimming.' }),
  password: password('12–1024 characters with a lowercase letter, an uppercase letter, a number and a symbol; not the setup password.'),
  passwordConfirmation: Type.Optional(password('When sent, must equal `password`.')),
});
export const AdminPasswordBody = object({ currentPassword: password(), password: password(), passwordConfirmation: Type.Optional(password('When sent, must equal `password`.')) });

export const ArticleWriteBody = object({
  title: text('3–180 characters.'),
  content: text('Markdown, 20–250,000 characters; no raw HTML, JSX or MDX imports.'),
  tagIds: Type.Array(Id, { description: 'At most 12 distinct tag IDs.' }),
  visibility: Type.Optional(Visibility),
  thumbnailImageId: Type.Optional(Type.Union([Id, Type.Null()], { description: 'The thumbnail: an image the article already uses or an unused upload of yours (SEC-9); null removes it. Left out, an update keeps the current one.' })),
  version: Type.Optional(Type.Integer({ description: 'The version being replaced (required on update).' })),
});
export const ProtectionBody = object({ isProtected: Type.Boolean(), version: Type.Integer() });
export const PinningBody = object({ isPinned: Type.Boolean(), version: Type.Integer() });
const VoteValue = Type.Union([Type.Literal('yes'), Type.Literal('no')]);
export const VoteBody = object({ value: VoteValue }, 'The member\'s answer to "Was this helpful?" (#88).');
export const ArticleVote = object({ value: Type.Union([VoteValue, Type.Null()], { description: 'The member\'s answer, or null without one.' }) });
export const FeedbackListQuery = object({
  limit: Type.Optional(text('1–200, default 50 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});
export const FeedbackItem = object({
  id: Id,
  title: Type.String(),
  yes: Type.Integer({ description: 'How many members answered Yes.' }),
  no: Type.Integer({ description: 'How many members answered No.' }),
});
export const FeedbackList = object({
  items: Type.Array(FeedbackItem),
  nextCursor: Type.Union([Type.String(), Type.Null()], { description: 'The cursor of the next page, or null on the last page (API-8).' }),
});
export const VerificationBody = object({ isVerified: Type.Boolean(), version: Type.Integer() });
export const RestoreRevisionBody = object({ currentVersion: Type.Integer() });
export const TagWriteBody = object({ name: text('1–40 characters.'), color: text('Canonical `#RRGGBB`.') });

export const VersionQuery = object({ version: Type.Optional(text('The article version, a positive integer.')) });

export const ArticleListQuery = object({
  search: Type.Optional(text()),
  tagId: Type.Optional(text()),
  visibility: Type.Optional(text('`all`, `public`, `internal`, `admin` or `0`–`5`.')),
  pinned: Type.Optional(text('`all` or `pinned`.')),
  protection: Type.Optional(text('`all`, `protected` or `unprotected`.')),
  verification: Type.Optional(text('`all`, `verified` or `unverified`.')),
  sort: Type.Optional(text('`createdAt`, `modifiedAt`, `title`, or `relevance` (only with `search`: the best match first, pinned articles not first, `direction` ignored).')),
  direction: Type.Optional(text('`asc` or `desc`.')),
  limit: Type.Optional(text('1–200, default 50 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});

export const TagListQuery = object({ search: Type.Optional(text()) });

export const RevisionListQuery = object({
  limit: Type.Optional(text('1–200, default 20 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});

export const UserListQuery = object({
  search: Type.Optional(text()),
  role: Type.Optional(text('`all`, `Editor` or `Moderator`.')),
  active: Type.Optional(text('`all`, `active` or `inactive`.')),
  page: Type.Optional(text()),
  pageSize: Type.Optional(text()),
});

export const UserCreateBody = object({
  username: text(),
  displayName: text(),
  email: Type.Optional(text()),
  role: text('`Editor` or `Moderator`.'),
  securityLevel: Type.Optional(Type.Integer({ description: '0-5, default 0 (Public).' })),
  password: text(),
});
export const UserUpdateBody = object({
  username: text(),
  displayName: text(),
  email: Type.Optional(text()),
  role: text('`Editor` or `Moderator`.'),
  securityLevel: Type.Optional(Type.Integer({ description: '0-5; left out, the current level stays. A change ends the member\'s sessions.' })),
  isActive: Type.Boolean(),
}, 'For an AGT member only `isActive` can change: send the other fields as they are (or leave out `securityLevel`), or the request is refused with `409 managed_by_iam`.');
export const UserPasswordBody = object({ password: text() });

export const MemberListQuery = object({
  q: Type.Optional(text('Searches usernames, Traveller Names, display names and email addresses.')),
  role: Type.Optional(text('`all`, `Editor` or `Moderator`.')),
  active: Type.Optional(text('`all`, `active` or `inactive`.')),
  limit: Type.Optional(text('1–200, default 50 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});
export const AdminImageListQuery = object({
  unused: Type.Optional(text('`true` lists only unused uploads.')),
  uploader: Type.Optional(text('A member ID: lists only that member\'s uploads.')),
  limit: Type.Optional(text('1–200, default 50 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});
export const MemberImageListQuery = object({
  unused: Type.Optional(text('`true` lists only unused uploads.')),
  limit: Type.Optional(text('1–200, default 50 (API-8).')),
  cursor: Type.Optional(text('The `nextCursor` of the previous page.')),
});
export const MemberUpdateBody = object({
  username: Type.Optional(text('A new username; left out, it stays.')),
  displayName: Type.Optional(text('Left out, it stays.')),
  email: Type.Optional(text('Left out, it stays; an empty string removes it.')),
  role: text('`Editor` or `Moderator`.'),
  securityLevel: Type.Optional(Type.Integer({ description: '0-5; left out, the current level stays. A change ends the member\'s sessions.' })),
  isActive: Type.Boolean(),
}, 'For an AGT member only `isActive` can change: `role` and any other field sent must be as they are, or the request is refused with `409 managed_by_iam`.');
export const MemberLogoutBody = object({
  allDevices: Type.Optional(Type.Boolean({ description: '`true` ends every session of the member, on every device; left out or `false`, only this one (#79).' })),
}, 'Optional: without a body only the current session ends.');
export const MemberPasswordChangeBody = object({
  currentPassword: password(),
  password: password('12–1024 characters with a lowercase letter, an uppercase letter, a number and a symbol.'),
  passwordConfirmation: Type.Optional(password('When sent, must equal `password`.')),
});

export const SettingsWriteBody = object({
  values: Type.Record(Type.String(), Type.Unknown(), {
    description: 'Dotted setting keys with their new values; `null` resets a key to its default (CFG-8).',
  }),
}, 'The whole request is refused if a key is unknown, set in config.yaml, or invalid.');

