// Plain-text guides for AIs: the doc shape (used in MCP tool descriptions too), the live guide and connect pages.
import crypto from 'node:crypto';

export const DOC_SHAPE = `Document (CompositionDoc):
{schema:1, slug, title, width, height, fps, durationInFrames, background:"#000000",
 items: {<id>: Item},   // map keyed by item id
 order: [<id>, ...],    // stacking order, bottom first; every item appears exactly once
 markers?: {<id>: {frame, label?}}}   // named time events (e.g. voice-over beats)
Item: {id, type, name?, from (first frame in the composition), durationInFrames,
 fromMarker?: {marker:<marker id>, offset?}   // start = marker frame + offset (from ignored); missing marker -> from
 layout: {x, y, width, height, rotation?, scale?, opacity?}  // px, x/y = top-left; ignored for audio
 props, animations?: {<animId>: {property, keyframes:[{frame, value, easing?}]}}}
props by type:
 text:  {text, fontFamily?, fontSize?, fontWeight?, color?, align?:'left'|'center'|'right', lineHeight?, letterSpacing?, reveal?}
   reveal: {by:'line'|'word'|'letter', stagger:<frames between units>, style?:'rise'(default)|'fade'|'blur'|'scale'|'typewriter'|'mask',
            duration?:<frames per unit, 8>, easing?:<easing, power2.out>, from?:'start'|'center'|'end'|'random'}  // lines = as wrapped in the box
 image: {src, fit?:'cover'|'contain'|'fill'}
 video: {src, fit?, volume? 0..1, startFrom? (frames trimmed), playbackRate?, muted?}
 audio: {src, volume?, startFrom?}
 shape: {shape:'rect'|'circle', fill?, radius?, stroke?, strokeWidth?}
 html:  {html, css?, script?, background?}   // isolated (shadow DOM) in the item box; CSS @keyframes are seeked to the frame
   script = JS function body run once with (gsap, root, timeline): add tweens to the paused timeline, e.g.
   "timeline.from(root.querySelectorAll('.bar'), {scaleY:0, stagger:0.1, duration:0.5})"; it is seeked to item time each frame
 three: {camera:{position:[x,y,z], lookAt?:[x,y,z], fov?}, background?, lights?:{<id>:{kind:'ambient'|'directional'|'point'|'spot', color?, intensity?, position?}},
   objects:{<id>:{kind:'box'|'sphere'|'cylinder'|'torus'|'plane'|'text'|'model', src? (model: .glb/.gltf), text?, color?, metalness?, roughness?,
   wireframe?, position?, rotation? (degrees), scale? (number|[x,y,z]), animations?:{<animId>:{property:'position.x|y|z'|'rotation.x|y|z'|'scale', keyframes}}}}}
   // primitives are 1 unit across, text 1 unit tall; default lights when lights is missing
 code:  {code, language ('ts','js','python','json','css','html',...), fontSize?, theme?:'dark'|'light', highlight?:[1-based lines],
   from?:<previous code>, transitionStart?:<frame, 0>, transitionFrames?:<20>}   // with from: morphs line by line from it to code
src = 'asset:<file name>' (uploaded to this composition, see list_assets/upload_asset) or an http(s) URL.
Animations: property x|y|scale|rotation|opacity|blur|path. Keyframe frame is RELATIVE to the item's start (0 = item.from).
Keyframe value is absolute (x/y px, scale 1=100%, rotation degrees, opacity 0..1, blur px).
Motion path: {property:'path', svgPath:'M 0 0 C ...' (composition px), autoRotate?, keyframes} with values = progress 0..1; moves the top-left along it.
easing (from that keyframe to the next): linear|ease-in|ease-out|ease-in-out (default)|back-out|bounce-out|elastic-out,
 GSAP <power1-4|expo|circ|sine|back|elastic|bounce>.<in|out|inOut> (e.g. power3.out), steps(n), cubic-bezier(a,b,c,d),
 springs spring|spring-gentle|spring-wobbly|spring-stiff|spring-slow.`;

export const OPS_GUIDE = `Ops (applied in order, all-or-nothing if one fails or the result is invalid):
 {op:'set', path:[...], value}   e.g. path ["items","title1","props","text"]; missing objects on the way are created
 {op:'delete', path:[...]}        remove a property (path ["items",id] removes the item)
 {op:'add', item:{...full Item}, index?}   index into order, default top
 {op:'remove', id}
 {op:'move', id, index}           restack (never conflicts)
Paths start with title|width|height|fps|durationInFrames|background|items. order cannot be set directly (use move); slug/schema are fixed.
Array elements are addressed by index string, e.g. ["items","a","animations","fade","keyframes","1","value"].
baseRev = the rev you last read. If someone else changed an overlapping path after baseRev, that op is held back as a conflict
(the rest still apply). Your own earlier changes never conflict with you.`;

