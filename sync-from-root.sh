#!/usr/bin/env bash
set -euo pipefail

# Syncs application code from the parent ShopeeApp directory into ./docker
# without touching ./docker/data or ./docker/.env.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

rm -rf "${SCRIPT_DIR}/src" "${SCRIPT_DIR}/public" "${SCRIPT_DIR}/extension"
cp "${ROOT_DIR}/package.json" "${SCRIPT_DIR}/package.json"
cp -R "${ROOT_DIR}/src" "${SCRIPT_DIR}/src"
cp -R "${ROOT_DIR}/public" "${SCRIPT_DIR}/public"
cp -R "${ROOT_DIR}/extension" "${SCRIPT_DIR}/extension"

echo "Synced package.json, src/, public/, and extension/ into ${SCRIPT_DIR}"
