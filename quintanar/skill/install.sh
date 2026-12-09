#!/bin/sh
# QuintanarMotion AI client setup for macOS / Linux. Served by the QuintanarMotion server; re-run it to update.
#   curl -fsSL "__QM_ORIGIN__/install.sh?user=<YourName>" | sh
# Dry run (prints what it would do, changes nothing):
#   curl -fsSL "__QM_ORIGIN__/install.sh?user=<YourName>" | DRY_RUN=1 sh
# For every AI CLI on PATH (claude, codex, gemini) it replaces old QuintanarMotion MCP registrations with one named
# "quintanar", installs a small skill that tells the AI to load the live guide from the server, and writes
# ~/.quintanar-motion/client.json. Needs curl.
set -u

QM_ORIGIN='__QM_ORIGIN__'
QM_VERSION='__QM_INSTALLER_VERSION__'
NAME="${QM_USER:-}"
[ -n "$NAME" ] || NAME='__QM_USER__'
PW="${QM_KEY:-}"
[ -n "$PW" ] || PW='__QM_KEY__'
DRY="${DRY_RUN:-}"
[ -n "$DRY" ] || DRY="${QM_DRY_RUN:-}"
[ -n "$DRY" ] || DRY='__QM_DRY__'
case "$DRY" in 1|true|yes) DRY=1 ;; *) DRY= ;; esac

say() { printf '[quintanar] %s\n' "$*"; }

# Percent-encodes $1 byte by byte (RFC 3986 unreserved characters stay).
urlenc() {
	printf '%s' "$1" | od -An -v -tx1 | tr -s ' \n' '  ' | {
		out=''
		read -r line || true
		for h in $line; do
			case "$h" in
				3[0-9]|4[1-9a-f]|5[0-9a]|6[1-9a-f]|7[0-9a]|2d|2e|5f|7e)
					out="$out$(printf "\\$(printf '%03o' "0x$h")")" ;;
				*) out="$out%$(printf '%s' "$h" | tr 'a-f' 'A-F')" ;;
			esac
		done
		printf '%s' "$out"
	}
}

hide() {
	if [ -z "$PW" ]; then printf '%s' "$1"; return; fi
	printf '%s' "$1" | awk -v a="$PW" -v b="$PW_ENC" '{
		while ((i = index($0, a)) > 0) $0 = substr($0, 1, i - 1) "***" substr($0, i + length(a));
		while (b != "" && (i = index($0, b)) > 0) $0 = substr($0, 1, i - 1) "***" substr($0, i + length(b));
		print }'
}

# Runs a command that changes something (prints it instead in a dry run).
change() {
	if [ -n "$DRY" ]; then
		say "[dry-run] would run: $(hide "$*")"
		return 0
	fi
	"$@"
}

# Same, output thrown away (removals of registrations that may not exist).
quiet() {
	if [ -n "$DRY" ]; then change "$@"; else "$@" >/dev/null 2>&1; fi
	return 0
}

write_file() {
	if [ -n "$DRY" ]; then
		say "[dry-run] would write $1"
		return 0
	fi
	mkdir -p "$(dirname "$1")" && printf '%s\n' "$2" > "$1"
}

