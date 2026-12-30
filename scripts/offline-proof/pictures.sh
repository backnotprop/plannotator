#!/bin/bash
# unshare -rnm ./pictures.sh <compiled plannotator> <outdir> <server|offline>
# Same sandbox as inner.sh (loopback only, a stand-in company server on 127.0.0.1:8443 that announces release 0.2.0).
HERE=$(cd "$(dirname "$0")" && pwd)
BIN=$1; OUT=$2; MODE=$3
mkdir -p $OUT
ip link set lo up
T=$(mktemp -d); cp -a /etc/. $T/ 2>/dev/null; mount --bind $T /etc
mkdir -p /etc/plannotator
if [ "$MODE" = server ]; then echo '{"server":"http://127.0.0.1:8443"}' > /etc/plannotator/managed-settings.json; else echo '{"offline":true}' > /etc/plannotator/managed-settings.json; fi
STAND_TAG=${STAND_TAG:-v99.0.0} python3 -I $HERE/stand.py $OUT/stand.log & S=$!
sleep 1
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-/home/user/.cache/ms-playwright}
export HOME=$OUT/home PLANNOTATOR_DATA_DIR=$OUT/data NO_COLOR=1
mkdir -p $HOME $PLANNOTATOR_DATA_DIR
cd $HERE && node pictures.mjs $BIN $OUT $MODE
kill $S