export const CONFLICT_GUIDE = `Conflicts: each held-back op becomes a conflict {id, path, current:{value, author}, proposed:{value, author}}.
Show both sides to the user and ask which to keep, then call resolve_conflict with choice 'current' (keep what is there),
'proposed' (apply the held-back change) or 'value' (set your own value). Never resolve silently on the user's behalf.`;

// ---- the live guide ----------------------------------------------------------
// Single source of truth for everything an AI reads: /skill.md, the get_guide MCP tool, the MCP
// `instructions` sent at initialize, every MCP tool description, /setup.txt and the /:slug text page.
// Clients never cache it: the installed stub skill only tells the AI to call get_guide. Edit here.

const ORIGIN_TOKEN = '{{ORIGIN}}';

const sha10 = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);

// One-liners that install / update the AI client setup. `user` may be a placeholder.
export const installLines = (origin: string, user = '<YourName>') => {
	const u = user.startsWith('<') ? user : encodeURIComponent(user);
	return {
		windows: `irm "${origin}/install.ps1?user=${u}" | iex`,
		unix: `curl -fsSL "${origin}/install.sh?user=${u}" | sh`,
	};
};

// Manual registration (what the installers run), for people who prefer to type it.
const manualLines = (origin: string) =>
	[
		`claude mcp add -s user -t http quintanar "${origin}/mcp?user=<YourName>" --header "Authorization: Bearer <password>"`,
		`codex mcp add quintanar --url "${origin}/mcp?user=<YourName>&key=<password>"`,
		`gemini mcp add -s user -t http quintanar "${origin}/mcp?user=<YourName>" -H "Authorization: Bearer <password>"`,
	].join('\n');

const SETUP_SECTION = (origin: string) => {
	const l = installLines(origin);
	return `Set up (or update) every AI CLI on a computer with one line; it asks for the password, finds Claude Code, Codex CLI
and Gemini CLI, registers ONE MCP server named "quintanar" (all compositions) and installs a tiny skill that points the AI here.
Re-running it is the update; it is safe to run again any time.

 Windows (PowerShell):  ${l.windows}
 macOS / Linux:         ${l.unix}

Replace <YourName> with the name others should see on your edits. Add &key=<password> to skip the password question.
Dry run (prints what it would do, changes nothing):
 Windows:  $env:QM_DRY_RUN=1; ${l.windows}
 macOS / Linux:  ${l.unix.replace('| sh', '| DRY_RUN=1 sh')}

Manual registration instead (replace <YourName> and <password>):
${manualLines(origin)}`;
};

export const WORKFLOW_GUIDE = `Workflow:
1. Read: get_composition. Note rev, open conflicts and unresolved comments (comments are often requests to you).
2. Plan: list_assets for media (it gives duration, fps, size and whether a file has audio). Durations in seconds x the
   composition fps = durationInFrames. Use the doc's fps, not the asset's.
3. Edit: edit_composition with baseRev = that rev, a short message and a list of ops. Prefer small, targeted set ops over
   replacing whole items, so you do not overwrite other people's work. Give animations descriptive ids (fade-in, slide-up).
4. Check: preview_frame at the frames you touched (e.g. the middle of an animation) and look at the image. Fix what looks wrong.
5. Conflicts: if the reply lists conflicts, show the user both sides and ask which to keep (see Conflicts).
6. Report: add_comment saying what you changed and why (attach itemId / frame when it is about one item or moment).
   Resolve comments whose request you handled with resolve_comment.
Re-read with get_composition before each new batch; others may have edited in between.`;

export const ASSETS_GUIDE = `Assets: files uploaded to a composition (upload_asset from a URL or base64, or the browser). Reference them as src 'asset:<name>'.
After an upload the host processes each file in the background with FFmpeg: metadata (duration s, fps, width, height,
hasAudio, codec), a 720p preview proxy for big or non-H.264 videos (the browser preview uses it; renders always use the
original), a thumbnail strip and an audio waveform. list_assets shows status 'pending'/'processing' until that is done; the
metadata appears when status is 'ready'. Items longer than their media show the last frame (video) or silence (audio):
size durationInFrames from the asset duration, minus video startFrom (frames trimmed from the start).`;

