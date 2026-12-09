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

Env `QM_PASSWORD`, `QM_PORT`, `QM_DATA_DIR` override it; `QM_HOST` overrides the bind address and `QM_CONFIG` the config file path (handy for test runs). Optional config keys: `renderConcurrency` (1-4, default 1), `comfyUrl` (ComfyUI HTTP API, default `http://127.0.0.1:8188`, env `QM_COMFY_URL`), `blenderPort` (blender-mcp addon socket on localhost, default 9876, env `QM_BLENDER_PORT`).

Host requirements beyond Node: `git`, and `ffmpeg` + `ffprobe` on PATH (env `QM_FFMPEG` / `QM_FFPROBE` override the binaries) for the upload pipeline and loudness normalization. Without ffmpeg everything else works; assets show status `unavailable` and renders are not normalized. ComfyUI and Blender are optional and never installed or started by QuintanarMotion.

## Layout

```
quintanar/
  package.json
  src/shared/      types.ts (contract), doc.ts (apply ops, detect conflicts; pure, no I/O)
  src/server/      HTTP server, auth, storage + git, SSE, MCP, render queue, bundles
                   text.ts       the live AI guide, MCP instructions + tool descriptions, setup pages (single source)
                   media.ts      FFmpeg upload pipeline (meta, proxy, thumbs, wave); ffmpeg.ts wraps the binaries
                   bridges.ts    ComfyUI + Blender bridges and their jobs
                   installers.ts serves the AI client installers and the stub skill
  src/remotion/    Remotion entry: registerRoot -> composition 'Quintanar' that draws a CompositionDoc
  src/web/         Browser app (React + @remotion/player), bundled with esbuild into dist/web
  skill/           templates the installers use: install.ps1, install.sh, SKILL.md (the stub skill)
  workflows/       ComfyUI workflow templates (API format + a "_quintanar" header)
```

## Storage ("cloud save")

Each composition is a folder `<dataDir>/<slug>/`, which is its own git repo:

