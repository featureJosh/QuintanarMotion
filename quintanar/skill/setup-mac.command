#!/bin/bash
# QuintanarMotion one-click setup for Mac (Claude Desktop). The server puts this file into the invite pack as
# "Set up QuintanarMotion.command" with the server address, name and invite key baked in. No admin rights needed.
#
# 1. Checks the server and the invite.  2. Uses Node.js 18+ from PATH or ~/.quintanar-motion/node, else downloads the
# official Node LTS there (arm64 or x64 by uname -m).  3. Downloads the connector to ~/.quintanar-motion/bridge.mjs.
# 4. Offers to restart Claude if it is open (quits it now), adds the "quintanar" server to Claude Desktop's config.
# 5. Sets up AI CLIs if any are installed.  6. Puts "Open QuintanarMotion" on the Desktop.  7. Opens Claude again.
# Test switches (env): QM_DRY_RUN=1 prints every action and changes nothing; QM_NO_RESTART=1 never quits/opens Claude;
# QM_SKIP_CLI=1 skips the CLI setup; QM_PRIVATE_NODE=1 ignores Node on PATH; QM_DESKTOP=<folder> for the shortcut.
set -u

QM_ORIGIN='__QM_ORIGIN__'
QM_USER='__QM_USER__'
QM_KEY='__QM_KEY__'
DRY=''
[ "${QM_DRY_RUN:-}" = 1 ] && DRY=1
STEP='starting'
QD="$HOME/.quintanar-motion"

say() { printf '%s\n' "$*"; }
dry() { printf '[dry-run] would %s\n' "$*"; }
finish() {
	printf '\n'
	if [ -z "$DRY" ] && [ -r /dev/tty ]; then
		printf 'Press Return to close this window. '
		{ read -r _ </dev/tty; } 2>/dev/null || true
	fi
	exit "${1:-0}"
}
fail() {
	printf '\n  Sorry, the setup did not finish.\n'
	printf '  Please tell the person who sent you this file: "Setup stopped while %s: %s"\n' "$STEP" "$1"
	finish 1
}
node_major() { "$1" -v 2>/dev/null | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p'; }
node_ok() { [ -x "$1" ] && m=$(node_major "$1") && [ -n "$m" ] && [ "$m" -ge 18 ]; }

say ''
say '  QuintanarMotion setup'
say '  ---------------------'
say "  Setting up QuintanarMotion for $QM_USER. This takes a minute or two."
say '  Please leave this window open until it says "All set".'
say ''
[ -n "$DRY" ] && say '[dry-run] Nothing will be changed.'

# 1. Server and invite
STEP='checking the connection to the QuintanarMotion server'
say '- Checking the connection...'
code=$(printf 'Authorization: Bearer %s\n' "$QM_KEY" | curl -sS -o /dev/null -w '%{http_code}' -H @- "$QM_ORIGIN/api/check" 2>/dev/null)
case "$code" in
	200) ;;
	401)
		say ''
		say '  This setup file no longer works. Please ask the person who sent it for a new one.'
		finish 1 ;;
	*) fail "the server at $QM_ORIGIN is not reachable (HTTP ${code:-none})" ;;
esac

# 2. What is installed
STEP='looking for the Claude app'
HAS_DESKTOP=''
if command -v open >/dev/null 2>&1 && open -Ra Claude >/dev/null 2>&1; then HAS_DESKTOP=1; fi
[ -d "$HOME/Library/Application Support/Claude" ] && HAS_DESKTOP=1
CLIS=''
for c in claude codex gemini; do command -v "$c" >/dev/null 2>&1 && CLIS="$CLIS $c"; done
if [ -z "$HAS_DESKTOP" ] && [ -z "$CLIS" ]; then
	say ''
	say '  The Claude app is not installed on this Mac yet.'
	say '  Install it from https://claude.ai/download and sign in, then open "Set up QuintanarMotion" again.'
	finish 1
fi

# 3. Node.js
STEP='getting Node.js'
NODE=''
PRIV="$QD/node/bin/node"
if node_ok "$PRIV"; then NODE="$PRIV"; fi
if [ -z "$NODE" ] && [ "${QM_PRIVATE_NODE:-}" != 1 ]; then
	p=$(command -v node 2>/dev/null || true)
	if [ -n "$p" ] && node_ok "$p"; then NODE="$p"; fi
fi
if [ -n "$NODE" ]; then
	say "- Node.js is ready ($NODE)."
