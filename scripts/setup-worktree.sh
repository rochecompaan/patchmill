#!/usr/bin/env bash
set -euo pipefail
# Include dev dependencies also when NODE_ENV=production: the checks need them.
npm ci --include=dev
