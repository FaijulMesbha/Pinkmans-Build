#!/usr/bin/env bash
# Pinkmans Build installer for Kali Linux (no sudo, no FUSE).
# Downloads the AppImage (or uses a local copy beside this script),
# extracts it into ~/.local/opt/pinkmans, and installs a launcher
# (~/.local/bin/pinkmans) plus a desktop entry.
set -euo pipefail

APPIMAGE_URL="https://github.com/FaijulMesbha/Pinkmans-Build/releases/download/pinkmans-build/PinkmansBuild-0.4.0-x86_64.AppImage"
OPT_DIR="$HOME/.local/opt/pinkmans"
INSTALL_DIR="$OPT_DIR/squashfs-root"
BIN_DIR="$HOME/.local/bin"
LAUNCHER="$BIN_DIR/pinkmans"
APPS_DIR="$HOME/.local/share/applications"
DESKTOP_FILE="$APPS_DIR/pinkmans.desktop"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# ── 1. Get the AppImage: prefer a local copy beside the script ──────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
APPIMAGE="$TMP_DIR/PinkmansBuild.AppImage"
LOCAL_APPIMAGE="$(ls "$SCRIPT_DIR"/PinkmansBuild-*.AppImage 2>/dev/null | head -n 1 || true)"
if [ -n "$LOCAL_APPIMAGE" ]; then
	echo "Using local AppImage: $LOCAL_APPIMAGE"
	cp "$LOCAL_APPIMAGE" "$APPIMAGE"
else
	echo "Downloading Pinkmans Build AppImage..."
	if command -v curl >/dev/null 2>&1; then
		curl -fSL --progress-bar -o "$APPIMAGE" "$APPIMAGE_URL"
	elif command -v wget >/dev/null 2>&1; then
		wget -O "$APPIMAGE" "$APPIMAGE_URL"
	else
		echo "Error: need curl or wget to download the AppImage." >&2
		exit 1
	fi
fi
chmod +x "$APPIMAGE"

# ── 2. Extract (no FUSE needed) and install ─────────────────────────────────
cd "$TMP_DIR"
"$APPIMAGE" --appimage-extract >/dev/null
if [ ! -d "$TMP_DIR/squashfs-root" ]; then
	echo "Error: extraction failed — squashfs-root not found." >&2
	exit 1
fi

mkdir -p "$OPT_DIR" "$BIN_DIR" "$APPS_DIR"
rm -rf "$INSTALL_DIR"
mv "$TMP_DIR/squashfs-root" "$INSTALL_DIR"
chmod +x "$INSTALL_DIR/AppRun" 2>/dev/null || true

# ── 3. Launcher ──────────────────────────────────────────────────────────────
cat > "$LAUNCHER" <<'EOF'
#!/usr/bin/env bash
exec "$HOME/.local/opt/pinkmans/squashfs-root/AppRun" --no-sandbox "$@"
EOF
chmod +x "$LAUNCHER"

# ── 4. Desktop entry (icon: any PNG inside the extracted AppImage) ──────────
ICON_PATH="$(find "$INSTALL_DIR/usr/share/icons" -type f -name '*.png' 2>/dev/null | head -n 1 || true)"
if [ -z "$ICON_PATH" ]; then
	ICON_PATH="$(find "$INSTALL_DIR" -type f -name 'icon*.png' 2>/dev/null | head -n 1 || true)"
fi
if [ -z "$ICON_PATH" ]; then
	ICON_PATH="$(find "$INSTALL_DIR" -type f -name '*.png' 2>/dev/null | head -n 1 || true)"
fi
{
	echo "[Desktop Entry]"
	echo "Type=Application"
	echo "Name=Pinkmans Build"
	echo "Comment=Learn spoken Arabic with the AI teacher"
	echo "Exec=$LAUNCHER --no-sandbox %U"
	if [ -n "$ICON_PATH" ]; then
		echo "Icon=$ICON_PATH"
	fi
	echo "Terminal=false"
	echo "Categories=Education;"
} > "$DESKTOP_FILE"

if command -v update-desktop-database >/dev/null 2>&1; then
	update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
fi

echo ""
echo "Pinkmans Build is installed."
echo "Start it anytime by running:  pinkmans"
echo "(If 'pinkmans' is not found, add ~/.local/bin to your PATH.)"
echo "It is also in your application menu as 'Pinkmans Build'."

# ── 5. Launch now if a display is available ─────────────────────────────────
if [ -n "${DISPLAY:-}" ]; then
	"$LAUNCHER" >/dev/null 2>&1 &
	echo "Starting Pinkmans Build..."
fi