```
composition.json   the CompositionDoc
comments.json      Comment[]
conflicts.json     open Conflict[]
assets/            uploaded media, referenced as 'asset:<file name>'
assets/.meta/      derived by the FFmpeg pipeline (each dot-folder has a .gitignore of '*': never committed, never exported)
assets/.proxy/  assets/.thumbs/  assets/.wave/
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
- `/skill.md`, `/skill-stub.md`, `/setup.txt`, `/install.ps1`, `/install.sh`, `/client-version`, `/health` and the login page need no password and contain no secrets (an installer only contains a password when the caller put `key=` in its own URL).

## HTTP API

| Method + path | What |
|---|---|
| `GET /` , `GET /:slug` | Browser app. When the request does not accept `text/html` (an AI fetching the link), `/:slug` returns plain-text instructions: what this is and how to connect over MCP for that composition. |
| `GET /skill.md` | The full live AI guide (markdown, same text as the `get_guide` MCP tool) |
| `GET /skill-stub.md` | The stub skill the installers write (points the AI at `get_guide`) |
| `GET /install.ps1?user=&key=&dry=1` , `GET /install.sh?...` | AI client installers (see "AI client setup"); `user`, `key`, `dry` are optional and baked in |
| `GET /client-version` | `ClientVersionInfo {appVersion, installerVersion, guideVersion, install:{windows, unix}}` (one-liners with `<YourName>`) |
| `GET /api/check` | 200 `{ok:true, name}` with a valid password (name from `user=`/header), else 401. Used by the installers |
| `GET /api/bridges` | `BridgesInfo {comfy: ComfyStatus, blender: BlenderStatus}` (auth) |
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
| `GET /api/c/:slug/assets` , `POST /api/c/:slug/assets?name=<file>` | list (`AssetEntry[]`, a superset of `AssetInfo`) / upload (raw body; processing starts in the background) |
| `GET /c/:slug/assets/:file` | serve an asset (auth required) |
| `GET /c/:slug/assets/.<meta\|proxy\|thumbs\|wave>/<asset name><.json\|.mp4\|.jpg\|.json>` | derived files (auth required); use the urls in `AssetEntry` |
| `GET /api/c/:slug/still?frame=N` | PNG of one frame |
| `POST /api/c/:slug/render` | body `{normalize?: boolean}` (optional, default true) -> queue an MP4 render -> `RenderJobInfo` |
| `GET /api/renders` , `GET /c/:slug/renders/:file` | jobs / download |
| `GET /api/c/:slug/export` | `.qmotion` download |
| `POST /api/import?slug=<slug>&overwrite=0` | upload a `.qmotion` as a cloud composition |
| `POST /api/logout` , `GET /api/me` | clear the cookie / `SessionInfo {name, authenticated}` (no password needed) |
| `GET /setup.txt` | plain-text connect lines for all compositions |

Errors are JSON `{error: "<readable message>"}` with 400 (bad input / rejected batch), 401 (no or wrong password), 403 (edit without a name), 404, 409 (slug exists), 413, 503 (renderer missing, ComfyUI / Blender not running). SSE events are unnamed: `data: <ServerEvent JSON>\n\n`, plus `: ping` comments every 20 s. The first events are `doc` (author and message empty), `conflicts`, `comments`, then `presence` (sent again to everyone whenever a viewer joins or leaves). Presence names come from the same name sources as edits (`anonymous` when none). The server also sends `{type:'assets', assets: AssetEntry[]}` whenever the asset list or a file's processing state changes (upload, import, processing started / finished / failed) and `{type:'bridge', job: BridgeJob}` for ComfyUI / Blender jobs of the composition; both are in `AnyServerEvent` (types.ts, server additions). Render events carry `RenderJobInfo`.

## MCP

Streamable HTTP MCP at `/mcp` (all compositions) and `/:slug/mcp` (tools default to that composition). Same auth; name via `user=` or header.

Tools: `get_guide` (the full live guide + its version; `client_version` arg, see below), `list_compositions`, `create_composition`, `get_composition` (doc + rev + open conflicts + unresolved comments + a short schema reminder), `edit_composition` (EditRequest; the reply states rev, applied ops, conflicts, and what to do about conflicts), `preview_frame` (returns a PNG image), `render_video` (`normalize?`), `render_status` (with loudness), `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`, `list_conflicts`, `resolve_conflict`, `history`, `restore_version`, `list_assets` (one line per file with kind, duration in seconds and in frames at the composition fps, size, fps, audio yes/no, codec, status, then the JSON), `upload_asset` (from a URL or base64), `export_link` (download URL for the `.qmotion`), `import_composition` (from a URL or base64), `generate_status`, `generate_image`, `generate_video`, `blender_status`, `blender_scene_info`, `blender_run_python`, `blender_render_to_asset`.

The MCP `instructions` (sent at initialize) and every tool description are built per request from `src/server/text.ts`, so a server update reaches every AI at its next session. The instructions say who the AI edits as, which composition the endpoint defaults to, and to call `get_guide` first.

claude.ai web connectors need HTTPS, so they cannot use the raw IP address; the CLIs and desktop apps can.

## AI client setup and updates

One MCP registration covers every composition: name `quintanar`, URL `<origin>/mcp?user=<Name>` (`/:slug/mcp` keeps working for a composition-default endpoint). Family members run one line, once per computer; re-running it is the update:

```powershell
irm "http://<host>:4319/install.ps1?user=<Name>" | iex          # Windows PowerShell 5.1+ / pwsh
```
```sh
curl -fsSL "http://<host>:4319/install.sh?user=<Name>" | sh      # macOS / Linux
```

The installer (templates in `quintanar/skill/`, served with the origin baked in):

1. Asks for the name if `user=` is missing and for the password if `key=` is missing (PowerShell `Read-Host -AsSecureString`; sh reads `/dev/tty` without echo). `QM_KEY` env also works.
2. Checks the password with `GET /api/check` (401 = "Wrong password", nothing changed) and takes the cleaned name from the reply.
3. For each CLI found on PATH, removes the old registrations (exactly `quintanar`, plus any `quintanar-<slug>` whose URL starts with this origin; other `quintanar-*` servers are left alone) and registers `quintanar`:
   - Claude Code: `claude mcp remove <n> -s user|local`, then `claude mcp add -s user -t http quintanar "<origin>/mcp?user=<Name>" --header "Authorization: Bearer <pw>"` (header after name and URL because `--header` is variadic).
   - Codex CLI: `codex mcp remove <n>`, then `codex mcp add quintanar --url "<origin>/mcp?user=<Name>&key=<pw>"` (Codex has no header flag for HTTP servers, only `--bearer-token-env-var`, so the key goes in the URL).
   - Gemini CLI: `gemini mcp remove -s user|project <n>`, then `gemini mcp add -s user -t http quintanar "<origin>/mcp?user=<Name>" -H "Authorization: Bearer <pw>"`.
   On Windows npm `.cmd` shims are run through `cmd.exe` with every argument quoted, so the `&` in the Codex URL survives.
4. Writes the stub skill (`/skill-stub.md`) to `~/.claude/skills/quintanar-motion/SKILL.md` (or `$CLAUDE_CONFIG_DIR`), `~/.codex/skills/quintanar-motion/SKILL.md` (or `$CODEX_HOME`) and `~/.gemini/skills/quintanar-motion/SKILL.md`, only for the CLIs it found. The stub never needs content updates: it says what QuintanarMotion is and tells the AI to call `get_guide` with `client_version: "<installer version>"` (or fetch `/skill.md`).
5. Writes `~/.quintanar-motion/client.json` `{origin, user, installedVersion, clients, installedAt}` (no password).

Dry run (prints every change, writes nothing; read-only `mcp list` calls still run): `$env:QM_DRY_RUN=1; irm ... | iex`, or `& ([scriptblock]::Create((irm "<url>"))) -DryRun`, or `?dry=1` in the URL; sh: `curl ... | DRY_RUN=1 sh`. `QM_HOME` (PowerShell) redirects the skill and marker files, for tests.

Update flow: the guide is never cached on clients, so guide changes need nothing. `INSTALLER_VERSION` (hash of `install.ps1`, `install.sh` and the stub `SKILL.md` templates) changes only when what the installer does changes; `GET /client-version` reports it next to `guideVersion` (hash of the guide text before the origin is filled in, so it is the same on every address). The stub tells the AI to pass its installed version to `get_guide`; when it differs, the reply starts with "UPDATE AVAILABLE" and the user's re-run one-liner.

## FFmpeg upload pipeline

After an upload or import (and for any original whose `.meta` is missing or stale by size + mtime, checked whenever the asset list is read) a queue per composition runs:

- `ffprobe` -> `assets/.meta/<name>.json` (`AssetMeta`: kind, duration s, fps, width, height, hasVideo, hasAudio, codec, audioCodec, pixelFormat, source size/mtime, and what was derived).
- Videos wider than 1280 px or not H.264 4:2:0: a proxy `assets/.proxy/<name>.mp4` (fits 1280x720, H.264 CRF 23, AAC, keyframe every second, faststart). The browser preview should use `proxyUrl` when present; renders always use the original.
- Videos: a sprite `assets/.thumbs/<name>.jpg`, 10 frames of 160 px height in one row (`meta.thumbs` gives columns, rows, frameWidth, frameHeight, interval).
- Anything with audio: `assets/.wave/<name>.json` `WaveformData {points: 1000, duration, peaks: number[0..1]}` (max absolute amplitude, mono, 8 kHz decode).

Names keep the full original name (`clip.mov` -> `.proxy/clip.mov.mp4`). Every dot-folder holds a `.gitignore` of `*`, so composition repos never commit derived files; `.qmotion` exports contain only originals and imports regenerate. `GET /api/c/:slug/assets` returns `AssetEntry[]` (`status`: pending, processing, ready, failed, unavailable; `meta`, `proxyUrl`, `thumbsUrl`, `waveUrl` when ready) and an `assets` SSE event goes out on every state change.

## Rendering

`@remotion/bundler` bundles `src/remotion/index.ts` on first use (a still or render) and caches it; it rebundles when a file under `src/remotion/` or `src/shared/` changes. Renders and stills use `@remotion/renderer` with one shared headless browser and input props `{doc, assetBase}`. `assetBase` is `http://127.0.0.1:<port>/r/<token>/c/<slug>/assets`, where `<token>` is random per server start, so the password never goes into the browser and `${assetBase}/<name>` stays a plain URL. That route has CORS and Range support. One render at a time (queue), `concurrency` from config. Progress goes out as `render` events. Stills are cached per (rev, frame, scale). Render jobs live in memory; the MP4 files stay in `renders/`.

