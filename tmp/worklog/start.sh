#!/bin/sh
# start.sh <binary> <sandbox dir>: a sandboxed Inbox with the stand-in agy on PATH. Reads ~/.plannotator/config.json, never writes it.
set -e
BIN=$1; R=$2
HERE=$(cd "$(dirname "$0")" && pwd)
rm -rf "$R"; mkdir -p "$R/home/code/release" "$R/data" "$R/agy/bin"
cp "$HERE/standin-agy.cjs" "$R/agy/bin/fake-agy.cjs"
NODE=$(command -v node)
printf '#!/bin/sh\nif [ "$1" != "acp" ]; then echo "agy: unknown command" >&2; exit 2; fi\nWL_SBX=%s exec %s %s/agy/bin/fake-agy.cjs "$@"\n' "$R" "$NODE" "$R" > "$R/agy/bin/agy"
chmod +x "$R/agy/bin/agy"
echo coord > "$R/mode"
python3 -I - "$R" <<'PY'
import json, sys
R = sys.argv[1]
src = json.load(open('/Users/ramos/.plannotator/config.json'))
keep = {k: src[k] for k in ['theme', 'inboxTextSize', 'inboxRows', 'inboxRowsRev', 'inboxListStart', 'inboxSidebar', 'inboxSidebarRev', 'inboxAgentStatus'] if k in src}
keep.update({k: v for k, v in src.items() if k.endswith('Intro')})
keep['inboxReveals'] = src.get('inboxReveals')
keep['inboxLaunch'] = {'enabled': True}
keep['experimental'] = {'coordinator': True}
keep['inboxNotifications'] = {'enabled': False, 'dismissed': True}
keep['inboxTour'] = {'version': 1, 'seen_at': None, 'finished_at': None, 'skipped_at': '2026-10-24T00:00:00.000Z', 'notify_again': False}
json.dump(keep, open(R + '/data/config.json', 'w'))
PY
cd "$R/home/code/release" && /usr/bin/git init -q
env -i PATH="$R/agy/bin:/usr/bin:/bin" HOME="$R/home" SHELL=/bin/sh STEP_MS=${STEP_MS:-2600} \
 PLANNOTATOR_DATA_DIR="$R/data" PLANNOTATOR_BROWSER=/usr/bin/true NO_BROWSER=/usr/bin/true \
 PLANNOTATOR_INBOX_CONNECT=0 PLANNOTATOR_INBOX_TAILSCALE=0 PLANNOTATOR_INBOX_PHONES=0 PLANNOTATOR_INBOX_NOTES=0 PLANNOTATOR_UPDATE_CHECK=0 \
 PLANNOTATOR_RELAY_URL=http://127.0.0.1:9 PLANNOTATOR_TEST_SANDBOX="$R" PLANNOTATOR_TEST_LAUNCH_PATH="$R/agy/bin:/usr/bin:/bin" \
 "$BIN" inbox --background
