# Changelog

All notable changes to AGT Knowledge Base are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html), as described in §21 of the
[AGT Web Application Specification](docs/agt-webapp-spec.md).

## [3.1.1] - Unreleased

### Fixed

- **Starting after the server was killed during a backup or restore:** if the process, container or machine went down
  while a backup or restore ran, every later start waited forever without a message, in every version since 2.0.0. The
  server now notices that nobody runs the operation any more (spec BAK-12). After a backup, which changes nothing, it
  starts normally. After a restore, the data may be half restored, so it refuses to start, writes
  `restore-failed.json` and names the pre-restore backup to put back (BAK-11). A process that waits for another one's
  restore refuses too when that restore fails, instead of waiting forever.
- **README, *Recovering from a failed restore*:** the steps now also put back the images, which a restore replaces
  together with the database, give the commands for Docker Compose and for a local installation, and clear the state
  an older version left behind.

## [3.1.0] - 2026-12-27

### Upgrade notes

- **Unused images are deleted 24 hours after the upgrade** (spec UPL-3, UPL-8). Migration `0024` marks every
  uploaded image that no article shows (a new upload never saved in an article, or one left behind by a deleted
  article) unused from the moment of the upgrade, and the hourly job then deletes those unused for more than 24
  hours. Images that an article or any of its revisions shows are kept. A backup made before the upgrade keeps the
  files, but restoring it into 3.1.0 marks its unused images unused again from the restore, so they are deleted 24
  hours later unless their uploader shows them in an article by then. To keep one for good, download a backup before
  upgrading and copy its file out of the archive's `uploads/` folder.
- Migrations `0024` to `0027` run at startup: they add the `upload_uses` table, the uploader and unused time of each
  image, the `uploads.membersManage` setting, the article and revision thumbnail columns, and the `article_votes`
  table of article feedback. Backups from 2.x and 3.0.0 restore and are migrated to the new schema; before 3.1.0
  their restore failed over a newer schema and was rolled back (*Fixed* below).
- **Members can delete their own images** from **My images** (`uploads.membersManage`, on by default). To keep
  deleting to the Admin, switch it off in **Settings** or set `uploads.membersManage: false` in `config.yaml`
  before members sign in.
- A deleted image stays in every backup made before the delete. To remove an image for good, delete it in the
  **Images** tab and then the archives that hold it (README, *Content safety*, UPL-7).
- **API clients:** the member routes have moved under `/api/member/` (spec MEM-6); the old paths still work, with
  the same requests and answers, until 4.0.0. Move scripts and integrations to the new paths before upgrading to
  4.0.0, along with everything else under *Deprecated* below.
- **Article feedback** adds the `rateLimits.votes` bucket (120 answers per 15 minutes per address) and the
  Moderators' **Feedback** page; nothing to configure.

### Added

- **Article feedback** (#88): members answer **Was this helpful?** with **Yes** or **No** at the end of an article
  they can read, and can change or take back their answer. Moderators see the answers on the new **Feedback** page
  (`/?view=feedback`, linked in the header), the articles they can read with their Yes and No counts, most No
  first; who answered is never shown, and the counts appear nowhere else. The API adds
  `GET`, `PUT` and `DELETE /api/member/articles/{id}/vote` and `GET /api/member/feedback` (Moderators only, paged,
  API-8), with the new `rateLimits.votes` bucket (120 answers per 15 minutes). Deleting an article or a member
  deletes their answers.
- **Article thumbnails:** an article can have a thumbnail, shown on its card in lists (beside the title in the rows
  layout on wide screens, above it otherwise). The editor's new **Thumbnail** field picks one of the images the
  article shows, uploads a new one, which the browser crops to 16:9 and scales to 640×360 WebP first, or removes
  it; the save review and the revision history show the change. Thumbnails follow the image rules (spec SEC-9,
  UPL-2): only the article's own images or the member's own unused uploads, read by whoever may read the article.
  The API adds `thumbnailImageId` to the article create and update bodies (left out, an update keeps the current
  thumbnail) and `thumbnail` to article, list and revision responses.
- **Contents toggle:** the article page's Contents box has a **Contents** button that opens and closes it in every
  layout. Above the article on narrow screens it starts closed. As a sidebar it starts open, except on short
  screens such as a phone in landscape, and closed it becomes a narrow strip so the article takes the full width;
  the browser remembers that choice (FE-3, `contentsSidebar` in the settings object).
- **Admin Images tab (spec UPL-4, UPL-6, UI-8):** a new **Images** tab, between Data and Members, lists every
  uploaded image with a preview, its type, size, upload time and uploader, and the articles that use it, or when it
  expires if unused. It shows how many images there are and how much space they take, filters to unused images,
  deletes an image whatever uses it, and removes every unused image at once, each after a confirmation. Deleting an
  image keeps the articles' text: the image no longer loads in them. New admin routes: `GET /api/admin/images`,
  `GET /api/admin/images/summary`, `GET /api/admin/images/{id}/file`, `DELETE /api/admin/images/{id}` and
  `POST /api/admin/images/cleanup`; the two writes are audited with the image's type, size and use count.
- **My images (spec UPL-5, MEM-8):** members open **My images** from the account dialog (`?view=images`) to see the
  images they uploaded, which of their articles use them, and when unused ones expire. They can delete an image while
  it is unused or used only in articles they created; those articles keep their text. An image an article by another
  member uses answers `409 image_in_use`, and only the Admin can delete it. New member routes `GET /api/member/images`
  and `DELETE /api/member/images/{id}`.
- **Setting `uploads.membersManage`** (default on; `config.yaml` or the Settings tab, CFG-6, migration `0025`) turns
  My images off: the routes then answer `403 member_images_closed`, and the account dialog has no link. Uploading is
  unaffected. The public settings include it as `uploads.membersManage` (CFG-10).

### Changed

- **Member routes under `/api/member/`** (spec MEM-6): creating, replacing and deleting articles, restoring a
  revision, protection, pinning and verification, removing an orphan tag, uploading an image, and managing tags now
  have paths under `/api/member/`, for example `POST /api/member/articles` and `POST /api/member/images`. They behave
  exactly as before, with the same session, CSRF header, rate limits and answers; the member UI uses them. The
  OpenAPI document gives them new operation IDs (`createMemberArticle`, `uploadMemberImage`, …), and the old paths
  keep theirs. The audit log keeps one action per operation: both paths log the old name (`createArticle`,
  `uploadImage`, …), and the entry's `route` shows which path was called.
- **Site header:** **Browse articles**, **New article**, **Manage tags**, **Sign in** and **Settings** show their
  labels wherever the header has room for them on one line, in the reader's language and text size, and are icon
  buttons otherwise. The separate **Sign out** icon is gone: Sign out is in the account dialog (spec MEM-8).
- **Fewer controls on the front page:** search, **Tag** and **Sort by** stay in view; the visibility, pin,
  protection and verification filters move into a **Filters** disclosure whose label counts the ones set
  (**Filters (2)**). It opens by itself when a filter is set, including from a link, and **Clear filters** resets
  them, keeping the search and tag.
- **Short screens:** on windows at most 500 px tall, such as a phone in landscape, the site header scrolls away
  instead of staying on screen. Headings reached from Contents and the Contents sidebar sit near the top, and the
  editor's Save bar and visual toolbar pin to the top of the window while writing.
- **A shorter article header:** who created and last edited the article, and when, is one muted line instead of
  four columns (four rows on a phone), and the status chips sit beside the tags under the title.
- **Article actions in labelled groups:** the article page's buttons sit in three groups, **Article** (Share,
  Revision history, Edit article), **Download** (Markdown, PDF) and **Moderation** (Moderators only), every one
  still a visible, labelled button. Pin, Verify and Protect became the toggle buttons **Pinned**, **Verified** and
  **Protected**, which keep their label and show a check mark while on (`aria-pressed`); Delete comes last. On
  phones each group is two even columns of full-size buttons.
- **Spec:** the app follows AGT Web Application Specification **8.1.0** (tag `v8.1.0`; 3.0.0 followed 7.1.0). 8.0.0
  standardizes uploaded files (§7.4: the admin **Images** tab, members' **My images**, unused uploads expiring 24
  hours after they were last used, and who may read an upload, SEC-9), which 3.1.0 meets (*Added* and the images
  entry below). 8.1.0 adds optional Discord webhooks, fetched lists and embeds, which the app does not offer. The
  deviations left are the permanent STACK-3 one (the rich editor) and the deprecated paths 4.0.0 removes (MEM-6,
  API-2, API-3, API-8; `AGENTS.md`).
- **Images (spec §7.4, UPL-1, UPL-2, UPL-3, SEC-9):** the server records which article uses each uploaded image
  (migration `0024`, the new `upload_uses` table) instead of matching image addresses in every article when an
  image is read. Each upload records who uploaded it and since when it is unused.
  - The member who uploaded an image may now always read it, also once an article uses it.
  - Deleting an article no longer deletes its images at once: they become unused and, like any upload unused for
    more than 24 hours, are deleted by the hourly job, which also runs at startup. Its server log entry gives the
    bytes freed.
  - Saving an article that shows an image that does not exist is refused, unless an earlier
    version of the article already showed it.
  - Deleting a member keeps their uploads, without an uploader.
  - The upgrade marks every unattached upload unused from the moment of the upgrade, so none is deleted sooner than
    24 hours after it (UPL-8). 3.0.0 backups still restore.
  - OpenAPI: the image route's mode is the spec's `viewer` (MEM-5), with the same `security` as before.

- **Field code of a refused image (spec SEC-9):** saving an article that shows an image its writer may not use
  (another article's image, another member's upload, or one that no longer exists) now answers the field code
  `not_allowed`, as the spec asks, with `params.reason: "image_unavailable"`. The member UI shows a field error's
  known `params.reason` in place of its code's text, so the image's explanation stays. A client that read `code`
  should read `params.reason`.

### Deprecated

