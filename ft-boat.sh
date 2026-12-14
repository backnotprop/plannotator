set -e
bun install --frozen-lockfile 2>&1 | tail -1
(bun run build:review && bun run build:hook) > build.log 2>&1 || { tail -40 build.log; exit 1; }
mkdir -p .local out
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator 2>&1 | tail -1
export PLANNOTATOR_E2E_BINARY=$PWD/.local/plannotator PLANNOTATOR_COORDINATOR_FILE_TABS_SHOTS=$PWD/out
npx playwright test -c tests/e2e/playwright.config.ts inbox-coordinator-file-tabs --timeout=60000 -g "worker" 2>&1 | tee out/run.log | grep -vE "^\s*$|npm notice" | tail -70
