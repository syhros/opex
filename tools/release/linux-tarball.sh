#!/usr/bin/env bash
# Builds opex-server-<version>-linux-<arch>.tar.gz: a portable Node, the server with its production
# dependencies, the web app, a systemd unit and an install script. Run on Linux from the repo root
# after `pnpm install --frozen-lockfile`:
#   tools/release/linux-tarball.sh [output-dir]
# The Node version is pinned below (override with OPEX_NODE_VERSION) and checked against
# nodejs.org's SHASUMS256.txt.
set -euo pipefail

NODE_VERSION="${OPEX_NODE_VERSION:-22.23.5}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT_DIR="$(mkdir -p "${1:-$ROOT/release}" && cd "${1:-$ROOT/release}" && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
case "$(uname -m)" in
  x86_64) ARCH=x64 ;;
  aarch64 | arm64) ARCH=arm64 ;;
  *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac
NAME="opex-server-$VERSION-linux-$ARCH"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
STAGE="$WORK/$NAME"
mkdir -p "$STAGE"

echo "== building web and server ($VERSION)"
cd "$ROOT"
pnpm --filter @opex/web build
pnpm --filter @opex/server build
# A flat node_modules (no symlinks into a store), so the folder can be moved or copied freely.
pnpm --filter @opex/server deploy --prod --config.node-linker=hoisted "$STAGE/server"
rm -rf "$STAGE/server/src" "$STAGE/server/test"
cp -r apps/web/dist "$STAGE/web"

echo "== fetching Node $NODE_VERSION ($ARCH)"
NODE_TGZ="node-v$NODE_VERSION-linux-$ARCH.tar.xz"
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/$NODE_TGZ" -o "$WORK/$NODE_TGZ"
curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/SHASUMS256.txt" -o "$WORK/SHASUMS256.txt"
(cd "$WORK" && grep " $NODE_TGZ\$" SHASUMS256.txt | sha256sum -c -)
mkdir -p "$STAGE/node"
tar -xJf "$WORK/$NODE_TGZ" -C "$STAGE/node" --strip-components=1
rm -rf "$STAGE/node/include" "$STAGE/node/share" "$STAGE/node/lib/node_modules/npm" "$STAGE/node/lib/node_modules/corepack" \
  "$STAGE/node/bin/npm" "$STAGE/node/bin/npx" "$STAGE/node/bin/corepack"

cp tools/release/linux/opex tools/release/linux/install.sh tools/release/linux/opex.service tools/release/linux/opex.env "$STAGE/"
chmod +x "$STAGE/opex" "$STAGE/install.sh"
cp LICENSE THIRD_PARTY_NOTICES.md CHANGELOG.md "$STAGE/"
cp tools/release/linux/README.txt "$STAGE/README.txt"

echo "== smoke test"
SMOKE_DATA="$WORK/smoke-data"
PORT=6799 HOST=127.0.0.1 DATA_DIR="$SMOKE_DATA" MEDIA_ROOTS="$WORK" "$STAGE/opex" > "$WORK/smoke.log" 2>&1 &
PID=$!
ok=0
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:6799/api/health > "$WORK/health.json" 2>/dev/null; then ok=1; break; fi
  sleep 0.5
done
kill "$PID" 2>/dev/null || true
wait "$PID" 2>/dev/null || true
if [ "$ok" != 1 ]; then cat "$WORK/smoke.log" >&2; echo "smoke test failed: no /api/health" >&2; exit 1; fi
grep -q "\"version\":\"$VERSION\"" "$WORK/health.json" || { cat "$WORK/health.json" >&2; echo "smoke test: wrong version" >&2; exit 1; }
rm -rf "$SMOKE_DATA"

tar -C "$WORK" -czf "$OUT_DIR/$NAME.tar.gz" "$NAME"
echo "wrote $OUT_DIR/$NAME.tar.gz"
