#!/bin/sh
# Builds the native host, registers it with Zen/Firefox, and packages the extension.
# The host lives outside ~/Desktop: macOS privacy rules can block a browser-launched
# binary from running there.
set -eu
cd "$(dirname "$0")"

DEST="$HOME/Library/Application Support/side_panel_ai_zen"
NMH="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
mkdir -p "$DEST" "$NMH" dist

(cd host && go build -o "$DEST/host" .)
cp host/search.mjs "$DEST/search.mjs"

cat > "$NMH/side_panel_ai_zen.json" <<EOF
{
  "name": "side_panel_ai_zen",
  "description": "Side Panel AI native host",
  "path": "$DEST/host",
  "type": "stdio",
  "allowed_extensions": ["side-panel-ai@zen.local"]
}
EOF

rm -f dist/side-panel-ai-zen.xpi
(cd extension && zip -qr ../dist/side-panel-ai-zen.xpi . -x '.*')

cat <<EOF
Installed host:     $DEST/host
Host manifest:      $NMH/side_panel_ai_zen.json
Extension package:  $(pwd)/dist/side-panel-ai-zen.xpi

Load in Zen:
  - First:       about:config -> extensions.experiments.enabled = true (the add-on is invalid without it)
  - Try it now:  about:debugging#/runtime/this-firefox -> Load Temporary Add-on -> extension/manifest.json
  - Keep it:     about:config -> xpinstall.signatures.required = false,
                 then about:addons -> gear -> Install Add-on From File -> dist/side-panel-ai-zen.xpi
EOF