Loudness: after `renderMedia`, when the composition has an audio item or an unmuted video item (volume not 0) and the request did not pass `normalize:false`, the server runs a two-pass ffmpeg `loudnorm` (I=-14, TP=-1.5, LRA=11, linear, 48 kHz AAC 320k, video stream copied) into a temp file and replaces the render. During it the job has `phase:'normalizing'`. The job's `loudness` (`LoudnessReport`) holds the target, `measured` (pass 1), `output` (pass 2) and `applied`, or `skipped` with the reason (normalize:false, no sound items, no audio track, silent audio, ffmpeg missing, ffmpeg error). The job turns `done` only after this step.

## Bridges: ComfyUI and Blender

Both run on the host PC only, so remote AIs reach them through our MCP tools. When one is not running the tools return a plain message ("ComfyUI is not running on the host; ask the host owner to start it" / the Blender equivalent) instead of an error trace. `GET /api/bridges` gives the UI both statuses. Long jobs (generation, Blender animations) wait up to `wait` seconds (default 45), then return a `BridgeJob` id; `generate_status` / `blender_status` with `jobId` report it, and `bridge` SSE events follow it. Results land in the composition's assets (committed as an upload by the requester) and go through the FFmpeg pipeline.

ComfyUI (`comfyUrl`): `generate_status` reads `/system_stats`, `/object_info` (cached 60 s) and `/models/<folder>`, and checks every workflow's node classes and model files. `generate_image` / `generate_video` pick the requested or the best ready workflow, upload `from_asset` with `/upload/image` (a video's first frame is extracted with ffmpeg), fill the placeholders, fill required inputs a template left out from `/object_info` defaults (keeps templates working across ComfyUI versions), `POST /prompt`, poll `/history/<id>`, and download every output file with `/view`.

