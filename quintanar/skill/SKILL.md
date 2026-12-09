---
name: quintanar-motion
description: Edit shared QuintanarMotion video compositions (Remotion) at {{ORIGIN}} together with other people and AIs, over the "quintanar" MCP server. Use when the user mentions QuintanarMotion or a composition there, shares a {{ORIGIN}} link, or asks to change, preview, comment on, generate media for or render a shared video.
---

# QuintanarMotion

QuintanarMotion is a self-hosted, multi-user video editor (Remotion) at {{ORIGIN}}. People and AIs edit the same compositions together through the `quintanar` MCP server.

This skill is only a pointer; the server holds the real, always-current guide. Before you do anything else:

1. Call the `get_guide` tool of the `quintanar` MCP server with `client_version: "{{INSTALLER_VERSION}}"` and follow the guide it returns.
2. If it says an update is available, tell the user the one line to re-run (it is in the reply).
3. If the `quintanar` MCP tools are missing, fetch {{ORIGIN}}/skill.md instead, and tell the user to re-run the installer from {{ORIGIN}}/setup.txt.
