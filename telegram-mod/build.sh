#!/usr/bin/env bash
# Builds the noobGram APK: Telegram Web A (pinned commit) + the noobGram patch, packed into the Android shell.
# Needs: git, Node.js 24+ with npm 12, JDK 17+, Android SDK (ANDROID_HOME) with platform 35 and build-tools 35.
# Optional: TELEGRAM_API_ID / TELEGRAM_API_HASH from my.telegram.org to build the keys in;
#           without them the app asks for the keys on the first launch.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="${WORK:-$HERE/.work}"
UPSTREAM=https://github.com/Ajaxy/telegram-tt.git
COMMIT=f67802b364a51aa74f2dce30efeaeb648b8a4862

mkdir -p "$WORK"
if [ ! -d "$WORK/telegram-tt/.git" ]; then
  git init -q "$WORK/telegram-tt"
  git -C "$WORK/telegram-tt" fetch -q --depth 1 "$UPSTREAM" "$COMMIT"
  git -C "$WORK/telegram-tt" checkout -q FETCH_HEAD
  git -C "$WORK/telegram-tt" apply "$HERE/web/noobgram.patch"
fi

cd "$WORK/telegram-tt"
[ -d node_modules ] || npm ci --no-audit --no-fund
TELEGRAM_API_ID="${TELEGRAM_API_ID:-0}" TELEGRAM_API_HASH="${TELEGRAM_API_HASH:--}" \
  APP_TITLE=noobGram BASE_URL=https://appassets.androidplatform.net/ \
  NODE_OPTIONS=--max-old-space-size=8192 npm run build:production

ASSETS="$HERE/android/app/src/main/assets/web"
rm -rf "$ASSETS" && mkdir -p "$ASSETS"
cp -r dist/. "$ASSETS/"
find "$ASSETS" -name '*.map' -delete

cd "$HERE/android"
if [ ! -f noobgram.keystore ]; then
  echo "No noobgram.keystore: creating a new signing key (keep it, updates need the same key)"
  keytool -genkeypair -keystore noobgram.keystore -alias noobgram -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "${NOOBGRAM_KEYSTORE_PASS:-noobgram}" -keypass "${NOOBGRAM_KEYSTORE_PASS:-noobgram}" -dname "CN=noobGram"
fi
./gradlew assembleRelease
cp app/build/outputs/apk/release/app-release.apk "$HERE/noobGram.apk"
echo "Done: $HERE/noobGram.apk"
