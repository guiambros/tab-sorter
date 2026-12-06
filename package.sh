#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

VERSION="$(python3 -c "import json; print(json.load(open('manifest.json'))['version'])")"
OUT_FILE="extension/${1:-tab-sorter-${VERSION}.zip}"

RUNTIME_PATHS=(
  "manifest.json"
  "icons"
  "src"
)
rm -f "$OUT_FILE"
zip -r "$OUT_FILE" "${RUNTIME_PATHS[@]}" -x "*.DS_Store" "*__MACOSX*"
echo "Created Chrome Web Store package: ${ROOT_DIR}/${OUT_FILE}"
