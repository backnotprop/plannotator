import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const e2e = join(import.meta.dir, 'e2e');

test("every Inbox browser spec runs the held-copy drift check (its test comes from tests/e2e/inbox-test.ts)", () => {
  const specs = readdirSync(e2e).filter((name) => /^inbox.*\.spec\.ts$/.test(name));
  expect(specs.length).toBeGreaterThan(0);
  const skipping = specs.filter((name) => {
    const own = readFileSync(join(e2e, name), 'utf8');
    // A spec that only runs shared cases takes its test from theirs.
    const cases = /from '\.\/([\w-]+\.cases)';/.exec(own)?.[1];
    const text = cases ? own + readFileSync(join(e2e, `${cases}.ts`), 'utf8') : own;
    return /^import \{[^}]*\btest\b[^}]*\} from '@playwright\/test';/m.test(text) || !text.includes("from './inbox-test'");
  });
  expect(skipping).toEqual([]);
});
