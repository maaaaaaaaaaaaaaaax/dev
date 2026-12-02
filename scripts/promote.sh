#!/usr/bin/env bash
# Updates the installed copy of dev (~/.dev) to the latest main.
set -euo pipefail

cd "${DEV_HOME:-$HOME/.dev}"
git pull --ff-only
pnpm install --frozen-lockfile
pnpm build
dev doctor
