/**
 * A stand-in for `systemd-run --scope`, for tests of what starts a process in
 * a systemd scope of its own (the Claude Code mod's launch wrapper, the
 * detached Inbox's start).
 */

// A systemd-run that does what `systemd-run --scope` does with its command
// (systemd's replace_env_argv, then exec): a word that is `$NAME` becomes the
// variable split on whitespace (or nothing), `${NAME}` inside a word becomes
// the variable, and `$$` becomes `$`. A script for Bun: it appends a line to
// $FAKE_CALLS per call.
export const EXPANDING_SYSTEMD_RUN = [
  "const { appendFileSync } = require('node:fs')",
  "const { spawnSync } = require('node:child_process')",
  "appendFileSync(process.env.FAKE_CALLS, 'called\\n')",
  'const env = process.env',
  'const valid = (n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n)',
  'function inWord(w) {',
  "  let out = ''",
  '  for (let i = 0; i < w.length;) {',
  "    if (w[i] === '$' && w[i + 1] === '$') { out += '$'; i += 2; continue }",
  "    if (w[i] === '$' && w[i + 1] === '{') {",
  "      const end = w.indexOf('}', i + 2)",
  '      const name = end < 0 ? null : w.slice(i + 2, end)',
  "      if (name !== null && !name.includes(':')) { out += env[name] ?? ''; i = end + 1; continue }",
  '    }',
  '    out += w[i]; i += 1',
  '  }',
  '  return out',
  '}',
  'const args = process.argv.slice(2)',
  "const command = args.slice(args.indexOf('--') + 1)",
  'const run = []',
  'for (const w of command) {',
  "  if (w[0] === '$' && w[1] !== '{' && w[1] !== '$') {",
  '    const name = w.slice(1)',
  '    if (valid(name) && env[name] !== undefined) run.push(...env[name].split(/\\s+/).filter(Boolean))',
  '    continue',
  '  }',
  '  run.push(inWord(w))',
  '}',
  "process.exit(spawnSync(run[0], run.slice(1), { stdio: 'inherit', env }).status ?? 1)",
].join('\n')

// Words a person can type into a file name or a request, each of which some
// layer between the mod and the CLI has mangled at one time or another.
export const HOSTILE_WORDS = [
  '$HOME', '$TODO.md', 'a$$b', '${HOME}/x', '$', '$$', 'price-$5', '$(touch pwned)', '`touch pwned`',
  "it's", '"quoted"', 'two words', 'line\nbreak', 'trailing\n', '', '-x', '--', '--version',
  '%n %u %h', 'naïve 文字 🚀', '\\back\\slash', 'tab\there', '*', '~', ';', '|',
]
