set -e
npm i --silent --no-audit --no-fund >/dev/null 2>&1
npx playwright install chromium >/dev/null 2>&1 || true
node build.mjs
node shots.mjs 2>&1
if [ -n "$RECORD" ]; then node record.mjs 2>&1; fi
ls -la out out/shots | head -80