Workflow templates, `quintanar/workflows/<id>.json`: ComfyUI API-format JSON plus a `_quintanar` header (`title`, `kind` image|video, `input` text|image, `description`, `defaults` {width, height, frames, fps, negative}, `sizeStep`, `frames` {step, offset, min, max}) that is stripped before queueing. Placeholders: `{{prompt}}`, `{{negative}}`, `{{width}}`, `{{height}}`, `{{frames}}`, `{{fps}}`, `{{seed}}`, `{{image}}`; a string that is exactly one placeholder becomes the typed value. Shipped (node names and model files from the official Comfy-Org workflow templates and ComfyUI node sources):

| id | Models (ComfyUI/models/...) | Notes |
|---|---|---|
| `flux-schnell` | checkpoints/flux1-schnell-fp8.safetensors | 4 steps, cfg 1, 1024x1024 |
| `sdxl` | checkpoints/sd_xl_base_1.0.safetensors | 25 steps, cfg 7 |
| `ltxv-t2v` | checkpoints/ltx-video-2b-v0.9.5.safetensors, text_encoders/t5xxl_fp16.safetensors | 768x512, 97 frames (8n+1), size step 32, 24 fps |
| `ltxv-i2v` | same | LoadImage -> LTXVImgToVideo |
| `wan21-t2v` | diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors, text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors, vae/wan_2.1_vae.safetensors | 832x480, 33 frames (4n+1), 16 fps |

Video templates save with `CreateVideo` + `SaveVideo` (format mp4). Adding a workflow = dropping another JSON in the folder.

Blender (`blenderPort`): talks to the blender-mcp addon (github.com/ahujasid/blender-mcp) on `127.0.0.1:<port>`: one connection per command, send `{type, params}`, read until the reply parses as JSON (`{status:'success', result}` or `{status:'error', message}`). Status uses `ping`; `blender_scene_info` = `get_scene_info`; `blender_run_python` = `execute_code {code}` (returns what the code prints). `blender_render_to_asset` runs Python that renders the current scene with its own engine settings to the host temp folder (still: `render.render()` + `Render Result.save_render` as PNG; animation: FFMPEG MPEG4/H.264 over the frame range), restores the scene's output settings, and the server copies the file into the assets. Note that `blender_run_python` lets anyone with the password run Python on the host.
