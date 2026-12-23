#!/usr/bin/env bash
# Print a key for everything the UI tests read. Two commits with the same key
# (e.g. a PR's merge ref and the squash commit it becomes) give the same result.
set -euo pipefail
hashes=$(git rev-parse HEAD:docs HEAD:tests/ui HEAD:tests/fixtures HEAD:.github/workflows/ui-tests.yml)
sha256sum <<<"$hashes" | cut -c1-40
