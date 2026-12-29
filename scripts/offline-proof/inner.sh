#!/bin/bash
# Runs the real flows in a network namespace with only loopback: unshare -rnm ./inner.sh <compiled plannotator> <outdir> <managed-settings JSON, or none>; then ./summ.sh <outdir>.
# Every name looked up (dns.log) is a connection attempt; stand.log is what reached the stand-in company server on 127.0.0.1:8443.
# inner.sh <bin> <outdir> <managed-json-or-none>
HERE=$(cd "$(dirname "$0")" && pwd)
BIN=$1; OUT=$2; MAN=$3
mkdir -p $OUT; rm -f $OUT/*.log
ip link set lo up
T=$(mktemp -d); cp -a /etc/. $T/ 2>/dev/null; mount --bind $T /etc
rm -f /etc/resolv.conf; echo "nameserver 127.0.0.1" > /etc/resolv.conf
if [ "$MAN" != none ]; then mkdir -p /etc/plannotator; echo "$MAN" > /etc/plannotator/managed-settings.json; fi
python3 -I /tmp/proof/dns.py $OUT/dns.log & D=$!
python3 -I /tmp/proof/stand.py $OUT/stand.log & S=$!
sleep 1
export HOME=$OUT/home PLANNOTATOR_DATA_DIR=$OUT/data PLANNOTATOR_BROWSER=/usr/bin/true NO_COLOR=1
mkdir -p $HOME $PLANNOTATOR_DATA_DIR $OUT/bin; printf "#!/bin/sh\nexit 1\n" > $OUT/bin/claude; chmod +x $OUT/bin/claude; export PATH=$OUT/bin:$PATH
unset CI NO_ANON_PING DO_NOT_TRACK GITHUB_ACTIONS
strace -f -qq -e trace=connect -s 100 -o $OUT/connect.log python3 -I /tmp/proof/driver.py $BIN $OUT
kill $D $S 2>/dev/null
