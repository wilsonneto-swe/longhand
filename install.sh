#!/bin/sh
# Builds Longhand from this checkout and installs it in Applications (macOS).
#
#   ./install.sh            build and install (or reinstall) this checkout
#   ./install.sh --update   git pull first, then build and install: how to update
#
# The app is built on this Mac, so macOS opens it without asking you to allow it (a downloaded app needs
# "Open Anyway" once per version). It goes to /Applications, or ~/Applications when /Applications isn't
# writable; LONGHAND_INSTALL_DIR picks another folder. Needs git and Node.js 22.13 or later.
set -eu
cd "$(dirname "$0")"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
fail() {
  printf 'install.sh: %s\n' "$*" >&2
  exit 1
}

[ "$(uname -s)" = Darwin ] || fail "this script installs the macOS app. Elsewhere, run: npm install && npm start (see the README)."
command -v git >/dev/null 2>&1 || fail "git is needed: install Apple's command line tools with: xcode-select --install"
command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || fail "Node.js 22.13 or later is needed: https://nodejs.org"
node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' ||
  fail "Node.js 22.13 or later is needed (this is $(node -v)): https://nodejs.org"

if [ "${1:-}" = --update ]; then
  say "Updating the checkout"
  git pull --ff-only
elif [ -n "${1:-}" ]; then
  fail "unknown option $1 (use --update, or nothing)"
fi

# The Mac's chip: hw.optional.arm64 says Apple silicon even when this shell runs under Rosetta.
arch=x64
out=dist/mac
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
  out=dist/mac-arm64
fi

dest="${LONGHAND_INSTALL_DIR:-/Applications}"
if [ -z "${LONGHAND_INSTALL_DIR:-}" ] && [ ! -w "$dest" ]; then dest="$HOME/Applications"; fi
mkdir -p "$dest"
app="$dest/Longhand.app"
if pgrep -f "$app/Contents/MacOS/Longhand" >/dev/null 2>&1; then
  fail "Longhand is running from $app: quit it (Cmd+Q), then run this again."
fi

say "Installing the dependencies"
npm ci --no-audit --no-fund

say "Building Longhand for this Mac ($arch)"
npm run build
npx electron-builder --mac dir "--$arch" --publish never

say "Installing it in $dest"
rm -rf "$app"
ditto "$out/Longhand.app" "$app"

version=$(node -p "require('./package.json').version")
printf '\nLonghand %s is in %s.\n' "$version" "$dest"
printf 'Open it from Launchpad or Spotlight, or with: open -a Longhand ~/code/my-project\n'
printf 'To update later: ./install.sh --update\n'
