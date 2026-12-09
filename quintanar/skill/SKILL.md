---
name: quintanar-motion
description: Edit shared QuintanarMotion video compositions (Remotion) over MCP together with other people and AIs. Use when the user shares a QuintanarMotion link or asks to change, preview, comment on or render a composition on a QuintanarMotion server.
---

# QuintanarMotion

QuintanarMotion is a self-hosted, multi-user video editor built on Remotion. One PC (the host) stores every composition as a git repo and renders it. People edit in a browser; AIs edit through MCP tools. Several editors can work on the same composition at once: every edit is attributed to a name and kept in the history, and edits that overlap someone else's newer change become conflicts that a human decides.

## Connect

You need the server address (e.g. `http://localhost:4319`), the composition slug, the password from the host, and the user's name. Replace `<YourName>` and `<password>`:

```sh
claude mcp add --transport http quintanar-<slug> "http://<host>:4319/<slug>/mcp?user=<YourName>" --header "Authorization: Bearer <password>"
codex mcp add quintanar-<slug> --url "http://<host>:4319/<slug>/mcp?user=<YourName>&key=<password>"
gemini mcp add --transport http quintanar-<slug> "http://<host>:4319/<slug>/mcp?user=<YourName>" -H "Authorization: Bearer <password>"
```

- `/<slug>/mcp` defaults every tool to that composition; `/mcp` works across all of them (pass `slug`).
- Edits are rejected without a name: keep `user=<YourName>` in the URL (or send the `X-Quintanar-User` header).
- Fetching `http://<host>:4319/<slug>` without `Accept: text/html` returns plain-text instructions for that composition.

## Workflow

1. **Read**: `get_composition`. Note `rev`, open conflicts and unresolved comments (comments are often requests to you).
2. **Edit**: `edit_composition` with `baseRev` = that rev, a short `message`, and a list of ops. Prefer small, targeted `set` ops over replacing whole items, so you do not overwrite other people's work.
3. **Check**: `preview_frame` at the frames you touched (e.g. the middle of an animation) and look at the image. Fix what looks wrong.
4. **Conflicts**: if the reply lists conflicts, someone else changed the same thing after your `baseRev`. Show the user both sides (current value + author vs. your proposed value) and ask which to keep. Then call `resolve_conflict` with `current`, `proposed`, or `value` (a custom value). Never resolve on your own and never re-send the op to force it.
5. **Report**: `add_comment` saying what you changed and why (attach `itemId` / `frame` when it is about one item or moment). Resolve comments whose request you handled with `resolve_comment`.

Re-read with `get_composition` before each new batch; others may have edited in between.

## Document shape

```
{schema:1, slug, title, width, height, fps, durationInFrames, background,
 items: {<id>: Item},   // map keyed by item id
 order: [<id>, ...]}    // stacking order, bottom first
Item: {id, type, name?, from, durationInFrames,
       layout: {x, y, width, height, rotation?, scale?, opacity?},
       props, animations?: {<animId>: {property, keyframes: [{frame, value, easing?}]}}}
```

- `from` is the first composition frame of the item; `layout` is in composition pixels, x/y = top-left.
- `props` by type: `text` {text, fontFamily?, fontSize?, fontWeight?, color?, align?, lineHeight?, letterSpacing?, reveal?: {by: 'word'|'letter', stagger}}; `image` {src, fit?}; `video` {src, fit?, volume?, startFrom?, playbackRate?, muted?}; `audio` {src, volume?, startFrom?}; `shape` {shape: 'rect'|'circle', fill?, radius?, stroke?, strokeWidth?}.
- `src` is `asset:<file name>` (see `list_assets`, add files with `upload_asset`) or an http(s) URL.
- Animations: `property` is x, y, scale, rotation, opacity or blur. Keyframe `frame` is relative to the item's start (0 = `from`). `easing` applies from that keyframe to the next: linear, ease-in, ease-out, ease-in-out (default), back-out, bounce-out, elastic-out, spring.
- Give animations descriptive ids (`fade-in`, `slide-up`) so two editors can add animations to the same item without colliding.

## Ops

```
{op:'set', path:["items","title1","props","text"], value:"Hello"}
{op:'delete', path:["items","title1","props","color"]}
{op:'add', item:{...full item...}, index?}     // index into order, default top
{op:'remove', id:"title1"}
{op:'move', id:"title1", index:0}               // restack; never conflicts
```

A batch is all-or-nothing when an op fails or the result is invalid; the error says what was wrong. Ops that conflict are held back while the rest apply.

## Other tools

`list_compositions`, `create_composition`, `render_video` + `render_status` (MP4), `list_comments`, `reply_comment`, `list_conflicts`, `history`, `restore_version` (ask the user first), `list_assets`, `upload_asset` (URL or base64), `export_link` (`.qmotion` download), `import_composition`.