# Old registrations to replace, from "name: url ..." lines: exactly "quintanar",
# plus "quintanar-<slug>" ones whose url points at this server.
old_names() {
	printf 'quintanar\n'
	sed -n 's/^[[:space:]]*\([^[:space:]]*[[:space:]]\{1,\}\)\{0,1\}\(quintanar[a-z0-9-]*\):[[:space:]]\{1,\}\([^[:space:]]*\).*/\2 \3/p' |
		while read -r n u; do
			case "$u" in "$QM_ORIGIN"/*) printf '%s\n' "$n" ;; esac
		done
}

[ -n "$DRY" ] && say 'Dry run: nothing will be changed.'
say "QuintanarMotion at $QM_ORIGIN"
command -v curl >/dev/null 2>&1 || { say 'curl is required.'; exit 1; }

if [ -z "$NAME" ]; then
	if [ -r /dev/tty ]; then
		printf 'Your name (shown on your edits): ' > /dev/tty
		read -r NAME < /dev/tty
	fi
fi
if [ -z "$PW" ]; then
	if [ -r /dev/tty ]; then
		printf 'QuintanarMotion password: ' > /dev/tty
		stty -echo < /dev/tty 2>/dev/null
		read -r PW < /dev/tty
		stty echo < /dev/tty 2>/dev/null
		printf '\n' > /dev/tty
	else
		say 'No terminal to ask for the password: add &key=<password> to the URL (or set QM_KEY). Nothing was changed.'
		exit 1
	fi
fi
[ -n "$PW" ] || { say 'No password given. Nothing was changed.'; exit 1; }
PW_ENC=$(urlenc "$PW")

resp=$(printf 'Authorization: Bearer %s\n' "$PW" | curl -sS -H @- -w '\n%{http_code}' "$QM_ORIGIN/api/check?user=$(urlenc "$NAME")" 2>&1)
code=$(printf '%s' "$resp" | tail -n 1)
body=$(printf '%s' "$resp" | sed '$d')
case "$code" in
	200) ;;
	401) say 'Wrong password. Nothing was changed.'; exit 1 ;;
	*) say "Cannot reach $QM_ORIGIN ($(printf '%s' "$body" | tail -n 1)). Nothing was changed."; exit 1 ;;
esac
NAME=$(printf '%s' "$body" | sed -n 's/.*"name":"\([^"]*\)".*/\1/p')
if [ -z "$NAME" ] || [ "$NAME" = anonymous ]; then say 'A name is required (letters, digits, spaces). Nothing was changed.'; exit 1; fi
say "Password OK. Your name: $NAME"

STUB=$(curl -fsS "$QM_ORIGIN/skill-stub.md") || { say 'Could not download the skill.'; exit 1; }
MCP_URL="$QM_ORIGIN/mcp?user=$(urlenc "$NAME")"
AUTH="Authorization: Bearer $PW"
DONE=''
FOUND=''

if command -v claude >/dev/null 2>&1; then
	FOUND=1
	say "Claude Code: $(command -v claude)"
	for n in $(claude mcp list 2>/dev/null | old_names | sort -u); do
		for s in user local; do quiet claude mcp remove "$n" -s "$s"; done
	done
	if out=$(change claude mcp add -s user -t http quintanar "$MCP_URL" --header "$AUTH" 2>&1); then
		[ -n "$out" ] && [ -n "$DRY" ] && printf '%s\n' "$out"
		say "Claude Code: MCP server \"quintanar\" registered (user scope)${DRY:+ (dry run)}"; DONE="$DONE\"claude\","
	else
		say "Claude Code: registering failed: $(hide "$out")"
	fi
	write_file "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/quintanar-motion/SKILL.md" "$STUB"
fi

if command -v codex >/dev/null 2>&1; then
	FOUND=1
	say "Codex CLI: $(command -v codex)"
	names='quintanar'
	for n in $(codex mcp list --json 2>/dev/null | grep -o '"name": *"quintanar[a-z0-9-]*"' | sed 's/.*"\(quintanar[a-z0-9-]*\)"/\1/' | sort -u); do
		if codex mcp get "$n" --json 2>/dev/null | grep -F "$QM_ORIGIN/" >/dev/null; then names="$names $n"; fi
	done
	for n in $(printf '%s\n' $names | sort -u); do quiet codex mcp remove "$n"; done
	if out=$(change codex mcp add quintanar --url "$MCP_URL&key=$PW_ENC" 2>&1); then
		[ -n "$out" ] && [ -n "$DRY" ] && printf '%s\n' "$out"
		say "Codex CLI: MCP server \"quintanar\" registered${DRY:+ (dry run)}"; DONE="$DONE\"codex\","
	else
		say "Codex CLI: registering failed: $(hide "$out")"
	fi
	write_file "${CODEX_HOME:-$HOME/.codex}/skills/quintanar-motion/SKILL.md" "$STUB"
fi

if command -v gemini >/dev/null 2>&1; then
	FOUND=1
	say "Gemini CLI: $(command -v gemini)"
	for n in $(gemini mcp list 2>/dev/null | old_names | sort -u); do
		for s in user project; do quiet gemini mcp remove -s "$s" "$n"; done
	done
	if out=$(change gemini mcp add -s user -t http quintanar "$MCP_URL" -H "$AUTH" 2>&1); then
		[ -n "$out" ] && [ -n "$DRY" ] && printf '%s\n' "$out"
		say "Gemini CLI: MCP server \"quintanar\" registered (user scope)${DRY:+ (dry run)}"; DONE="$DONE\"gemini\","
	else
		say "Gemini CLI: registering failed: $(hide "$out")"
	fi
	write_file "$HOME/.gemini/skills/quintanar-motion/SKILL.md" "$STUB"
fi

if [ -z "$FOUND" ]; then
	say 'No AI CLI found on PATH (claude, codex, gemini). Install one, then run this line again.'
	exit 0
fi
write_file "$HOME/.quintanar-motion/client.json" "{\"origin\":\"$QM_ORIGIN\",\"user\":\"$NAME\",\"installedVersion\":\"$QM_VERSION\",\"clients\":[${DONE%,}],\"installedAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}"
say 'Done. Restart your AI CLI. Run this line again any time to update; the guide itself always comes live from the server.'
