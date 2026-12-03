#!/usr/bin/env bash
# sourced by the catalog scripts (publish_places.sh, integrate_erin_layers.sh): the ONE place in this repo's shell that
# says where the gazetteer is read and how it is published. nothing here or in its callers names a store or its CLI:
#
#   read     https://storage.oceanmetrics.io/<key> (the storage Worker over R2; public, no credentials)
#   publish  oceanmetrics/platform scripts/om-publish.sh <local dir|file> <prefix>: the one publisher of the bucket
#            (the stores OM_STORE names; a DRY RUN unless --really; never deletes; content types from the extension)
#
# 2026-12: the AWS S3 bucket the gazetteer was first published to is frozen, then deleted. the AWS CLI and
# `portolan push` wrote to it directly and are gone from these scripts (app/src/lib/noS3.test.ts fails on one).

# where the published files are read (override OM_STORAGE_BASE for a preview host)
OM_STORAGE_BASE="${OM_STORAGE_BASE:-https://storage.oceanmetrics.io}"
OM_STORAGE_BASE="${OM_STORAGE_BASE%/}"
# the gazetteer's prefix in the bucket, and its public URL (no trailing slash)
GAZETTEER_PREFIX="gazetteer"
GAZETTEER_URL="$OM_STORAGE_BASE/$GAZETTEER_PREFIX"

# P: the publisher. OM_PUBLISH wins (the workflows check platform out and set it); else a platform checkout next to
# this repo; else ~/Github/oceanmetrics/platform. a missing one stops the caller (as indicators/scripts/om_publish_path.sh)
om_publish_bin() {
  P="${OM_PUBLISH:-}"
  if [ -z "$P" ]; then
    local c
    for c in "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/platform/scripts/om-publish.sh" \
             "$HOME/Github/oceanmetrics/platform/scripts/om-publish.sh"; do
      if [ -x "$c" ]; then P="$c"; break; fi
    done
  fi
  [ -n "$P" ] && [ -x "$P" ] || { echo "om-publish.sh not found (set OM_PUBLISH to oceanmetrics/platform scripts/om-publish.sh)" >&2; return 1; }
}

# storage_get <key under the gazetteer> <local file>: one published object. a missing one is an error (never an empty
# file to merge into). the Worker caches JSON for 60 s: a file another publisher wrote less than a minute ago can be
# read stale, so do not run two publishers of the root files (catalog.json, versions.json) in the same minute
storage_get() {
  curl -fsS --retry 2 -o "$2" "$GAZETTEER_URL/$1" || { echo "cannot read $GAZETTEER_URL/$1" >&2; return 1; }
}

# publish_collection <mode> <catalog/gazetteer dir> <slug>: one collection folder to gazetteer/<slug>/, the data
# first and collection.json last (a reader never follows a link to a file that is not there yet). .portolan/ is local
# bookkeeping; h3/ is the place x H3 membership oceanmetrics/places builds and publishes. <mode> is --dry-run or --really
publish_collection() {
  "$P" "$1" --exclude '.portolan/*' --exclude 'h3/*' --exclude '.gitignore' \
    --last 'versions.json' --last 'collection.json' "$2/$3" "$GAZETTEER_PREFIX/$3"
}

# publish_root_file <mode> <local file> <name>: one file of the gazetteer root (catalog.json, versions.json), under <name>
publish_root_file() {
  "$P" "$1" --as "$3" "$2" "$GAZETTEER_PREFIX"
}