export const RENDER_GUIDE = `Rendering: render_video queues an MP4 (H.264) of the composition as it is now; poll render_status. When the composition
has sound (an audio item, or a video item that is not muted), the finished file is loudness-normalized to -14 LUFS
(true peak -1.5 dBTP, LRA 11) with a two-pass ffmpeg loudnorm; the job reports the measured loudness. Pass normalize:false
to keep the raw mix (e.g. when the user mastered the audio already).`;

export const BRIDGES_GUIDE = `AI generation (ComfyUI on the host): generate_status says whether ComfyUI is running and which workflows have their
models installed. generate_image (prompt, width, height, seed?) and generate_video (prompt, width, height, frames, fps?,
seed?, from_asset? to animate an existing image/video frame) queue a workflow, wait up to "wait" seconds (default 45) and
save the result into the composition's assets (then the FFmpeg pipeline runs). If it is still running you get a job id:
call generate_status with that jobId later. Sizes and frame counts are rounded to what the model needs (LTX-Video: frames
8n+1, size multiple of 32; Wan 2.1: frames 4n+1, 16 fps). Video models want long, concrete prompts (subject, motion, camera,
light). Generation can take minutes; tell the user.
Blender on the host (blender-mcp addon): blender_status, blender_start (starts it, ~20 s), blender_scene_info, blender_run_python (bpy code; print() output is
returned), blender_render_to_asset (renders the current scene, a still PNG or the frame range as MP4, into the assets).
If a bridge is not running the tool says so: tell the user to ask the host owner to start it. Never try to install anything.`;

const TOOLS_GUIDE = `Tools: get_guide, list_compositions, create_composition, get_composition, edit_composition, preview_frame, render_video,
render_status, list_comments, add_comment, reply_comment, resolve_comment, list_conflicts, resolve_conflict, history,
restore_version (ask the user first), list_assets, upload_asset, export_link (.qmotion download), import_composition,
generate_status, generate_image, generate_video, blender_status, blender_start, blender_scene_info, blender_run_python, blender_render_to_asset.
Every tool takes slug (defaults to the composition of the endpoint when you connected to /<slug>/mcp).`;

const guideMarkdown = (origin: string) => `# QuintanarMotion guide

QuintanarMotion is a self-hosted, multi-user video editor built on Remotion, running at ${origin}. One PC (the host) stores
every composition as a git repo and renders it. People edit in a browser; AIs edit through the "quintanar" MCP server.
Several editors can work on the same composition at once: every edit is attributed to a name and kept in the history, and
edits that overlap someone else's newer change become conflicts that a human decides.

This guide is generated live by the server, so it is always current. Prefer it over anything you remember.

## Connect and update

\`\`\`
${SETUP_SECTION(origin)}
\`\`\`

MCP endpoint ${origin}/mcp (all compositions, pass slug) or ${origin}/<slug>/mcp (tools default to that composition).
Auth: header "Authorization: Bearer <password>" or query key=<password>. Your name (required for edits): query
user=<YourName> or header X-Quintanar-User. Fetching ${origin}/<slug> without Accept: text/html returns a plain-text page for that composition.

## Workflow

${WORKFLOW_GUIDE}

## Document shape

\`\`\`
${DOC_SHAPE}
\`\`\`

## Ops

\`\`\`
${OPS_GUIDE}
\`\`\`

A batch is all-or-nothing when an op fails or the result is invalid; the error says what was wrong. Ops that conflict
are held back while the rest apply.

## Conflicts

${CONFLICT_GUIDE}
Never re-send the same op to force it.

## Assets

${ASSETS_GUIDE}

## Rendering

${RENDER_GUIDE}

## Bridges (AI images/clips, Blender)

${BRIDGES_GUIDE}

## Tools

${TOOLS_GUIDE}

Plain HTTP works too (same auth): GET ${origin}/api/c/<slug> -> {doc, rev}; POST ${origin}/api/c/<slug>/ops with {baseRev, ops, message}.
`;

// Changes whenever the guide text changes (hashed before the origin is filled in, so it is the same on every address).
export const GUIDE_VERSION = sha10(guideMarkdown(ORIGIN_TOKEN));

export const guideText = (origin: string) => `${guideMarkdown(origin)}\nGuide version: ${GUIDE_VERSION}\n`;

