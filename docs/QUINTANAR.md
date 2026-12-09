# QuintanarMotion editor

A self-hosted, multi-user video editor built on Remotion. One PC (the host) stores every composition and renders them. Anyone with the address and password can open a composition in a browser or point an AI (Claude, Codex, Gemini, ...) at it over MCP, from anywhere. Several people can edit the same composition at once; overlapping edits become conflicts that someone resolves.

Code lives in `quintanar/` (outside the Remotion workspace globs; it installs the published Remotion packages pinned to the same version as this snapshot, 4.0.549). The shared contract is `quintanar/src/shared/types.ts`.

## Run

```sh
cd quintanar
npm install
npm start            # builds the web app, then serves on 0.0.0.0:4319
```

Config: `%USERPROFILE%\QuintanarMotion\config.json` (created on first start, never in the repo):

```json
{"port": 4319, "password": "<set me>", "dataDir": "<USERPROFILE>\\QuintanarMotion\\cloud"}
```

Env `QM_PASSWORD`, `QM_PORT`, `QM_DATA_DIR` override it; `QM_HOST` overrides the bind address and `QM_CONFIG` the config file path (handy for test runs). Optional config key `renderConcurrency` (1-4, default 1).

## Layout

```
quintanar/
  package.json
  src/shared/      types.ts (contract), doc.ts (apply ops, detect conflicts; pure, no I/O)
  src/server/      HTTP server, auth, storage + git, SSE, MCP, render queue, bundles
  src/remotion/    Remotion entry: registerRoot -> composition 'Quintanar' that draws a CompositionDoc
  src/web/         Browser app (React + @remotion/player), bundled with esbuild into dist/web
  skill/SKILL.md   Skill text for AIs (also served at /skill.md)
```

## Storage ("cloud save")

Each composition is a folder `<dataDir>/<slug>/`, which is its own git repo:

```
composition.json   the CompositionDoc
comments.json      Comment[]
conflicts.json     open Conflict[]
assets/            uploaded media, referenced as 'asset:<file name>'
renders/           finished MP4s (git-ignored inside the composition repo)
```

Every accepted edit batch = one git commit, author = the editor's name (`Name <name@quintanar>`), message = the edit's message. Comments and conflict changes are committed too. History and restore read from git. These repos never leave the host PC.

"Save locally" = a `.qmotion` bundle (zip: composition.json, comments.json, assets/) downloaded to whatever device. "Open local" = open a `.qmotion` in the browser editor without uploading (local mode: no collaboration; save back to the device, or "Save to cloud" uploads it as a cloud composition).

## Revisions and conflicts

