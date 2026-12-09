// Plain-text guides for AIs: the doc shape (used in MCP tool descriptions too) and connect pages.

export const DOC_SHAPE = `Document (CompositionDoc):
{schema:1, slug, title, width, height, fps, durationInFrames, background:"#000000",
 items: {<id>: Item},   // map keyed by item id
 order: [<id>, ...]}    // stacking order, bottom first; every item appears exactly once
Item: {id, type, name?, from (first frame in the composition), durationInFrames,
 layout: {x, y, width, height, rotation?, scale?, opacity?}  // px, x/y = top-left; ignored for audio
 props, animations?: {<animId>: {property, keyframes:[{frame, value, easing?}]}}}
props by type:
 text:  {text, fontFamily?, fontSize?, fontWeight?, color?, align?:'left'|'center'|'right', lineHeight?, letterSpacing?, reveal?:{by:'word'|'letter', stagger:<frames>}}
 image: {src, fit?:'cover'|'contain'|'fill'}
 video: {src, fit?, volume? 0..1, startFrom? (frames trimmed), playbackRate?, muted?}
 audio: {src, volume?, startFrom?}
 shape: {shape:'rect'|'circle', fill?, radius?, stroke?, strokeWidth?}
src = 'asset:<file name>' (uploaded to this composition, see list_assets/upload_asset) or an http(s) URL.
Animations: property x|y|scale|rotation|opacity|blur. Keyframe frame is RELATIVE to the item's start (0 = item.from).
Keyframe value is absolute (x/y px, scale 1=100%, rotation degrees, opacity 0..1, blur px).
easing (from that keyframe to the next): linear|ease-in|ease-out|ease-in-out (default)|back-out|bounce-out|elastic-out|spring.`;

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

const mcpLines = (origin: string, slug: string | null) => {
	const name = slug ? `quintanar-${slug}` : 'quintanar';
	const url = slug ? `${origin}/${slug}/mcp` : `${origin}/mcp`;
	return [
		`claude mcp add --transport http ${name} "${url}?user=<YourName>" --header "Authorization: Bearer <password>"`,
		`codex mcp add ${name} --url "${url}?user=<YourName>&key=<password>"`,
		`gemini mcp add --transport http ${name} "${url}?user=<YourName>" -H "Authorization: Bearer <password>"`,
	].join('\n');
};

export const aiInstructions = (origin: string, slug: string) => `QuintanarMotion composition "${slug}"

This is a collaborative video composition (Remotion) hosted at ${origin}/${slug}.
People and AIs edit it together; this PC stores and renders it. You need the password from the person who shared this link.

Connect over MCP (Streamable HTTP), replacing <YourName> and <password>:

${mcpLines(origin, slug)}

MCP endpoint: ${origin}/${slug}/mcp  (tools default to this composition)
Auth: header "Authorization: Bearer <password>" or query key=<password>.
Your name (required for edits): query user=<YourName> or header X-Quintanar-User.

Workflow: get_composition -> edit_composition with baseRev -> preview_frame to check -> handle conflicts -> add_comment saying what you changed.
Skill with the full workflow: ${origin}/skill.md

Plain HTTP also works (same auth):
 GET  ${origin}/api/c/${slug}          -> {doc, rev}
 POST ${origin}/api/c/${slug}/ops      -> body {baseRev, ops, message}

${DOC_SHAPE}

${OPS_GUIDE}

${CONFLICT_GUIDE}
`;

export const setupText = (origin: string) => `QuintanarMotion editor at ${origin}

Self-hosted multi-user video editor (Remotion). Open ${origin} in a browser, or connect an AI over MCP.
You need the password from the host. Replace <YourName> and <password>:

${mcpLines(origin, null)}

For a single composition use ${origin}/<slug>/mcp instead (tools then default to it).
Skill for AIs: ${origin}/skill.md
`;