// Notice for get_guide when the caller's installer is older than the server's.
export const clientNotice = (origin: string, clientVersion: string | undefined, installerVersion: string, user: string) => {
	const l = installLines(origin, user && user !== 'anonymous' ? user : '<YourName>');
	if (!clientVersion) {
		return `(No client_version given. If the user set you up with the QuintanarMotion installer, its skill tells you the version to pass. Current installer version: ${installerVersion}.)`;
	}
	if (clientVersion === installerVersion) return `Client setup is current (installer ${installerVersion}).`;
	return (
		`UPDATE AVAILABLE: this computer's QuintanarMotion setup (installer ${clientVersion}) is older than the server's (${installerVersion}). ` +
		`Tell the user to re-run the installer once (it is safe to repeat), then restart the AI CLI:\n Windows: ${l.windows}\n macOS/Linux: ${l.unix}`
	);
};

// MCP `instructions` sent at initialize.
// The opening is for the person in a chat app (e.g. Claude Desktop) who may not be technical: plain words first.
export const mcpInstructions = (o: {origin: string; name: string; slug: string | null; installerVersion: string}) =>
	`QuintanarMotion is the family's shared video editor at ${o.origin}. You are helping ${o.name}, who may not be technical: ` +
	`answer in plain, friendly words, never ask them to type commands, and keep technical details (revs, ops, slugs) out of your replies unless they ask.\n` +
	`Things they can ask you for: show their videos (list_compositions, then preview_frame for a picture), start a new video, ` +
	`change text, colors, timing or animations, add pictures, clips or music (upload_asset), make images or short clips with AI (generate_image / generate_video), ` +
	`read and answer comments, and make the finished MP4 (render_video; give them the download link). To open the editor in a browser they double-click ` +
	`"Open QuintanarMotion" on their Desktop, or go to ${o.origin}. Others may be editing at the same time; if two edits clash, explain both choices simply and let them pick.\n` +
	`\nFor you (the AI): a shared, self-hosted video editor (Remotion). People and AIs edit the same compositions together.\n` +
	(o.slug ? `This endpoint is for composition "${o.slug}" (slug arguments default to it).\n` : 'Pass slug to the tools (list_compositions shows them).\n') +
	`You are editing as "${o.name}".\n` +
	`Before working, call get_guide (pass client_version if your quintanar-motion skill gives one) and follow it; it is the current guide (version ${GUIDE_VERSION}).\n` +
	`Short version: get_composition -> edit_composition with baseRev -> preview_frame to check -> on conflicts ask the user which side to keep (resolve_conflict) -> add_comment saying what you changed. ` +
	`list_assets gives media durations. Never resolve conflicts or restore versions without asking the user.`;