Everything below still works in 3.1.0 and is removed in **4.0.0** (VER-10). 3.1.0 is the 3.x minor release that
lists the 2.x and 3.0.0 deprecations again, so 4.0.0 may remove them; each is `deprecated: true` in the OpenAPI
document, and `docs/API.md` (*Deprecated paths*) lists the paths with their replacements.

- **New in 3.1.0:**
  - The member routes outside `/api/member/` (spec MEM-6), each replaced by the same route under `/api/member/`
    (*Changed* above): `POST /api/articles`, `PUT` and `DELETE /api/articles/{id}`,
    `POST /api/articles/{id}/revisions/{version}/restore`, `POST /api/articles/{id}/protection`, `/pinning` and
    `/verification`, `DELETE /api/articles/{id}/orphan-tags/{tagId}`, `POST /api/images`, `POST /api/tags`,
    `GET /api/tags/orphans`, and `PUT` and `DELETE /api/tags/{tagId}`. A deprecated path shares its replacement's
    rate-limit counter and audit action. The public reads (`GET /api/articles`, `GET /api/articles/{id}`,
    `GET /api/tags`, `GET /api/images/{id}`) stay where they are.
  - `image_unavailable` as the reason of SEC-9's `not_allowed` on `content` (*Changed* above): read `not_allowed`
    alone.
