# Repo review: what to take into QuintanarMotion

QuintanarMotion's model: a composition is a structured document (items + order + keyframed animations) that people and AIs edit together over HTTP/MCP; one host PC stores and renders it with Remotion. A feature fits when it can be (a) described in that document so it merges and an AI can write it, and (b) rendered frame-exactly (every frame a pure function of the frame number).

Host GPU note: the host has an AMD Radeon RX 9060 XT (16 GB, no CUDA). That decides the AI-video entries.

## Verdicts

| Repo | Fit | Take | How |
|---|---|---|---|
| **GSAP** | High | The easing library (expo, back, elastic, steps, custom curves), SplitText (word/letter/line reveals), DrawSVG, MorphSVG, MotionPath | Remotion already ships `@remotion/gsap` (a GSAP timeline seeked to the current frame). Map our `EasingName` to GSAP eases (widen the enum), render `text.reveal` with SplitText, add `motionPath` to animations. Cheap, big quality jump. |
| **Motion** (framer-motion) | Low | Spring presets only | Time-based and DOM-measurement-driven (layout animations), so it is not frame-deterministic. Remotion's `spring()` covers physics; borrow Motion's named presets (gentle, wobbly, stiff) as easing options. |
| **anime.js** | Low | Stagger patterns (grid, from-center) | Seekable, but it overlaps GSAP. Pick one engine: GSAP. Re-implement the stagger idea as an item-group option. |
| **Theatre.js** | Medium (design only) | Its editor UX: sheet/object/prop tree, keyframe dope sheet, curve (graph) editor | Its state format would compete with our document, and the repo has been quiet since 2024. Build our own keyframe lanes + curve editor in the web app, writing our `animations` map. |
| **Three.js + React Three Fiber** | High | Real 3D items | `@remotion/three` (`ThreeCanvas`, frame-synced) is in this snapshot. Add a `three` item: declarative scene spec (primitives, glTF model from `asset:`, materials, lights, camera) whose transforms use our keyframes. Arbitrary R3F code comes later with code items. |
| **Blender MCP** | Medium-low, later | Pro 3D scenes built by an AI | Talks to Blender over a localhost socket, so remote family AIs can't reach it directly. Later: run Blender on the host and expose a few proxied tools through our MCP (`blender_build`, `blender_render`), importing results (glb or image sequence/MP4) as assets. |
| **Babylon.js** | Skip | — | Same job as Three.js with no Remotion integration. |
| **ComfyUI** | Medium, gated by GPU | Image/video generation as a backend | Run ComfyUI on the host; our server calls its HTTP API with saved workflows (`generate_image`, `generate_clip` MCP tools) and drops the outputs into the composition's assets. Needs a working AMD path on Windows (ROCm/PyTorch for RDNA4, or ZLUDA/DirectML); test that first. |
| **LTX-Video** | Medium (first video model) | Fast text/image-to-video clips | The distilled 2B model fits in 16 GB and is the fastest; run it through ComfyUI. |
| **Wan 2.1** | Medium (second) | Better motion quality | The 1.3B T2V model runs in ~8 GB; 14B needs offloading. Through ComfyUI. |
| **HunyuanVideo** | Skip on this PC | — | 13B; wants far more VRAM than 16 GB, even with offloading it is very slow. |
| **Remotion** | Base | — | This repo. |
| **HyperFrames** | High (ideas) | 1) HTML items: an AI writes HTML/CSS plus a seekable GSAP timeline, rendered deterministically. 2) Targeted edits: "mark one word and change just that". 3) A catalog of ready blocks (charts, maps, captions). 4) "Remake a video you love" (reverse an existing video into an editable project). | 1) A `html` item rendered in an isolated container inside the Remotion frame, its GSAP timeline seeked per frame. AIs write HTML well, so this is the fastest route to rich motion graphics. 2) Our per-path ops already do this; add text-range addressing (`props.text` spans) and a UI "comment on this word" that the AI picks up. 3) Templates as composition snippets (`add_block` tool). 4) With the `eyes` skill + video-use: measure a reference's pacing and style, emit a document. |
| **Motion Canvas** | Low-medium (ideas) | Time events (named markers you sync to voice-over), animated code blocks | Separate renderer, not React, so nothing to embed. Add named `markers` to the document (animations can start "at marker X") and a code-block text item with line-diff animation. |
| **FFmpeg** | High (practical) | Upload pipeline | Already used by Remotion. On upload: preview proxies for big videos (smooth scrubbing over the internet), thumbnails + audio waveforms for the timeline, probe duration/fps, and on render: loudness normalize to -14 LUFS. |

## Recommended order

1. GSAP easing + SplitText reveals (smallest change, every video looks better).
2. FFmpeg upload pipeline (proxies, thumbnails, waveforms, loudness).
3. HTML items, HyperFrames-style (AI-authored motion graphics).
4. 3D items through `@remotion/three`.
5. Keyframe lanes + curve editor in the web app (Theatre.js-style UX).
6. Markers + code-block items (Motion Canvas ideas).
7. ComfyUI bridge with LTX-Video, then Wan 2.1, after an AMD GPU test on the host.
8. Blender bridge, last.

Skipped: Motion (except presets), anime.js, Babylon.js, HunyuanVideo.
