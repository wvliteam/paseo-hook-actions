#!/usr/bin/env bash
set -euo pipefail
port=${PREVIEW_PORT:-4173}
export BROWSER_TEST_URL="http://127.0.0.1:$port"
mkdir -p test-results
NO_COLOR=1 node node_modules/vite/bin/vite.js --config preview/vite.config.ts --port "$port" --strictPort >test-results/preview.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for attempt in {1..60}; do
  if ! kill -0 "$pid" 2>/dev/null; then break; fi
  if grep -q "127.0.0.1:$port/" test-results/preview.log && curl -fsS --max-time 2 "$BROWSER_TEST_URL/" >/dev/null; then
    npm run test:browser -- "$@"
    exit 0
  fi
  sleep 1
done
cat test-results/preview.log >&2
exit 1
