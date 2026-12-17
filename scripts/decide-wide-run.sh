#!/bin/sh
set -eu
sh scripts/decide-shots.sh
bun run scripts/review-look-shots.ts review