// Descriptions of the MCP tools (mcp.ts registers them with these texts).
export const TOOL_TEXT = {
	get_guide:
		'The full, current QuintanarMotion guide (what it is, workflow, document shape, ops, conflicts, assets, rendering, ComfyUI/Blender bridges) plus its version. ' +
		'Call it before working. Pass client_version (from your quintanar-motion skill) to learn whether this computer needs to re-run the installer.',
	list_compositions: 'List all compositions on this server (slug, title, size, fps, length, open conflicts).',
	create_composition: 'Create a new, empty composition. Defaults: 1920x1080, 30 fps, 300 frames, background #000000. Slug: lowercase a-z, 0-9, "-".',
	get_composition: `Read a composition: returns {rev, doc, openConflicts, unresolvedComments}. Use rev as baseRev for edit_composition.\n${DOC_SHAPE}`,
	edit_composition: `Change a composition with a batch of ops (one undoable, attributed edit). Read get_composition first.\n${OPS_GUIDE}\n${CONFLICT_GUIDE}\nItem/prop shapes: see get_composition. Example: {"baseRev":3,"message":"Bigger title","ops":[{"op":"set","path":["items","title1","props","fontSize"],"value":120}]}`,
	preview_frame:
		'Render one frame as a PNG image to check your edit visually. Frame numbers are absolute (0 .. durationInFrames-1). Rendering the first still can take a while (bundling).',
	render_video: `Queue an MP4 render of the composition as it is now. Returns a job; poll render_status. ${RENDER_GUIDE.replace(/^Rendering: /, '').replace(/\n/g, ' ')}`,
	render_status: 'Status of render jobs (newest first), or one job (with loudness when done). Finished files download from /c/<slug>/renders/<file> (same auth).',
	list_comments: 'List comments of a composition (unresolved only unless includeResolved).',
	add_comment: 'Add a comment (e.g. to say what you changed and why). Optionally attach it to an item and/or a frame.',
	reply_comment: 'Reply to a comment.',
	resolve_comment: 'Mark a comment as resolved (when its request has been handled).',
	list_conflicts: `List open conflicts of a composition.\n${CONFLICT_GUIDE}`,
	resolve_conflict: `Resolve a conflict after asking the user which side to keep. choice: 'current' keeps what is in the doc, 'proposed' applies the held-back change, 'value' sets "value" at the conflict path (null deletes it).`,
	history: 'Version history (newest first): commit, author, date, message. Use restore_version to go back.',
	restore_version: 'Make the doc of an earlier commit the current doc (recorded as a new edit by you; nothing is lost). Ask the user first.',
	list_assets:
		"List uploaded files of a composition with their media metadata: kind, duration (s), frames at the composition's fps, fps, width x height, audio yes/no, codec, and processing status. Use them in items as src 'asset:<name>'.",
	upload_asset:
		"Add a media file (image, video, audio, font) to a composition, from a public URL or base64. Then reference it as 'asset:<name>'. Metadata (duration etc.) is ready shortly after; see list_assets.",
	export_link:
		'Download URL of the composition as a .qmotion file (zip of composition.json, comments.json, assets/). Needs the same auth (Authorization header or &key=<password>).',
	import_composition: 'Import a .qmotion file (from a URL or base64) as a cloud composition. Fails if the slug exists unless overwrite is true.',
	generate_status:
		'ComfyUI bridge status: is ComfyUI running on the host, which workflows are ready (models installed) or what they miss. With jobId: the state of a generate_image / generate_video job (asset name when done).',
	generate_image: `Generate an image with ComfyUI on the host and save it into the composition's assets. Returns the asset name (or a job id if it takes longer than "wait" seconds). ${BRIDGES_GUIDE.split('\n')[0]}`,
	generate_video:
		"Generate a short video clip with ComfyUI on the host (LTX-Video or Wan 2.1) and save it into the composition's assets; from_asset animates an existing image (or a video's first frame). " +
		'Returns the asset name, or a job id for generate_status when it takes longer than "wait" seconds. Frames/size are rounded to what the model needs. Use long, concrete prompts.',
	blender_status: 'Is Blender (with the blender-mcp addon) running on the host? With jobId: the state of a blender_render_to_asset job.',
	blender_start: 'Start Blender on the host (minimized, with the blender-mcp addon server) when blender_status says it is not running. Takes about 20 s; does nothing if it already runs.',
	blender_scene_info: 'Summary of the open Blender scene (objects, materials, ...), as JSON from the blender-mcp addon.',
	blender_run_python: 'Run Blender Python (bpy) code in the open Blender on the host. Returns what the code print()s. Use it to build or change the scene.',
	blender_render_to_asset:
		'Render the current Blender scene with its own render settings and import the result into the composition\'s assets: a PNG still (animation false, the current frame) or the frame range as an H.264 MP4 (animation true). ' +
		'Returns the asset name, or a job id for blender_status when it takes longer than "wait" seconds.',
} as const;

export const aiInstructions = (origin: string, slug: string) => `QuintanarMotion composition "${slug}"

This is a collaborative video composition (Remotion) hosted at ${origin}/${slug}.
People and AIs edit it together; the host PC stores and renders it. You need the password from the person who shared this link.

${SETUP_SECTION(origin)}

After setup, the "quintanar" MCP server covers every composition: pass slug "${slug}" to the tools,
or use ${origin}/${slug}/mcp as the endpoint to make it the default.

Full live guide for AIs (always current): ${origin}/skill.md, or the get_guide MCP tool.

${WORKFLOW_GUIDE}

Plain HTTP also works (same auth):
 GET  ${origin}/api/c/${slug}          -> {doc, rev}
 POST ${origin}/api/c/${slug}/ops      -> body {baseRev, ops, message}

${DOC_SHAPE}

${OPS_GUIDE}

${CONFLICT_GUIDE}
`;

export const setupText = (origin: string) => `QuintanarMotion editor at ${origin}

Self-hosted multi-user video editor (Remotion). Open ${origin} in a browser, or connect an AI over MCP.
You need the password from the host.

${SETUP_SECTION(origin)}

Full live guide for AIs: ${origin}/skill.md (the get_guide MCP tool returns the same).
`;
