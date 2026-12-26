/** The diff code of two checkouts, loaded side by side, for the scripts that compare it without a server. */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as ReviewCore from "../../packages/shared/review-core";

export interface Side {
  core: typeof ReviewCore;
  runtime: ReviewCore.ReviewGitRuntime;
}

export function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** `--base <checkout> --next <checkout>`; `home` replaces the person's own Git settings, which would change what is compared. */
export async function twoCheckouts(home: string): Promise<[Side, Side]> {
  Object.assign(process.env, {
    HOME: home, XDG_CONFIG_HOME: home, GIT_CONFIG_NOSYSTEM: "1", PLANNOTATOR_DATA_DIR: join(home, "data"),
    GIT_AUTHOR_NAME: "Review", GIT_AUTHOR_EMAIL: "review@example.com", GIT_COMMITTER_NAME: "Review", GIT_COMMITTER_EMAIL: "review@example.com",
  });
  return await Promise.all([flag("base"), flag("next")].map(async (path): Promise<Side> => {
    if (!path || !existsSync(path)) throw new Error("Needs --base <checkout> --next <checkout>");
    return {
      core: await import(join(resolve(path), "packages/shared/review-core.ts")),
      runtime: (await import(join(resolve(path), "packages/server/vcs.ts"))).gitRuntime,
    };
  })) as [Side, Side];
}
