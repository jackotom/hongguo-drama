#!/bin/sh
# Usage: build-translate-helper-mac.sh arm64|x64 [...]
# Needs an Xcode with the macOS 26 SDK. Without one, the helper is left out and the app offers only the AI engine.
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"

DEVELOPER=""
for candidate in "$(xcode-select -p 2>/dev/null || true)" /Applications/Xcode*.app/Contents/Developer; do
    [ -d "$candidate" ] || continue
    sdk="$(DEVELOPER_DIR="$candidate" xcrun --sdk macosx --show-sdk-version 2>/dev/null || true)"
    case "${sdk%%.*}" in ''|*[!0-9]*) continue ;; esac
    if [ "${sdk%%.*}" -ge 26 ]; then DEVELOPER="$candidate"; break; fi
done
if [ -z "$DEVELOPER" ]; then
    printf '%s\n' "::warning::No Xcode with the macOS 26 SDK. The app is built without macOS translation."
    exit 0
fi

for ARCH in "$@"; do
    case "$ARCH" in
        arm64) TARGET_ARCH=arm64 ;;
        x64) TARGET_ARCH=x86_64 ;;
        *) printf '%s\n' "Architecture must be arm64 or x64." >&2; exit 1 ;;
    esac
    OUT="$ROOT/build/translate-helper/darwin-$ARCH"
    mkdir -p "$OUT"
    DEVELOPER_DIR="$DEVELOPER" xcrun --sdk macosx swiftc -O -target "$TARGET_ARCH-apple-macos13.0" \
        "$ROOT/scripts/translate-helper/main.swift" -o "$OUT/hongguo-translate"
done
