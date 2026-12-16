#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${PROJECT_ROOT}"
if [[ ! -d node_modules ]]; then
  npm ci
fi
if [[ -n "${FJ_VERIFIED_PAGES_SHA256:-}" ]]; then
  # A cutover uses the exact prebuilt files that passed the local browser check.
  [[ "$FJ_VERIFIED_PAGES_SHA256" =~ ^[a-f0-9]{64}$ ]]
  node scripts/release-assets.mjs "$FJ_VERIFIED_PAGES_SHA256"
else
  node scripts/build_web.mjs --require-config
fi
./node_modules/.bin/wrangler pages deploy out \
  --commit-hash "$(git rev-parse HEAD)" \
  --project-name fishjoongo-helper \
  --branch master
