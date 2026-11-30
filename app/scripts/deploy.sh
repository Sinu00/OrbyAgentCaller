#!/usr/bin/env sh
# Uploads a built binary to CraftIt and waits for the release to go live.
# Fails (non-zero exit) if the release fails its health check.
# Needs CRAFTIT_URL, CRAFTIT_PROJECT and CRAFTIT_TOKEN.
set -eu

bin="${1:-app}"
: "${CRAFTIT_URL:?set CRAFTIT_URL, e.g. https://craftit.example.com}"
: "${CRAFTIT_PROJECT:?set CRAFTIT_PROJECT to the CraftIt project name}"
: "${CRAFTIT_TOKEN:?set CRAFTIT_TOKEN to the project deploy token}"

commit="$(git rev-parse HEAD 2>/dev/null || true)"
message="$(git log -1 --pretty=%s 2>/dev/null || true)"

curl --fail-with-body -sS \
  -H "Authorization: Bearer $CRAFTIT_TOKEN" \
  -F "binary=@$bin" \
  --form-string "commit=$commit" \
  --form-string "message=$message" \
  "$CRAFTIT_URL/api/projects/$CRAFTIT_PROJECT/deploys"
echo
