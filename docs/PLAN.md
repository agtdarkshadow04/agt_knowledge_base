# Plan: AGT Knowledge Base 3.1.0 and 4.0.0

Status: **proposed**, for review before the tracking issues are opened. Planned 2026-12-07 with the maintainer.

The 3.x line is for **improvements and loose ends**, not large features: less visual clutter, the uploaded-file
management of spec 8.0.0, and the removals that 3.0.0 deprecated. Each item below is a PR of its own (WF-3) that
cites its rule IDs (WF-2) and, when it ships changes, adds entries under `## [3.1.0] - Unreleased` (or `[4.0.0]`) in
`CHANGELOG.md` (VER-8, VER-9). Rule IDs refer to the spec version the KB is on when the PR lands: v7.1.0 until
step 1 of 3.1.0, v8.0.0 after it.

## Release shape

| Release | Content | Why |
| --- | --- | --- |
| **3.1.0** (minor) | Spec 8.0.0, thumbnails, the UX items, the editor fixes (#120, #121, #122, #124), article feedback (#88), member routes under `/api/member/` | All additive (VER-4). Its *Deprecated* section also lists, again, everything 3.0.0 deprecated |
| **4.0.0** (major) | The removals, then comments on articles (#89) and saved drafts (#123) | VER-10 lets a major remove an item only after an earlier **minor** release listed it as deprecated. 3.0.0 is a major, so it does not count: 4.0.0 must come after 3.1.0. The two features are additive, but each still has open design points, and 3.1.0 is the only minor before 4.0.0: in 3.1.0 they would delay the deprecations, and so 4.0.0 too |

There is no 3.2.0: every 3.x item is in 3.1.0 or 4.0.0 (decided 2026-12-27).

## Decisions (2026-12-07)

| Decision | What follows |
| --- | --- |
| **UX work in 3.1.0, removals alone in 4.0.0** | 4.0.0 stays small and is easy to review and upgrade to |
| **Move to spec 8.0.0 in 3.1.0, before thumbnails** | Thumbnails become one more upload use (UPL-2) instead of being built on the current Markdown-matching check and rebuilt later |
| **Article actions stay visible, labelled buttons** | No overflow menus and no actions hidden behind links. Clutter is reduced by grouping and shorter labels, not by hiding |
| **No actions below the article** | Every action stays in the article header, on every screen size |
| **Tag filter stays visible** | Members browse by tag; only the rarer filters collapse |
| **Thumbnails on cards only** | Not on the article page. Chosen explicitly by the editor; no first-image fallback |
| **#88: "Was this helpful? Yes / No"** (option b) | It finds articles that need work. The question ends the article; the counts are on a Moderators-only **Feedback** page, built like Tags |
| ~~**#89 moves to 3.2.0**~~ | Replaced on 2026-12-27: #89 is in 4.0.0 |
| **Header buttons get visible labels on wide screens** | Icon-only, with their `aria-label`, on narrow screens as now |
| **The site header stops sticking on short screens** | `max-height: 500px`, i.e. phones in landscape |
| **Member-only routes move under `/api/member/` in 3.1.0** (MEM-6) | 3.1.0 is the only minor release before 4.0.0, so it is the only chance to deprecate the old paths for 4.0.0 to remove (VER-10). Otherwise they would stay until 5.0.0 |

## Decisions (2026-12-27)

| Decision | What follows |
| --- | --- |
| **No 3.2.0; 3.x does not fold into 4.0.0** | 3.1.0 ships as planned, then 4.0.0. Every 3.x item is in one of them |
| **The editor fixes (#120, #121, #122, #124) in 3.1.0** | Fixes and small changes members meet every day, all additive: step 3b |
| **Comments (#89) and saved drafts (#123) in 4.0.0** | Additive features with open design points; 4.0.0 removes first, then adds them, each a PR of its own |
| **SEC-9 field code (open question 1): `not_allowed`, with `image_unavailable` as a deprecated reason** | 3.1.0 sends field code `not_allowed` with `params.reason: 'image_unavailable'` and lists the old code under *Deprecated*; 4.0.0 drops the reason |

## 3.1.0

### Step 1: spec 8.0.0 (uploaded files, §7.4)

Spec 8.0.0 adds §7.4 *Uploaded files* (UPL-1..UPL-8) and changes SEC-9, MEM-5, API-6, API-11, CFG-5, CFG-6, CFG-10,
MEM-8, UI-8, DOC-1 and TEST-4/TEST-6. The KB already checks uploads by magic bytes, expires pending uploads after
24 hours and limits reads to the readers of an article version that shows them (#74); what it lacks:

| Rule | KB today | Change |
| --- | --- | --- |
| UPL-1 | `article_images` has `uploaded_by` (NOT NULL) and `article_id` | Add `uploader_type` and `unused_since`; `uploaded_by` becomes nullable and is emptied when the member is deleted |
| UPL-2 | Uses are found at read time by matching image URLs in article and revision Markdown (`findVisible()`, `references()`) | A uses table (`upload_uses`: upload, target type, target ID) for articles and every kept revision, found by the server and written in the save's transaction; the migration fills it from stored content. `findVisible()` and `checkReferences()` read it. SEC-9's read rule changes too: an upload's uploader, if a member, may always read it, not only while it is unattached (today an Editor gets `404` for their own image once a Moderator raises its article above their level); My images (UPL-5) relies on it. A save that shows an upload that does not exist (one deleted in the meantime, for example by the expiry job) must be refused too; today `checkReferences()` leaves unknown IDs alone and the save succeeds with a broken image. An address an earlier version of the same article already showed stays allowed, since deleting an image keeps the text that shows it (UPL-4) |
| UPL-3 | Pending uploads expire after 24 hours; a save deletes the article's images nothing references | One rule: a data-write job, run at startup and then hourly (as LOG-15), deletes uploads unused for more than 24 hours, with the condition in the `DELETE` itself (BAK-12), files after the commit, one `uploads` server log entry per run |
| UPL-4 | No admin view of uploads | Admin **Images** tab (after the content tabs, before Members, UI-8) and `GET /api/admin/images`, `…/summary`, `…/{id}/file`, `DELETE …/{id}`, `POST …/cleanup` |
| UPL-5 | No member view | **My images** page (`?page=images`), linked from the account menu (MEM-8); `GET`/`DELETE /api/member/images`; the dashboard setting `uploads.membersManage` (default `true`, a new `settings` `CHECK` entry); `409 image_in_use`, `403 member_images_closed` |
| SEC-9 | A save may only show the member's own pending uploads or the article's own images; otherwise field code `image_unavailable` | The stricter rule stays (the spec allows it). The field code must become `not_allowed`: see *Open questions* |
| MEM-5, API-11 | The image route is `auth: 'memberOptional'` | Renamed `auth: 'viewer'`, with `security: [{}, { memberSessionCookie: [] }]` |
| UPL-4 | Deleting an image would leave broken images | `Markdown.tsx` shows a missing image as its alt text, not a broken-image icon. Stored Markdown is never rewritten |
| UPL-6..UPL-8, DOC-1 | n/a | Audit details (ID, type, size, use count); README's content-safety section (deleted images stay in older backups; what a take-down needs); upgrade notes (unused uploads are deleted 24 hours after the upgrade) |

PRs, in order:

1. **Move the pinned copy to `v8.1.0`** (SPEC-3), alone. (8.1.0, released 2026-12-08, only adds optional features
   the KB does not offer, so one move covers both.) Add one `AGENTS.md` deviation row per unmet rule above,
   marked *To fix (3.1.0)*; each following PR deletes or narrows its rows.
2. **Data model and expiry:** the migration (UPL-1, UPL-2, UPL-8; `upload_uses` into `EXPECTED_TABLES`, BAK-3),
   reads through the uses table, the uploader's own reads (SEC-9), the UPL-3 job, `viewer` mode, the missing-image
   fallback. Regression tests for visibility and references (`SECURITY.md`): each security level, revisions, a
   raised visibility (the uploader still reads their image, other readers below the new level get `404`), a deleted
   article, two concurrent writes (real PostgreSQL), a restore of a 3.0.0 backup.
3. **Admin Images tab** (UPL-4, UPL-6). Done.
4. **My images** and `uploads.membersManage` (UPL-5, MEM-8, CFG-10). Done.
5. **Docs and checks** (DOC-1, UPL-7, UPL-8, TEST-4, §23): README *Content safety* and *Backup & restore*, the 3.1.0
   upgrade notes, the uploaded-files checklist in `docs/RELEASING.md`, and the remaining TEST-4 tests. Done.
6. **SEC-9 field code** (`not_allowed` with the deprecated reason, open question 1). Done.

### Step 2: article thumbnails (done)

- **Data:** `articles.thumbnail_image_id` and the same column on `article_revisions`, so history, restores and
  the revision diff cover it. A thumbnail is a use (UPL-2) of its article and of each revision that names it.
  *Changed while building it:* deleting the image leaves the ID in the columns, as it leaves a deleted image's
  path in Markdown (UPL-4), and responses read it as `thumbnail: null`; the article's `version` stays. A foreign
  key with `ON DELETE SET NULL` would have locked article rows after the image row, the reverse of a save's order
  (article, then images), so a delete and a save could deadlock, and a save racing the expiry job would fail with a
  foreign-key error instead of `not_allowed`. Changing the `version` would need a revision that no member made.
  A stale editor that sends the deleted ID is accepted (an earlier version named it) and shows no thumbnail.
  Restoring a revision whose thumbnail is gone gives the article none.
- **Rules:** the same reference check as images in content (SEC-9; the KB's stricter rule). Readable by whoever may
  read the article, through the existing image route.
- **API:** `thumbnail` (image URL or `null`) in member and public article responses, `thumbnailImageId` in the
  create and update bodies (additive, VER-4); left out, an update keeps the current thumbnail, so a 3.0.0 client
  never removes one.
- **Editor:** a **Thumbnail** field below the tags and visibility: **Choose from this article's images**, **Upload**, **Remove**.
  The browser crops and scales the image to a fixed size (e.g. 640×360 WebP) with `<canvas>` before uploading; the
  server checks it like any image (SEC-9) and makes no thumbnails itself (STACK-1).
- **Cards:** decorative (`alt=""`; the title link names the article), `loading="lazy"`, fixed `width`/`height` so
  nothing shifts. Beside the title on wide screens, above it on phones. No placeholder for articles without one.

### Step 3: user experience (in parallel with steps 1 and 2)

**Article page: action buttons (done).** Before, one row held up to nine buttons of equal weight: Share, Download Markdown
source, Download PDF, Revision history, Edit, Pin/Unpin, Verify/Unverify, Protect/Unprotect, Delete.

- Labelled groups (`role="group"`, `aria-labelledby` a small eyebrow heading), every button still visible:
  - **Article:** Share, Revision history, then **Edit article** (primary).
  - **Download** (when the reader's preference offers downloads): **Markdown** and **PDF**. A group of its own,
    so its heading names what the short labels do.
  - **Moderation** (Moderators only): **Pinned**, **Verified**, **Protected** as toggle buttons with a fixed label
    and `aria-pressed` (the pressed style does not rely on colour alone), then **Delete** (danger, on its own at the
    end, with its confirmation dialog).
- At ≤520 px each group is an equal-width two-column grid of full-size buttons (≥2.75rem targets), not a ragged wrap.
- The status chips (Public, Verified, Pinned, Protected) stay: readers need them.

**Article page: header (done).**

- The four audit fields (created by, created, last edited by, last modified) become one muted line, keeping the
  `<time>` elements. Today they take a row of four columns, or four rows on a phone.
- The status chips and the tags share one row under the title.

**Article page: Contents box (done).** One **Contents** toggle button (`aria-expanded`, `aria-controls`) in the box's
heading, in every layout:

| Layout | Expanded | Collapsed | Default |
| --- | --- | --- | --- |
| Stacked (≤48rem, portrait phones) | The list above the article, as now | Only the button | Collapsed |
| Sidebar (wider, landscape phones included) | The sticky sidebar | A narrow strip with the button; the article takes the full width | Expanded, but collapsed on short screens (`max-height: 500px`) |

The sidebar choice is remembered in `src/lib/preferences.ts` (FE-3). Focus stays on the toggle. The PDF is unaffected.

**Short screens (done).** At `max-height: 500px` the site header scrolls away instead of sticking. In the same media query:
`scroll-margin-top` of the title and headings (#78, #85) drops to a small margin, the Contents sidebar sticks at the
top, and the editor's pinned toolbar (#80) pins to the top of the screen.

**Front page filters (done).** Search, **Tag** and **Sort** stay visible. Visibility, pinned, protection and verification
move into a native `<details>` whose summary reads **Filters (n)** with the number of active filters; it opens by
itself when one is set, and **Clear filters** sits at the end of its fields (as `LogSearch.tsx` in the HTF Operations Log).

**Site header (done).** Browse, New article, Tags and Settings show their labels on wide screens (*changed while
building it:* no fixed breakpoint; the header measures whether the labels fit on one line, as the longest locale needs
about 78rem at 1× text and media queries ignore the text size, so labels never make it wrap) and stay icon buttons with `aria-label`s on narrow ones. The
separate **Sign out** icon goes: Sign out is in the account dialog (MEM-8).

### Step 3b: editor fixes

- **#124 Underline** (done): the visual editor offers **Bold** and **Italic** only
  (`<BoldItalicUnderlineToggles options={['Bold', 'Italic']} />`). Markdown has no underline, and the `<u>` tags
  MDXEditor wrote are shown as text (SEC-12). Stored articles are not rewritten.
- **#121 Error context** (done): content refused for raw HTML, JSX or an MDX `import`/`export` gets its own field code
  (`html_not_allowed`, `mdx_not_allowed`) with `params` naming the first offending tag or statement and its line,
  instead of the generic `invalid_format`; the editor says what to remove and where. Additive (new field codes and
  params), in all 10 locales.
- **#120 Save feedback** (done): the server's field errors appear on their fields: today `confirmSave()` shows only
  "Some fields need attention." for a refused save, and never says which field or why (the "not in the right format"
  of #120 came from the browser's own check). A refused save shows an error summary at the top of the editor
  (focused, so it is read out and scrolled to), listing each error with a link to its field, next to the field errors; a browser test
  saves another member's image and sees SEC-9's text from `params.reason`; a successful save announces itself in the
  status region before the article opens. The Save button shows that it is busy and never fails silently.
- **#122 Markdown guide** (done): the toolbar's guide opens in an in-app **Markdown guide** dialog (A11Y-2) instead of an
  external page, so following it can never leave the editor (on Android Chrome the external link opened in the same
  tab and the edits were lost). It covers what the renderer shows (SEC-12), works offline, and has a link to the full
  guide for reading after saving.

### Step 4: article feedback (#88, option b) (done)

- **Question:** "Was this helpful?" at the end of the article, next to **Back to top**: **Yes** and **No** buttons
  with `aria-pressed`. Members only (no anonymous writes, §11); a member's answer can be changed or taken back.
- **Data and routes:** `article_votes` (article, member, value, `created_at`, `updated_at`; one row per member and
  article; in `EXPECTED_TABLES`), `PUT`/`DELETE /api/member/articles/{id}/vote` (`auth: 'member'`, `writesData`,
  CSRF; under `/api/member/` as MEM-6 requires), a `rateLimits` bucket. A member answers only for articles they can read.
- **Feedback page** (`?view=feedback`, the app's query parameter for pages) and `GET /api/member/feedback` (paged, API-8), Moderators only (the API
  answers `403` to others), opened from a header button next to Tags, which this step adds (labelled on wide screens
  like the others): articles the Moderator can read with their Yes and No counts, most No first, paged (API-8),
  each linking to its article. Counts appear nowhere else, and voters are never shown.
- **Audit:** the entry targets the article; its summary has the field name `value`, as every write's does, never the
  answer (LOG-14).
- **Reading one's own answer:** `GET /api/member/articles/{id}/vote`, so the buttons show it; the article responses
  stay as they are.
- **Deletion:** deleting an article deletes its votes, and deleting a member deletes theirs (`ON DELETE CASCADE`), so
  the member delete never fails on them and counts never include votes from no one. Both have tests.
- Strings in all 10 locales. Details in #88.

### Step 5: member routes under `/api/member/` (MEM-6) (done)

Spec MEM-6: "Member routes live under `/api/member/`". These member-only routes are outside it today; each gets a new
path under `/api/member/` that behaves exactly the same, and the old path stays as a `replacedBy` entry, marked
`deprecated: true` in OpenAPI and listed under *Deprecated* (VER-10), until 4.0.0:

| Old path | New path |
| --- | --- |
| `POST /api/articles` | `POST /api/member/articles` |
| `PUT`, `DELETE /api/articles/{id}` | `PUT`, `DELETE /api/member/articles/{id}` |
| `POST /api/articles/{id}/revisions/{version}/restore` | `POST /api/member/articles/{id}/revisions/{version}/restore` |
| `POST /api/articles/{id}/protection`, `/pinning`, `/verification` | `POST /api/member/articles/{id}/protection`, `/pinning`, `/verification` |
| `DELETE /api/articles/{id}/orphan-tags/{tagId}` | `DELETE /api/member/articles/{id}/orphan-tags/{tagId}` |
| `POST /api/images` | `POST /api/member/images` (next to UPL-5's `GET`) |
| `POST /api/tags`, `GET /api/tags/orphans`, `PUT`, `DELETE /api/tags/{tagId}` | `POST /api/member/tags`, `GET /api/member/tags/orphans`, `PUT`, `DELETE /api/member/tags/{tagId}` |

- The already deprecated `PATCH` flag routes and `GET /api/articles/{id}/revisions` name the new paths in their
  `replacedBy`; they go in 4.0.0 as planned.
- Public reads (`GET /api/articles`, `GET /api/articles/{id}`, `GET /api/tags`, `GET /api/images/{id}` with
  `auth: 'viewer'`) stay where they are: they are not member routes.
- The member UI (`src/lib/memberApi.ts`) switches to the new paths in the same PR. `routes.test.ts` checks that every
  `auth: 'member'` route outside `/api/member/` has a `replacedBy`, so a new one cannot slip in.
- One PR, after step 1's spec move (which adds a deviation row for MEM-6 that this PR narrows to *To fix (4.0.0)*).
  Steps 1, 2 and 4 add their new routes under `/api/member/` from the start.

### Step 6: release

- *Deprecated* in `CHANGELOG.md` lists again, with replacements and "removed in 4.0.0": the 2.x
  `/api/admin/users` routes, `sub`, the `PATCH …/protection`, `/pinning`, `/verification` routes,
  `GET /api/articles/{id}/revisions`, `createdBy`/`modifiedBy` in public article responses, and the old paths of
  step 5 (VER-10).
- `docs/RELEASING.md`: TEST-6 to TEST-9, upgrading from 3.0.0 with uploaded images (used and unused) in the sample
  data; upgrade notes (UPL-8: unused uploads deleted 24 hours after the upgrade, back up first to keep them).

## 4.0.0

First the removals that 3.1.0 lists as deprecated, closing the last *To fix* row of `AGENTS.md`:

- the 2.x `/api/admin/users` routes (their MEM-7 replacements are `/api/admin/members`) and `sub` beside `id`;
- `PATCH /api/articles/{id}/protection`, `/pinning`, `/verification` (replaced by `POST`, API-2);
- `GET /api/articles/{id}/revisions` (replaced by the paged `GET /api/member/articles/{id}/revisions`, API-8);
- `createdBy`/`modifiedBy` in public article responses (API-3);
- the member-only routes outside `/api/member/` that step 5 replaced (MEM-6);
- their `replacedBy` route entries, `legacyCode`s that end with them, tests, OpenAPI entries and `docs/API.md`
  sections; upgrade notes with every removal and its replacement;
- `params.reason: 'image_unavailable'` beside SEC-9's `not_allowed`.

Then two features, each a PR of its own, once its open points are settled on its issue:

- **Comments on articles (#89).** The nine design points on the issue come first. If comments may show images, each
  comment is an upload use (UPL-2) with the same reference check as articles (SEC-9).
- **Saved drafts (#123).** Proposed: server-side drafts, private to their author, under `/api/member/drafts`. A draft
  is an upload use (UPL-2, as spec TEST-4 counts drafts), so its images do not expire after 24 hours; a draft kept
  only in browser storage could not hold them, and would be lost with the browser. Drafts are in backups.

## Open questions

1. ~~**SEC-9 field code.**~~ Decided 2026-12-27: `not_allowed` with a deprecated `params.reason` (see *Decisions*).
2. **Header breakpoint for labels:** settled during step 3 by measuring at 2× text.

## Tests (every step)

- Server: `node:test` for every new route (authorization, CSRF, validation, paging, audit), the migrations
  (`db.test.ts`), the BAK-3 allowlist, and the visibility rules (`visibility-levels.test.ts` style).
- Browser (`tests/e2e/`): every changed page at the UI-12 widths, at 2× text and at a landscape phone size (e.g.
  844×390); axe WCAG 2.2 AA on the Images tab, My images, the Feedback page and the new dialogs; keyboard use of
  the toggles, the Contents button and the Filters box.
- `npm run check` and `npm run test:e2e` before each PR.