- **Since 3.0.0, listed again:**
  - `PATCH /api/articles/{id}/protection`, `/pinning` and `/verification`: use
    `POST /api/member/articles/{id}/protection`, `/pinning` and `/verification` (API-2, MEM-6).
  - `GET /api/articles/{id}/revisions`, which answers the five newest revisions as an array: use the paged
    `GET /api/member/articles/{id}/revisions` (API-8, #86).
  - `createdBy` and `modifiedBy` in the public article responses (`GET /api/articles`, `GET /api/articles/{id}`):
    show `createdByName` and `modifiedByName` (API-3). The member user IDs leave public responses.
- **Since 2.2.0, listed again:**
  - The 2.x member routes, replaced by the `/api/admin/members` routes (spec MEM-7): `GET /api/admin/users` (with
    `page` and `pageSize`), `POST /api/admin/users`, `PUT /api/admin/users/{userId}`,
    `PUT /api/admin/users/{userId}/password` and `DELETE /api/admin/users/{userId}`. They keep their 2.1 requests
    and answers.
  - `sub` on the member in the member routes' answers: read `id` instead.

### Fixed

- **Restoring a backup from an older version:** a backup made by 2.x or 3.0.0 passed the preview but its restore
  failed and was rolled back, because the current database has tables the backup lacks (`article_images`,
  `upload_uses`, and now `article_votes`), whose foreign keys blocked the restore. The restore now drops those
  tables first and the migrations create them again, so older backups restore and are migrated as the upgrade notes
  say (BAK-4, BAK-7).
- **Audit entries at shutdown:** stopping the server waits for audit entries still being written before it closes
  the database, so the last requests' entries are kept (LOG-3, LOG-11).
- **A refused save is now hard to miss
  ([#120](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/120)):** the editor shows what stopped the
  save in a summary at the top, which takes focus and links each problem to its field, in body-size text. The
  server's own field errors now appear on their fields too: before, a save the server refused said only "Some fields
  need attention.", without saying which field or why. A saved article's page announces "Article created." or
  "Changes saved."
- **Content errors say what and where
  ([#121](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/121)):** content with raw HTML or a JSX tag
  now answers the field code `html_not_allowed` with the first tag and its line (`params.tag`, `params.line`), and
  an MDX `import` or `export` statement `mdx_not_allowed` (`params.statement`, `params.line`), instead of
  `invalid_format`. The editor shows, for example, "Content contains raw HTML on line 3: <u>." What is refused is
  unchanged.
- **The Markdown guide stays in the editor
  ([#122](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/122)):** the editor's Markdown guide button
  now opens a dialog that shows what to write for headings, emphasis, links, images, lists, quotes, code and tables,
  and what the server refuses. Before, it linked to an external page, which Chrome on Android opened in the same tab,
  losing unsaved edits. The dialog works offline and links to the full guide for later.
- **Underline in the visual editor ([#124](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/124)):**
  Markdown has no underline, so underlined text was stored as `<u>` tags and the save was refused as raw HTML
  (SEC-12). The toolbar now offers Bold and Italic only, and underlining is taken off text however it gets there
  (Ctrl+U, or text pasted with formatting). The editor declares `lexical`, which MDXEditor already uses, as its own
  dependency for this.
- **Images:** an image whose address is written with uppercase letters is now read like any other, instead of only
  by its uploader.

### Security

- **Dependencies:** `minimatch` (used by `@fastify/static` through `glob`) is updated from 11.0.8 to 11.0.28, with
  `brace-expansion` 5.1.6 and `@isaacs/nonrecursive-glob-match` 1.1.13, within their existing ranges: 11.0.8 had a
  low-severity advisory ([GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w)), which 3.0.0 had
  too. `npm audit --omit=dev` reports nothing (STACK-6).

## [3.0.0] - 2026-12-04

2.2.0 was never released: its changes ship in 3.0.0, and 3.0.0 upgrades from 2.1.0, the last 2.x release
([#83](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/83)).

### Upgrade notes

- **Old page links stop working.** Links in the 1.x form (`/articles/<id>`, `/articles/<id>/history`,
  `/articles/<id>/edit`, `/articles/new`, `/tags`, `/login`), including links shared from the AWS deployment, answer
  `404`. Use `/?article=<id>`, `/?article=<id>&view=history`, `/?article=<id>&view=edit`, `/?view=new`,
  `/?view=tags` and `/?view=login` instead.
- **API clients: the 1.x API paths are gone** and answer `404`. Use `GET /api/setup/status`, `POST /api/setup`,
  `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session`, `POST /api/admin/password`,
  `GET /api/settings/public` and the multipart `POST /api/admin/restore` instead (see *Removed*). Move article
  protection, pinning and verification from `PATCH` to `POST` on the same paths before 4.0.0.
- **Reset the passwords still in the 1.x format before upgrading** (AUTH-2): 3.0.0 no longer verifies them, so an
  account that has not signed in since its upgrade to 2.0 cannot sign in until its password is reset. While on
  2.1.0, list those accounts with the read-only query in the README (*Upgrading from 2.x to 3.0*), reset each
  member's password in the **Members** tab, and sign in once as the Admin if it is listed. The Members tab marks any
  member who was missed.
- **Rename the 1.x configuration before upgrading.** The `config.yaml` keys and environment variables deprecated in
  2.0.0 are gone (see *Removed*). A removed key now stops the server, and the message names its replacement. A
  removed variable is silently ignored, so set the `AGT_KNOWLEDGE_BASE_` names and `database.*` keys first: with the
  database password only in `DB_PASSWORD`, the server stops with "AGT_KNOWLEDGE_BASE_DB_PASSWORD must be set".
  `server.trustProxy` takes the proxy's address instead of a number of hops.
- **API clients: the 1.x fields are gone** (see *Removed*). Read `error` and `fields` of an error body, not `code`
  and `issues`; page article lists with `limit` and `cursor`, since `page` or `pageSize` now answers
  `400 validation_failed`; send `/api/admin/settings` changes as `{ "values": { … } }` and read `states`; read
  `adminExists` from `GET /api/setup/status`, `setupPasswordStillSet` from the Admin session, and `schemaVersion`
  from restore previews and reports.
- **The complete revision history starts with the upgrade** (#86): every save from now on keeps its revision.
  Revisions that 2.x pruned (all but the five newest of each article) cannot be recovered. Backups grow with the
  history.
- **AGT sign-in: check `iam.roleMap` and `iam.appId`** (the 2.2.0 changes, which 2.1.0 installations meet now; see
  *Changed*). The role map is matched against AGT IAM's tiers (`WRITE`, `SUBADMIN1`, `SUBADMIN2`, `ADMIN`), so a
  map of role names matches nothing and every AGT member gets `iam.defaultRole`. A sign-in needs AGT IAM's
  `verified`, AGT sessions end at AGT IAM's `expiresIn` (24 hours) unless remembered, a `NONE` tier gets
  `iam.defaultRole`, and a wrong `iam.appId` now answers `503 iam_unavailable` with a server-log error.
- **Deprecated in 3.0.0, removed in 4.0.0** (see *Deprecated*): the 2.x member routes under `/api/admin/users`,
  `sub` on the member, the `PATCH` article flag routes, `GET /api/articles/{id}/revisions`, and `createdBy`/
  `modifiedBy` in public article responses. They still work; move API clients to their replacements.
- **New settings, all with safe defaults** (see *Added*): Remember me is **off** until the Admin switches on
  `session.rememberMe`; `uploads.maxImageBytes`, `storage.uploadsDir` and `rateLimits.imageUploads` limit images.
- **Images are stored in the data directory** (`uploads` in `storage.dataDir`; the `knowledge-base-data` volume with
  Docker Compose, `/var/lib/agt-knowledge-base` for a local installation), and backups include them, so backups and
  pre-restore backups grow with the images and the complete history. Check the free space of the data directory and
  the proxy's request size limit against `backup.maxZipBytes`.

### Added

- `POST /api/articles/{id}/protection`, `/pinning` and `/verification` (API-2 action routes), with the bodies and
  answers of the `PATCH` routes they replace. The member UI uses them
  ([#66](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/66)).
- **Members routes** of AGT Web Application Specification 7.0.0 (MEM-7) for the admin panel's **Members** tab:
  `GET /api/admin/members` (newest first, `limit` and `cursor` paging with `q`, `role` and `active` filters),
  `POST /api/admin/members` (`201 { member, notices }`), `PUT /api/admin/members/{id}` (`200 { member, notices }`;
  only `role` and `isActive` are required, and a left-out field keeps its value), `POST /api/admin/members/{id}/password`
  (`200` with the member) and `DELETE /api/admin/members/{id}`. A taken username or email address answers
  `400 validation_failed` with the field code `duplicate` (MEM-3) ([agtdarkshadow04/agt_webapp_specification#85](https://github.com/agtdarkshadow04/agt_webapp_specification/issues/85)).
- **Change your own password** (MEM-6): `POST /api/member/password` with `{ currentPassword, password }` for local
  members, which signs out their other sessions and renews this one, rate-limited with `rateLimits.login` on its own
  counter. AGT members get `409 managed_by_iam`.
- **Account button** (MEM-8): signed-in members see their username and role in the header; it opens the **Account**
  dialog with their details, **Sign out** and, for local members, **Change password**. AGT members see that their
  password is changed with their AGT account. On narrow screens it is an icon button.
- `id` on the member in `POST /api/member/login`, `POST /api/member/iam/login` and `GET /api/member/session` (MEM-6).
- An email address entered as the Traveller Name gets its own message, "Enter your Traveller Name, not an email
  address." (`400 validation_failed` with the field code `email_not_allowed`, IAM-5), in every language.
- A startup warning (source `config`) when `server.host` in `config.yaml` is a loopback address (`127.0.0.1`,
  `localhost`, `::1`) while `AGT_KNOWLEDGE_BASE_SERVER_HOST` asks for every interface, as the Docker image's
  `0.0.0.0` does. The file wins, so the app then listens only inside its container: the healthcheck passes, but the
  published port resets every connection and a reverse proxy answers `502`. Remove `server.host` from `config.yaml`
  with Docker Compose ([#73](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/73)).
- **Images in articles**, server side ([#74](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/74)):
  `POST /api/images` takes a member's PNG, JPEG, WebP or GIF upload (`multipart/form-data`, field `image`), recognised
  by its contents; SVG, and a file name or declared type of another type, answer `415 image_rejected` (SEC-9). Images
  are stored under `storage.uploadsDir` (default `uploads` in `storage.dataDir`) with server-generated names and read
  with `GET /api/images/{id}`, by whoever may read an article version that shows them; anyone else gets `404`. A new
  upload is visible only to its uploader until they save an article that shows it; unused uploads are deleted after
  24 hours. An article showing another article's image, or another member's upload, answers `400 validation_failed`
  with the field code `image_unavailable`. Images go when no kept revision shows them any more, and with their article.
  New settings: `uploads.maxImageBytes` (dashboard-editable, at most 10 MB), `storage.uploadsDir` and
  `rateLimits.imageUploads` (120 per 15 minutes); `GET /api/settings/public` has `uploads.maxImageBytes`. Migration
  022 adds the `article_images` table.
- **Backups include the images** (BAK-2): `uploads/<id>.<ext>`, copied under the backup lock (BAK-9). A preview checks
  that the archive has exactly the files the database refers to, each with its size, SHA-256 and image type (new
  rejection reasons `missing_image` and `invalid_image`), and a restore swaps the uploads folder after the database
  and swaps it back on a rollback (BAK-4, BAK-10). Backups made by 2.x, without images, still restore.
- **Insert image** in the Visual Markdown editor (#74): a dialog that uploads a PNG, JPEG, WebP or GIF image and
  inserts it as `![alt text](/api/images/<id>)`. Alt text is required, and a file over `uploads.maxImageBytes` is
  refused before it is uploaded (FE-6). An image in the article can have its alt text changed or be removed. Pasted
  or dropped files are not uploaded, since they would have no alt text, and images are not resized, which would store
  HTML.
- **Share** ([#78](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/78)): every article has a **Share**
  button, for visitors too, that shows the article's permanent link (`/?article=<id>`) with **Copy link** and, where
  the browser has one, **Share with…** for the system's share sheet. The link keeps working after the title, content
  or tags change, and opens the article only for readers who may read it. Where the browser does not allow copying,
  the link is selected to copy by hand.
- **Sign out on all devices** ([#79](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/79), spec MEM-11):
  the **Account** dialog offers **Sign out on all devices**, behind a confirmation, which ends every session of the
  member on every device (`POST /api/member/logout` with `{ "allDevices": true }`; without a body only the current
  session ends, as before). The admin panel's **Members** tab offers **Sign out** on each member, behind a
  confirmation, which ends their sessions without deactivating them (`POST /api/admin/members/{id}/logout`), for AGT
  members too.
- **Remember me** ([#79](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/79), spec MEM-11), off by
  default: with the new settings `session.rememberMe` and `session.rememberMeDays` (30 days, 1–90; in the
  **Settings** tab or `config.yaml`) on, the sign-in page offers **Keep me signed in on this device** for local and AGT
  accounts. A remembered local member stays signed in until `rememberMeDays` after their last visit; a remembered AGT
  member until `rememberMeDays` after signing in, since AGT IAM refreshes their role and level only at a sign-in.
  Ticking it never shortens a session. Turning it off ends remembered AGT sessions and shortens local ones to
  `session.ttlHours`; lowering the days shortens every remembered session. `POST /api/member/login` and
  `POST /api/member/iam/login` take an optional `rememberMe`, and `GET /api/settings/public` answers
  `rememberMe: { enabled, days }`. Migration `0023` adds `member_sessions.remembered`.
- **Create a missing tag while writing** ([#87](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/87)):
  in the article editor's tag field, a Moderator whose typed name matches no tag (in any case) gets
  **Create tag "…"** at the end of the list. It creates the tag through `POST /api/tags` with the colour the Tags
  page would suggest and selects it. Editors never see it, and the server still refuses them.
- **The complete revision history** ([#86](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/86)):
  every save keeps its revision; before, all but the five newest were deleted. The **History** page lists them
  newest first, 20 at a time with **Load more**, and compares or restores any two. The new
  `GET /api/member/articles/{id}/revisions` pages through them with `limit` (1–200, default 20) and `cursor` (API-8).
  An image an article showed now stays until the article is deleted, since a revision may show it again.
- **Search results by relevance** ([#82](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/82)): a
  search is sorted by **Relevance** unless the reader picked another sort, so an article titled with the search words
  comes before one that only mentions them; clearing the search returns to the previous sort. The best match comes
  first even when other articles are pinned. `GET /api/articles` and `GET /api/member/articles` accept
  `sort=relevance`, only together with `search` (`400 validation_failed` otherwise), and page it with the same
  cursors (API-8).
- **Pinned toolbars while writing** ([#80](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/80)): in the
  article editor, the Save/Cancel bar stays below the site header and the visual editor's formatting toolbar below
  that bar while a long article scrolls, at every width. Where the header and the bar would take more than about a
  third of the window (a short window, or a narrow one at a large text size), neither is pinned.
- **Top and Back to top** ([#85](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/85)): the article's
  **Contents** box starts with **Top**, and every article ends with **Back to top**, at every width, with or without
  headings. Both scroll to the title and move keyboard focus to it.
- **Links to AGT IAM** (IAM-10, [#77](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/77)): while AGT
  sign-in is available, the sign-in page says **Forgot your AGT password? Reset it at AGT IAM** under the AGT form,
  and an AGT member's **Account** dialog links to **Change your password at AGT IAM**. Both open `iam.baseUrl` in a
  new tab. `GET /api/settings/public` has `iam.url` (`iam.baseUrl`) while `iam.signIn` is true.
- **Show password** ([#76](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/76)): every password field,
  on the sign-in pages, in the Account dialog and in the admin panel, has an eye button beside it that shows the typed
  password and hides it again. Screen readers hear it as a *Show password* toggle (`aria-pressed`), and submitting the
  form hides the password again.

### Changed

- **Spec:** the app follows AGT Web Application Specification **7.1.0** (tag `v7.1.0`). 7.0.0 standardized member
  accounts (§9.4) and AGT sign-in (§9.5), so they are no longer deviations. 7.1.0 adds optional Remember me
  (MEM-11) and a link to AGT IAM for the AGT password (IAM-10), which this release adds (see *Added*).
- The admin panel's **Users** tab is now **Members** (UI-8), and lists members newest first with **Load more**.
- The sign-in page chooses between **Local account** and **AGT account** with a radio group instead of tabs (IAM-10).
- The account details moved from the **Settings** dialog to the **Account** dialog.
- **AGT sign-in reads AGT IAM's answers by the 7.0.0 rules** (IAM-4, IAM-5):
  - a sign-in needs `verified` as well as `authenticated`;
  - `expiresIn` in the form `"86400s (24h)"` now limits the session to 24 hours (it was ignored before);
  - only the `error` field of an error answer is read;
  - an answer with an empty Traveller Name is refused (`502 iam_bad_gateway`);
  - `400 MISSING_APP_ID` means `iam.appId` is wrong, and now answers `503 iam_unavailable` with a server-log error
    instead of `400 validation_failed`.
- **Tiers:** `NONE` is no longer refused. AGT IAM never sends it; like any tier `iam.roleMap` does not list, it gets
  `iam.defaultRole`. `NOACCESS` and an empty tier are still refused.
- **Role map example:** `config.example.yaml` and the README map AGT IAM's real tiers:
  `{ WRITE: Editor, SUBADMIN1: Moderator, SUBADMIN2: Moderator, ADMIN: Moderator }`. Check your own `iam.roleMap`:
  tiers are matched exactly, so a map of role names like `{ Moderator: Moderator }` matches nothing.
- The audit entry of an AGT sign-in says "AGT sign-in" and nothing more (IAM-6).

### Deprecated

- The 2.x member routes, replaced by the `/api/admin/members` routes above. They are removed in 4.0.0, after a 3.x
  minor release has listed them here too (VER-10):
  `GET /api/admin/users` (with `page` and `pageSize`), `POST /api/admin/users`, `PUT /api/admin/users/{userId}`,
  `PUT /api/admin/users/{userId}/password` and `DELETE /api/admin/users/{userId}`. They keep their 2.1 requests
  and answers.
- `sub` on the member in the member routes' answers: read `id` instead. It is removed in 4.0.0.
- `PATCH /api/articles/{id}/protection`, `/pinning` and `/verification`: use `POST` on the same paths. They are
  removed in 4.0.0 (API-2).
- `GET /api/articles/{id}/revisions`, which answers the five newest revisions as an array: use the paged
  `GET /api/member/articles/{id}/revisions` (#86). It is removed in 4.0.0.
- `createdBy` and `modifiedBy` in the public article responses (`GET /api/articles`, `GET /api/articles/{id}`),
  which now have their own response schemas (API-3): show `createdByName` and `modifiedByName`. The member user IDs
  leave public responses in 4.0.0.

### Removed

- The `301` redirects from the 1.x member page paths `/login`, `/tags`, `/articles/new`, `/articles/<id>`,
  `/articles/<id>/history` and `/articles/<id>/edit`, deprecated in 2.0.0. Only `/` and `/admin` are served (SRV-9,
  [#66](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/66)).
- The 1.x API paths deprecated in 2.0.0 (API-1): `GET /api/admin/setup/status`, `POST /api/admin/setup`,
  `POST /api/admin/auth/login`, `POST /api/admin/auth/logout`, `GET /api/admin/auth/session` and
  `PUT /api/admin/auth/password` (use `GET /api/setup/status`, `POST /api/setup`, `POST /api/admin/login`,
  `POST /api/admin/logout`, `GET /api/admin/session` and `POST /api/admin/password`); `GET /api/settings` (use
  `GET /api/settings/public`); and `POST /api/admin/backup/restore?action=` with the raw ZIP body (use the multipart
  `POST /api/admin/restore`).
- The 1.x fields deprecated in 2.0.0
  ([#66](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/66)):
  - `code` and `issues` in error bodies, which now hold only `error`, `message`, `params` and `fields` (API-6);
  - the `page` and `pageSize` parameters of the article lists and their `page`, `pageSize` and `totalPages` fields
    (API-8): use `limit`, `cursor` and `nextCursor`;
  - the `version` and `settings` fields of `/api/admin/settings` and its 1.x request fields (`applicationName`,
    `applicationSubtitle`, `defaultVisibility`, `allowPublicBrowsing`, `backupMaxBytes`, `backupMaxEntries`,
    `backupMaxUncompressedBytes`, `version`): use `states` and `values`, which `PUT` now requires;
  - `migrations` in restore previews and reports: use `schemaVersion`;
  - `required` in `GET /api/setup/status` (use `adminExists`) and `setupPasswordSet` in the Admin session (use
    `setupPasswordStillSet`) (AUTH-5, AUTH-6).
- The 1.x password hash profile (`N = 16384`, input not NFKC-normalized) that migration 017 converted 1.x hashes to
  (AUTH-2, [#66](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/66)). A hash in it now fails the
  format check like any unknown one: its account cannot sign in, and is not rehashed, until its password is reset.
  The **Members** tab marks such a member *Can't sign in until the password is reset*, from `passwordResetRequired`,
  a new field of the member in the admin routes' answers.
- The 1.x configuration deprecated in 2.0.0 (CFG-2, CFG-5,
  [#66](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/66)):
  - the `config.yaml` keys `site.applicationName`, `site.applicationSubtitle`, `backup.maxBytes`,
    `adminSession.secureCookie`, `adminSession.ttlHours`, `rateLimits.adminLogin`, `rateLimits.adminPassword` and
    `server.frontendOrigin`, and a number of proxy hops as `server.trustProxy`. Each now fails like an unknown key,
    naming what replaces it, and the startup warnings for them are gone. Admin sign-in and the Admin password change
    use `rateLimits.login`, each on its own counter;
  - the environment variables `AGT_SETUP_PASSWORD`, `CONFIG_FILE`, `DB_PASSWORD`, `DATABASE_URL`, `DB_HOST`,
    `DB_PORT`, `DB_NAME`, `DB_USER`, `DATABASE_SSL` and `AUTH_MODE`, which are no longer read. A leftover
    `AUTH_MODE=cognito` no longer stops the server.

### Fixed

- A server that cannot listen on `server.host` and `server.port` (an address the machine or container does not
  have, a port in use, a port below 1024) now stops with exit code 1 and one clear log line that names the cause
  (SRV-8), instead of an uncaught exception, a stack trace and a restart loop
  ([#73](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/73)).
- Markdown typed or pasted in the **Visual Markdown** editor, such as a link `[text](https://…)` or `` `code` ``, is
  no longer saved with a backslash before every Markdown character
  ([#81](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/81)). A link, code, bold or italic text, a
  heading, a list or a quote becomes what it stands for as it is typed, and pasted plain text is read as Markdown.
  Pasted text the visual editor cannot show (raw HTML, code blocks, link definitions) is still pasted as it is; use
  **Plain Markdown** for those.
- In the **Visual Markdown** toolbar, Undo and Redo while there is nothing to undo or redo, and the **Block type**
  placeholder, are shown in white instead of red; unavailable buttons are dimmed.
- **Download PDF** no longer cuts a line of text in two where a page ends: a line that would cross a page break
  starts the next page, so long paragraphs continue there whole.
- At a 300 px wide window (UI-12, A11Y-1, A11Y-6): the footer's Contribute and Support links are now at least 24 px
  tall, so wrapped rows no longer crowd each other (WCAG 2.5.8 target size). The API tab's deprecation notes and
  media types wrap instead of making the admin panel scroll sideways, and with the 2× text size so do the admin
  header, its notices, the panel headings, the Data tab's counts, the setting sources and the log filters. The
  tables that scroll sideways in the Data, log and API tabs can be reached and scrolled with the keyboard.

### Security

- A revision is listed only to members whose security level allows that revision's own visibility (#86), as its
  images already were (#74): when an article's level is lowered, its earlier versions at a higher level no longer
  appear in its history to members below that level. Both revision routes apply it.
- An AGT IAM error answer's `message` and `travellerFound` are never read, logged or passed on; `travellerFound`
  would confirm that an account exists.

## [2.1.0] - 2026-11-18

### Upgrade notes

- **Nothing changes until the Admin turns AGT sign-in on.** The new `iam.enabled` setting is off by default, so the
  server still makes no outbound request. To offer it, set `iam.baseUrl` and `iam.appId` in `config.yaml` and
  `AGT_KNOWLEDGE_BASE_IAM_API_KEY` in `.env`, restart, and tick **Settings → AGT sign-in** in the admin panel
  (README, *AGT sign-in*) ([#30](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/30)).
- Migration `0020` runs at startup: it adds the `iam.enabled` setting and the AGT columns to `local_users`. Backups
  from 2.0.0 restore and are migrated as before.
- **Reading articles now depends on each member's security level, not their role**
  ([#70](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/70)).
  - Migration `0021` gives existing Editors level 1 and existing Moderators level 5, so nobody's access changes on
    upgrade.
  - New local members start at Public (0): set a higher level in **Users** when you create them.
  - A Moderator whose level you lower keeps their moderation powers, but only for the articles that level lets them
    read.

### Added

- **AGT sign-in**: members can sign in with their AGT account (Traveller Name and password), checked by AGT IAM
  (`POST <iam.baseUrl>/api/v1/auth/verify`), as a second option next to local accounts. The Admin switches it on or
  off with the boolean dashboard setting `iam.enabled` (default `false`; `config.yaml` wins, CFG-7). The first
  sign-in creates the member, linked to the AGT traveller ID and without a local password; every sign-in sets the
  role from the AGT permission tier through `iam.roleMap` and `iam.defaultRole`. Travellers AGT IAM does not
  authorize for the app (`NOACCESS`, `NONE`) are refused with `403 app_access_denied`. The password is never stored,
  and sessions end no later than AGT IAM's own token
  ([#30](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/30)).
- `POST /api/member/iam/login`, rate-limited with `rateLimits.login` on its own counter (SEC-7), and the error codes
  `iam_disabled`, `app_access_denied`, `managed_by_iam`, `iam_unavailable` (503), `iam_bad_gateway` (502) and
  `iam_timeout` (504) (`docs/API.md`, *AGT sign-in*).
- `config.yaml` keys `iam.enabled`, `iam.baseUrl` (`https://`, or `http://` to a loopback host only), `iam.appId`,
  `iam.timeoutSeconds`, `iam.defaultRole` and `iam.roleMap`, and the secret `AGT_KNOWLEDGE_BASE_IAM_API_KEY`
  (CFG-2, SEC-8). The server warns at startup when `iam.enabled` is on but something is missing.
- The sign-in page offers **Local account** and **AGT account** while AGT sign-in is available; the Settings dialog
  shows how a member signs in. In the admin panel, the Settings tab has an **AGT sign-in** section that says what the
  server still needs, and the Users tab marks AGT members, with their traveller ID and permission tier.
- **Member security levels** ([#70](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/70)):
  - Every member has a security level on the AGT scale, 0–5. A member at level N reads, and may assign, every
    article visibility up to N (legacy Public 0, Internal 1, Admin 5); visitors read at level 0.
  - The Admin sets a local member's level in the Users tab (Public by default).
  - An AGT member's level is the `securityLevel` AGT IAM sends at every sign-in, which replaces the stored value and
    which the Admin cannot change (`409 managed_by_iam`). A missing or invalid value refuses the AGT sign-in with
    `502 iam_bad_gateway`.
  - A changed level ends the member's other sessions (AUTH-4).
  - The member Settings dialog shows the level, and the editor offers only the levels the member may assign.
  - API: `securityLevel` on the member session, the sign-in responses and member accounts, and an optional
    `securityLevel` in `POST`/`PUT /api/admin/users`.
- API fields: `authSource` (`local` or `agt_iam`) on the member session and on member accounts, `agtTravellerId` and
  `iamPermission` on AGT member accounts, `iam.signIn` in `GET /api/settings/public`, and `iam` (`enabled`,
  `available`, `missing`) in `/api/admin/settings`.

### Changed

- The server makes outbound requests to AGT IAM, and only there, while AGT sign-in is on: a permanent deviation from
  the spec's SEC-14, recorded in `AGENTS.md`.
- Article access no longer follows the role: Moderators read only up to their security level, and Editors can be
  given levels above Private. Restoring a revision whose visibility is above the Moderator's level answers
  `403 forbidden` ([#70](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/70)).
- AGT IAM owns an AGT member's name, role and password: the Admin can only deactivate or delete them, and other
  changes answer `409 managed_by_iam`. Switching `iam.enabled` off ends every AGT member's sessions; local members
  are not affected.

## [2.0.0] - 2026-11-17

### Upgrade notes

- **Building from source needs Node.js 26 and npm 11.20 or newer within npm 11.** `npm ci` now stops with an engine
  error on older versions. The Docker image includes Node.js 26
  ([#50](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/50)).
- **Development:** start the API with `npm run dev:server` instead of `npm run api:dev`, and run every check with
  `npm run check` (lint is now `tsc -b`; `npm run typecheck` is gone)
  ([#50](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/50)).
- **Docker Compose: the stack is replaced, and the data moves to PostgreSQL 18 once.** Download a backup with 1.x
  first. 2.0 runs one app container (`knowledge-base`, built from the `Dockerfile`) and `db` (`postgres:18`) with
  the new volumes `knowledge-base-data` and `knowledge-base-db`; the `web` (Nginx), `api`, `migrate` and `postgres`
  services and the `agt-postgres` and `agt-backups` volumes are no longer used. The 1.x database is copied over
  with `pg_dump` and `pg_restore` as the app role, and 2.0 migrates it at its first start; the 1.x volumes stay
  untouched, so going back to 1.x needs only the old `.env` and `config.yaml` (README, *Upgrading from 1.x to 2.0*,
  gives every command) ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51), [#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59))
- **The site moves from port 8080 to `127.0.0.1:8081`.** The app serves the web UI and the API itself, plain HTTP on
  the host's loopback interface only (SEC-4). Point your TLS proxy at `127.0.0.1:8081`, forwarding every path without
  rewriting it, and set `server.trustProxy` to the address the app sees it connect from (the Docker network's
  gateway; README, *TLS and reverse proxies*) instead of the 1.x `trustProxy: 1`. Without a TLS proxy, the site is
  reachable only from the host ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51), [#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53), [#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59))
- **Secrets: `.env` holds the app's, `.env.db` the database superuser's.** Copy `.env.db.example` to `.env.db` and
  set `POSTGRES_PASSWORD`; in `.env`, set a new `AGT_KNOWLEDGE_BASE_DB_PASSWORD` (the app role's), and delete
  `POSTGRES_*`, `APP_*` and `LOCAL_AUTH_SECRET`, which Compose and the app no longer read (DEP-3, DEP-4) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- **Local installation without Docker** is now supported as a systemd service on Ubuntu or Debian
  (`deploy/agt-knowledge-base.service`; README, *Local installation*) (DEP-6..DEP-9) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- **API clients: error bodies changed.** Every error now has a snake_case `error` code (for example `not_found`,
  `validation_failed`, `conflict`), English `message`, optional `params`, and `fields` for field errors
  (`{ field, code, message, params? }`). The 1.x `code` and `issues` properties are still sent but deprecated.
  Unexpected errors answer `An unexpected server error occurred.` ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- **API clients: a malformed ID in a path now answers `404 not_found`** instead of `400` with `INVALID_ID`,
  `INVALID_TAG_ID` or `INVALID_USER_ID` ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- **API clients: request bodies must be JSON with `content-type: application/json`** and match the route's schema;
  a body with properties the route does not declare, or values of the wrong type, answers `400 validation_failed`
  with `fields` (unknown properties were already refused) ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- **API clients: article lists are paged with cursors.** Without `page`, `GET /api/articles`,
  `GET /api/member/articles` and `GET /api/admin/articles` return `{ items, nextCursor, total }` with up to `limit`
  (default 50) articles; pass `nextCursor` as `cursor` for the next page. Clients that send `page` still get the 1.x
  response with `page`, `pageSize` and `totalPages`, until 3.0.0 ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- **The API listens on port 8081 instead of 3001** (`server.port`, the app's registered port), and on `127.0.0.1`
  unless `server.host` or `AGT_KNOWLEDGE_BASE_SERVER_HOST` says otherwise; the Docker image sets `0.0.0.0`. If your
  `config.yaml` sets `server.port: 3001`, remove it ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- **Configuration keys and environment variables have their spec names.** The 1.x names still work until 3.0.0 and
  each one used logs a deprecation warning at startup, so nothing has to change now. To silence the warnings:
  - in `config.yaml`, rename `site.applicationName` → `site.title`, `site.applicationSubtitle` → `site.subtitle`,
    `backup.maxBytes` → `backup.maxZipBytes`, `adminSession.secureCookie` → `session.secureCookie`; remove
    `adminSession.ttlHours`, `rateLimits.adminLogin` and `rateLimits.adminPassword` unless you need values other than
    `session.ttlHours` and `rateLimits.login`; remove `server.frontendOrigin` behind a TLS proxy that `trustProxy`
    trusts (the Admin cookie is then still `Secure`);
  - in `.env`, rename `AGT_SETUP_PASSWORD` → `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD`;
  - in `config.yaml`, remove `database.user` and `database.name` if you set them: the app connects as
    `agt_knowledge_base` to `agt_knowledge_base`;
  - outside Docker, replace `DATABASE_URL` or `DB_HOST`/`DB_PORT`/`DB_NAME`/`DB_USER`/`DATABASE_SSL` with
    `database.*` in `config.yaml`, `DB_PASSWORD` with `AGT_KNOWLEDGE_BASE_DB_PASSWORD`, `CONFIG_FILE` with
    `AGT_KNOWLEDGE_BASE_CONFIG_FILE`, and remove `LOCAL_USER_PASSWORD` and `AUTH_MODE` ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- **Member sign-in is limited to 10 attempts per 15 minutes** per client address by default (`rateLimits.login`;
  1.x allowed 5 per minute), and Admin sign-in and the Admin password change now use `rateLimits.login` too, each
  with its own counter. Backup restore uploads are limited to 120 per 15 minutes (`rateLimits.adminUploads`) ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- **`session.ttlHours` now also sets the Admin session lifetime** unless the deprecated `adminSession.ttlHours` is set ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- **Dashboard settings move to a `settings` table** (migration `015_settings_table`). Settings you changed in the
  dashboard are copied; settings still at their 1.x defaults stay at the defaults. Migration `016` then drops the old
  `application_settings` table ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- **API clients: settings.** `GET /api/settings/public` returns the public settings grouped by `config.yaml` key
  (`site`, `articles`, `access`). `GET /api/admin/settings` adds `states` (one entry per setting with `key`, `value`,
  `source`, `locked`, `default` and `description`), and `PUT /api/admin/settings` takes `{ "values": { key: value | null } }`.
  `GET /api/settings`, the 1.x admin settings fields and the `version` check are deprecated; settings no longer
  carry a version, so a deprecated 1.x settings write no longer answers `409 conflict` ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).

- **Everyone signs in again after upgrading.** Members now have cookie sessions instead of tokens in the browser's
  storage, and the Admin cookie is renamed to `agt_knowledge_base_session` with `Path=/`; old tokens and cookies are
  not accepted. Remove `LOCAL_AUTH_SECRET` from `.env`: it is no longer used, and the server logs a reminder while it
  is set. Migration `017_auth_sessions` rewrites stored password hashes into the new format; passwords stay the same
  and are rehashed with the stronger parameters at the next sign-in ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- **The Admin username is now compared exactly** (after trimming surrounding spaces) instead of case-insensitively:
  sign in with the username as it was created (1.x stored it in lower case) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- **API clients: members sign in with `POST /api/member/login`** (`x-agt-request: 1` required), which sets the
  `agt_knowledge_base_member_session` cookie; `GET /api/member/session` and `POST /api/member/logout` complete the
  set. `POST /api/auth/login` and `GET /api/auth/session` and bearer tokens are gone without a deprecation period,
  as a security fix (VER-10). Every state-changing member request now needs `x-agt-request: 1` ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- **API clients: setup and Admin errors follow AUTH-5.** `POST /api/setup` answers `503 setup_password_missing`
  instead of `403 setup_disabled` and `410 setup_complete` instead of `409 setup_already_completed`; a wrong current
  password on the Admin password change answers `401 invalid_credentials` instead of `403 invalid_current_password`
  (the 1.x `code` values are unchanged). `passwordConfirmation` is optional in the setup and password-change bodies ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- **API clients: responses are never cached and carry no CORS headers.** Public reads no longer send
  `Cache-Control: public, max-age=30`, and `OPTIONS` requests answer `404`. `server.frontendOrigin` no longer enables
  CORS ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).

- **The server connects to PostgreSQL as its own non-superuser role, `agt_knowledge_base`, and refuses to start as
  a superuser** (DATA-11). The `db` service creates the role and its databases on a new volume
  (`deploy/postgres-init/10-app-role.sh`), and loading the 1.x dump as that role makes it the owner of every table;
  a local installation creates them with `createuser` and `createdb` (README) ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
- **Migrations run when the server starts; the `migrate` service is gone.** Start with
  `docker compose up -d --build --remove-orphans`. The 1.x contract migrations that waited for `MIGRATION_TARGET_ID`
  (`007`, `014`, `016`) now run automatically; `MIGRATION_TARGET_ID` and `npm run db:migrate` no longer exist. A
  database with a migration the server does not know (a newer schema) stops it with a clear message ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
- **Backups are now `pg_dump` archives, and 2.0 cannot restore a 1.x backup.** A 1.x backup (`database.json`) is
  refused with `422 archive_rejected`: restore it with 1.x before upgrading, or keep a `pg_dump` of the 1.x database.
  Download a new backup after upgrading. The image contains the PostgreSQL 18 client tools; outside Docker,
  install `pg_dump` and `pg_restore` of your server's major version. The restore preview needs the
  `agt_knowledge_base_preview` database, which both installation methods create ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- **Restores take the app offline briefly.** While a restore runs, every API request answers
  `503 maintenance`; while a backup runs, writes wait for it. If you run your own reverse proxy, allow several minutes
  for `POST /api/admin/restore` ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).

- **Member pages moved to query-parameter addresses on `/`** (`/?article=<id>`, `/?view=login`, …). Old links and
  bookmarks keep working: the server redirects the 1.x paths to them. A reverse proxy needs no change ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- **Browser preferences moved to one `localStorage` object, `agt_knowledge_base_settings`**, shared by the
  knowledge base and the admin dashboard. The settings dialog's text size replaces the 1.x "UI scale" and "font
  size" choices; a stored "large" or "extra large" font size becomes 1.25×, and the other 1.x `agt-*` preferences
  move over once ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57), [#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58))
- **The interface can be shown in ten languages**, chosen in the settings dialog; it stays in English until a reader
  picks another. Nothing needs to change on the server ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- **Install and upgrade from release tags, not a branch.** Check out the latest `vX.Y.Z` tag after cloning, and
  upgrade with `git fetch --tags && git checkout vX.Y.Z` instead of `git pull`, after reading the upgrade notes and
  downloading a backup. To go back, check out the previous tag and restore that backup (README, *Upgrading* and
  *Rolling back*) (VER-13) ([#61](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/61)).

### Added
- `src/lib/client.ts`: every browser request goes through `apiRequest()`, same-origin with `cache: 'no-store'`, the
  CSRF header on writes and `x-agt-client: web` (so the audit log records `client: web`), and failures become
  `ApiError(status, message, code, fields)`. A `503 maintenance` shows a notice and is retried once after
  `Retry-After` (FE-2, FE-5, LOG-13, BAK-8) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- Forms check their input with the server's own parsers from `src/lib/validation.ts` and show each field error next
  to its field, linked with `aria-invalid` and `aria-describedby` (FE-6, A11Y-5) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- The AGT design system (§15): the logo, NMS Futura, the flag font and both font licence files copied unmodified from
  the spec's v6.0.0 `assets/` and checked by SHA-256, `src/agt-base.css` imported first, and a test that the app's
  CSS never redefines a base token or restyles a UI-9 class (UI-1..UI-16). The README has a **Credits** section (UI-15) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- One dialog behaviour for every dialog, `useDialog` (focus in, Tab trapped, Escape closes, focus returns, page
  scroll locked), with confirmation dialogs in place of the browser's `confirm()` (A11Y-2) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- A text size from 1× to 2× in the settings dialog; all text is sized in `rem` (A11Y-6) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- Browser tests in `tests/e2e/` (`npm run test:e2e`, Playwright): the rich editor and the PDF export under the
  production CSP (#48 §2), both entries loading without CSP violations or console errors, and every page fitting
  300 px (UI-12). New dev dependency `@playwright/test`, which STACK-1 names for TEST-6 ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- The knowledge base and the admin dashboard in English, French, German, Spanish, Brazilian Portuguese, Italian,
  Thai, Simplified Chinese, Hindi and Japanese: every UI string comes from `src/translations.ts` (member UI) or
  `src/admin/i18n.ts` (admin UI), with the LOCALES list, flags and `<html lang>` (I18N-1..I18N-3). MDXEditor's
  toolbar and dialogs get their strings through its `translation` prop from the same tables (I18N-3) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Language, time zone and text size in the settings dialog of both entries (the admin dashboard's behind a new gear
  button in its header), stored in `agt_knowledge_base_settings`; the time zone is the browser's own or a fixed UTC
  offset (I18N-4) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Dates, times, numbers and byte sizes are formatted with `Intl` in the reader's language and time zone, with the
  offset shown beside each time (`src/lib/format.ts`, I18N-5) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Errors are shown in the reader's language from their `error` code and `params`, and field errors from their field
  code and the translated field label (`errorText()`, `fieldErrorText()` in `src/lib/errors.ts`, I18N-6) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- API: `422 archive_rejected` carries `params.reason` (which check refused the archive), and restore previews and
  reports carry `warningCodes` beside `warnings`, so clients can translate them; the codes are listed in
  `docs/API.md` (I18N-6) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Tests: every locale has every key with the English placeholders and no untranslated English sentence; every error
  code the server sends, every field code, archive rejection reason and restore warning has a string; no component
  has hard-coded text; switching the language changes the dialog and `<html lang>`; and the browser tests check
  300 px in German, Thai and Hindi (I18N-2, I18N-3, UI-12) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- The server log and the audit log (§13), in a `logs` schema of their own with `LOG_MIGRATIONS`
  (`server/migrations/logs/`), never part of a backup or touched by a restore (LOG-1, LOG-2, LOG-17). The server logs
  with pino to stdout (`server.logLevel`) and, from `info` up, to the server log: startup, configuration warnings,
  migrations, backups, retention runs, unexpected errors with their stack, and shutdown (LOG-5..LOG-9). New runtime
  dependency: `pino`, which STACK-1 names as Fastify's logger and LOG-5 requires as a direct dependency ([#56](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/56)).
- One `onResponse` hook audits every write, backup downloads and log exports, every denied admin request and every
  rate-limited request, with the actor (Admin, member or anonymous), a pseudonymous HMAC of the client address, the
  action (`operationId`), target, outcome and a summary that never holds values or bodies; settings changes record old
  and new values. Identical failures from one address within 60 seconds are counted in one entry (LOG-10..LOG-14).
  Members are recorded as `actorType: member` (the AUTH-1 deviation) ([#56](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/56)).
- Retention at startup and every hour, with the dashboard settings `logs.serverRetentionDays` (30),
  `logs.serverMaxEntries` (100000), `logs.auditRetentionDays` (365, at least 30) and `logs.auditMaxEntries` (1000000)
  (LOG-15, LOG-16) ([#56](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/56)).
- The admin panel's **Server log** and **Audit log** tabs, with filters, paging, entry details, JSON Lines and CSV
  exports (formula-neutralized), **Clear log** for the server log only, and a badge and notice for unseen warnings
  and errors, backed by `GET /api/admin/logs/server`, `…/server/export`, `…/server/summary`,
  `POST …/server/seen`, `DELETE /api/admin/logs/server`, `GET /api/admin/logs/audit` and `…/audit/export`
  (LOG-18..LOG-22). The README documents what the logs hold (LOG-23) ([#56](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/56)).
- Backups (§12): `GET /api/admin/backup` downloads `agt-knowledge-base-backup-<timestamp>.zip` with a `pg_dump`
  custom-format `database.dump` of the `public` schema (without session rows), `config.yaml`, and the BAK-2
  `manifest.json` (format version 1, schema version, each file's size and SHA-256) (BAK-1, BAK-2, BAK-6, BAK-7) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- `POST /api/admin/restore` (multipart `backup` file and `action=preview|restore`). The preview filters the dump's
  table of contents through an allowlist and restores it into the preview database (`database.previewName`) to check
  it; the restore checks the upload again, writes a pre-restore backup and its restore list, replaces the database
  with `pg_restore` in one transaction, migrates and checks it, and rolls back to the pre-restore backup if anything
  fails (BAK-3, BAK-4, BAK-10). Server-side ZIP handling lives in `server/zip.ts` (SEC-10). New runtime
  dependency: `@fastify/multipart`, the plugin STACK-1 names for uploads ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- The BAK-12 shared operation lock: a `control` schema with its own migrations (`server/migrations/control/`), a
  control connection per process, the operation, activity and write advisory locks, admission of every API request
  under the activity lease, and following of the shared state. Every route declares `writesData`, and data writes
  run in `withDataWrite()`. During a restore the API answers `503 maintenance` with `Retry-After: 10` and
  `GET /api/health` reports `maintenance` (BAK-8, BAK-9, BAK-12) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- Failed-restore recovery (BAK-11): a restore whose rollback fails, or whose process dies, leaves every process in
  maintenance, writes `restore-failed.json` to `storage.dataDir`, and lets only the restoring Admin's session run a
  recovery restore; the server refuses to start until the operator has cleared the failed state (README,
  "Recovering from a failed restore") ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).

- `GET /api/openapi.json`: the OpenAPI 3.1 document of every route, generated from the route schemas, with the app
  version ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- `GET /api/health` reports whether the API and its database answer ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- The API paths of the AGT web app specification: `GET /api/setup/status`, `POST /api/setup`,
  `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session` and `POST /api/admin/password`
  ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- The admin dashboard header shows the app version, which `GET /api/admin/session` now returns ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- `GET /api/settings/public` (CFG-10), and the dashboard settings `site.supportUrl` (the support link, shown in the
  Settings tab) and `server.logLevel`, `storage.dataDir`, `database.*` and `rateLimits.adminUploads` in `config.yaml`
  (CFG-5) ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- `PUT /api/admin/settings` refuses a key that is not a dashboard setting with `400 unknown_setting`, and an invalid
  value with `400 invalid_setting`, naming the key in `params.key` (CFG-8) ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- Article lists show a **Load more** button instead of page numbers, so pages never repeat or skip articles while
  others are edited ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).

- Member cookie sessions: `POST /api/member/login`, `GET /api/member/session` and `POST /api/member/logout`, with a
  `member_sessions` table; a password reset, deactivation, role change or deletion by the Admin ends all of that
  member's sessions (AUTH-1 deviation, AUTH-4, AUTH-8) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- `GET /api/setup/status` returns `adminExists`, and the Admin session `setupPasswordStillSet` (AUTH-5, AUTH-6) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- The server refuses to start while no Admin exists and `AGT_KNOWLEDGE_BASE_SETUP_PASSWORD` is longer than 1024
  characters, logs "Admin account created. Remove AGT_KNOWLEDGE_BASE_SETUP_PASSWORD from .env and restart." after
  setup, and warns at every start while an Admin exists and the variable is still set (AUTH-5, AUTH-6) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- A one-time warning in the server log when a sign-in or setup request arrives over plain HTTP from another machine,
  and `deploy/Caddyfile.example` for the TLS proxy (SEC-4, DEP-10) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).

- Migrations are numbered files `server/migrations/NNNN_<name>.sql`, applied at startup under a PostgreSQL advisory
  lock and recorded in `schema_migrations (version, name, applied_at)`, which the server converts from the 1.x table
  (DATA-3, DATA-4, DATA-11) ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
- `deploy/postgres-init/10-app-role.sh`, which creates the database role and the restore preview database
  `agt_knowledge_base_preview` (DEP-3) ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
- One Docker image, `node:26-bookworm-slim` in two stages with the PGDG `postgresql-client-18`, running as `node`,
  with a healthcheck on `127.0.0.1:8081/api/health` and `/app/data` as its only volume (DEP-1, BAK-6) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- The Compose stack `knowledge-base` and `db` (`postgres:18-bookworm`): the app published on `127.0.0.1:8081` only,
  with `read_only`, a `tmpfs` at `/tmp`, `no-new-privileges` and a healthcheck; the database port is not published,
  and only the `db` container reads the superuser password from `.env.db` (DEP-2, DEP-3, SEC-15, DATA-10) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- Local installation as a systemd service: `deploy/agt-knowledge-base.service` with the DEP-7 sandboxing, data in
  `/var/lib/agt-knowledge-base`, configuration in `/etc/agt-knowledge-base` (DEP-6..DEP-9) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- CI starts the Compose stack from the README's steps and checks that it is healthy, answers `/api/health` and
  `/api/setup/status`, and publishes the app on `127.0.0.1` and the database not at all (TEST-8) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- Server tests against a real PostgreSQL (TEST-3, TEST-4): `createTestServer()` starts the app on a fresh database
  created through `AGT_KNOWLEDGE_BASE_TEST_DATABASE_URL`, and the tests cover startup and migrations (two processes
  at once, a newer control schema), a backup round trip (only `public` dumped, logs kept, sessions emptied), the
  BAK-3 allowlist on real dumps with a function, trigger, view, extra schema, unknown table or ACL entry, and two
  processes on one database: writes waiting for a backup, maintenance during a restore, admission against the shared
  state, aborts when the control connection drops, owner failure in a backup and in a restore, and a process started
  during a backup; restore previews (a newer schema, a missing table, a bad Admin hash, an extension, a second preview
  at the same time, a process started during a preview), the BAK-10 rollback list, the BAK-11 recovery restore from
  another process, and the drain (a write in progress included in a backup, a write held past the lock timeout, and a
  restore waiting for a held read, a job and a download) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).
- Browser tests against the real server (TEST-6): Playwright starts `node dist-server/index.mjs` on a fresh database
  from first run, creates the Admin and the members through the UI, and covers the public pages, sign-in, articles,
  downloads and the PDF export, the editor and the revision history, tags, the settings dialog, and every admin tab;
  axe finds no WCAG 2.2 AA violation on any page, no page scrolls sideways at 300, 520, 640, 760 or 1180 px, at
  300 px with the 2× text size or in German, Thai and Hindi, every dialog keeps the keyboard, and status messages are
  announced (A11Y-1..A11Y-6, UI-12). New dev dependency `@axe-core/playwright`, which STACK-1 names for TEST-6. CI runs
  them on every pull request ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).
- `docs/RELEASING.md`: the release PR and its acceptance checks (TEST-7 checklist, TEST-8 installation runs, TEST-9
  upgrade and rollback) (VER-12) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).
- A real-PostgreSQL test of the README's *Rolling back* steps: the backup taken before an upgrade replaces a newer
  schema, and the previous version starts on it (VER-13) ([#61](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/61)).

### Changed

- The Docker image build retries the PGDG signing-key download from www.postgresql.org (at most 30 seconds per
  attempt, five retries), so one stalled response no longer fails the build (DEP-1, BAK-6) ([#64](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/64)).
- Follows the AGT Web Application Specification v6.0.1 instead of v6.0.0 (SPEC-3): the pinned copy in
  `docs/agt-webapp-spec.md` is the `v6.0.1` tag, whose app registry lists `knowledge-base` (port 8081, PostgreSQL), so
  the NAME-1 deviation is gone. The assets are unchanged ([#62](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/62)).
- The README follows the DOC-1 order: the AI disclosure and the self-hosting guarantees, then Installation (Docker
  Compose and local, both from a release tag, TLS, Upgrading, Rolling back), First run, a Configuration reference with
  separate tables of config-file-only and dashboard-editable keys, the Admin dashboard, the app's own sections, Backup
  & restore (restoring `config.yaml` by hand), Logs, Content safety, Development (commands and layout tables) and
  Troubleshooting (DOC-1, VER-13) ([#61](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/61)).
- The member UI has no router: pages are query parameters on `/` and links are rewritten with
  `history.replaceState` when normalized (STACK-2, FE-4); the server serves `index.html` only at `/` (SRV-9) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- Icons are inline SVG components in `src/components/Icons.tsx` (FE-7) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- UI-7 public chrome: the brand lockup with the AGT logo, round icon buttons with labels, and the support link from
  `site.supportUrl`. UI-8 admin shell: header with **View site** and **Sign out**, and the tabs as a `tablist` in the
  standard order (Users, Data, Settings, Server log, Audit log, Backup & restore, Account, then API) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- MDXEditor gets its strings through its `translation` prop (English until the Phase 9 string tables), its colours
  from the AGT tokens through its own CSS variables, and focus returns to its block-type select after Escape ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- Zod runs jitless, so validating in the browser never trips the CSP's `script-src` with an `eval` probe ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- Status messages are announced through live regions (`role="status"`); errors use `role="alert"` (A11Y-4) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- The admin panel's backup tab explains a refused archive in the reader's language and keeps the server's English
  text under **Technical details** ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Long words wrap (with hyphenation where the language allows) instead of widening the sign-in pages past 300 px
  (UI-12) ([#58](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/58)).
- Request IDs are random UUIDs, so they link audit and server log entries across restarts ([#56](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/56)).

- The API now runs on Fastify 5 instead of a hand-written Node.js HTTP server, with the same routes, authentication,
  CSRF checks, rate limits, body limits and error bodies. Unexpected errors are logged as JSON lines on standard
  output and always answer `500 INTERNAL_ERROR` with the same message. The Docker images now use Node.js 26
  ([#50](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/50)).
- Building or developing from source needs Node.js 26 and npm 11.20 or newer within npm 11; `npm ci` stops with an
  engine error on older versions. The API is started for development with `npm run dev:server` instead of
  `npm run api:dev`, and `npm run check` runs every check
  ([#50](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/50)).

- The admin panel's **API** tab renders the generated OpenAPI document instead of hand-written files ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- The API server serves the member UI and the admin panel (SRV-9) ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- `config.yaml` is validated with a TypeBox schema; an error names the key and the problem, for example
  `Invalid config.yaml: server.prot: Unexpected property` (CFG-3). A missing file now logs a warning ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- Only the CFG-2 environment variables are read, all with the `AGT_KNOWLEDGE_BASE_` prefix: `_SETUP_PASSWORD`,
  `_DB_PASSWORD`, `_CONFIG_FILE` (default `./config.yaml`), `_DATABASE_HOST`, `_SERVER_HOST` and `_STATIC_DIR`, plus
  `LOCAL_AUTH_SECRET` until member sessions change. The database
  name, user, port and TLS setting come from `database.*` in `config.yaml` ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- `server.trustProxy` also accepts a proxy IP or CIDR, or a list of them ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- Settings precedence (config file, then dashboard, then default) is computed in one place, `settingStates()`; a
  backup restore drops the restored dashboard settings whose keys `config.yaml` sets and lists them in its report ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).
- The server sends CORS headers only when the deprecated `server.frontendOrigin` is set; the site itself is
  same-origin ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)).

- Passwords are hashed with scrypt `N = 2^15, r = 8, p = 1` and NFKC-normalized input, stored as
  `scrypt$N$r$p$<salt>$<hash>`; a stored hash in any other format is rejected without calling scrypt, answers like a
  wrong password and is logged as an error (AUTH-2) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- The Admin username is stored as entered after trimming, 1–64 characters (AUTH-3) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- Sessions: the Admin cookie is `agt_knowledge_base_session` with `Path=/`, stored in `sessions` (renamed from
  `admin_sessions`); `session.secureCookie: auto` marks cookies `Secure` when a trusted proxy reports HTTPS (AUTH-8) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- One `onRequest` hook in `server/adminRoutes.ts` checks the CSRF header and the session cookies (AUTH-9, SEC-5) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- Every response carries the spec's Content-Security-Policy, `X-Frame-Options: DENY`, `X-Content-Type-Options`,
  `Referrer-Policy` and `Cross-Origin-Opener-Policy`; API and HTML responses are never cached (SEC-1..SEC-3) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- Rate limits use `@fastify/rate-limit` with per-route limits; a deprecated path shares its replacement's limit
  (SEC-7). New runtime dependency: `@fastify/rate-limit`, the plugin the spec requires ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- Markdown is rendered by one component, `src/components/Markdown.tsx`: raw HTML appears as text, only `http:`,
  `https:` and same-site URLs are kept, external links open in a new tab with `rel="noopener noreferrer"`, and
  external images load lazily without a referrer and show a fallback when they fail (SEC-12, SEC-13) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).

- Migration `0018_spec_storage`: the server merges orphaned tag IDs itself, so the last database function and the
  `pgcrypto` extension are gone; new rows get `crypto.randomUUID()` IDs from the server instead of column defaults,
  and incoming IDs must be UUIDv4 (DATA-6, DATA-11); `varchar(n)` columns are `text` with the same length checks;
  `articles.modified_at` is renamed `updated_at`, and `app_users` and both session tables gain `updated_at` (DATA-8) ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
- All SQL lives in `server/repository/` (SRV-4), except the backup code that Phase 6 replaces ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).
  The backup and operation-lock SQL is there too now ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- The `backup.*` limits follow CFG-5: `maxZipBytes` 1024 to 2 GiB (default 200 MiB), `maxUncompressedBytes` 1024 to
  8 GiB (default 1 GiB), `maxEntries` 1 to 100000 (default 10000). Values set before stay valid ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- Restore previews and reports have `formatVersion`, `schemaVersion` (`backup`, `current`) and `warnings`; a
  report's `preRestoreBackup` is `null` after a recovery restore. Archive problems answer `422 archive_rejected`
  (1.x `code` `INVALID_BACKUP`) instead of `400 invalid_backup` (API-6) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- The server refuses to start when `database.previewName` names the app's own database ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- The member routes moved from `server/handler.ts` to `server/memberRoutes.ts`, beside `adminRoutes.ts`, and the
  public reads into `app.ts` (REPO-1) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- `.env.example` documents the production `.env` (DEP-4), and `deploy/Caddyfile.example` proxies to `127.0.0.1:8081`
  and explains `server.trustProxy` for both installation methods (DEP-10) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- When a process loses its control connection, the requests it is serving answer `503 maintenance` at once: a data
  write rolls back instead of committing, and a download stops. A request's share of the activity lease lasts until
  its handler has finished, even when the client disconnects first, and the log retention job is admitted under the
  lease like a request (BAK-8, BAK-12) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).
- Accessibility fixes the axe checks found: the article cards' tag lists are labelled groups, the site link's and the
  sort button's accessible names contain their visible text (WCAG 2.5.3), and the admin settings' help text has
  enough contrast (A11Y-1). Focus returns to the editor's Save button when its review dialog closes (A11Y-2) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).
- Layout fixes: the admin tabs, the log tables and the article, history, editor and Tags pages fit 300 px, also with
  the 2× text size; long words wrap instead of widening the page (UI-12, A11Y-6) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).

### Deprecated

- The 1.x member page paths `/login`, `/tags`, `/articles/new`, `/articles/<id>`, `/articles/<id>/history` and
  `/articles/<id>/edit`, which now redirect (`301`) to their query-parameter addresses ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).

These keep working unchanged and are removed in 3.0.0 ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)):

- `POST /api/admin/backup/restore?action=preview|restore` with the raw ZIP body (use the multipart
  `POST /api/admin/restore`), and the `migrations` field of restore previews and reports (use `schemaVersion`) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).

- `GET /api/admin/setup/status`, `POST /api/admin/setup`, `POST /api/admin/auth/login`, `POST /api/admin/auth/logout`,
  `GET /api/admin/auth/session` and `PUT /api/admin/auth/password`: use `GET /api/setup/status`, `POST /api/setup`,
  `POST /api/admin/login`, `POST /api/admin/logout`, `GET /api/admin/session` and `POST /api/admin/password`.
- The `code` and `issues` properties of error bodies: use `error` and `fields`.
- The `page` and `pageSize` parameters of the article lists, and the `page`, `pageSize` and `totalPages` fields they
  return: use `limit`, `cursor` and `nextCursor`.

These keep working and are removed in 3.0.0; each one used logs a warning at startup ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)):

- The `config.yaml` keys `site.applicationName`, `site.applicationSubtitle`, `backup.maxBytes`,
  `adminSession.secureCookie` (renamed to `site.title`, `site.subtitle`, `backup.maxZipBytes`,
  `session.secureCookie`), `adminSession.ttlHours`, `rateLimits.adminLogin`, `rateLimits.adminPassword` and
  `server.frontendOrigin`.
- The environment variables `AGT_SETUP_PASSWORD`, `CONFIG_FILE`, `DB_PASSWORD` (renamed with
  the `AGT_KNOWLEDGE_BASE_` prefix), `DATABASE_URL`, `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DATABASE_SSL`
  (replaced by `database.*` in `config.yaml`) and `AUTH_MODE`.

These keep working unchanged and are removed in 3.0.0 ([#52](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/52)):

- `GET /api/settings`: use `GET /api/settings/public`.
- The `version` and `settings` fields of `GET`/`PUT /api/admin/settings` responses, and the 1.x fields of the
  `PUT` body: use `states` and `values`.


These keep working and are removed in 3.0.0:

- The `required` field of `GET /api/setup/status` (use `adminExists`) and the `setupPasswordSet` field of the Admin
  session (use `setupPasswordStillSet`) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- `server.frontendOrigin` now only marks session cookies `Secure` under `session.secureCookie: auto` when it is an
  `https://` origin ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- A number of proxy hops as `server.trustProxy` (the 1.x `trustProxy: 1` for the bundled Nginx): set the proxy's
  address instead (CFG-5) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).

### Removed

- The runtime dependencies `react-router-dom` and `lucide-react` (STACK-2, FE-7), the `VITE_API_URL` build variable
  (the API is always same-origin, FE-2), and `public/assets/agt-icon.png` (replaced by `/AgtOfficialLogo.webp`) ([#57](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/57)).
- The 1.x backup format (`database.json` with a table dump, `formatVersion: 2`) and the staging-schema restore
  (agreed in #48) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).
- The error codes `invalid_backup` and `pre_restore_backup_failed`, replaced by `422 archive_rejected` and
  `500 internal` ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).

- The public **API reference** page at `/api-docs` and its footer link; the API reference is now shown only to the
  Admin, in the admin panel (API-14) ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).
- The hand-written `docs/openapi.yaml` and `docs/openapi-admin.yaml`, replaced by `GET /api/openapi.json` ([#51](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/51)).

- Member bearer tokens: `POST /api/auth/login`, `GET /api/auth/session` and `LOCAL_AUTH_SECRET`, replaced by
  member cookie sessions (FE-3; VER-10's security exception) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- CORS headers and the `OPTIONS` answer for `server.frontendOrigin` (SEC-6) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- The `rehype-sanitize` dependency: Markdown never creates elements from raw HTML (SEC-12) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- The error codes `setup_disabled`, `setup_already_completed` and `invalid_current_password`, which no release had
  sent (the 1.x `code` values stay) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).

- The `migrate` Compose service, `scripts/migrate.ts`, `npm run db:migrate` and `MIGRATION_TARGET_ID` ([#54](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/54)).

- The `web` image and `nginx.conf`, the `api` and `postgres` Compose services, the `agt-postgres` and `agt-backups`
  volumes, `docker.env.example`, and the Compose variables `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_BIND_ADDRESS`,
  `POSTGRES_PORT`, `APP_BIND_ADDRESS` and `APP_PORT`; the database port is no longer published (DEP-2, DEP-3) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- `deploy/upgrade-database-role.sql`: the 1.x data is loaded into the new database as the app role instead ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- The member-recovery command `scripts/manage-local-user.ts`, `npm run build:scripts`, and its variables
  `AGT_KNOWLEDGE_BASE_LOCAL_USER_PASSWORD` and `LOCAL_USER_PASSWORD`: the Admin creates, resets and reactivates
  member accounts in the admin panel (REPO-1) ([#59](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/59)).
- The Vitest + jsdom component tests and the dev dependencies `vitest`, `jsdom` and `@testing-library/*`, replaced by
  the browser tests; UI logic that needs no DOM moved to `src/lib/markdown.ts` and `src/lib/tags.ts`, tested with
  `node:test` (STACK-1, TEST-1, TEST-3) ([#60](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/60)).

### Security

- A restore can only run the parts of a dump that the BAK-3 allowlist keeps (tables, data, sequences, defaults,
  constraints and indexes of the app's tables); functions, triggers, views, extensions, permissions and other
  schemas reject the archive. The dump is restored into a separate preview database first, and the backup tools get
  the database password only through `PGPASSWORD` (BAK-3, BAK-6) ([#55](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/55)).

- Member sessions are `HttpOnly` cookies that page scripts cannot read, and every member write needs the CSRF
  header (FE-3, SEC-5) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- A strict Content-Security-Policy, no CORS, and loopback-only defaults for the server and the Compose web port
  (SEC-1, SEC-4, SEC-6) ([#53](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/53)).
- Updated `zod` and the `dompurify` dependency of `html2pdf.js` to versions without known vulnerabilities
  ([#50](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/50)).

## [1.0.0] - 2026-11-14

The first release recorded in this file: the self-hosted application before the work to comply with the AGT Web
Application Specification v6.0.0 ([#48](https://github.com/agtdarkshadow04/agt_knowledge_base/issues/48)).

### Added

- Knowledge base with server-paginated browsing, search, tags, sorting, safe Markdown rendering, linked tables of
  contents, revision history with comparison of the five most recent revisions, and PDF export.
- Member accounts with the Editor and Moderator roles. Moderators control protection, pinning, verification,
  restoration, deletion, tags and the restricted visibility levels.
- Legacy (`Public`, `Internal`, `Admin`) and AGT-standard (`0`–`5`) article visibility levels.
- Optimistic concurrency: updates, restores and deletes that carry an outdated article version are refused with
  `409` instead of overwriting another member's edit.
- Self-hosting with Docker Compose (Nginx, Node.js API and PostgreSQL), with no cloud account or external service
  ([#32](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/32)).
- A separate installation Admin account at `/admin`, created on first run with `AGT_SETUP_PASSWORD`, that manages
  member accounts, dashboard settings, statistics and backups; `config.yaml` for non-secret settings, which always
  wins over the dashboard; backup download, preview and restore
  ([#45](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/45)).
- API documentation: an OpenAPI description of the public, member and admin routes, an API guide, and in-app API
  pages ([#47](https://github.com/agtdarkshadow04/agt_knowledge_base/pull/47)).
