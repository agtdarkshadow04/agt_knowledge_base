# AGT Knowledge Base API

This guide explains how to use the AGT Knowledge Base HTTP API: authentication, concurrency, visibility, pagination, errors, and limits. Per-route detail (every path, parameter, request body, and response schema) is in the OpenAPI 3.1 document the server generates from its route schemas, served at **`GET /api/openapi.json`** (API-11). The admin panel's **API** tab renders it for the signed-in Admin (API-14).

For contributors: the route table, with each route's TypeBox schemas, is `server/routes.ts` (schemas in `server/schemas.ts`); semantic request validation is in `src/lib/validation.ts`; domain types, roles, and visibility rules are in `server/domain.ts`; and every error body is built by `errorReply()` in `server/http.ts`. `server/test/openapi.test.ts` fails when a route is missing from the document or incomplete, and when an error code the server sends is missing from the `ErrorBody` schema or from this guide.

## Contents

- [Base URL and formats](#base-url-and-formats)
- [Member authentication](#member-authentication)
- [AGT sign-in](#agt-sign-in)
- [Admin authentication](#admin-authentication)
- [Deprecated paths](#deprecated-paths)
- [Roles and visibility](#roles-and-visibility)
- [Optimistic concurrency](#optimistic-concurrency)
- [Lists, filters, and pagination](#lists-filters-and-pagination)
- [Request validation](#request-validation)
- [Errors](#errors)
- [Article feedback](#article-feedback)
- [Images](#images)
- [Limits and caching](#limits-and-caching)
- [Settings](#settings)
- [Backups](#backups)
- [Logs](#logs)

## Base URL and formats

Every route is under `/api/` on the site's origin (API-1), for example `https://<host>/api/articles`. In development, Vite proxies `/api/` to the API on port 8081, so the same paths work at `http://localhost:5173/api/...`. The examples below use `$SITE` for the origin, for example `SITE=http://localhost:8080`.

Requests and responses are JSON (`application/json`; send `content-type: application/json` with every body), except the backup download (a ZIP archive) and the restore upload (`multipart/form-data`). Timestamps are ISO 8601 strings in UTC ending in `Z`, and IDs are lowercase UUIDs. Successful deletes and a few other writes answer `204 No Content` with no body. `GET /api/health` answers `{ "status": "ok" }` when the API and its database are up, and `{ "status": "maintenance" }` while a restore runs or has failed (SRV-11, BAK-8).

Every route has one of three authentication modes, declared once in `server/routes.ts`:

| Mode | Credential | Routes |
| --- | --- | --- |
| Public (`none`) | None | `GET /api/health`, `GET /api/settings/public`, `GET /api/articles`, `GET /api/articles/{id}`, `GET /api/tags`, `GET /api/setup/status`, and sign-in: `POST /api/member/login`, `POST /api/member/iam/login`, `POST /api/setup`, `POST /api/admin/login` |
| Member (`member`) | The `agt_knowledge_base_member_session` cookie | `/api/member/*` (spec MEM-6): article, tag and image writes, revisions, orphan tags, feedback; and their deprecated paths |
| Admin (`admin`) | The `agt_knowledge_base_session` cookie | Every other `/api/admin/*` route |

Both are cookie sessions (AUTH-8): a random 32-byte token in an `HttpOnly`, `SameSite=Strict`, `Path=/` cookie, marked `Secure` on HTTPS (`session.secureCookie`). The server stores only the token's SHA-256, and a session lasts `session.ttlHours` (12 hours by default). Scripts in the page can never read a token (FE-3). The two cookies never cross: the member cookie is ignored on admin routes and the Admin cookie on member routes, so a member account cannot use the admin API, and the Admin cannot write articles. Bearer tokens are not accepted anywhere.

**CSRF header.** Every state-changing request (anything but `GET`) to `/api/admin/*`, `/api/setup` and the member routes, sign-in and sign-out included, must carry `x-agt-request: 1` (SEC-5). A request without it is rejected with `403 csrf` before authentication, rate limits or body parsing. Together with `SameSite=Strict` cookies and no CORS (SEC-6), this stops other sites from making a signed-in browser send state-changing requests.

A missing, unknown or expired session answers `401 unauthorized` and clears the stale cookie.

## Member authentication

Members (Editors and Moderators) sign in with their username (or email address) and password. A script can keep the cookie in a cookie jar:

```bash
curl -sS -c member.cookies -X POST "$SITE/api/member/login" \
  -H 'content-type: application/json' -H 'x-agt-request: 1' \
  -d '{"username":"atlas","password":"Correct-horse-1"}'
curl -sS -b member.cookies "$SITE/api/member/articles?search=portal"
curl -sS -b member.cookies -X POST "$SITE/api/member/articles" -H 'x-agt-request: 1' -H 'content-type: application/json' -d @article.json
```

- `POST /api/member/login` answers `{ id, username, displayName, email, role, securityLevel, authSource }` (spec MEM-6; `sub`, the same as `id`, is deprecated since 2.2.0 and removed in 4.0.0) and sets the member cookie. Wrong credentials and inactive accounts both answer `401 invalid_credentials`. It is rate-limited per client address (`rateLimits.login`, see [Limits and caching](#limits-and-caching)). An optional `rememberMe: true` asks for a remembered session (**Keep me signed in on this device**, spec MEM-11): while `session.rememberMe` is on, the session lasts at least `session.rememberMeDays` and the cookie's `Max-Age` matches it; while it is off, `rememberMe` is ignored. A remembered local session is renewed on use: once less than `rememberMeDays` minus one day (half of `rememberMeDays` at 1) remains, an authenticated member request sends the same cookie again with a later expiry. `POST /api/admin/login` has no `rememberMe`.
- `GET /api/member/session` returns the signed-in member.
- `POST /api/member/logout` ends the session on the server and clears the cookie. With the body `{ "allDevices": true }` it ends every session of the member, on every device, this one included (**Sign out on all devices**, #79, spec MEM-11); without a body, or with `false`, only this one. It writes only session rows, so it works during a backup.
- `POST /api/member/password` with `{ currentPassword, password }` changes a local member's own password (`passwordConfirmation` is optional and must match when sent). It ends every session of the member and answers `200` with the member and a new cookie. A wrong current password answers `401 invalid_credentials`, an AGT member `409 managed_by_iam`. It has its own counter on `rateLimits.login`.

A member's sessions all end when the Admin changes the member's role or security level, deactivates the account, sets a new password, or deletes it (AUTH-4). `POST /api/admin/members/{id}/logout` (the Members tab's **Sign out**, #79) ends them without changing the account, for AGT members too; it answers `204`, or `404 not_found` for an unknown member.

Only members with a local account (`authSource: "local"`) sign in here; members with an AGT account use [AGT sign-in](#agt-sign-in).

The 1.x bearer-token routes `POST /api/auth/login` and `GET /api/auth/session` were removed in 2.0.0 without a deprecation period: keeping tokens in `localStorage` was the security problem the cookie sessions fix (VER-10's security exception).

## AGT sign-in

While the Admin has switched on `iam.enabled` and the server is configured for AGT IAM (`iam.baseUrl` and `iam.appId` in `config.yaml`, `AGT_KNOWLEDGE_BASE_IAM_API_KEY` in `.env`), members can also sign in with their AGT account. `GET /api/settings/public` then answers `iam.signIn: true` and `iam.url`, AGT IAM's address (`iam.baseUrl`), which the sign-in page and an AGT member's Account dialog link to for the AGT password (IAM-10). `iam.url` is absent while AGT sign-in is unavailable.

```bash
curl -sS -c member.cookies -X POST "$SITE/api/member/iam/login" \
  -H 'content-type: application/json' -H 'x-agt-request: 1' \
  -d '{"travellerName":"Atlas Walker","password":"their AGT password"}'
```

- `POST /api/member/iam/login` takes `{ travellerName, password }`, each 1–42 characters; any character but control characters (such as line breaks) is accepted, quotes, commas, `+` and `\` included. The server sends them to AGT IAM (`POST <iam.baseUrl>/api/v1/auth/verify`) and never stores the password. It answers like `POST /api/member/login`, with `authSource: "agt_iam"` and the Traveller Name as `username`, and sets the same member cookie. It takes the same optional `rememberMe`, but a remembered AGT session is never renewed: it ends `rememberMeDays` after the sign-in, because AGT IAM refreshes the member's role and level only at a sign-in.
- The first sign-in creates the member; later sign-ins find it by its AGT traveller ID. Every sign-in sets the role from the AGT IAM permission tier (`iam.roleMap`, matched exactly as AGT IAM sends it, otherwise `iam.defaultRole`) and the `securityLevel` from the traveller's `securityLevel` (the string `"0"` to `"5"`), replacing the stored values; a changed role or level ends the member's other sessions. A missing or invalid `securityLevel` refuses the sign-in with `502 iam_bad_gateway`. The session ends after `session.ttlHours` or when AGT IAM's token expires (`metadata.expiresIn`, such as `"86400s (24h)"`), whichever is first. AGT IAM must answer both `authenticated` and `verified` with `true`.
- Errors (spec IAM-5): wrong credentials, and a member the Admin deactivated, answer `401 invalid_credentials`; an AGT account without access to this app (not authorized, or the tier `NOACCESS` or an empty one) `403 app_access_denied`; an email address instead of a Traveller Name `400 validation_failed` with the field error `{ field: "travellerName", code: "email_not_allowed" }` (only AGT IAM decides what counts as one); `403 iam_disabled` while `iam.enabled` is off; `503 iam_unavailable` while it is on but not configured, or when AGT IAM refuses the app itself (a wrong `iam.appId` or API key); `429 rate_limited` when AGT IAM rate-limits (with its `Retry-After`) or the route's own limit is reached; `502 iam_bad_gateway` and `504 iam_timeout` when AGT IAM fails or does not answer within `iam.timeoutSeconds`.
- Switching `iam.enabled` off ends every AGT member's session at once; their accounts and articles stay. While AGT sign-in is unavailable, their session cookies are not accepted.
- In the admin API, an AGT member's `username` is their Traveller Name, and `agtTravellerId` and `iamPermission` are set. AGT IAM owns their name, role, security level and password: `PUT /api/admin/members/{id}` accepts only a change of `isActive` (send `role` unchanged and leave out the other fields, or send them unchanged), and changing anything else, or setting a password, answers `409 managed_by_iam`. Only AGT IAM's `error` code is ever read from its error answers; its `message` and `travellerFound` are never logged or passed on. Deactivating or deleting an AGT member works as for any member.

## Admin authentication

1. **Setup** (fresh installations only, AUTH-5): `GET /api/setup/status` reports `{ adminExists, setupPasswordConfigured }`. `POST /api/setup` with `{ setupPassword, username, password }` (`passwordConfirmation` is optional and must match when sent) creates the Admin and signs it in, answering `201` with the session body. It answers `503 setup_password_missing` when `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD` is not set, `401 invalid_setup_password` for a wrong setup password, `400 validation_failed` when the new password is too weak or equals the setup password, and `410 setup_complete` once an Admin exists, even while the variable is still set. The setup password is never stored and never becomes the Admin password.
2. **Sign-in**: `POST /api/admin/login` with `{ username, password }` sets the `agt_knowledge_base_session` cookie. The username is compared exactly as stored, after trimming surrounding whitespace (AUTH-3).
3. **Session**: `GET /api/admin/session` returns `{ username, setupPasswordStillSet, version }`; `setupPasswordStillSet` means `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD` should be removed (AUTH-6), and `version` is the app version.
4. **Sign-out**: `POST /api/admin/logout` ends the session on the server and clears the cookie.
5. **Password change**: `POST /api/admin/password` with `{ currentPassword, password }` ends every Admin session and returns a new cookie (AUTH-4). A wrong current password answers `401 invalid_credentials`.

```bash
curl -sS -c admin.cookies -X POST "$SITE/api/admin/login" \
  -H 'content-type: application/json' -H 'x-agt-request: 1' \
  -d '{"username":"admin","password":"Correct-horse-1"}'
curl -sS -b admin.cookies "$SITE/api/admin/stats"
```

**Passwords** (AUTH-2) are hashed with scrypt (`N = 2^15, r = 8, p = 1`) and stored as `scrypt$N$r$p$<salt>$<hash>`. Hashes from 1.x are verified with their old parameters and rehashed at the next successful sign-in.


## Deprecated paths

These paths still work, with the same request and response as before, and are marked `deprecated: true` in the OpenAPI document. They are removed in 4.0.0, after a 3.x minor release has listed them as deprecated (VER-10): the 2.x member routes, deprecated in 2.2.0, which was never released, and the `PATCH` article flag routes and the array form of an article's revisions, deprecated in 3.0.0, and the member routes outside `/api/member/`, deprecated in 3.1.0 (spec MEM-6). A deprecated path shares its replacement's rate-limit counter. The 1.x paths deprecated in 2.0.0 (`/api/admin/setup/status`, `/api/admin/setup`, `/api/admin/auth/*`, `GET /api/settings` and `POST /api/admin/backup/restore`) were removed in 3.0.0 and answer `404`.

| Deprecated | Use instead | Removed in |
| --- | --- | --- |
| `POST /api/articles` (since 3.1.0) | `POST /api/member/articles`, with the same request and answer | 4.0.0 |
| `PUT /api/articles/{id}` (since 3.1.0) | `PUT /api/member/articles/{id}`, with the same request and answer | 4.0.0 |
| `DELETE /api/articles/{id}` (since 3.1.0) | `DELETE /api/member/articles/{id}`, with the same request and answer | 4.0.0 |
| `POST /api/articles/{id}/revisions/{version}/restore` (since 3.1.0) | `POST /api/member/articles/{id}/revisions/{version}/restore`, with the same request and answer | 4.0.0 |
| `POST /api/articles/{id}/protection` (since 3.1.0) | `POST /api/member/articles/{id}/protection`, with the same request and answer | 4.0.0 |
| `POST /api/articles/{id}/pinning` (since 3.1.0) | `POST /api/member/articles/{id}/pinning`, with the same request and answer | 4.0.0 |
| `POST /api/articles/{id}/verification` (since 3.1.0) | `POST /api/member/articles/{id}/verification`, with the same request and answer | 4.0.0 |
| `DELETE /api/articles/{id}/orphan-tags/{tagId}` (since 3.1.0) | `DELETE /api/member/articles/{id}/orphan-tags/{tagId}`, with the same request and answer | 4.0.0 |
| `POST /api/images` (since 3.1.0) | `POST /api/member/images`, with the same request and answer | 4.0.0 |
| `POST /api/tags` (since 3.1.0) | `POST /api/member/tags`, with the same request and answer | 4.0.0 |
| `GET /api/tags/orphans` (since 3.1.0) | `GET /api/member/tags/orphans`, with the same request and answer | 4.0.0 |
| `PUT /api/tags/{tagId}` (since 3.1.0) | `PUT /api/member/tags/{tagId}`, with the same request and answer | 4.0.0 |
| `DELETE /api/tags/{tagId}` (since 3.1.0) | `DELETE /api/member/tags/{tagId}`, with the same request and answer | 4.0.0 |
| `PATCH /api/articles/{id}/protection` (since 3.0.0) | `POST /api/member/articles/{id}/protection`, with the same body and answer | 4.0.0 |
| `PATCH /api/articles/{id}/pinning` (since 3.0.0) | `POST /api/member/articles/{id}/pinning`, with the same body and answer | 4.0.0 |
| `PATCH /api/articles/{id}/verification` (since 3.0.0) | `POST /api/member/articles/{id}/verification`, with the same body and answer | 4.0.0 |
| `GET /api/admin/users` (since 2.2.0) | `GET /api/admin/members`, which pages with `limit` and `cursor` | 4.0.0 |
| `POST /api/admin/users` (since 2.2.0) | `POST /api/admin/members`, which answers `201 { member, notices }` | 4.0.0 |
| `PUT /api/admin/users/{userId}` (since 2.2.0) | `PUT /api/admin/members/{id}`, which answers `200 { member, notices }` | 4.0.0 |
| `PUT /api/admin/users/{userId}/password` (since 2.2.0) | `POST /api/admin/members/{id}/password`, which answers `200` with the member | 4.0.0 |
| `DELETE /api/admin/users/{userId}` (since 2.2.0) | `DELETE /api/admin/members/{id}` | 4.0.0 |
| `GET /api/articles/{id}/revisions` (since 3.0.0; the five newest as an array) | `GET /api/member/articles/{id}/revisions`, which pages with `limit` and `cursor` | 4.0.0 |

Two fields are deprecated the same way and removed in 4.0.0: the member's `sub` (use `id`), deprecated since 2.2.0, and `createdBy` and `modifiedBy` in public article responses (use `createdByName` and `modifiedByName`; see [pagination](#lists-filters-and-pagination)), deprecated since 3.0.0.

3.0.0 removed the 1.x fields deprecated in 2.0.0:

| Removed | Use instead |
| --- | --- |
| `page` and `pageSize` list parameters; `page`, `pageSize` and `totalPages` list fields | `limit`, `cursor` and `nextCursor` ([pagination](#lists-filters-and-pagination)). An unknown parameter answers `400 validation_failed` |
| `code` and `issues` in error bodies | `error` and `fields` ([Errors](#errors)) |
| `version` and `settings` in `/api/admin/settings` answers; the 1.x request fields (`applicationName`, …, `version`) | `states` and `values` ([Settings](#settings)) |
| `required` in `GET /api/setup/status` | `adminExists` |
| `setupPasswordSet` in the Admin session | `setupPasswordStillSet` |
| `migrations` in restore previews and reports | `schemaVersion` |

## Roles and visibility

Reading depends on the member's **security level**, and moderation on their **role** (`server/domain.ts`, #70).

**Visibility.** An article's visibility is either a legacy text level (`Public`, `Internal`, `Admin`) or an AGT
numeric level: `0` Public, `1` Private, `2` Restricted, `3` Top Secret, `4` SLT Restricted, `5` SCC Restricted.

**Security levels.**
- Every member has a `securityLevel` from 0 to 5. It is part of the member session (`GET /api/member/session`, the
  sign-in responses) and of the admin user objects.
- A member reads, and may assign, every visibility whose level is at most their own. AGT levels count as their number;
  legacy `Public` counts as 0, `Internal` as 1, and `Admin` as 5.
- Writing an article with a visibility above the caller's level, or restoring a revision with one, answers
  `403 forbidden`.
- Anonymous visitors read at level 0 (`Public` and `0`), and only while `access.allowPublicBrowsing` is on
  (`403 public_browsing_closed` otherwise).
- An article the caller may not read answers `404 not_found`, exactly like one that does not exist.

**Roles.**
- **Editor:** creates articles and edits unprotected ones.
- **Moderator:** also edits protected articles; pins, protects and verifies them; restores revisions; deletes articles;
  and manages tags.

A role never widens what a member can read: a Moderator at level 0 moderates only Public articles.

**Setting levels.**
- A local member starts at 0. In `POST /api/admin/members` and `PUT /api/admin/members/{id}`, `securityLevel` is an
  optional integer from 0 to 5; left out of an update, the level stays. A changed level ends the member's sessions.
- An AGT member's level is the one AGT IAM sends at every sign-in. The Admin cannot change it: a different value
  answers `409 managed_by_iam`.

## Optimistic concurrency

Every article has a `version` that increases with each change. Writes must say which version they are based on, and the API answers `409 conflict` instead of overwriting a concurrent change:

| Operation | Where the version goes |
| --- | --- |
| `PUT /api/member/articles/{id}` | `version` in the body (required on update) |
| `POST /api/member/articles/{id}/protection`, `/pinning`, `/verification` | `version` in the body |
| `POST /api/member/articles/{id}/revisions/{version}/restore` | `currentVersion` in the body; the path `version` is the revision to restore |
| `DELETE /api/member/articles/{id}` | `?version=` in the query string |
| `DELETE /api/member/articles/{id}/orphan-tags/{tagId}` | `?version=` in the query string |
| `PUT /api/admin/settings` | The settings `version` in the body |

On a conflict, reload the resource, reapply the change, and retry with the new version. An update that changes nothing answers `400 no_changes`.

**Server-owned fields.** `createdAt`, `createdBy`, `modifiedAt`, `modifiedBy`, pinning, protection, verification, and `version` itself are set by the server. They are never accepted in article bodies (`400 validation_failed`, field code `not_allowed`); protection, pinning, and verification change only through their own Moderator routes.

## Lists, filters, and pagination

`GET /api/articles`, `GET /api/member/articles`, and `GET /api/admin/articles` take the same query parameters and return one page at a time as `{ items, nextCursor, total }` (API-8):

| Parameter | Values | Default |
| --- | --- | --- |
| `search` | Full-text search, up to 200 characters | empty |
| `tagId` | A tag UUID | any tag |
| `visibility` | `all`, `public`, `internal`, `admin`, `0`–`5` | `all` |
| `pinned` | `all`, `pinned` | `all` |
| `protection` | `all`, `protected`, `unprotected` | `all` |
| `verification` | `all`, `verified`, `unverified` | `all` |
| `sort` | `createdAt`, `modifiedAt`, `title`, `relevance` (only with `search`) | `modifiedAt` |
| `direction` | `asc`, `desc` | `desc` |
| `limit` | 1–200 | `50` |
| `cursor` | The `nextCursor` of the previous page | first page |

Pinned articles sort first, then the `sort` field, then the article ID as a tie-breaker, so pages never overlap or skip articles while others are added or changed. `nextCursor` is `null` on the last page. Send the same filters and sort with every page: a cursor made for another sort order, or one that cannot be decoded, answers `400 invalid_request`. `total` counts every article that matches the filters.

`sort=relevance` (#82) ranks the matches of `search` by how well they match, with words in the title counting more than words in the content (PostgreSQL `ts_rank` over the title and content), the best match first and then the article ID. It ignores `direction` and does not put pinned articles first: the best match comes first, pinned or not. Without a `search` term it answers `400 validation_failed` with a `not_allowed` field error on `sort`. Like every order, it lists only articles the reader may read. Items are summaries with an `excerpt` instead of `content`; fetch an article by ID for its full Markdown.

The public routes `GET /api/articles` and `GET /api/articles/{id}` answer with their own schemas (API-3), so the serializer drops any field they do not list. They still carry `createdBy` and `modifiedBy`, the member user IDs, marked `deprecated: true`; these leave public responses in 4.0.0. Show `createdByName` and `modifiedByName` instead.

`GET /api/member/articles/{id}/revisions` (#86) lists every revision of an article the member may read, newest first by version, `limit` (1–200, default 20) at a time, with `cursor` and `nextCursor` as above. It lists only the revisions whose own visibility the member's security level allows, so a page can hold fewer than `limit` items before `nextCursor` is `null`. An article the member may not read answers `404 not_found`. Every revision is kept since 3.0.0. The deprecated `GET /api/articles/{id}/revisions` answers the five newest of those as an array.

`GET /api/admin/members` (spec MEM-7) lists members newest first, `limit` (1–200, default 50) at a time, with `cursor` and `nextCursor` as above, and takes `q` (username, Traveller Name, display name, or email), `role` (`all`, `Editor`, `Moderator`) and `active` (`all`, `active`, `inactive`). The deprecated `GET /api/admin/users` still takes `search`, `role`, `active`, `page` and `pageSize` (1–100, default 25). Each member in the admin routes' answers carries `passwordResetRequired`: `true` for a local member whose stored password hash can no longer verify, such as one still in the 1.x format that 3.0.0 removed (AUTH-2). They cannot sign in until their password is reset, which clears it. The hash itself is never returned. Tag lists (`GET /api/tags`, `GET /api/member/tags`) take `search` (up to 40 characters) and return every match without pagination.

## Request validation

Each route declares TypeBox schemas for its path parameters, query string and body (API-10). Undeclared properties are rejected, not dropped, and values are never converted to another type. After that check, the shared Zod validators in `src/lib/validation.ts` apply the semantic rules. Either failure answers `400 validation_failed` with field errors (see [Errors](#errors)). The main constraints:

- **Articles**: `title` 3–180 characters (trimmed); `content` 20–250,000 characters of Markdown, with no raw HTML or JSX tags and no MDX `import`/`export` lines; `tagIds` up to 12 unique tag UUIDs that exist (field `tagIds`, code `not_allowed`, otherwise).
- **Tags**: `name` 1–40 characters (trimmed, unique: `409 conflict` with field `name`, code `duplicate`); `color` canonical `#RRGGBB` with uppercase hex digits.
- **Passwords** (members and the Admin): 12–1024 characters with a lowercase letter, an uppercase letter, a number, and a symbol. The Admin password must also differ from `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD` (field `password`, code `same_as_setup_password`).
- **Usernames**: trimmed and lowercased, matching `^[a-z0-9_.-]{3,64}$` (spec MEM-3). A username or email address already in use answers `400 validation_failed` with the field code `duplicate` on `/api/admin/members` (`409 conflict` on the deprecated `/api/admin/users`). Display names 1–120 characters; emails optional, up to 254 characters.
- **Path IDs**: a malformed ID names no resource and answers `404 not_found`, like an unknown one (API-5). Versions must be positive integers (field `version`, code `invalid_format`).

## Errors

Every error response has the same body (API-6):

```json
{
  "error": "validation_failed",
  "message": "The request is invalid: Title must contain at least 3 characters.",
  "fields": [
    { "field": "title", "code": "too_short", "message": "Title must contain at least 3 characters.", "params": { "min": 3 } }
  ]
}
```

| Property | Meaning |
| --- | --- |
| `error` | Stable snake_case code for programs; the table below lists them all |
| `message` | English text for people and logs; it may change |
| `params` | Values the text needs: `retryAfterSeconds` (`rate_limited`), `maxBytes` (`file_too_large`), `key` (`unknown_setting`, `invalid_setting`, `defined_in_config`), `reason` (`archive_rejected`, below) |
| `fields` | Field errors `{ field, code, message, params? }`; `field` is the request property, dotted for nested ones (`tagIds.2`) |

Field codes: `required`, `too_long` (`params.max`), `too_short` (`params.min`), `out_of_range` (`params.min`/`max`), `too_many` (`params.max`), `invalid_format`, `invalid_url`, `not_allowed`, `duplicate`, `mismatch` (`params.other`), `same_as_setup_password`, `email_not_allowed` (AGT sign-in, spec IAM-5), `html_not_allowed` (`params.tag`, `params.line`: raw HTML or a JSX tag in `content`, the first one, at most 60 characters) and `mdx_not_allowed` (`params.statement`, `import` or `export`, and `params.line`). A field error's `params.reason`, where present, names a more specific
reason a client may show instead: `not_allowed` on `content` has `reason: "image_unavailable"` ([Images](#images)).
3.0.0 sent `image_unavailable` as the field code; since 3.1.0 it is only that reason, deprecated, and 4.0.0 removes
it.

`500 internal` never includes internal details; the server logs them with a request ID.

| Status | `error` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The body is missing or not valid JSON, a restore upload has an unexpected part, or a cursor cannot be used. |
| 400 | `file_required` | A restore upload has no `backup` file, or an image upload no `image` file or an empty one. |
| 400 | `validation_failed` | The path, query or body fails validation; see `fields`. |
| 400 | `no_changes` | An article update changes nothing. |
| 400 | `tag_not_orphaned` | The tag is not an unresolved reference on that article. |
| 400 | `unknown_setting` | A settings update names a key (`params.key`) that is not a dashboard setting. |
| 400 | `invalid_setting` | A settings update gives a key (`params.key`) a value its schema does not allow. |
| 401 | `unauthorized` | The member or Admin session cookie is missing, unknown, or expired. |
| 401 | `invalid_credentials` | Wrong username or password (or an inactive member), or a wrong current password on the Admin password change. |
| 401 | `invalid_setup_password` | The setup password is wrong. |
| 403 | `forbidden` | The member's role does not allow the action. |
| 403 | `member_images_closed` | The Admin has switched My images off (`uploads.membersManage`, UPL-5): members cannot list or delete their own images. Uploading is unaffected. |
| 403 | `public_browsing_closed` | Anonymous reads are turned off. |
| 403 | `csrf` | The request lacks `x-agt-request: 1`. |
| 403 | `iam_disabled` | AGT sign-in is switched off (`iam.enabled`). |
| 403 | `app_access_denied` | AGT IAM signed the traveller in, but their AGT account is not authorized for this app. |
| 404 | `not_found` | The route, article, revision, tag or member account does not exist, the ID is malformed, or the caller may not see the article. |
| 409 | `conflict` | The article changed since it was read, a name, username or email is taken, or a backup or restore is already running or could not start ("The server is busy. Try again."). |
| 409 | `managed_by_iam` | The member signs in with their AGT account: only AGT IAM changes their name, role, security level or password. |
| 409 | `image_in_use` | A member deletes their own image while an article another member created still uses it (UPL-5). Only the Admin can delete it. |
| 409 | `defined_in_config` | The setting (`params.key`) is defined in `config.yaml` and cannot be changed through the API. |
| 410 | `setup_complete` | An Admin already exists, so setup is closed (even while the setup password is still set). |
| 413 | `file_too_large` | A backup upload exceeds `backup.maxZipBytes`, or an image `uploads.maxImageBytes` (`params.maxBytes`). |
| 413 | `body_too_large` | A JSON body exceeds 1 MB. |
| 415 | `multipart_required` | `POST /api/admin/restore` or `POST /api/member/images` was not sent as `multipart/form-data`. |
| 415 | `image_rejected` | The uploaded file is not a PNG, JPEG, WebP or GIF image by its contents, or its declared type or file extension names another type (SEC-9). |
| 422 | `archive_rejected` | The backup archive failed a check (layout, manifest, checksums, limits, the dump's contents, a newer format or schema, or a 1.x backup); the message says why, `params.reason` gives the check as a code clients translate, and nothing changed. |
| 429 | `rate_limited` | Too many attempts; wait `params.retryAfterSeconds` (also sent as `Retry-After`). |
| 503 | `setup_password_missing` | `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD` is not set on the server, so setup is unavailable. |
| 502 | `iam_bad_gateway` | AGT IAM could not be reached or answered with an error or something the app does not understand. |
| 503 | `iam_unavailable` | AGT sign-in is on but not configured, or AGT IAM refused this app (API key, App ID or capability); the server log says which. |
| 504 | `iam_timeout` | AGT IAM did not answer within `iam.timeoutSeconds`. |
| 500 | `internal` | An unexpected failure, or a restore that failed (the message says whether it was rolled back). |
| 503 | `maintenance` | A restore is running or has failed, or a write waited 30 seconds for a backup; retry after `params.retryAfterSeconds` (also sent as `Retry-After`). |

## Article feedback

Members answer "Was this helpful?" for an article (#88). Every route needs a member session; writes also need
`x-agt-request: 1`. An article the member may not read answers `404 not_found`, like one that does not exist.

- `GET /api/member/articles/{id}/vote` answers `{ "value": "yes" | "no" | null }`, the member's own answer.
- `PUT /api/member/articles/{id}/vote` with `{ "value": "yes" | "no" }` sets or changes it and answers with the
  same body. One answer per member and article.
- `DELETE /api/member/articles/{id}/vote` takes it back: `204`, whether or not there was one.
- `GET /api/member/feedback?limit=&cursor=` (Moderators only, `403 forbidden` otherwise) lists the articles the
  Moderator may read that have answers, as `{ id, title, yes, no }`, most No first, then fewest Yes, then by ID,
  paged with `nextCursor` (API-8). Voters are never listed.

The two writes share the `rateLimits.votes` bucket. Deleting an article or a member deletes their answers.

## Images

Members put images in articles (#74). An image is a file of its own, shown in Markdown by its path:
`![Alt text](/api/images/{id})`.

- **Upload:** `POST /api/member/images` (a member session and `x-agt-request: 1`), `multipart/form-data` with one file
  named `image`. Only PNG, JPEG, WebP and GIF, recognised by the file's contents; a declared type or a file
  extension that names another type is refused, and so is SVG (`415 image_rejected`, SEC-9). At most
  `uploads.maxImageBytes` (`413 file_too_large`). The answer is `201` with `{ id, url, mimeType, size }`.
- **Unused uploads:** a new image is unused until a save of an article whose `content` shows it (create, update)
  records that the article uses it. An image stays used while the article's content or any kept revision shows
  it, which, since every revision is kept, is until the article is deleted. Uploads unused for more than 24 hours
  are deleted by an hourly job (spec UPL-3); deleting an article makes its images unused.
- **Reading:** `GET /api/images/{id}` answers the member who uploaded the image, always, and whoever may read an
  article version that shows it: the article itself, or one of its kept revisions, each at most at the reader's
  security level (spec SEC-9). Visitors read at level 0,
  and only while `access.allowPublicBrowsing` is on; members send their session cookie. Anything else, a
  malformed ID included, answers `404 not_found`. The file comes with the type its contents were detected as and
  `Content-Disposition: inline`, and like every API response it is not cached.
- **Saving:** an article's `content` may show its own images and the saving member's unused uploads. An image
  of another article, another member's upload, or an image that does not exist (for example one that expired in
  the meantime) answers `400 validation_failed` with the field error
  `{ field: "content", code: "not_allowed", params: { reason: "image_unavailable" } }` (SEC-9; 3.0.0 sent
  `code: "image_unavailable"`): upload the image again instead of copying its address, so an
  image never becomes readable at a lower level than the article it came from. A path that an earlier version of
  the same article already showed is kept as it is, even if its image no longer exists.
- **Thumbnails** (3.1.0): an article may name one image as its thumbnail with `thumbnailImageId` in the create and
  update bodies (an upload ID, or `null` for none; an update that leaves it out keeps the current one). It follows
  the rules of *Saving*: the article's own image or an unused upload of the saving member, refused otherwise with
  `{ field: "thumbnailImageId", code: "not_allowed", params: { reason: "image_unavailable" } }`. It is a use of the
  article, readable like its content's images, and every revision keeps its own. Member and public article
  responses, list items and revisions carry `thumbnail`: the image's path (`/api/images/{id}`), or `null` without
  one. Deleting the image keeps the article's version; `thumbnail` reads `null` from then on, and a save may still
  send the deleted ID, which the article keeps without showing it. The editor crops and scales an uploaded
  thumbnail to 640×360 WebP itself; the server stores what it is sent, checked like any image.
- **Backups** include every image file (`uploads/<id>.<ext>`), and a restore puts them back with the database.
- **My images** (spec UPL-5), with the member session (and `x-agt-request: 1` on the delete), while the dashboard
  setting `uploads.membersManage` is on (the default; `GET /api/settings/public` returns it as
  `uploads.membersManage`). While it is off, both routes answer `403 member_images_closed`; uploading is unaffected.
  - `GET /api/member/images` lists the member's own uploads, newest first: `{ items, nextCursor }` (API-8), with
    `limit` (1–200, default 50), `cursor` and `unused=true`. Each item is
    `{ id, mimeType, sizeBytes, createdAt, unusedSince, inUse, uses }`; `uses` lists at most 20 articles that use
    it, only those the member may read, so `inUse` can be true while `uses` is empty.
  - `DELETE /api/member/images/{id}` deletes one of the member's own uploads (`204`) while no article uses it, or
    while every article that uses it, its kept revisions included, is one the member created; edits by others do not
    change who created it. Those articles keep their Markdown and version, as with the Admin's delete. Otherwise the
    answer is `409 image_in_use`, and only the Admin can delete it. Anyone else's upload, or an unknown or malformed
    ID, is `404 not_found`. A save that starts to use the image at the same moment either finishes first (and the
    delete answers `409`) or is refused with `not_allowed` (UPL-2). The delete is audited like the Admin's.
- **The Admin's Images tab** (spec UPL-4) uses admin routes only, with the Admin session (and `x-agt-request: 1`
  on its writes):
  - `GET /api/admin/images` lists every upload, newest first, whatever its articles' levels: `{ items, nextCursor }`
    (API-8), with `limit` (1–200, default 50), `cursor`, `unused=true` (only uploads no article uses) and
    `uploader=<member ID>`. Each item has `id`, `mimeType`, `sizeBytes`, `sha256`, `createdAt`, `unusedSince`
    (`null` while used; the upload is deleted 24 hours later), `uploader` (`{ type: "member", id, username? }`,
    or `{ type: "deleted_member" }` once the member is deleted), `useCount` and `uses`, at most 20
    `{ targetType: "article", targetId, title, url }`.
  - `GET /api/admin/images/summary` answers `{ count, totalBytes, unusedCount, unusedBytes }`.
  - `GET /api/admin/images/{id}/file` is any upload's file, for the tab's previews, answered like
    `GET /api/images/{id}`.
  - `DELETE /api/admin/images/{id}` deletes the upload, its uses and its file, whatever uses it (`204`). The
    articles keep their Markdown and their version: the image no longer loads in them, and saving them keeps
    the path (see *Saving*). Backups made before keep the file, and restoring one brings it back.
  - `POST /api/admin/images/cleanup` deletes every upload unused now, however recently it was uploaded, and
    answers `{ deleted, bytes }`. An upload that a save is starting to use at the same moment stays (UPL-2).

  The two writes are audited (UPL-6) with the upload's ID, type, size and use count, or the clean-up's count and
  bytes; the reads are not.

## Limits and caching

**Body size.** JSON bodies are limited to 1 MB (`413 body_too_large`), except restore uploads, whose `backup` file may be up to the effective `backup.maxZipBytes` (200 MiB by default; `413 file_too_large`), and image uploads, whose `image` file may be up to the effective `uploads.maxImageBytes` (10 MB, the most it can be; `413 file_too_large`). The limit is checked against `Content-Length` and while reading, after authentication, so anonymous clients cannot make the server buffer large bodies.

**Rate limits** (SEC-7, `@fastify/rate-limit`). These routes are limited per client address, right after the CSRF and session checks and before the body is read. An exceeded limit answers `429 rate_limited` with a `Retry-After` header (seconds). Limits are configured under `rateLimits.*` in `config.yaml`, are kept in memory, and reset when the API restarts. A deprecated path shares its replacement's limit.

| Route | `config.yaml` key | Default |
| --- | --- | --- |
| `POST /api/member/login` | `rateLimits.login` | 10 per 15 minutes |
| `POST /api/member/iam/login` | `rateLimits.login` | 10 per 15 minutes |
| `POST /api/admin/login` | `rateLimits.login`, on its own counter | 10 per 15 minutes |
| `POST /api/admin/password` | `rateLimits.login`, on its own counter | 10 per 15 minutes |
| `POST /api/setup` | `rateLimits.setup` | 10 per 15 minutes |
| `POST /api/admin/restore` | `rateLimits.adminUploads` | 120 per 15 minutes |
| `POST /api/member/images` | `rateLimits.imageUploads` | 120 per 15 minutes |

Each route has its own counter, so member sign-in attempts never use up the Admin's.

Client addresses come from `X-Forwarded-For` only when `server.trustProxy` allows it.

**Security headers and caching** (SEC-1..SEC-3). Every response carries the spec's Content-Security-Policy, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` and `Cross-Origin-Opener-Policy: same-origin`. Every API and HTML response sends `Cache-Control: no-store, no-cache, must-revalidate, max-age=0`, `Pragma: no-cache` and `Expires: 0`; only the hashed files under `/assets/` are cached. The API sends no CORS headers and answers no preflight requests (SEC-6).

## Settings

The dashboard settings (CFG-6) are `site.title`, `site.subtitle`, `site.supportUrl`, `articles.defaultVisibility`, `access.allowPublicBrowsing`, `backup.maxZipBytes`, `backup.maxUncompressedBytes`, `backup.maxEntries`, the `logs.*` retention settings and `iam.enabled` (AGT sign-in, off by default); `config.example.yaml` lists their defaults and allowed values. Each resolves to the value in `config.yaml` if the file sets it, otherwise the dashboard value, otherwise the default (CFG-7).

- `GET /api/settings/public` returns what the public UI needs, grouped as in `config.yaml`: `{ "site": { "title", "subtitle", "supportUrl" }, "articles": { "defaultVisibility" }, "access": { "allowPublicBrowsing" }, "iam": { "signIn", "url"? }, "uploads": { "maxImageBytes" }, "rememberMe": { "enabled", "days" } }`, where `iam.signIn` is true while AGT sign-in is on and configured, and only then `iam.url` is `iam.baseUrl`; `rememberMe` gives `session.rememberMe` and `session.rememberMeDays`.
- `GET /api/admin/settings` returns `states`: one `{ key, value, source, locked, default, description }` per setting, where `source` is `config`, `dashboard` or `default` and `locked` means `config.yaml` sets the key, and `iam`: `{ enabled, available, missing }`, the AGT sign-in status, where `missing` lists what the server still needs (`baseUrl`, `appId`, `apiKey`).
- `PUT /api/admin/settings` takes `{ "values": { "<key>": <value> | null } }`. `null` resets a key to its default. The whole request is refused, and nothing changes, if any key is not a dashboard setting (`400 unknown_setting`), is set in `config.yaml` (`409 defined_in_config`, message "`<key>` is defined in the configuration file and cannot be changed from the dashboard.") or has a value its schema does not allow (`400 invalid_setting`). It answers like `GET`.

```bash
curl -sS -X PUT "$SITE/api/admin/settings" -b admin.cookies \
  -H 'x-agt-request: 1' -H 'content-type: application/json' \
  -d '{"values":{"site.title":"Field Archive","backup.maxEntries":null}}'
```

## Backups

- `GET /api/admin/backup` downloads a ZIP named `agt-knowledge-base-backup-<timestamp>.zip` (BAK-2): `manifest.json` (`format`, `formatVersion` 1, `appVersion`, `schemaVersion`, `createdAt`, and `files` with each entry's `path`, `size` and `sha256`), `database.dump` (a `pg_dump` custom-format dump of the `public` schema without session rows) and the current `config.yaml`.
- `POST /api/admin/restore` takes `multipart/form-data` with the `backup` file and `action`:
  - `action=preview` checks the archive (layout, manifest, checksums, limits), filters the dump's table of contents through an allowlist, restores it into the preview database (`database.previewName`) and reports the schema versions, row counts, warnings, the `config.yaml` difference and the settings `config.yaml` would override (`ignoredSettings`). Nothing changes.
  - `action=restore` runs the same checks again, then puts the app in maintenance in every process, writes a pre-restore backup to `storage.backupsDir`, replaces the database, migrates it and checks it. If anything fails, the pre-restore backup is restored and the request answers `500 internal` ("The restore failed and was rolled back. Nothing was changed."). On success every Admin and member session ends and the caller's cookie is cleared, so sign in with the Admin account from the backup. `config.yaml` is never restored.

```bash
curl -sS -b admin.cookies -X POST "$SITE/api/admin/restore" \
  -H 'x-agt-request: 1' -F action=preview -F backup=@agt-knowledge-base-backup.zip
```

Backups made by AGT Knowledge Base 1.x (a `database.json` table dump) are refused with `422 archive_rejected`: restore them with 1.x, then upgrade.

`params.reason` of `422 archive_rejected` is one of `too_large`, `not_zip`, `unsafe_zip`, `missing_manifest`,
`invalid_manifest`, `legacy_format` (a 1.x backup), `not_a_backup`, `newer_format`, `newer_schema`, `unlisted_file`,
`missing_file`, `checksum_mismatch`, `schema_mismatch`, `disallowed_entry`, `invalid_dump`, `missing_tables` and
`invalid_admin` (`server/backupCodes.ts`). Restore previews and reports carry `warningCodes` beside the English
`warnings`, in the same order: `log_tables_ignored` (the dump's log or control tables are skipped) and `no_admin`
(first-run setup is needed after the restore). Clients show translated text for the codes (I18N-6) and may show the
English `message` as technical detail.

**Maintenance** (BAK-8). While a restore runs, or after one failed and could not be rolled back, every API request except `GET /api/health` answers `503 maintenance` with `Retry-After: 10`. During a backup, reads continue and writes wait for up to 30 seconds before answering `503 maintenance`. Clients retry once after `Retry-After` and never treat `503` as a sign-out.

See the [Backup & restore section of the README](../README.md#backup--restore) for operational details.

## Logs

The Admin reads the server log and the audit log through these routes (LOG-18). Lists are newest first and paginated with `limit` (1–200, default 50) and the opaque `nextCursor`, passed back as `cursor` (API-8). `from` and `to` are ISO 8601 times; `q` searches the message (server log) or the actor, action, target and details (audit log).

| Route | Purpose |
| --- | --- |
| `GET /api/admin/logs/server` | `{ items, nextCursor }` of `{ id, at, level, source, message, requestId, details }`; filters `level` (minimum: `info`, `warn`, `error`, `fatal`), `source`, `from`, `to`, `q` |
| `GET /api/admin/logs/server/export` | The same filters plus `format=jsonl\|csv`; a streamed download |
| `GET /api/admin/logs/server/summary` | `{ unseenWarnings, unseenErrors }` since the server log was last marked seen |
| `POST /api/admin/logs/server/seen` | Marks the server log seen now; `204` |
| `DELETE /api/admin/logs/server` | Deletes every server log entry; `204` |
| `GET /api/admin/logs/audit` | `{ items, nextCursor }` of `{ id, at, lastAt, count, actorType, actor, ipHash, client, action, method, route, targetType, targetId, outcome, statusCode, requestId, details }`; filters `actorType` (`admin`, `member`, `anonymous`), `action` (an `operationId`), `outcome` (`success`, `denied`, `rate_limited`, `failure`), `targetType`, `targetId`, `from`, `to`, `q` |
| `GET /api/admin/logs/audit/export` | The same filters plus `format=jsonl\|csv`; a streamed download |

No route edits or deletes audit entries. Every request that changes something, backup downloads, log exports, denied admin requests and rate-limited requests are audited automatically, with the route's `operationId` as `action`. A route that moved under `/api/member/` in 3.1.0 (MEM-6) logs the `operationId` of its old path on both paths (`createArticle`, not `createMemberArticle`), so one filter finds the operation before and after the move; `route` shows the path that was called. Send `x-agt-client: web` from the app's own UI so entries record `client: web`; the header is informational and never affects authorization. Exports are named `agt-knowledge-base-<server|audit>-log-<timestamp>.<jsonl|csv>`, and CSV cells that start with `=`, `+`, `-`, `@`, a tab or a carriage return get a leading `'`.

```bash
curl -sS -b admin.cookies "$SITE/api/admin/logs/audit?outcome=denied&limit=20"
curl -sS -b admin.cookies -OJ "$SITE/api/admin/logs/audit/export?format=csv&from=2026-11-01T00:00:00Z"
```
