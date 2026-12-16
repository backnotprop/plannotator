# Usage: bash .boat/job.sh "<e2e names>" [unit]
set -u
export CI=1
bun install --frozen-lockfile >/tmp/install.log 2>&1 || { tail -30 /tmp/install.log; exit 1; }
rc=0
if [ "${2:-}" = unit ]; then
  for p in inbox ui core server; do [ -f packages/$p/tsconfig.json ] && { npx tsc --noEmit -p packages/$p/tsconfig.json > /tmp/tsc-$p.log 2>&1 || { echo "TSC $p FAILED"; head -20 /tmp/tsc-$p.log; rc=1; }; }; done
  echo "type checks done rc=$rc"
  F=$(grep -rlE "WorkLine|StepsButton|runAction|RunSteps|floatingFoot|ReplyBox|ThreadPane|coordinatorScreen|inbox\.css|coordinator\.css|chatBox|ComposeFiles|inbox-size-ceilings|agents-md-size" packages/inbox packages/ui tests scripts --include='*.test.ts' --include='*.test.tsx' --exclude-dir=node_modules; ls packages/inbox/coordinator/*.test.ts* packages/inbox/parts/*.test.ts* packages/inbox/steps/*.test.ts* packages/server/inbox-run-steps*.test.ts)
  bun run test:sandbox $(echo "$F" | sort -u) > unit.txt 2>&1 || rc=1
  grep -E "^\(fail\)|^ +[0-9]+ (pass|fail)$|test-sandbox:" unit.txt | sort | uniq -c
fi
(bun run build:review && bun run build:hook) >/tmp/build.log 2>&1 || { tail -40 /tmp/build.log; exit 1; }
mkdir -p .local
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator | tail -2
unset CI
export PLANNOTATOR_CHAT_BOX_SHOTS=$PWD/box-out PLANNOTATOR_CHAT_BOX_FILM=1; mkdir -p box-out
bunx playwright test -c tests/e2e/playwright.config.ts $1 --retries=0 > e2e.txt 2>&1 || rc=1
grep -vE "^\s*$" e2e.txt | tail -170
exit $rc
