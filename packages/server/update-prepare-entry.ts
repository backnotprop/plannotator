/**
 * `update-prepare` and `update-host` alone, for the update wrapper tests: they
 * point the launch's binary and entry (PLANNOTATOR_UPDATE_BINARY /
 * PLANNOTATOR_UPDATE_ENTRY, InstallerLaunch.prepare) at `bun <this file>`,
 * since the compiled binary is not built in the test job.
 */
import { runUpdateHost, UPDATE_HOST_COMMAND } from "./auto-update";
import { runUpdatePrepareCommand } from "./update-prepare";
import { runUpdateStageCommand, UPDATE_STAGE_COMMAND } from "./update-stage";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";

const argv = process.argv.slice(2);
process.exit(
  argv[0] === "update-prepare"
    ? await runUpdatePrepareCommand(argv.slice(1), { platform: process.platform })
    : argv[0] === UPDATE_HOST_COMMAND
      ? await runUpdateHost()
      : argv[0] === UPDATE_STAGE_COMMAND
        ? await runUpdateStageCommand(argv.slice(1), { platform: process.platform, dataDir: getPlannotatorDataDir() })
        : 2,
);