else
	case "$(uname -m)" in
		arm64|aarch64) ARCH=arm64 ;;
		*) ARCH=x64 ;;
	esac
	VER=$(curl -fsSL https://nodejs.org/dist/index.tab 2>/dev/null | awk -F'\t' -v f="osx-$ARCH-tar" 'NR > 1 && $10 != "-" && index("," $3 ",", "," f ",") { print $1; exit }')
	[ -n "$VER" ] || fail 'no Node.js LTS download was found for this Mac'
	URL="https://nodejs.org/dist/$VER/node-$VER-darwin-$ARCH.tar.gz"
	NODE="$PRIV"
	if [ -n "$DRY" ]; then
		dry "download $URL into $QD/node"
	else
		say "- Downloading Node.js $VER (about 50 MB)..."
		TMP="$QD/node-download"
		rm -rf "$TMP" && mkdir -p "$TMP" || fail "cannot write to $QD"
		curl -fsSL "$URL" -o "$TMP/node.tar.gz" || fail "the Node.js download failed ($URL)"
		tar -xzf "$TMP/node.tar.gz" -C "$TMP" || fail 'the Node.js download could not be unpacked'
		rm -rf "$QD/node" && mv "$TMP/node-$VER-darwin-$ARCH" "$QD/node" || fail 'Node.js could not be put in place'
		rm -rf "$TMP"
		node_ok "$NODE" || fail 'Node.js was downloaded but does not start'
		say "- Node.js $VER installed in $QD/node."
	fi
fi

# 4. The connector
STEP='downloading the QuintanarMotion connector'
BRIDGE="$QD/bridge.mjs"
if [ -n "$DRY" ]; then
	dry "download $QM_ORIGIN/client/bridge.mjs to $BRIDGE"
else
	mkdir -p "$QD" || fail "cannot write to $QD"
	curl -fsSL "$QM_ORIGIN/client/bridge.mjs" -o "$BRIDGE.download" || fail 'the connector download failed'
	mv -f "$BRIDGE.download" "$BRIDGE" || fail 'the connector could not be saved'
	say '- Connector downloaded.'
fi

# 5. Claude must be closed while its settings change (it rewrites the file while it runs).
STEP='restarting Claude'
WAS_RUNNING=''
RESTART=''
if pgrep -x Claude >/dev/null 2>&1; then
	WAS_RUNNING=1
	if [ -n "$DRY" ] || [ "${QM_NO_RESTART:-}" = 1 ]; then
		dry 'ask to restart Claude (it is open), quit it now and open it again at the end'
	else
		ans=$(osascript -e 'button returned of (display dialog "Claude needs to restart to finish setting up QuintanarMotion. Restart Claude now?" buttons {"Later", "Restart Claude"} default button "Restart Claude" with title "QuintanarMotion")' 2>/dev/null || true)
		if [ "$ans" = 'Restart Claude' ]; then
			say '- Closing Claude for a moment (it opens again by itself)...'
			osascript -e 'quit app "Claude"' >/dev/null 2>&1 || true
			i=0
			while pgrep -x Claude >/dev/null 2>&1 && [ $i -lt 20 ]; do sleep 1; i=$((i + 1)); done
			RESTART=1
		fi
	fi
fi

# 6. Claude Desktop settings
STEP='adding QuintanarMotion to the Claude app settings'
TARGETS=("$HOME/Library/Application Support/Claude/claude_desktop_config.json")
for d in "$HOME/Library/Application Support/Claude-Data"/*/; do
	[ -d "$d" ] && TARGETS+=("${d%/}/claude_desktop_config.json")
done
export QM_ORIGIN QM_USER QM_KEY
if [ -n "$DRY" ]; then
	for t in "${TARGETS[@]}"; do dry "add the quintanar server ($NODE $BRIDGE) to $t"; done
else
	ARGS=("$BRIDGE")
	for t in "${TARGETS[@]}"; do ARGS+=(--install-desktop "$t"); done
	"$NODE" "${ARGS[@]}" 2>&1 | sed 's/^/  /'
	[ "${PIPESTATUS[0]}" = 0 ] || fail 'the Claude settings file could not be written'
	STEP='testing the connection'
	out=$("$NODE" "$BRIDGE" --check 2>/dev/null) || fail "the connector could not talk to QuintanarMotion ($out)"
	say "- $out"
fi

# 7. AI command-line tools (optional)
if [ -n "$CLIS" ] && [ "${QM_SKIP_CLI:-}" != 1 ]; then
	STEP='setting up the AI command-line tools'
	say "- Also setting up:$CLIS"
	if script=$(curl -fsSL "$QM_ORIGIN/install.sh"); then
		printf '%s\n' "$script" | QM_USER="$QM_USER" QM_KEY="$QM_KEY" DRY_RUN="$DRY" sh || say '  (The command-line tools could not be set up. The Claude app is not affected.)'
	else
		say '  (The command-line tools could not be set up. The Claude app is not affected.)'
	fi
fi

# 8. Desktop shortcut
STEP='putting the shortcut on the Desktop'
DESK="${QM_DESKTOP:-$HOME/Desktop}"
LNK="$DESK/Open QuintanarMotion.webloc"
if [ -n "$DRY" ]; then
	dry "create $LNK -> $QM_ORIGIN/join/***"
else
	mkdir -p "$DESK" 2>/dev/null
	cat > "$LNK" <<EOF || fail "cannot write to $DESK"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>URL</key>
	<string>$QM_ORIGIN/join/$QM_KEY</string>
</dict>
</plist>
EOF
	say '- "Open QuintanarMotion" is on your Desktop.'
fi

# 9. Open Claude again
if [ -n "$RESTART" ]; then
	open -a Claude >/dev/null 2>&1 || RESTART=''
fi

say ''
say '  =============================================================='
say '   All set!'
say ''
if [ -n "$RESTART" ]; then
	say '   Claude is opening again. In Claude, ask:'
elif [ -n "$WAS_RUNNING" ]; then
	say '   Quit Claude (Claude menu > Quit Claude) and open it again. Then ask:'
elif [ -n "$HAS_DESKTOP" ]; then
	say '   Open Claude and ask:'
else
	say '   Install the Claude app from claude.ai/download, open it and ask:'
fi
say '     "Show me my QuintanarMotion videos"'
say ''
say '   To open the editor, double-click "Open QuintanarMotion" on your Desktop.'
say '  =============================================================='
finish 0
