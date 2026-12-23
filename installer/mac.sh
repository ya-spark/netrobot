#!/bin/sh
# Makes NetroBot.app and the disk image it is shared in, from dist/netrobot.
set -e
cd "$(dirname "$0")/.."
app=dist/dmg/NetroBot.app
rm -rf dist/dmg
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp -R dist/netrobot "$app/Contents/Resources/netrobot"
cat > "$app/Contents/MacOS/NetroBot" <<'END'
#!/bin/sh
# A window shows that it runs, and closing the window stops it.
exec open -a Terminal "$(cd "$(dirname "$0")/../Resources/netrobot" && pwd)/netrobot"
END
chmod +x "$app/Contents/MacOS/NetroBot"
cat > "$app/Contents/Info.plist" <<END
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>NetroBot</string>
  <key>CFBundleIdentifier</key><string>io.github.ya-spark.netrobot</string>
  <key>CFBundleExecutable</key><string>NetroBot</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION:-0.0.0}</string>
</dict></plist>
END
ln -s /Applications dist/dmg/Applications
hdiutil create -volname NetroBot -srcfolder dist/dmg -ov -format UDZO "dist/NetroBot-$(uname -m).dmg"
