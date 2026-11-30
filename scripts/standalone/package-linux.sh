#!/usr/bin/env bash
set -euo pipefail

BUNDLE_DIR="${1:-release-staging/muzak}"
OUT_DIR="${2:-release-artifacts}"
ARCH="${3:-x64}"

if [ "$ARCH" = "arm64" ]; then
  APPIMAGE_ARCH="aarch64"
else
  APPIMAGE_ARCH="x86_64"
fi

mkdir -p "$OUT_DIR"

echo "=== Creating Linux .tar.gz archive ($ARCH) ==="
TAR_PATH="$OUT_DIR/muzak-linux-${ARCH}.tar.gz"
BUNDLE_BASE="$(basename "$BUNDLE_DIR")"
if [ "$BUNDLE_BASE" = "muzak" ]; then
  tar -C "$(dirname "$BUNDLE_DIR")" -czf "$TAR_PATH" "muzak"
else
  tar -C "$(dirname "$BUNDLE_DIR")" --transform "s|^${BUNDLE_BASE}|muzak|" -czf "$TAR_PATH" "$BUNDLE_BASE"
fi
echo "Created $TAR_PATH"

echo "=== Creating Linux .AppImage ($APPIMAGE_ARCH) ==="
WORK_DIR="$(mktemp -d)"
trap 'rm -rf "$WORK_DIR"' EXIT

APPDIR="$WORK_DIR/Muzak.AppDir"
mkdir -p "$APPDIR/usr/lib/muzak"
cp -a "$BUNDLE_DIR"/. "$APPDIR/usr/lib/muzak/"
cp "$BUNDLE_DIR/assets/muzak-icon.png" "$APPDIR/muzak.png"
cp "$BUNDLE_DIR/assets/muzak-icon.png" "$APPDIR/.DirIcon"

cat > "$APPDIR/muzak.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Muzak
Comment=High-performance self-contained Discord music bot
Exec=AppRun
Icon=muzak
Categories=AudioVideo;Audio;
Terminal=true
EOF

cat > "$APPDIR/AppRun" <<'EOF'
#!/usr/bin/env sh
set -eu
HERE="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
export MUZAK_BUNDLE_DIR="$HERE/usr/lib/muzak"
exec "$MUZAK_BUNDLE_DIR/runtime/node" "$MUZAK_BUNDLE_DIR/bot/dist/standalone/launcher.js" "$@"
EOF
chmod +x "$APPDIR/AppRun"

APPIMAGETOOL="$WORK_DIR/appimagetool"
curl -fsSL "https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-${APPIMAGE_ARCH}.AppImage" -o "$APPIMAGETOOL"
chmod +x "$APPIMAGETOOL"

APPIMAGE_PATH="$OUT_DIR/Muzak-linux-${APPIMAGE_ARCH}.AppImage"
ARCH="$APPIMAGE_ARCH" "$APPIMAGETOOL" --appimage-extract-and-run --no-appstream "$APPDIR" "$APPIMAGE_PATH"
chmod +x "$APPIMAGE_PATH"
echo "Created $APPIMAGE_PATH"
