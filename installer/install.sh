#!/bin/sh
# Installs or updates NetroBot on Linux or macOS. Your data, in ~/.netrobot, is not touched.
#   curl -fsSL https://raw.githubusercontent.com/ya-spark/netrobot/main/installer/install.sh | sh
set -e
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) name=linux-x64 ;;
  Darwin-arm64) name=macos-arm64 ;;
  *) echo "There is no ready-made NetroBot for this computer. See the README to run it from the code."; exit 1 ;;
esac
to="${NETROBOT_APP:-$HOME/.local/share/netrobot-app}"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
base="https://github.com/ya-spark/netrobot/releases/latest/download"
curl -fsSL "$base/netrobot-$name.tar.gz" -o "$temp/netrobot-$name.tar.gz"
curl -fsSL "$base/SHA256SUMS" -o "$temp/SHA256SUMS"
(cd "$temp" && grep " netrobot-$name.tar.gz\$" SHA256SUMS | (sha256sum -c - 2>/dev/null || shasum -a 256 -c -))
tar -xzf "$temp/netrobot-$name.tar.gz" -C "$temp"
rm -rf "$to"
mkdir -p "$(dirname "$to")" "$HOME/.local/bin"
mv "$temp/netrobot" "$to"
ln -sf "$to/netrobot" "$HOME/.local/bin/netrobot"
echo "NetroBot is installed. Run: $HOME/.local/bin/netrobot"