The server holds, per composition, `rev` (integer, +1 per accepted batch) and a `pathRevs` table: for every path changed, the rev and author of its last change (persisted in `<slug>/.qmotion-state.json`, git-ignored; if it is missing, `pathRevs` starts empty and `rev` = the repo's commit count).

An `EditRequest` carries `baseRev`, the rev the editor last read. Each op touches a path (`add`/`remove` touch `['items', id]`; `move` touches nothing for conflict purposes):

- An op **conflicts** when some recorded path P overlaps the op's path (one is a prefix of the other), P's rev > baseRev, and P's author is not this editor.
- Non-conflicting ops are applied in order; conflicting ops are held back as `Conflict` records (current value + author vs proposed value + author) and the result lists them.
- `move` is re-applied against the current order (clamped index); never a conflict.
- Edits to an item someone else removed after baseRev are conflicts (path overlap with `['items', id]`).
- Resolving a conflict: `current` (drop the proposal), `proposed` (apply its op now), or `value` (set a custom value at the path; `null` deletes it). Resolution is an accepted edit by the resolver (committed; `rev` only moves when the doc changes).
- Within one batch, a later op whose path overlaps an op already held back is held back too, so a `proposed` resolution never replays out of order.
- `order` cannot be `set` directly (use `move`); `slug` and `schema` are fixed. Missing values in conflicts are `null`.
- Rev only increases when the doc actually changes. A batch whose ops were all held back still commits `conflicts.json`.
- Every accepted batch is validated (the doc must still match the schema: items in `order` exist, every item has id/type/from/durationInFrames/layout). An invalid batch is rejected whole with an error message that tells the AI what was wrong.

## Auth and identity

- Password from config. Accepted as `Authorization: Bearer <password>`, the `qm_session` cookie (set by `POST /api/login {password, name}`), or a `key=<password>` query parameter (for clients that cannot send headers).
- Name: from the session cookie, the `X-Quintanar-User` header, or the `user=<name>` query parameter. Required for edits; `anonymous` is rejected for edits with a message saying how to pass a name.
- `/skill.md`, `/setup.txt`, `/health` and the login page need no password and contain no secrets.

## HTTP API

| Method + path | What |
|---|---|
| `GET /` , `GET /:slug` | Browser app. When the request does not accept `text/html` (an AI fetching the link), `/:slug` returns plain-text instructions: what this is and how to connect over MCP for that composition. |
| `GET /skill.md` | Skill text |
| `GET /health` | `{ok:true, version}` |
| `POST /api/login` | `{password, name}` -> cookie |
| `GET /api/compositions` | `CompositionSummary[]` |
| `POST /api/compositions` | create `{slug, title?, width?, height?, fps?, durationInFrames?}` (defaults 1920x1080, 30 fps, 300 frames, background #000) |
| `DELETE /api/c/:slug` | delete (moves the folder to `<dataDir>/.trash/`) |
| `GET /api/c/:slug` | `{doc, rev}` |
| `POST /api/c/:slug/ops` | `EditRequest` -> `EditResult` |
| `GET /api/c/:slug/events` | SSE stream of `ServerEvent`; first sends the current doc, conflicts, comments, presence |
| `GET /api/c/:slug/history` | `HistoryEntry[]` (newest first, max 200) |
| `GET /api/c/:slug/history/:commit` | doc at that commit |
| `POST /api/c/:slug/restore` | `{commit}` -> doc of that commit becomes the new doc (one accepted edit) |
| `GET/POST /api/c/:slug/comments` | list / add `{text, itemId?, frame?}` |
| `POST /api/c/:slug/comments/:id/reply` , `/resolve` | |
| `GET /api/c/:slug/conflicts` , `POST .../conflicts/:id/resolve` | `{choice: 'current'|'proposed'|'value', value?}` |
| `GET /api/c/:slug/assets` , `POST /api/c/:slug/assets?name=<file>` | list / upload (raw body) |
| `GET /c/:slug/assets/:file` | serve an asset (auth required) |
| `GET /api/c/:slug/still?frame=N` | PNG of one frame |
| `POST /api/c/:slug/render` | queue an MP4 render -> `RenderJob` |
| `GET /api/renders` , `GET /c/:slug/renders/:file` | jobs / download |
| `GET /api/c/:slug/export` | `.qmotion` download |
| `POST /api/import?slug=<slug>&overwrite=0` | upload a `.qmotion` as a cloud composition |
| `POST /api/logout` , `GET /api/me` | clear the cookie / `SessionInfo {name, authenticated}` (no password needed) |
| `GET /setup.txt` | plain-text connect lines for all compositions |

Errors are JSON `{error: "<readable message>"}` with 400 (bad input / rejected batch), 401 (no or wrong password), 403 (edit without a name), 404, 409 (slug exists), 413, 503 (renderer missing). SSE events are unnamed: `data: <ServerEvent JSON>\n\n`, plus `: ping` comments every 20 s. The first events are `doc` (author and message empty), `conflicts`, `comments`, then `presence` (sent again to everyone whenever a viewer joins or leaves). Presence names come from the same name sources as edits (`anonymous` when none).

## MCP

Streamable HTTP MCP at `/mcp` (all compositions) and `/:slug/mcp` (tools default to that composition). Same auth; name via `user=` or header.

Tools: `list_compositions`, `create_composition`, `get_composition` (doc + rev + open conflicts + unresolved comments + a short schema reminder), `edit_composition` (EditRequest; the reply states rev, applied ops, conflicts, and what to do about conflicts), `preview_frame` (returns a PNG image), `render_video`, `render_status`, `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`, `list_conflicts`, `resolve_conflict`, `history`, `restore_version`, `list_assets`, `upload_asset` (from a URL or base64), `export_link` (download URL for the `.qmotion`), `import_composition` (from a URL or base64).

The setup panel in the browser and `/:slug` plain-text page give copy-paste lines:

```sh
claude mcp add --transport http quintanar-<slug> "http://<host>:4319/<slug>/mcp?user=<Name>" --header "Authorization: Bearer <password>"
codex mcp add quintanar-<slug> --url "http://<host>:4319/<slug>/mcp?user=<Name>&key=<password>"
gemini mcp add --transport http quintanar-<slug> "http://<host>:4319/<slug>/mcp?user=<Name>" -H "Authorization: Bearer <password>"
```

claude.ai web connectors need HTTPS, so they cannot use the raw IP address; the CLIs and desktop apps can.

## Rendering

`@remotion/bundler` bundles `src/remotion/index.ts` on first use (a still or render) and caches it; it rebundles when a file under `src/remotion/` or `src/shared/` changes. Renders and stills use `@remotion/renderer` with one shared headless browser and input props `{doc, assetBase}`. `assetBase` is `http://127.0.0.1:<port>/r/<token>/c/<slug>/assets`, where `<token>` is random per server start, so the password never goes into the browser and `${assetBase}/<name>` stays a plain URL. That route has CORS and Range support. One render at a time (queue), `concurrency` from config. Progress goes out as `render` events. Stills are cached per (rev, frame, scale). Render jobs live in memory; the MP4 files stay in `renders/`.
