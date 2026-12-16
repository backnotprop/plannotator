set -e
find . -name '._*' -not -path './node_modules/*' -delete
export CI=1
bun install --frozen-lockfile >install.log 2>&1
bun run --cwd apps/review build >build.log 2>&1 && bun run build:hook >>build.log 2>&1
mkdir -p .local shots
bun build apps/hook/server/index.ts --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-autoload-tsconfig --no-compile-autoload-package-json --define '__CLI_VERSION__="0.0.0-dev"' --outfile .local/plannotator >>build.log 2>&1
bunx playwright test -c tests/e2e/playwright.config.ts look-first-message.spec.ts --project chromium || true
ls shots/*
