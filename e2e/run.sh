#!/usr/bin/env bash
# Full e2e run against a fresh test instance: rebuild, recreate opex-test (tmpfs data,
# so the setup wizard runs again), run Playwright, then Lighthouse.
#   ./e2e/run.sh                 # everything
#   ./e2e/run.sh playback.spec   # extra args go to `playwright test`
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p e2e/test-results e2e/screenshots
docker compose --profile e2e build
docker compose --profile e2e up -d --force-recreate mock-tmdb opex-test
for _ in $(seq 1 90); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' opex-opex-test-1)" = healthy ] && break
  sleep 2
done
docker compose --profile e2e run --rm -v "$PWD/e2e/test-results:/e2e/test-results" \
  -v "$PWD/e2e/screenshots:/e2e/screenshots" e2e \
  npx playwright test --reporter=list "$@"
