#!/usr/bin/env bash
# Keep Jom's private packages outside the published source and leave its checkout alone.
set -euo pipefail
cd "$(dirname "$0")/../.."
source_dir="${JOM_DIR:-../jom}"
ref=0a72634bc174e5585ae65c69a6be3d89cb15b8f3
out="$PWD/.data/jom/$ref"
mkdir -p "$out/ledger/node_modules/@jom"
git -C "$source_dir" archive "$ref" ledger/src ledger/package.json contracts/src contracts/package.json | tar -xf - -C "$out"
ln -sfn ../../../contracts "$out/ledger/node_modules/@jom/contracts"
if [[ "${1:-}" == --engine ]]; then
  git -C "$source_dir" archive "$ref" kunang/src kunang/test/rivet kunang/package.json kunang/package-lock.json | tar -xf - -C "$out"
  cd "$out/kunang"
  npm install --ignore-scripts --omit=dev --no-audit --no-fund --save-exact rivetkit@3.1.3
fi
