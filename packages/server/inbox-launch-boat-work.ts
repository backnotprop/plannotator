/**
 * The code of an agent on boat, both ways (`LaunchBoatWork`). The agent works on the project as it is here, and what it
 * changes shows up in the person's folder as if it had worked there.
 *
 * Here, the launches of one folder share a bare repository (`Folder`) that reads the person's objects through
 * `alternates`: the snapshots of the worktree (every uncommitted and untracked file, ignored ones left out), the packs
 * that come back and the agent's replayed commits are written there, never into the person's repository or index. With
 * 1,000 agents on one repository nothing is done once per agent that once will do: those who wait to read the folder get
 * one read, those who lack the same get one pack, and a turn that changed nothing on either side runs no git at all. Only commits that land on the person's branch, and the agent's version of a file kept beside the person's,
 * go into the person's objects.
 *
 * `send` makes the folder there the folder here: one pack (a shallow history the first time, then only what changed)
 * and one script. When nothing changed it makes no request. `bring` asks for the agent's state and a pack of what it
 * made, and merges it in file by file against what both sides last agreed on: a file only the agent changed comes over,
 * a file the person changed too stays the person's, and the agent's version is kept (a ref here, a folder there) and
 * named to the agent in the words the next `send` answers with. The agent commits as the person, as an agent here does:
 * its commits come over as they are, so what it pushed is what is here; only when the person committed meanwhile are they
 * replayed on top.
 *
 * **Nothing here is removed or overwritten that the agent did not change itself.** What it changed is told by comparing
 * its folder with the copy it was sent, so that only counts when its folder is that copy: each `send` leaves a mark in the
 * repository there (`refs/plannotator/sent`), and what comes back without it (an empty new machine, a repository the agent
 * made anew) lands nothing. All of it is kept beside, the thread says so, and the agent gets the person's folder again.
 *
 * Coming back has two halves that know nothing of each other.
 *
 * - **Here** (`bring`, needs the machine). What the agent did since the last time comes as one parcel (`came/<n>` in the
 *   launch's folder): its state and a pack. It counts only once it is whole, checked and on disk; from then on its
 *   machine may sleep or go. Each has a number of its own: a later one never takes an earlier one's place.
 * - **In** (`BoatLanding`, needs nothing of boat: no key, no machine, no link). The parcels go into the person's folder in
 *   their order. One that can't (`WorkKept`: the folder's drive is out, it is no repository any more) waits, and is
 *   tried again until it can.
 *
 * The thread says where the work is whenever it isn't simply in the folder: waiting here, or beside the person's version.
 *
 * **A branch of its own** (`BoatPlace.branch`; the owner's coordinators, 2026-12-15: several agents in one checkout
 * overwrote each other). The agent starts from one commit (`boatFrom`), without what is uncommitted in the checkout, and is told
 * to commit what it hands over. Its commits come back as that branch, through the same parcels; the person's folder, its
 * files, index and current branch are never read or written for it (`landOwn`). What it did not commit is kept at
 * `refs/plannotator/uncommitted/<launch>`. A folder that is no repository, or has no commit yet, works as without one.
 *
 * Nothing that comes back runs here: packs are checked (`index-pack --strict` refuses a `.git` path), every write to the
 * folder goes through git's own checkout (no path through a symlink), and every git command here runs without hooks or
 * fsmonitor. Of the person's config only their name, email and remotes go there, a remote without any login in it: the
 * agent fetches and pushes with the sign-in of its machine. No credentials or hooks.
 */
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { writeAgentFileAtomic } from "./agent-files";
import { BoatLineError, boatMachine, BoatScriptError, type BoatFetch, type BoatMachine } from "./inbox-boat-machine";
import { PLANNOTATOR, shellQuote as q } from "./inbox-cloud-pack";
import type { BoatPlace, BoatSay, LaunchBoatWork } from "./inbox-launch-boat";

/** A pack up to this size rides in the script or its answer; a larger one goes through boat's file URLs. */
const INLINE = 256 * 1024;
/** Past this many new commits (another history checked out) only the tip goes, as a shallow one. */
const WALK = 1000;
/**
 * Files that hold secrets by their name: one the person never committed stays on the side it is on, though no
 * .gitignore names it. It is the weakest rule git reads, so a project's own `!.env.test` still has its say.
 */
export const SECRETS = [
  ...[".env", ".env.*", "*.env", ".envrc", ".envrc.*", ".dev.vars", ".dev.vars.*", "!.env.example", "!.env.sample", "!.env.template", "!.envrc.example", "!.dev.vars.example"],
  ...["*.pem", "*.key", "*.p8", "*.p12", "*.pfx", "*.ppk", "*.jks", "*.keystore", "*.kdbx", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519"],
  ...["*.tfvars", "*.tfvars.json", "*.tfstate", "*.tfstate.*", "!*.tfvars.example", ".terraformrc", "terraform.rc", "kubeconfig", "*.kubeconfig"],
  ...["secret.json", "secrets.json", "secret.y*ml", "secrets.y*ml", "secret.toml", "secrets.toml", "secret.txt", "secrets.txt", "*.secret", "*.secrets", "*.secrets.json", "*.secrets.y*ml", "local.settings.json"],
  ...["credentials", "credentials.json", "credentials.y*ml", "client_secret*.json", "service-account*.json", "service_account*.json", "serviceAccount*.json", "*-firebase-adminsdk-*.json", "gha-creds-*.json"],
  ...[".netrc", "_netrc", ".npmrc", ".pypirc", ".pgpass", ".my.cnf", ".htpasswd", ".s3cfg", ".boto", ".git-credentials", ".vault-token", ".vault_pass*", "*.ovpn", ".aws/", ".ssh/", ".gnupg/", ".kube/", ".docker/config.json"],
];
/** The usual ones a project ignores itself: an agent that misses something misses these first. */
const ENVS = [".env", ".env.local", ".env.development", ".env.development.local", ".envrc", ".dev.vars"];
/** Ignored in a folder that is not a git repository: they stay here, as a .gitignore would keep them. */
const PLAIN_EXCLUDE = ["node_modules/", ".DS_Store", ...SECRETS];

/**
 * How much of what nobody tracks goes along when it appears: above it the largest new folders stay, until the rest fits
 * (2026-12-15: 1.7 GB of pictures beside the code took 11 minutes before the agent began).
 */
const NEW_FILES_MAX = 100_000_000;

type Mode = "git" | "plain";
/** What no ignore file names, `SECRETS` apart (a plain folder's repository of ours has those in its own exclude file). */
const OTHERS: Record<Mode, string[]> = { git: ["--exclude-standard"], plain: ["--exclude-per-directory=.gitignore", "--exclude=node_modules/", "--exclude=.DS_Store"] };
interface Side {
  head: string | null;
  branch: string | null;
  tree: string;
}
interface Pending {
  /** The number of the agent's kept versions, and the tree of this one. */
  n: number;
  tree: string;
  files: string[];
  /** Its commits could not go on the branch: what they changed is in the folder, not committed. */
  unlanded: boolean;
  /** Its folder was not the copy it was sent: none of it landed. */
  strange?: boolean;
}
interface WorkState {
  v: 1;
  mode: Mode;
  format: string;
  /** Our repository of the folder. */
  dir: string;
  /** The machine all this is of: another one has nothing of it. */
  machine: string;
  /** The mark the last `send` left there. */
  mark: string;
  /** The folder here and the one there as of the last time they met. */
  here: Side;
  there: Side & { wip: string | null; tips?: string };
  /** Conflicts found by `bring`, for the next `send` to take over and name. */
  pending: Pending | null;
  /** What the agent is told before its next turn; cleared once it had one. */
  note: (Pending & { dir: string }) | null;
  kept: number;
  /** A landing that began: done again (never twice) if the Inbox stopped in the middle. */
  landing: { headM: string; ref: string; from: string | null; to: string; index: boolean; switchTo: string | null } | null;
  /** What a `send` with no answer yet makes of this: what comes back with its mark is compared with that. */
  sending?: WorkState;
  /** The files the thread was told of, that stay on the side they are on. */
  stayed?: string[];
  /** The agent's own branch; `here.head` is then that branch as we last left it, and `here.tree` says nothing. */
  own?: string;
  /** With `own`: the agent's commit that branch was last made from, whether or not it could go on the branch here. */
  took?: string | null;
  /** With `own`: something of its that it did not commit is kept here. */
  left?: true;
  /** What the agent is told before its first turn; cleared once it had one. */
  intro?: string | null;
}
/** Where what an agent with a branch of its own did not commit is kept, in the person's repository. */
const leftRef = (place: BoatPlace) => `refs/plannotator/uncommitted/${place.launchId}`;
/** Where commits of its that are not on its own branch are kept, by the name of the branch they are on there. */
const besideRef = (place: BoatPlace, name: string) => `refs/plannotator/branches/${place.launchId}/${name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/\.{2,}|^[.-]+|\.(?:lock)?$/g, "-")}`;
/** The branches an agent's repository has (`<commit> <name>` a line, `HEAD` for a commit it is on without one), those that hold nothing but what a remote has left out. */
const tipsOf = (side: { tips?: string }): Map<string, string> => new Map((side.tips ?? "").split("\n").flatMap((line) => (SHA.test(line.split(" ")[0]!) ? [[line.slice(line.indexOf(" ") + 1), line.split(" ")[0]!] as const] : [])));

export interface LaunchBoatWorkOptions {
  /** A launch's machine (tests: a stand-in). */
  machine: (id: string) => BoatMachine;
  /** Where our repositories of the person's folders are; default: beside the launches' folders. */
  folders?: string;
  log?: (line: string) => void;
  say?: BoatSay;
  /** The half that needs no machine, one per Inbox. Absent: one of its own. */
  landing?: BoatLanding;
}

/** What the agent did is on this computer, and can't go into the folder now: why. */
export class WorkKept extends Error {}
/** The same, and it never will: what came lacks something. Its machine, while it is there, is asked for it again. */
class WorkBroken extends WorkKept {}
/** What an agent did since the parcel before it, as it came from its machine: `<n>.json`, and its pack beside it. */
interface Came {
  n: number;
  at: string;
  M: Side & { wip: string; tips?: string };
  /** Its folder was not the copy it was sent: none of it lands. */
  strange: boolean;
  /** Git found everything it names. Absent: our repository could not be reached when it came. */
  checked?: true;
}
/** A pack ends in the checksum of all before it. */
function wholePack(pack: Uint8Array, format: string): boolean {
  const size = format === "sha256" ? 32 : 20;
  if (pack.length < 12 + size) return false;
  return Buffer.from(pack.subarray(-size)).equals(createHash(format === "sha256" ? "sha256" : "sha1").update(pack.subarray(0, -size)).digest());
}
/** On disk, not only with the system: what it was copied from may go right after. */
function writeDurably(file: string, bytes: Uint8Array | string): void {
  const fd = openSync(`${file}.new`, "w", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(`${file}.new`, file);
}
/** How long work waits here for a folder that can't take it, once its agent is deleted. */
const KEPT_DAYS = 30;
const AGAIN_MS = [10_000, 30_000, 60_000, 300_000];
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 200);
const named = (files: readonly string[]) => `${files.slice(0, 10).map((f) => `\`${f}\``).join(", ")}${files.length > 10 ? ` and ${files.length - 10} more` : ""}`;
/**
 * What an old history may hold that does no harm and git's strict check would refuse it for (dates and names an early
 * tool wrote, a zero before a file's mode). A path into `.git`, a broken or a missing object is refused as ever.
 */
const STRICT = `--strict=${["badDate", "badDateOverflow", "badEmail", "badName", "badTimezone", "missingEmail", "missingNameBeforeEmail", "missingSpaceBeforeDate", "missingSpaceBeforeEmail", "multipleAuthors", "zeroPaddedDate", "zeroPaddedFilemode"].map((id) => `${id}=ignore`).join(",")}`;

/** The code part over boat's own calls. */
export function launchBoatWork(calls: { key: string; fetch: BoatFetch }, options: Omit<LaunchBoatWorkOptions, "machine"> = {}): LaunchBoatWork {
  return createLaunchBoatWork({ machine: (id) => boatMachine(id, calls.key, calls.fetch), ...options });
}

// ---------------------------------------------------------------------------------------------------------------------
// git here

/** What locates a repository is ours to say: an Inbox started from a hook must not work on the hook's repository. */
const LOCATING = new Set(["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT"]);
const baseEnv = () => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !LOCATING.has(k) && !k.startsWith("GIT_CONFIG_KEY_") && !k.startsWith("GIT_CONFIG_VALUE_")) env[k] = v;
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" };
};
/** No hook, fsmonitor or background job of the person's runs from what we do. */
const SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false", "--literal-pathspecs"];

class GitError extends Error {
  constructor(message: string, readonly code: number, readonly stderr: string) {
    super(message);
  }
}

interface RunOpts {
  env?: Record<string, string>;
  input?: string | Uint8Array;
  /** Exit codes that are answers, not failures. */
  ok?: number[];
}
/** At most this many git processes of ours at once, whatever the number of agents; the others wait for one to end. */
const GITS = 16;
let gits = 0;
const waits: (() => void)[] = [];
async function spawnGit(args: string[], o: RunOpts = {}): Promise<{ out: Uint8Array; code: number }> {
  if (gits >= GITS) await new Promise<void>((go) => waits.push(go));
  else gits++;
  try {
    return await runGit(args, o);
  } finally {
    const go = waits.shift();
    if (go) go();
    else gits--;
  }
}
async function runGit(args: string[], o: RunOpts): Promise<{ out: Uint8Array; code: number }> {
  const run = Bun.spawn(["git", ...SAFE, ...args], {
    env: { ...baseEnv(), ...o.env },
    stdin: o.input === undefined ? "ignore" : new Blob([o.input as BlobPart]),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [out, err, code] = await Promise.all([new Response(run.stdout).arrayBuffer(), new Response(run.stderr).text(), run.exited]);
  if (code !== 0 && !(o.ok ?? []).includes(code)) throw new GitError(`git ${args.find((a) => !a.startsWith("-")) ?? ""}: ${err.trim().split("\n").pop() || `exit ${code}`}`, code, err);
  return { out: new Uint8Array(out), code };
}
const text = (b: Uint8Array) => new TextDecoder().decode(b);
async function git(args: string[], o: RunOpts = {}): Promise<string> {
  return text((await spawnGit(args, o)).out).replace(/\n$/, "");
}

/**
 * A copy of an index, with its time. git takes a file whose size and time are as the index has them for unchanged, but
 * reads one written in the same second as the index or later: a copy made later would hide such a change.
 */
function copyIndex(from: string, to: string): void {
  const { atimeMs, mtimeMs } = statSync(from);
  copyFileSync(from, to);
  utimesSync(to, atimeMs / 1000, Math.floor(mtimeMs / 1000));
}

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isSha = (s: string | null | undefined): s is string => !!s && SHA.test(s);

interface Repo {
  mode: Mode;
  folder: string;
  /** The person's object folder (git), read by ours through `alternates`. */
  objects: string | null;
  /** The person's index file (git). */
  index: string | null;
  /** Where the person's history is cut off, in a shallow clone (git). */
  shallow: string | null;
  format: string;
}

/**
 * A remote as the agent's machine can use it: no user or password in it, and over https where it was ssh (the person's
 * keys stay here). Null: an address only this computer has (a path, its own port or helper).
 */
export function remoteThere(url: string): string | null {
  const ssh = /^(?:ssh:\/\/)?(?:[^@/:\s]+@)([A-Za-z0-9.-]+\.[A-Za-z]{2,})[:/](?!\d+\/)\/?([^\s]+)$/.exec(url);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  const web = /^https?:\/\/(?:[^@/\s]*@)?([^@\s]+)$/.exec(url);
  return web ? `${url.startsWith("https") ? "https" : "http"}://${web[1]!.split(/[?#]/)[0]}` : null;
}

async function repoOf(folder: string): Promise<Repo> {
  const plain: Repo = { mode: "plain", folder, objects: null, index: null, shallow: null, format: "sha1" };
  const top = await git(["-C", folder, "rev-parse", "--show-toplevel"]).catch(() => null);
  if (!top || realpathSync(top) !== realpathSync(folder)) return plain;
  const [objects, index, shallow, format] = (await git(["-C", folder, "rev-parse", "--path-format=absolute", "--git-path", "objects", "--git-path", "index", "--git-path", "shallow", "--show-object-format"])).split("\n");
  return { mode: "git", folder, objects: objects!, index: index!, shallow: shallow!, format: format || "sha1" };
}

/** What a machine lacks of the folder as it is now, the same for every launch whose machine has the same. */
interface Parcel {
  wip: string;
  commits: string[];
  pack: Uint8Array;
  who: Record<string, string>;
  remotes: [name: string, url: string][];
}

/** The one of `units` (folders ending in `/`, and files) that `path` is in, or is; null: none. */
function unitOf(path: string, units: { has(unit: string): boolean }): string | null {
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) if (units.has(path.slice(0, at + 1))) return path.slice(0, at + 1);
  return units.has(path) ? path : null;
}

/** `unit`, or what in it has most of its size (one film beside the code): the rest of it need not stay. */
function heaviest(unit: string, paths: string[], sizes: ReadonlyMap<string, number>): string {
  for (;;) {
    if (!unit.endsWith("/")) return unit;
    const inside = new Map<string, number>();
    let all = 0;
    for (const path of paths) {
      if (!path.startsWith(unit)) continue;
      const slash = path.indexOf("/", unit.length);
      const child = slash < 0 ? path : path.slice(0, slash + 1);
      inside.set(child, (inside.get(child) ?? 0) + sizes.get(path)!);
      all += sizes.get(path)!;
    }
    const most = [...inside].find(([, bytes]) => bytes > all / 2);
    if (!most) return unit;
    unit = most[0];
  }
}

/** One folder of the person's, its repository of ours, and the ways to run git on each side. Shared by its launches. */
class Folder {
  /** Jobs on the folder, one at a time: two agents writing one folder here would take turns with a file too. */
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** A read asked for and not begun: whoever asks meanwhile gets it. */
  private next: Promise<Side> | null = null;
  /** The folder as the job before left it, while jobs follow one another: the next needs no read of its own. */
  left: Side | null = null;
  private parcel: { key: string; made: Promise<Parcel>; drop: ReturnType<typeof setTimeout> } | null = null;
  private ready: Promise<void> | null = null;

  constructor(readonly dir: string, readonly repo: Repo) {}

  get snapIndex() {
    return join(this.dir, "work.index");
  }
  alone<T>(job: () => Promise<T>): Promise<T> {
    this.waiting++;
    const run = this.tail.then(job, job).finally(() => {
      if (--this.waiting === 0) this.left = null;
    });
    this.tail = run.catch(() => {});
    return run;
  }
  /** The folder as it is at some moment after this call: one read for all who wait for one. */
  now(): Promise<Side> {
    this.next ??= this.alone(async () => {
      this.next = null;
      return (this.left = await this.snapshot());
    });
    return this.next;
  }
  /** One parcel for all who lack the same; kept a minute, for those who come one by one as their machines start. */
  parcelFor(key: string, make: () => Promise<Parcel>): Promise<Parcel> {
    if (this.parcel?.key !== key) {
      if (this.parcel) clearTimeout(this.parcel.drop);
      const mine = { key, made: make(), drop: setTimeout(() => this.parcel === mine && (this.parcel = null), 60_000) };
      mine.drop.unref?.();
      mine.made.catch(() => this.parcel === mine && (this.parcel = null));
      this.parcel = mine;
    }
    return this.parcel!.made;
  }
  /** git in our repository. */
  p(args: string[], o: RunOpts = {}) {
    return git(["--git-dir", this.dir, ...args], o);
  }
  /** git in the person's folder, writing objects only into ours. */
  h(args: string[], o: RunOpts = {}) {
    if (this.repo.mode === "plain") return git(["-C", this.repo.folder, "--git-dir", this.dir, "--work-tree", this.repo.folder, ...args], o);
    return git(["-C", this.repo.folder, ...args], { ...o, env: { GIT_OBJECT_DIRECTORY: join(this.dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: this.repo.objects!, ...o.env } });
  }
  /** git in the person's repository as it is (landing). */
  person(args: string[], o: RunOpts = {}) {
    return git(["-C", this.repo.folder, ...args], o);
  }
  async init(): Promise<void> {
    await (this.ready ??= this.make().catch((error) => ((this.ready = null), Promise.reject(error))));
    this.cutAsTheirs();
  }
  private cut: string | null = null;
  /** A shallow clone's history ends where its own `shallow` says: ours reads the same objects, so it has to end there too, also after the person fetched more. */
  private cutAsTheirs(): void {
    const { shallow } = this.repo;
    const now = shallow && existsSync(shallow) ? readFileSync(shallow, "utf8") : "";
    if (now === this.cut) return;
    const file = join(this.dir, "shallow");
    if (now) writeAgentFileAtomic(file, now, 0o600);
    else rmSync(file, { force: true });
    this.cut = now;
  }
  private async make() {
    if (existsSync(join(this.dir, "HEAD"))) return;
    mkdirSync(dirname(this.dir), { recursive: true });
    await git(["init", "-q", "--bare", `--object-format=${this.repo.format}`, this.dir]);
    if (this.repo.objects) writeFileSync(join(this.dir, "objects", "info", "alternates"), `${this.repo.objects}\n`);
    if (this.repo.mode === "plain") writeFileSync(join(this.dir, "info", "exclude"), `${PLAIN_EXCLUDE.join("\n")}\n`);
  }
  async emptyTree() {
    return this.p(["mktree"], { input: "" });
  }
  async emptyCommit() {
    return this.p(["commit-tree", await this.emptyTree(), "-m", "Empty"], { env: PLANNOTATOR });
  }
  async treeOf(commit: string | null) {
    return commit ? this.p(["rev-parse", `${commit}^{tree}`]) : this.emptyTree();
  }

  /** The person's own ignore file for every repository, and `SECRETS`. */
  private async excludes(secrets = true): Promise<string> {
    const file = join(this.dir, secrets ? "work.exclude" : "work.own-exclude");
    const own = (await this.person(["config", "--path", "core.excludesFile"], { ok: [1, 128] }).catch(() => "")) || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git", "ignore");
    const kept = existsSync(own) ? readFileSync(own, "utf8") : "";
    writeFileSync(file, `${secrets ? SECRETS.join("\n") : ""}\n${kept}\n`);
    return file;
  }
  /** A file that holds secrets and was only staged (`git add -f`) is in the index, so no ignore rule holds it back: out of ours it goes. */
  private async dropStaged(head: string | null, env: Record<string, string>): Promise<void> {
    if (this.repo.mode === "plain") return;
    const names = join(this.dir, "work.secrets");
    writeFileSync(names, `${SECRETS.join("\n")}\n`);
    const matching = async (...more: string[]) => (await this.h(["ls-files", "-c", "-i", "-z", `--exclude-from=${names}`, ...more], { env })).split("\0").filter(Boolean);
    const named = await matching();
    if (named.length === 0) return;
    // One the project's own .gitignore lets through goes, as when it is not staged.
    const ignored = new Set(await matching("--exclude-per-directory=.gitignore"));
    const held = named.filter((path) => ignored.has(path));
    const committed = head ? await entriesAt(this, head, held) : new Map();
    const staged = held.filter((path) => !committed.has(path));
    if (staged.length) await this.h(["update-index", "--force-remove", "-z", "--stdin"], { env, input: `${staged.join("\0")}\0` });
  }
  /**
   * What is committed is in the snapshot, whatever it is called or an ignore file says of it: `add` passes an ignored
   * file by that our index doesn't have yet (one committed since), and a file HEAD has and the snapshot lacks reads as deleted.
   */
  private async addCommitted(head: string, env: Record<string, string>): Promise<void> {
    const missing = (await this.h(["diff-index", "--cached", "--no-renames", "--diff-filter=D", "--name-only", "-z", head], { env })).split("\0").filter((path) => {
      const at = path && lstatSync(join(this.repo.folder, path), { throwIfNoEntry: false });
      return at && (at.isFile() || at.isSymbolicLink());
    });
    if (missing.length) await this.h(["update-index", "--add", "-z", "--stdin"], { env, input: `${missing.join("\0")}\0` });
  }
  /** The new folders (ending in `/`) and files that stay here for their size, with it. Remembered: they don't come after all, bit by bit. */
  get large(): Map<string, number> {
    this.sizes ??= new Map(existsSync(this.largeFile) ? Object.entries(JSON.parse(readFileSync(this.largeFile, "utf8")) as Record<string, number>) : []);
    return this.sizes;
  }
  private sizes: Map<string, number> | null = null;
  private get largeFile() {
    return join(this.dir, "work.large.json");
  }
  /**
   * Which new files this snapshot leaves out for their size, as `large` has them. One that is in our index already (it
   * went before, or an agent made it) is not new: left out now, it would read as deleted. What the person staged goes,
   * and so does what they only moved: what is in it is there already.
   */
  private async holdLarge(exclude: string, env: Record<string, string>): Promise<{ along: string[] }> {
    const list = async (...more: string[]) => (await this.h(["-c", `core.excludesFile=${exclude}`, "ls-files", "-o", "-z", "--exclude-standard", ...more], { env })).split("\0").filter(Boolean);
    // A repository in the folder is named with a `/`: what is in it stays anyway.
    const fresh = (await list()).filter((path) => !path.endsWith("/"));
    const before = this.large;
    if (fresh.length === 0 && before.size === 0) return { along: [] };
    const sizes = new Map(fresh.map((path) => [path, lstatSync(join(this.repo.folder, path), { throwIfNoEntry: false })?.size ?? 0]));
    const sum = (paths: string[]) => paths.reduce((all, path) => all + sizes.get(path)!, 0);
    const total = sum(fresh);
    if (before.size === 0 && total <= NEW_FILES_MAX) return { along: [] };
    /** What goes wherever it is: staged, or only moved. */
    const goes = await this.moved(fresh, sizes, env);
    if (this.repo.mode === "git") for (const path of (await this.person(["ls-files", "-z"])).split("\0")) goes.add(path);
    const held = new Map<string, string[]>();
    for (const path of fresh) {
      const unit = goes.has(path) ? null : unitOf(path, before);
      if (unit) held.get(unit)?.push(path) ?? held.set(unit, [path]);
    }
    // One that was cleaned out since is looked at anew.
    const now = new Map([...before].filter(([unit, bytes]) => held.has(unit) && sum(held.get(unit)!) > bytes / 10));
    const open = fresh.filter((path) => !goes.has(path) && !unitOf(path, now));
    if (sum(open) > NEW_FILES_MAX) {
      const units = new Set(await list("--directory"));
      const by = new Map<string, string[]>();
      for (const path of open) {
        const unit = unitOf(path, units) ?? path;
        by.get(unit)?.push(path) ?? by.set(unit, [path]);
      }
      const bytes = new Map([...by].map(([unit, paths]) => [unit, sum(paths)]));
      for (let left = sum(open); left > NEW_FILES_MAX; ) {
        const [top] = [...bytes].reduce((a, b) => (b[1] > a[1] ? b : a));
        const unit = heaviest(top, by.get(top)!, sizes);
        const one = new Set([unit]);
        const rest = by.get(top)!.filter((path) => !unitOf(path, one));
        const gone = bytes.get(top)! - sum(rest);
        now.set(unit, gone);
        left -= gone;
        by.set(top, rest);
        bytes.set(top, sum(rest));
      }
    }
    if (now.size !== before.size || [...now].some(([unit, size]) => before.get(unit) !== size)) writeAgentFileAtomic(this.largeFile, JSON.stringify(Object.fromEntries(now)), 0o600);
    this.sizes = now;
    return { along: fresh.filter((path) => goes.has(path) && unitOf(path, now)) };
  }
  /** Those of `paths` that are a file our index has under a name that is gone now. */
  private async moved(paths: string[], sizes: ReadonlyMap<string, number>, env: Record<string, string>): Promise<Set<string>> {
    const names = new Set((await this.h(["ls-files", "-d", "-z"], { env })).split("\0").filter(Boolean));
    if (names.size === 0) return new Set();
    const gone = new Set((await this.h(["ls-files", "-s", "-z"], { env })).split("\0").flatMap((line) => (names.has(line.slice(line.indexOf("\t") + 1)) ? [line.split(" ")[1]!] : [])));
    const known = new Set((await this.p(["cat-file", "--batch-check=%(objectsize)"], { input: `${[...gone].join("\n")}\n` })).split("\n").map(Number));
    const like = paths.filter((path) => known.has(sizes.get(path)!) && !path.includes("\n"));
    if (like.length === 0) return new Set();
    const shas = (await this.h(["hash-object", "--stdin-paths"], { input: `${like.join("\n")}\n` }).catch(() => "")).split("\n");
    return new Set(like.filter((_, i) => gone.has(shas[i]!)));
  }
  private looking: Promise<string[]> | null = null;
  /** The files that stay here for their name: what the snapshot left out that no ignore file names, and a project's own `.env`s. One look for all who ask meanwhile. */
  stayed(): Promise<string[]> {
    this.looking ??= this.alone(async () => {
      this.looking = null;
      const out = await this.h(["-c", `core.excludesFile=${await this.excludes(false)}`, "ls-files", "-o", "-z", ...OTHERS[this.repo.mode]], { env: { GIT_INDEX_FILE: this.snapIndex } });
      const known = new Set((await this.h(["ls-files", "-z", "--", ...ENVS], { env: { GIT_INDEX_FILE: this.snapIndex } })).split("\0"));
      const envs = ENVS.filter((name) => !known.has(name) && existsSync(join(this.repo.folder, name)));
      return [...new Set([...envs, ...out.split("\0").filter((name) => name && !name.endsWith("/") && !unitOf(name, this.large))])].sort();
    });
    return this.looking;
  }

  /** The person's folder now: its HEAD, its branch, and the tree of every file in it that is not ignored. */
  async snapshot(): Promise<Side> {
    const head = this.repo.mode === "plain" ? null : (await this.person(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { ok: [1] })) || null;
    const branch = this.repo.mode === "plain" ? null : (await this.person(["symbolic-ref", "-q", "--short", "HEAD"], { ok: [1] })) || null;
    const env = { GIT_INDEX_FILE: this.snapIndex };
    if (!existsSync(this.snapIndex)) {
      // The person's index carries what each file's stat was: copied, the first snapshot need not read every file.
      if (this.repo.index && existsSync(this.repo.index)) copyIndex(this.repo.index, this.snapIndex);
      else await this.h(head ? ["read-tree", head] : ["read-tree", "--empty"], { env });
    }
    const exclude = await this.excludes();
    const { along } = await this.holdLarge(exclude, env);
    const add = (more: string[], input?: string) => this.h(["-c", `core.excludesFile=${exclude}`, "--no-literal-pathspecs", "add", ...more],{ env, ...(input ? { input } : {}) });
    if (this.large.size === 0) await add(["-A"]);
    else {
      await add(["-A", "--pathspec-from-file=-", "--pathspec-file-nul"], [".", ...[...this.large.keys()].map((unit) => `:(top,exclude,literal)${unit.replace(/\/$/, "")}`), ""].join("\0"));
      // What is tracked in such a folder, or was moved into it, goes along as ever.
      if (along.length) await this.h(["update-index", "--add", "-z", "--stdin"], { env, input: `${along.join("\0")}\0` });
      await add(["-u"]);
    }
    await this.dropStaged(head, env);
    if (head) await this.addCommitted(head, env);
    const tree = await this.h(["write-tree"], { env });
    return { head, branch, tree };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// trees, file by file

interface Entry {
  mode: string;
  sha: string;
}
type Change = { old: Entry | null; new: Entry | null };
const same = (a: Entry | null | undefined, b: Entry | null | undefined) => (a ?? null) === (b ?? null) || (!!a && !!b && a.mode === b.mode && a.sha === b.sha);
const GITLINK = "160000";

function parseDiff(out: Uint8Array): Map<string, Change> {
  const parts = text(out).split("\0");
  const map = new Map<string, Change>();
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!;
    if (!meta.startsWith(":")) break;
    const [om, nm, os, ns] = meta.slice(1).split(" ");
    map.set(parts[i + 1]!, { old: /^0+$/.test(om!) ? null : { mode: om!, sha: os! }, new: /^0+$/.test(nm!) ? null : { mode: nm!, sha: ns! } });
  }
  return map;
}
async function diff(ours: Folder, a: string, b: string): Promise<Map<string, Change>> {
  if (a === b) return new Map();
  return parseDiff((await spawnGit(["--git-dir", ours.dir, "diff-tree", "-r", "-z", "--no-renames", "--no-commit-id", a, b])).out);
}
async function entriesAt(ours: Folder, treeish: string, paths: string[]): Promise<Map<string, Entry>> {
  const map = new Map<string, Entry>();
  for (let i = 0; i < paths.length; i += 500) {
    const out = text((await spawnGit(["--git-dir", ours.dir, "ls-tree", "-r", "-z", treeish, "--", ...paths.slice(i, i + 500)])).out);
    for (const rec of out.split("\0")) {
      const tab = rec.indexOf("\t");
      if (tab < 0) continue;
      const [mode, , sha] = rec.slice(0, tab).split(" ");
      map.set(rec.slice(tab + 1), { mode: mode!, sha: sha! });
    }
  }
  return map;
}
const indexLine = (path: string, e: Entry | null, zero: string) => (e ? `${e.mode} ${e.sha}\t${path}\0` : `0 ${zero}\t${path}\0`);

/** `tree` with `set` put in (null: gone), through a scratch index of our own. */
async function treeWith(ours: Folder, tree: string, set: Map<string, Entry | null>): Promise<string> {
  if (set.size === 0) return tree;
  const scratch = mkdtempSync(join(ours.dir, "tmp-"));
  try {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    await ours.p(["read-tree", tree], { env });
    const zero = "0".repeat(tree.length);
    const gone = [...set].filter(([, e]) => !e).map(([p]) => indexLine(p, null, zero));
    const put = [...set].filter(([, e]) => e).map(([p, e]) => indexLine(p, e, zero));
    await git(["--git-dir", ours.dir, "--work-tree", scratch, "update-index", "-z", "--index-info"], { env, input: gone.join("") + put.join("") });
    return await ours.p(["write-tree"], { env });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** A folder and a path that is one in the other, either way. */
const nests = (a: string, b: string) => a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/**
 * Which of the agent's changes come into the person's folder. A file the agent changed comes over while the person left
 * it as both last agreed on; one the person changed too stays theirs and is a conflict, unless both are the same. Folders
 * and files in each other's way, a file ignored here that would be overwritten, and submodules never come over.
 */
function decide(o: {
  agent: Map<string, Change>;
  person: Map<string, Change>;
  /** Where the two sides did not agree after the last bring: `old` the person's side, `new` the agent's. */
  apart: Map<string, Change>;
  /** Exists in the folder (an ignored file in the way). */
  onDisk: (path: string) => boolean;
  /** Both changed it and committed it, and the replayed commits merged it: the merged version. */
  merged: (path: string, ours: Entry | null, theirs: Entry | null) => Entry | null | undefined;
}): { take: Map<string, Entry | null>; conflicts: string[] } {
  const take = new Map<string, Entry | null>();
  const conflicts = new Set<string>();
  for (const [path, a] of o.agent) {
    if (a.old?.mode === GITLINK || a.new?.mode === GITLINK) continue;
    const hbase = o.apart.has(path) ? o.apart.get(path)!.old : a.old;
    const p = o.person.get(path);
    const ours = p ? p.new : hbase;
    if (same(ours, a.new)) continue;
    if (ours?.mode === GITLINK) continue;
    const agreed = same(hbase, a.old);
    if (agreed && !p) {
      if (!ours && a.new && o.onDisk(path)) conflicts.add(path);
      else take.set(path, a.new);
      continue;
    }
    const m = o.merged(path, ours ?? null, a.new);
    if (m !== undefined && !same(m, ours)) take.set(path, m);
    else if (m === undefined) conflicts.add(path);
  }
  // What the person changed, and what stays theirs, wins over the agent's change of a folder or file in its way.
  const theirs = [...[...o.person].filter(([, c]) => c.new || c.old).map(([p]) => p), ...conflicts];
  for (let changed = true; changed; ) {
    changed = false;
    for (const path of [...take.keys()]) {
      const blocked = theirs.some((t) => nests(t, path)) || [...conflicts].some((c) => nests(c, path));
      if (blocked) {
        take.delete(path);
        conflicts.add(path);
        changed = true;
      }
    }
  }
  return { take, conflicts: [...conflicts].sort() };
}

// ---------------------------------------------------------------------------------------------------------------------
// the machine's side, as scripts

/** Folder and git of the machine: its own repository in the folder (git), or one beside it that the agent never sees. */
function machinePrelude(w: string, d: string, mode: Mode): string {
  return [
    "set -eu",
    `W=${q(w)}`,
    `D=${q(d)}`,
    `g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c gc.auto=0 -c maintenance.auto=false --literal-pathspecs "$@"; }`,
    `mkdir -p "$W" "$D"`,
    `own=$(git config --path core.excludesFile 2>/dev/null || echo "$HOME/.config/git/ignore")`,
    `{ printf '%s\\n' ${SECRETS.map(q).join(" ")}; cat "$own" 2>/dev/null || true; } > "$W/exclude"`,
    `rm -f "$W/out.pack"`,
    mode === "git" ? `export GIT_DIR="$D/.git"` : `export GIT_DIR="$W/git"`,
    `cd "$D"`,
    // The state: HEAD, branch, and the tree of every file not ignored, through an index of our own.
    `snap() {`,
    `  head=$(g rev-parse -q --verify 'HEAD^{commit}' 2>/dev/null || true)`,
    `  branch=$(g symbolic-ref -q --short HEAD 2>/dev/null || true)`,
    `  if [ ! -f "$W/snap.index" ]; then if [ -n "$head" ]; then GIT_INDEX_FILE="$W/snap.index" g read-tree "$head"; else GIT_INDEX_FILE="$W/snap.index" g read-tree --empty; fi; fi`,
    `  GIT_INDEX_FILE="$W/snap.index" GIT_WORK_TREE="$D" g -c core.excludesFile="$W/exclude" add -A 2>/dev/null`,
    // What is committed is in it, whatever it is called (`addCommitted`).
    `  if [ -n "$head" ]; then`,
    `    GIT_INDEX_FILE="$W/snap.index" g diff-index --cached --no-renames --diff-filter=D --name-only -z "$head" | while IFS= read -r -d '' f; do if [ -f "$D/$f" ] || [ -L "$D/$f" ]; then printf '%s\\0' "$f"; fi; done > "$W/committed"`,
    `    if [ -s "$W/committed" ]; then GIT_INDEX_FILE="$W/snap.index" GIT_WORK_TREE="$D" g update-index --add -z --stdin < "$W/committed"; fi`,
    `  fi`,
    `  tree=$(GIT_INDEX_FILE="$W/snap.index" g write-tree)`,
    `}`,
  ].join("\n");
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");

/** The repository there, made where there is none. */
const initThere = (mode: Mode, format: string) =>
  mode === "git" ? `env -u GIT_DIR git init -q --object-format=${format} "$D"` : `{ env -u GIT_DIR git init -q --bare --object-format=${format} "$GIT_DIR"; printf '%s\\n' ${PLAIN_EXCLUDE.map(q).join(" ")} > "$GIT_DIR/info/exclude"; }`;

function sendScript(o: {
  w: string;
  d: string;
  mode: Mode;
  format: string;
  expect: (Side & { wip: string | null }) | null;
  target: Side;
  wip: string;
  pack: { inline: Uint8Array } | { path: string } | null;
  commits: string[];
  kept: { dir: string; tree: string; paths: string[] } | null;
  who: Record<string, string>;
  remotes: [name: string, url: string][];
}): string {
  const t = o.target;
  const e = o.expect;
  const lines = [
    machinePrelude(o.w, o.d, o.mode),
    `if [ ! -e "$GIT_DIR" ]; then`,
    `  ${initThere(o.mode, o.format)}`,
    `  g config user.name ${q(o.who.GIT_AUTHOR_NAME!)}; g config user.email ${q(o.who.GIT_AUTHOR_EMAIL!)}`,
    ...o.remotes.map(([name, url]) => `  g remote add ${q(name)} ${q(url)}`),
    `fi`,
  ];
  if (o.pack && "inline" in o.pack) lines.push(`printf '%s' ${q(b64(o.pack.inline))} | base64 -d > "$W/in.pack"`);
  if (o.pack) lines.push(`g index-pack --stdin < "$W/in.pack" >/dev/null`, `rm -f "$W/in.pack"`);
  // A commit whose parent never came stands at the start of the history there, as in a shallow clone.
  if (o.commits.length) {
    lines.push(
      `for c in ${o.commits.join(" ")}; do for p in $(g cat-file commit "$c" | sed -n '/^$/q;s/^parent //p'); do g cat-file -e "$p^{commit}" 2>/dev/null || { grep -qx "$c" "$GIT_DIR/shallow" 2>/dev/null || echo "$c" >> "$GIT_DIR/shallow"; }; done; done`,
    );
  }
  const head = (h: string | null) => q(h ?? "");
  lines.push(
    `snap`,
    `if [ "$head" = ${head(t.head)} ] && [ "$branch" = ${q(t.branch ?? "")} ] && [ "$tree" = ${q(t.tree)} ]; then g update-ref refs/plannotator/sent ${o.wip}; rm -f "$W/sending"; echo already; exit 0; fi`,
    // The agent's work that never came back is never overwritten: it comes back first. A send that stopped part way is no work of the agent's.
    e ? `if [ ! -e "$W/sending" ] && { [ "$head" != ${head(e.head)} ] || [ "$branch" != ${q(e.branch ?? "")} ] || [ "$tree" != ${q(e.tree)} ]; }; then echo changed; exit 0; fi` : `:`,
    `echo ${q(t.tree)} > "$W/sending"`,
  );
  if (o.kept && o.kept.paths.length) {
    lines.push(
      `mkdir -p ${q(o.kept.dir)}`,
      `printf '%s' ${q(b64(new TextEncoder().encode(o.kept.paths.join("\0") + "\0")))} | base64 -d > "$W/kept.paths"`,
      `GIT_INDEX_FILE="$W/kept.index" g read-tree ${q(o.kept.tree)}`,
      `GIT_INDEX_FILE="$W/kept.index" GIT_WORK_TREE="$D" g checkout-index -q -f -z --stdin --prefix=${q(`${o.kept.dir}/`)} < "$W/kept.paths" || true`,
      `rm -f "$W/kept.index" "$W/kept.paths"`,
    );
  }
  lines.push(`GIT_INDEX_FILE="$W/snap.index" GIT_WORK_TREE="$D" g read-tree -m -u --exclude-per-directory=.gitignore "$tree" ${q(t.tree)}`);
  if (o.mode === "git") {
    if (t.branch) {
      lines.push(t.head ? `g update-ref refs/heads/${q(t.branch)} ${t.head}` : `g update-ref -d refs/heads/${q(t.branch)} 2>/dev/null || true`, `g symbolic-ref HEAD refs/heads/${q(t.branch)}`);
    } else lines.push(`g update-ref --no-deref HEAD ${t.head}`);
    // The agent's own index follows its HEAD as a checkout would: what it staged stays where it can.
    const empty = `$(g mktree </dev/null)`;
    lines.push(
      `if [ "$head" != ${head(t.head)} ] || [ ! -f "$GIT_DIR/index" ]; then`,
      t.head ? `  g read-tree -m "\${head:-${empty}}" ${t.head} 2>/dev/null || g read-tree ${t.head}` : `  g read-tree --empty`,
      `fi`,
      `g update-index -q --refresh >/dev/null 2>&1 || true`,
    );
  }
  lines.push(`g update-ref refs/plannotator/sent ${o.wip}`, `rm -f "$W/sending"`, `echo sent`);
  return lines.join("\n");
}

function bringScript(o: { w: string; d: string; mode: Mode; format: string; expect: Side & { wip: string | null; tips?: string }; own?: string }): string {
  const e = o.expect;
  // With a branch of its own every branch there counts, or commits on one it is not on now would be lost with its machine.
  const tips = o.own
    ? `tips=$(g for-each-ref --format='%(objectname) %(refname:lstrip=2)' refs/heads/ | while read -r sha name; do if [ "$name" = ${q(o.own)} ] || [ -n "$(g rev-list -1 "$sha" --not --remotes 2>/dev/null)" ]; then echo "$sha $name"; fi; done; if [ -z "$branch" ] && [ -n "$head" ] && [ -n "$(g rev-list -1 "$head" --not --remotes 2>/dev/null)" ]; then echo "$head HEAD"; fi)`
    : `tips=`;
  return [
    machinePrelude(o.w, o.d, o.mode),
    `[ -e "$W/sending" ] && { echo sending; exit 0; }`,
    `if [ ! -e "$GIT_DIR" ]; then [ -n "$(ls -A "$D")" ] || { echo none; exit 0; }; ${initThere(o.mode, o.format)}; fi`,
    `snap`,
    // What stays there for its name (`SECRETS`), as what stays here does.
    `held=$(GIT_INDEX_FILE="$W/snap.index" GIT_WORK_TREE="$D" g -c core.excludesFile="$own" ls-files -o -z ${OTHERS[o.mode].join(" ")} | base64 | tr -d '\\n')`,
    `echo "held $held"`,
    tips,
    `if [ "$head" = ${q(e.head ?? "")} ] && [ "$branch" = ${q(e.branch ?? "")} ] && [ "$tree" = ${q(e.tree)} ] && [ "$tips" = ${q(e.tips ?? "")} ]; then echo same; exit 0; fi`,
    `wip=$(GIT_AUTHOR_NAME=${q(PLANNOTATOR.GIT_AUTHOR_NAME)} GIT_AUTHOR_EMAIL=${q(PLANNOTATOR.GIT_AUTHOR_EMAIL)} GIT_COMMITTER_NAME=${q(PLANNOTATOR.GIT_COMMITTER_NAME)} GIT_COMMITTER_EMAIL=${q(PLANNOTATOR.GIT_COMMITTER_EMAIL)} g commit-tree "$tree" \${head:+-p "$head"} -m "Uncommitted work")`,
    `g update-ref refs/plannotator/wip "$wip"`,
    `echo "tips $(printf '%s' "$tips" | base64 | tr -d '\\n')"`,
    `{ echo "$wip"; printf '%s\\n' "$tips" | sed -n 's/ .*//p'; echo --not; ${[e.head, e.wip, e.tree, ...tipsOf(e).values()].filter(isSha).map((s) => `g cat-file -e ${s} 2>/dev/null && echo ${s};`).join(" ")} :; } | g pack-objects -q --revs --stdout > "$W/out.pack"`,
    `echo "head $head"`,
    `echo "tree $tree"`,
    `echo "wip $wip"`,
    `echo "sent $(g rev-parse -q --verify refs/plannotator/sent || true)"`,
    `printf 'branch %s\\n' "$branch"`,
    `if [ "$(wc -c < "$W/out.pack")" -le ${INLINE} ]; then printf 'pack '; base64 < "$W/out.pack" | tr -d '\\n'; echo; rm -f "$W/out.pack"; else echo "packfile $W/out.pack"; fi`,
  ].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// where an agent with a branch of its own starts

/** A fetch of many commits takes a while; a coordinator's command waits 30 s for its answer. */
const FETCH_MS = 20_000;
const fetches = new Map<string, Promise<boolean>>();
/** `origin`'s branch as it is there now, into the person's `origin/<branch>` alone. False: it did not come (no network, no sign-in, no such branch). One fetch for all who start at once. */
function fetchBranch(folder: string, branch: string): Promise<boolean> {
  const key = `${folder}\0${branch}`;
  let going = fetches.get(key);
  if (!going) {
    going = (async () => {
      const run = Bun.spawn(["git", ...SAFE, "-C", folder, "fetch", "-q", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`], {
        // Empty, git asks no askpass at all, an editor's that this Inbox inherited included.
        env: { ...baseEnv(), GIT_ASKPASS: "", GCM_INTERACTIVE: "never", SSH_ASKPASS_REQUIRE: "never" },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        // Its own group: a sign-in helper it waits for ends with it.
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const end = (signal: "SIGTERM" | "SIGKILL") => {
        try {
          process.kill(process.platform === "win32" ? run.pid : -run.pid, signal); // inbox-guard: own child (this fetch)
        } catch {
          // It just ended.
        }
      };
      // Asked to end first: git then takes its lock files away, which would stop the person's own fetch.
      const late = [setTimeout(() => end("SIGTERM"), FETCH_MS), setTimeout(() => end("SIGKILL"), FETCH_MS + 2_000)];
      return (await run.exited.finally(() => late.forEach(clearTimeout))) === 0;
    })()
      .catch(() => false)
      .finally(() => fetches.delete(key));
    fetches.set(key, going);
  }
  return going;
}

/**
 * The commit an agent with a branch of its own starts from, and that in words (2026-12-16: one worked on a checkout 2349
 * commits behind and nobody saw it). The newest of `origin`'s own branch while the checkout has nothing that one lacks;
 * else the checkout's last commit, which then says how far behind it is. `named`: that branch, by the same rule, or commit instead.
 * Null: not a repository with a commit, or nothing has that name.
 */
export async function boatFrom(folder: string, named: string | null): Promise<{ commit: string; says: string } | null> {
  if ((await repoOf(folder)).mode !== "git") return null;
  const at = async (ref: string) => (await git(["-C", folder, "rev-parse", "-q", "--verify", `${ref}^{commit}`], { ok: [1, 128] }).catch(() => "")) || null;
  const there = async (name: string) => (await at(`refs/remotes/origin/${name}`)) !== null;
  const main = /^origin\/(.+)$/.exec(await git(["-C", folder, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"], { ok: [1, 128] }).catch(() => ""))?.[1] ?? ((await there("main")) ? "main" : (await there("master")) ? "master" : null);
  const branch = named?.replace(/^origin\//, "") ?? null;
  // Side by side: the command waits for both. A commit's id is no branch to ask for.
  const [fresh, freshNamed] = await Promise.all([main !== null && fetchBranch(folder, main), branch !== null && branch !== main && !/^[0-9a-f]{7,64}$/i.test(branch) && fetchBranch(folder, branch)]);
  const tip = main && (await at(`refs/remotes/origin/${main}`));
  const nameOf = (name: string, came: boolean) => (came ? `the newest origin/${name}` : `origin/${name} as this computer last had it`);
  // A shallow clone counts only what it has.
  const shallow = (await git(["-C", folder, "rev-parse", "--is-shallow-repository"]).catch(() => "")) === "true";
  const contains = async (older: string, newer: string) => (await spawnGit(["-C", folder, "merge-base", "--is-ancestor", older, newer], { ok: [1, 128] })).code === 0;
  const said = async (commit: string, what: string | null, than = { tip, name: main && nameOf(main, fresh) }) => {
    const behind = than.tip && commit !== than.tip && !shallow ? Number(await git(["-C", folder, "rev-list", "--count", `${commit}..${than.tip}`]).catch(() => "0")) : 0;
    return { commit, says: `${commit.slice(0, 10)}${what ? `, ${what}` : ""}${behind ? `, ${behind} commit${behind === 1 ? "" : "s"} behind ${than.name}` : ""}` };
  };
  if (named !== null && branch !== null) {
    const here = named === branch ? await at(named) : null;
    if (here?.startsWith(named.toLowerCase())) return said(here, null);
    const theirs = await at(`refs/remotes/origin/${branch}`);
    const theirName = nameOf(branch, branch === main ? fresh : freshNamed);
    // As without a name: the newest, unless the one here has commits of its own, which then says what it lacks.
    if (theirs && (!here || (await contains(here, theirs)))) return said(theirs, theirName);
    return here ? said(here, `${named} as it is here`, theirs ? { tip: theirs, name: theirName } : undefined) : null;
  }
  const head = await at("HEAD");
  if (!head) return null;
  return main && tip && (await contains(head, tip)) ? said(tip, nameOf(main, fresh)) : said(head, "the checkout's last commit");
}

// ---------------------------------------------------------------------------------------------------------------------

/** One at a time per launch: its sends and brings follow one another. */
const queues = new Map<string, Promise<unknown>>();
function serial<T>(key: string, job: () => Promise<T>): Promise<T> {
  const before = queues.get(key) ?? Promise.resolve();
  const run = before.then(job, job);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => queues.get(key) === tail && queues.delete(key));
  return run;
}
const realOf = (folder: string) => {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
};
/** What a thread says of files that did not go along for their name. */
export function stayedWords(files: readonly string[], where: "here" | "there"): string {
  const one = files.length === 1;
  return where === "here"
    ? `${one ? "This file" : "These files"} stayed on this computer, because ${one ? "it" : "they"} may hold secrets: ${named(files)}. The agent works without ${one ? "it" : "them"}.`
    : `${one ? "This file" : "These files"} of the agent's stayed on its boat machine, because ${one ? "it" : "they"} may hold secrets: ${named(files)}. ${one ? "It goes" : "They go"} when the machine does.`;
}
const sized = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
/** Names for what stayed for its size, largest first; many of them by the folder of the project they are in. */
function largeNames(large: ReadonlyMap<string, number>): string {
  let of = [...large];
  if (of.length > 5) {
    const tops = new Map<string, number>();
    for (const [unit, bytes] of of) {
      const top = /^[^/]+\/(?=.)/.exec(unit)?.[0] ?? unit;
      tops.set(top, (tops.get(top) ?? 0) + bytes);
    }
    of = [...tops];
  }
  of.sort((a, b) => b[1] - a[1]);
  return `${of.slice(0, 10).map(([name, bytes]) => `\`${name}\` (${sized(bytes)})`).join(", ")}${of.length > 10 ? ` and ${of.length - 10} more` : ""}`;
}
/** What a thread says of new files that did not go along for their size. `after`: how one gets there all the same. */
export const largeWords = (large: ReadonlyMap<string, number>, after: string): string =>
  `New files go along up to 100 MB, so these stayed on this computer: ${largeNames(large)}. The agent works without them.${after && ` ${after}`}`;
/** The folders at work, by the path of our repository for each. */
const folders = new Map<string, Promise<Folder>>();
const dirOf = (root: string, here: string, mode: Mode) => join(root, `${createHash("sha256").update(`${mode}\0${realOf(here)}`).digest("hex").slice(0, 24)}.git`);
async function folderAt(root: string, here: string, mode: Mode): Promise<Folder> {
  const dir = dirOf(root, here, mode);
  let folder = folders.get(dir);
  if (!folder) {
    folder = repoOf(here).then((repo) => {
      if (mode === "git" && repo.mode !== "git") throw new WorkKept(`${here} is no git repository any more`);
      return new Folder(dir, { ...repo, mode });
    });
    folders.set(dir, folder);
    folder.catch(() => folders.delete(dir));
  }
  const ours = await folder;
  await ours.init();
  return ours;
}

/** What a folder has that its `origin` doesn't, for an agent that works from there (inbox-launch-conductor.ts). */
export interface LocalChanges {
  /** The folder's branch, when `origin` has one of that name. */
  branch: string | null;
  /** Commits not pushed and what is not committed, as one patch on top of what is pushed; null: nothing. Files that hold secrets (`SECRETS`) are never in it. */
  patch: Uint8Array | null;
  files: number;
  /** The files that stayed here for their name. */
  stayed: string[];
  /** The new folders and files that stayed here for their size, with it. */
  large?: ReadonlyMap<string, number>;
  /** This computer doesn't know what `origin` has, so what is only here can't be told. */
  unknown?: true;
}
/** Null: not a repository with a commit. */
export async function changesNotOnOrigin(here: string, root: string): Promise<LocalChanges | null> {
  if ((await repoOf(here)).mode !== "git") return null;
  const ours = await folderAt(root, here, "git");
  const now = await ours.now();
  if (!now.head) return null;
  const unpushed = (await ours.person(["rev-list", "--first-parent", now.head, "--not", "--remotes=origin"])).split("\n").filter(isSha);
  const oldest = unpushed.at(-1);
  const base = oldest ? (await ours.person(["rev-parse", "-q", "--verify", `${oldest}^1^{commit}`], { ok: [1, 128] })) || null : now.head;
  if (!base) return { branch: null, patch: null, files: 0, stayed: [], unknown: true };
  const branch = now.branch && (await ours.person(["rev-parse", "-q", "--verify", `refs/remotes/origin/${now.branch}^{commit}`], { ok: [1] })) ? now.branch : null;
  const files = (await diff(ours, await ours.treeOf(base), now.tree)).size;
  const patch = files ? (await spawnGit(["--git-dir", ours.dir, "diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", `${base}^{tree}`, now.tree])).out : null;
  return { branch, patch, files, stayed: await ours.stayed().catch(() => []), large: ours.large };
}

/**
 * The half that puts what came into the person's folder: one per Inbox, whatever account an agent's machine is on, or
 * was. Nothing here asks boat for anything.
 */
export interface BoatLanding {
  /** All that waits for this launch, in order. Rejects with `WorkKept`, and tries again by itself, when it can't go in now. */
  land(place: BoatPlace): Promise<void>;
  /** How many parcels wait. */
  waiting(place: BoatPlace): number;
  /** A version of the agent's is kept beside the person's files, until its next turn takes it over. */
  beside(place: BoatPlace): boolean;
  /** One of them came while nobody could look whether it is whole: its machine may be the only one that has it. */
  doubtful(place: BoatPlace): boolean;
  /** At the Inbox's start: what an earlier one left waiting. */
  follow(place: BoatPlace): void;
  /** The agent is deleted: all of its work goes in, and what is kept here for it goes. Rejects while some still waits; asked again later. */
  finish(place: BoatPlace): Promise<void>;
  close(): void;
}
interface LandingOptions {
  folders?: string;
  say?: BoatSay;
  log?: (line: string) => void;
  wait?: (ms: number) => Promise<void>;
  /** Commits of an agent's that went into the person's folder. */
  came?: (launchId: string, commits: number) => void;
}
type LandingParts = BoatLanding & ReturnType<typeof landingOf>["parts"];

export const createBoatLanding = (options: LandingOptions = {}): BoatLanding => {
  const { landing, parts } = landingOf(options);
  return Object.assign(landing, parts);
};

function landingOf(options: LandingOptions) {
  const stateFile = (place: BoatPlace) => join(place.dir, "work.json");
  const load = (place: BoatPlace): WorkState | null => {
    try {
      return JSON.parse(readFileSync(stateFile(place), "utf8")) as WorkState;
    } catch {
      return null;
    }
  };
  const save = (place: BoatPlace, st: WorkState) => writeAgentFileAtomic(stateFile(place), JSON.stringify(st), 0o600);

  // The parcels.
  const cameDir = (place: BoatPlace) => join(place.dir, "came");
  const cameFile = (place: BoatPlace, n: number, kind: "json" | "pack") => join(cameDir(place), `${String(n).padStart(6, "0")}.${kind}`);
  const waitingOf = (place: BoatPlace): Came[] =>
    existsSync(cameDir(place))
      ? readdirSync(cameDir(place))
          .filter((name) => name.endsWith(".json"))
          .sort()
          .map((name) => JSON.parse(readFileSync(join(cameDir(place), name), "utf8")) as Came)
      : [];
  /** It is here from this moment: its pack first, then the record that says so. */
  const keepParcel = (place: BoatPlace, came: Omit<Came, "n" | "at">, pack: Uint8Array): void => {
    mkdirSync(cameDir(place), { recursive: true, mode: 0o700 });
    const n = (waitingOf(place).at(-1)?.n ?? 0) + 1;
    writeDurably(cameFile(place, n, "pack"), pack);
    writeDurably(cameFile(place, n, "json"), JSON.stringify({ ...came, n, at: new Date().toISOString() } satisfies Came));
  };

  async function folderOf(place: BoatPlace, st: WorkState | null): Promise<Folder> {
    // Looked at each time: its drive may be out, and come back.
    if (!existsSync(place.here)) throw new WorkKept(`${place.here} isn't there now`);
    if (st?.mode === "git" && !existsSync(join(place.here, ".git"))) throw new WorkKept(`${place.here} is no git repository any more`);
    return folderAt(options.folders ?? join(dirname(place.dir), "boat-folders"), place.here, st?.mode ?? (await repoOf(place.here)).mode);
  }
  /** What a launch's state names stays while the launch does. */
  const refs = (place: BoatPlace) => `refs/l/${createHash("sha256").update(place.launchId).digest("hex").slice(0, 24)}`;
  const hold = (ours: Folder, place: BoatPlace, shas: Record<string, string | null>) =>
    ours.p(["update-ref", "--stdin"], { input: Object.entries(shas).map(([name, sha]) => (sha ? `update ${refs(place)}/${name} ${sha}\n` : `delete ${refs(place)}/${name}\n`)).join("") });

  /**
   * A parcel's objects into our repository, checked by git: none of them broken, no path into `.git`, and everything the
   * agent's state names is there, down to what both sides had before (`known`).
   */
  const take = async (ours: Folder, pack: Uint8Array, M: Came["M"], known: (string | null)[]): Promise<void> => {
    await spawnGit(["--git-dir", ours.dir, "index-pack", "--stdin", STRICT], { input: pack });
    await spawnGit(["--git-dir", ours.dir, "rev-list", "--objects", "--quiet", M.wip, ...tipsOf(M).values(), "--not", ...known.filter(isSha)]);
  };

  async function identity(ours: Folder): Promise<Record<string, string>> {
    if (ours.repo.mode === "plain") return PLANNOTATOR;
    const of = async (v: string) => /^(.*) <(.*)> \d+ [+-]\d{4}$/.exec(await ours.person(["var", v]).catch(() => ""));
    const a = await of("GIT_AUTHOR_IDENT");
    const c = await of("GIT_COMMITTER_IDENT");
    if (!a || !c) return PLANNOTATOR;
    return { GIT_AUTHOR_NAME: a[1]!, GIT_AUTHOR_EMAIL: a[2]!, GIT_COMMITTER_NAME: c[1]!, GIT_COMMITTER_EMAIL: c[2]! };
  }

  /** The agent's commits one by one on top of `onto`, where they do not follow it; null when one does not go on cleanly. */
  async function replay(ours: Folder, commits: string[], onto: string | null): Promise<string | null> {
    const who = await identity(ours);
    let cur = onto;
    for (const c of commits) {
      const raw = await ours.p(["cat-file", "commit", c]);
      const head = raw.slice(0, raw.indexOf("\n\n"));
      const message = raw.slice(raw.indexOf("\n\n") + 2);
      const parent = /^parent (\S+)$/m.exec(head)?.[1] ?? null;
      const date = /^author .* (\d+ [+-]\d{4})$/m.exec(head)?.[1];
      let tree: string;
      if ((await ours.treeOf(cur)) === (await ours.treeOf(parent))) tree = await ours.treeOf(c);
      else {
        const base = parent ?? (await ours.emptyCommit());
        const at = cur ?? (await ours.emptyCommit());
        const merged = await spawnGit(["--git-dir", ours.dir, "merge-tree", "--write-tree", "--no-messages", `--merge-base=${base}`, at, c], { ok: [1] }).catch(() => null);
        if (!merged || merged.code !== 0) return null;
        tree = text(merged.out).split("\n")[0]!;
      }
      cur = await ours.p(["commit-tree", "--no-gpg-sign", tree, ...(cur ? ["-p", cur] : []), "-F", "-"], { input: message, env: { ...who, ...(date ? { GIT_AUTHOR_DATE: date } : {}) } });
    }
    return cur;
  }

  /**
   * The agent's state `M` into the person's folder, against what both last agreed on. `strange`: its folder is not the
   * copy it was sent, so the difference between the two is not what the agent changed: nothing lands, all of it is kept.
   */
  async function land(place: BoatPlace, ours: Folder, st: WorkState, M: Side & { wip: string }, strange: boolean): Promise<void> {
    const isGit = ours.repo.mode === "git";
    const agent = await diff(ours, st.there.tree, M.tree);
    const apart = await diff(ours, st.here.tree, st.there.tree);
    let lastError: unknown = null;
    /** Tries stopped by something in the way of a file (not by a lock, which only waits). */
    let blocked = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      // Right behind another landing the folder is as that one left it. What the person changed since is not in it: git
      // stops at such a file (the next try reads the folder), and the next send takes the others over.
      const H: Side = (attempt === 0 && ours.left) || (await ours.snapshot());
      ours.left = null;
      // The commits: where they go, what they become there, and whether they can.
      // Past three tries something here keeps it from going in (an ignored file in its way): all of it is kept instead.
      const keepAll = strange || blocked >= 3;
      let landing = !strange && st.landing && st.landing.headM === M.head ? st.landing : null;
      if (landing) {
        // A landing begun before: done again only from where it began or where it ends; the person moved the branch since: worked out anew.
        const now = (await ours.person(["rev-parse", "-q", "--verify", `${landing.ref}^{commit}`], { ok: [1] })) || null;
        if (now !== landing.to && (now !== landing.from || keepAll)) landing = null;
      }
      let unlanded = keepAll && !landing && !!M.head && M.head !== st.there.head;
      if (isGit && !keepAll && !landing && M.head && M.head !== st.there.head) {
        const ref = M.branch ? `refs/heads/${M.branch}` : "HEAD";
        const cur = M.branch ? (await ours.person(["rev-parse", "-q", "--verify", `${ref}^{commit}`], { ok: [1] })) || null : H.branch === null ? H.head : null;
        const switching = M.branch !== st.there.branch;
        const onto = switching && !cur ? st.here.head : cur;
        const descends = !st.there.head || (await spawnGit(["--git-dir", ours.dir, "merge-base", "--is-ancestor", st.there.head, M.head], { ok: [1] })).code === 0;
        const personDetachedAway = !M.branch && H.branch !== null;
        if (!descends || personDetachedAway) unlanded = true;
        else {
          const follows = !onto || (await spawnGit(["--git-dir", ours.dir, "merge-base", "--is-ancestor", onto, M.head], { ok: [1] })).code === 0;
          const commits = follows ? [] : (await ours.p(["rev-list", "--reverse", "--first-parent", M.head, ...(st.there.head ? [`^${st.there.head}`] : []), ...(onto ? [`^${onto}`] : [])])).split("\n").filter(isSha);
          const to = follows ? M.head : commits.length ? await replay(ours, commits, onto) : onto;
          if (to === null) unlanded = true;
          else if (to !== cur || switching) {
            const atHead = M.branch ? H.branch === M.branch : H.branch === null;
            const switchTo = switching && M.branch && H.branch === st.here.branch && H.head === st.here.head ? M.branch : null;
            landing = { headM: M.head, ref, from: cur, to: to!, index: atHead || !!switchTo, switchTo };
          }
        }
      } else if (!isGit && M.head) unlanded = true;
      // The files.
      const person = await diff(ours, st.here.tree, H.tree);
      const headTo = landing?.index ? landing.to : null;
      const both = [...agent.keys()].filter((p) => person.has(p) || apart.has(p));
      const [atHeadH, atHeadM, atNew] = headTo && both.length ? await Promise.all([entriesAt(ours, H.head ?? (await ours.emptyTree()), both), entriesAt(ours, M.head!, both), entriesAt(ours, headTo, both)]) : [null, null, null];
      const decided = decide({
        agent,
        person,
        apart,
        onDisk: (path) => {
          try {
            lstatSync(join(place.here, path));
            return true;
          } catch {
            return false;
          }
        },
        merged: (path, ours, theirs) => {
          if (!atHeadH || !atHeadM || !atNew) return undefined;
          if (!same(ours, atHeadH.get(path)) || !same(theirs, atHeadM.get(path))) return undefined;
          return atNew.get(path) ?? null;
        },
      });
      const take = keepAll ? new Map<string, Entry | null>() : decided.take;
      const conflicts = strange ? [...agent].flatMap(([path, change]) => (change.new ? [path] : [])).sort() : keepAll ? [...new Set([...decided.conflicts, ...decided.take.keys()])].sort() : decided.conflicts;
      const newTree = await treeWith(ours, H.tree, take);
      const keep = conflicts.length > 0 || unlanded;
      const n = keep ? (st.pending?.n ?? st.kept + 1) : 0;
      st.landing = landing;
      save(place, st);
      try {
        // Objects that land in the person's repository: the new commits and the agent's kept version.
        if (!isGit && keep) await keepHere(place, ours, M.tree, conflicts, n);
        if (isGit && (landing || keep)) {
          const wants = [landing?.to, keep ? M.wip : null].filter(isSha);
          const list = await spawnGit(["--git-dir", ours.dir, "rev-list", "--objects", ...wants, ...(H.head ? ["--not", H.head] : [])]);
          if (list.out.length) {
            const packed = await spawnGit(["--git-dir", ours.dir, "pack-objects", "-q", "--stdout"], { input: list.out });
            await spawnGit(["-C", place.here, ...["index-pack", "--stdin"]], { input: packed.out });
          }
          if (keep) await ours.person(["update-ref", "-m", "plannotator: the agent's version, kept", `refs/plannotator/kept/${place.launchId}/${n}`, M.wip]);
        }
        // The folder, through git's own checkout from what it was a moment ago: a file the person touches meanwhile stops it whole.
        if (newTree !== H.tree) {
          const applyIndex = join(ours.dir, "work.apply-index");
          copyIndex(ours.snapIndex, applyIndex);
          await ours.h(["read-tree", "-m", "-u", H.tree, newTree], { env: { GIT_INDEX_FILE: applyIndex } });
          renameSync(applyIndex, ours.snapIndex);
        }
        if (isGit && landing) await landCommits(ours, landing, H.head);
        if (options.came && isGit && landing && M.head) options.came(place.launchId, Number(await ours.p(["rev-list", "--count", M.head, ...(st.there.head ? [`^${st.there.head}`] : [])]).catch(() => 0)));
      } catch (error) {
        lastError = error;
        if (error instanceof GitError && /index\.lock|cannot lock ref|Unable to create .*\.lock/i.test(error.stderr)) {
          await Bun.sleep(100 * (attempt + 1));
          continue;
        }
        if (error instanceof GitError && /not uptodate|would be overwritten|needs update|unable to (?:create|write|unlink)|cannot create directory|is beyond a symbolic link/i.test(error.stderr)) {
          blocked++;
          await Bun.sleep(50);
          continue;
        }
        throw error;
      }
      const after: Side = { head: landing?.index ? landing.to : H.head, branch: landing?.switchTo ?? H.branch, tree: newTree };
      ours.left = after;
      await hold(ours, place, { here: after.head, "here-tree": newTree });
      const pending: Pending | null = keep
        ? { n, tree: M.tree, files: [...new Set([...(st.pending?.files ?? []), ...conflicts])].sort(), unlanded: unlanded || !!st.pending?.unlanded, ...(strange || st.pending?.strange ? { strange: true } : {}) }
        : st.pending;
      save(place, {
        ...st,
        here: after,
        there: { ...M },
        pending,
        note: null,
        intro: null,
        kept: Math.max(st.kept, n),
        landing: null,
      });
      if (keep) sayBeside(place, false);
      return;
    }
    throw lastError instanceof Error ? lastError : new Error("The agent's work could not come into the folder.");
  }

  /** A worktree here is in the middle of a rebase of this branch: its HEAD is detached then, so git names no worktree for the branch, yet it moves the branch at the end. */
  async function rebasing(ours: Folder, ref: string): Promise<boolean> {
    const common = await ours.person(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const trees = join(common, "worktrees");
    return [common, ...(existsSync(trees) ? readdirSync(trees).map((name) => join(trees, name)) : [])].some((dir) =>
      ["rebase-merge", "rebase-apply"].some((kind) => {
        const file = join(dir, kind, "head-name");
        return existsSync(file) && readFileSync(file, "utf8").trim() === ref;
      }),
    );
  }

  /**
   * The same for an agent with a branch of its own: its commits are that branch here, whatever it calls the one it is on,
   * also when it rewrote them. A branch someone here moved elsewhere meanwhile stays theirs; the agent's is kept beside it.
   * Doing it again changes nothing.
   */
  async function landOwn(place: BoatPlace, ours: Folder, st: WorkState, M: Came["M"], strange: boolean): Promise<void> {
    const own = st.own!;
    const ref = `refs/heads/${own}`;
    const at = async (name: string) => (await ours.person(["rev-parse", "-q", "--verify", `${name}^{commit}`], { ok: [1] })) || null;
    const holds = async (later: string, earlier: string) => later === earlier || (await spawnGit(["--git-dir", ours.dir, "merge-base", "--is-ancestor", earlier, later], { ok: [1] })).code === 0;
    const cur = await at(ref);
    // What the branch becomes: the commit it is on, unless that leaves behind what its own branch there has.
    const tips = tipsOf(M);
    const tip = tips.get(own) ?? null;
    const to = !tip || M.branch === own || (M.head && (await holds(M.head, tip))) ? M.head : tip;
    // Somebody here went on from it already (it landed before this Inbox could write that down): nothing to move.
    const there = !!to && !!cur && cur !== st.here.head && (await holds(cur, to));
    const moved = !!to && to !== st.took && !there;
    const left = M.tree !== (await ours.treeOf(M.head));
    // It goes on from what is here, or it rewrote what it had itself put here: in the repository it was given, not in one made anew.
    let aside = moved && !!cur && !(await holds(to, cur)) && (strange || cur !== st.here.head || cur !== st.took);
    // Commits of its on other branches, or on none: kept by their name, since only its own branch comes back as one.
    const before = tipsOf(st.there);
    const others: [name: string, sha: string][] = [];
    for (const [name, sha] of tips)
      if (name !== own && sha !== before.get(name) && sha !== st.there.head && !(to && (await holds(to, sha)))) others.push([name, sha]);
    const kept = to && to !== M.head ? to : M.wip;
    const wants = [moved ? to : null, left || aside ? M.wip : null, ...others.map(([, sha]) => sha)].filter(isSha);
    const put = async (shas: string[]) => {
      const list = await spawnGit(["--git-dir", ours.dir, "rev-list", "--objects", ...shas, "--not", ...[await at("HEAD"), cur].filter(isSha)]);
      if (list.out.length) await spawnGit(["-C", place.here, "index-pack", "--stdin"], { input: (await spawnGit(["--git-dir", ours.dir, "pack-objects", "-q", "--stdout"], { input: list.out })).out });
    };
    if (wants.length) await put(wants);
    if (moved && !aside && cur !== to) {
      // Checked out somewhere here, it moves as a merge there would, or not at all: never over somebody's files, an ignored one included.
      // A lock is somebody's git at work: waited for, then for longer (`WorkKept`), never taken for a change of theirs.
      const move = async (): Promise<boolean> => {
        for (let tries = 0; ; tries++) {
          if (cur && (await rebasing(ours, ref))) return false;
          const where = cur ? await ours.person(["for-each-ref", "--format=%(worktreepath)", ref]) : "";
          try {
            if (where) await git(["-C", where, "-c", "merge.autoStash=false", "merge", "--ff-only", "--no-overwrite-ignore", "-q", to]);
            else await ours.person(["update-ref", "--create-reflog", "-m", "plannotator: the agent's commits", ref, to, cur ?? "0".repeat(to.length)]);
            return true;
          } catch (error) {
            if (!(error instanceof GitError)) throw error;
            if (!/index\.lock|Unable to create .*\.lock/i.test(error.stderr)) return false;
            if (tries >= 5) throw new WorkKept(`git is busy in ${where || place.here}`);
            await Bun.sleep(100 * (tries + 1));
          }
        }
      };
      if (!(await move())) {
        aside = true;
        await put([kept]);
      }
    }
    // The number before goes on only for a version that has all of that one.
    const last = aside && st.kept ? await at(`refs/plannotator/kept/${place.launchId}/${st.kept}`) : null;
    const parent = last && (await at(`${last}^`));
    const goesOn = !!last && ((await holds(kept, last)) || (!!parent && (await ours.treeOf(parent)) === (await ours.treeOf(last)) && (await holds(kept, parent))));
    const n = !aside ? 0 : goesOn ? st.kept : st.kept + 1;
    const keptRef = `refs/plannotator/kept/${place.launchId}/${n}`;
    if (aside) await ours.person(["update-ref", "-m", "plannotator: the agent's version, kept", keptRef, kept]);
    for (const [name, sha] of others) await ours.person(["update-ref", "--create-reflog", "-m", "plannotator: the agent's other branch", besideRef(place, name), sha]);
    if (left) await ours.person(["update-ref", "-m", "plannotator: what the agent did not commit", leftRef(place), M.wip]);
    else if (st.left) await ours.person(["update-ref", "-d", leftRef(place)]);
    if (moved && !aside) options.came?.(place.launchId, Number(await ours.p(["rev-list", "--count", to, ...(st.took ? [`^${st.took}`] : [])]).catch(() => 0)));
    await hold(ours, place, { here: to ?? st.here.head });
    const names = others.map(([name]) => `\`${name}\``).join(", ");
    const told = [
      aside && !goesOn ? `Your commits don't go on from \`${own}\` as it is in the person's repository, so they are kept beside it there, at \`${keptRef}\`. Say so when you hand over: somebody there has to merge them.` : null,
      others.length ? `Only \`${own}\` comes back as a branch. Your commits on ${names} are kept beside it: put what you hand over on \`${own}\`.` : null,
    ].filter(Boolean);
    const { left: _before, ...rest } = st;
    save(place, {
      ...rest,
      here: { head: (moved && !aside) || there ? to : st.here.head, branch: own, tree: M.tree },
      there: { ...M },
      took: to ?? st.took,
      ...(left ? { left: true as const } : {}),
      note: null,
      intro: told.join("\n\n") || null,
      landing: null,
      kept: Math.max(st.kept, n),
    });
    if (aside && !goesOn)
      options.say?.(
        place,
        `aside-${n}`,
        strange
          ? `The agent made its repository on boat anew, so its commits don't go on from the branch \`${own}\`. They are kept in git, at \`${keptRef}\`.`
          : `The branch \`${own}\` was changed on this computer too, so it stays as it is here. What the agent did on boat is kept in git, at \`${keptRef}\`.`,
      );
    if (others.length) options.say?.(place, `branches-${others.map(([name]) => name).join(",").slice(0, 80)}`, `The agent on boat also has commits on ${names}. They are kept in git, at ${others.map(([name]) => `\`${besideRef(place, name)}\``).join(", ")}.`);
  }

  /** Where the agent's version of a folder without git is kept here: no ref of the person's can hold it. */
  const keptHere = (place: BoatPlace, dir: string, n: number) => join(dirname(dir), "kept", `${place.launchId}-${n}`);
  async function keepHere(place: BoatPlace, ours: Folder, tree: string, paths: string[], n: number): Promise<void> {
    const there = [...(await entriesAt(ours, tree, paths)).keys()];
    if (there.length === 0) return;
    const dir = keptHere(place, ours.dir, n);
    mkdirSync(dir, { recursive: true });
    const env = { GIT_INDEX_FILE: join(ours.dir, "work.kept-index") };
    await ours.p(["read-tree", tree], { env });
    await git(["--git-dir", ours.dir, "--work-tree", dir, "checkout-index", "-q", "-f", "-z", "--stdin"], { env, input: `${there.join("\0")}\0` });
  }

  /** The person's index follows the new commits where they had not staged anything of their own, then the ref moves. */
  async function landCommits(ours: Folder, l: NonNullable<WorkState["landing"]>, headNow: string | null) {
    const zeroLen = l.to.length;
    if (l.index) {
      const from = l.switchTo ? headNow : l.from;
      const changes = await diff(ours, from ? await ours.treeOf(from) : await ours.emptyTree(), await ours.treeOf(l.to));
      const paths = [...changes.keys()];
      const staged = new Map<string, Entry | "conflict">();
      for (let i = 0; i < paths.length; i += 500) {
        const out = text((await spawnGit(["-C", ours.repo.folder, "ls-files", "-s", "-z", "--", ...paths.slice(i, i + 500)])).out);
        for (const rec of out.split("\0")) {
          const tab = rec.indexOf("\t");
          if (tab < 0) continue;
          const [mode, sha, stage] = rec.slice(0, tab).split(" ");
          const path = rec.slice(tab + 1);
          staged.set(path, stage !== "0" || staged.has(path) ? "conflict" : { mode: mode!, sha: sha! });
        }
      }
      const lines = paths.flatMap((p) => {
        const s = staged.get(p);
        if (s === "conflict") return [];
        const c = changes.get(p)!;
        return same(s ?? null, c.old) ? [indexLine(p, c.new, "0".repeat(zeroLen))] : [];
      });
      if (lines.length) await ours.person(["update-index", "-z", "--index-info"], { input: lines.join("") });
      await spawnGit(["-C", ours.repo.folder, "update-index", "-q", "--refresh"], { ok: [1] });
    }
    const zero = "0".repeat(zeroLen);
    const now = l.ref === "HEAD" ? (await ours.person(["rev-parse", "-q", "--verify", "HEAD"], { ok: [1] })) || null : (await ours.person(["rev-parse", "-q", "--verify", l.ref], { ok: [1] })) || null;
    if (now !== l.to) {
      if (l.ref === "HEAD") await ours.person(["update-ref", "--no-deref", "-m", "plannotator: the agent's commits", "HEAD", l.to, l.from ?? zero]);
      else await ours.person(["update-ref", "-m", "plannotator: the agent's commits", l.ref, l.to, l.from ?? zero]);
    }
    if (l.switchTo) await ours.person(["symbolic-ref", "-m", "plannotator: the agent's branch", "HEAD", `refs/heads/${l.switchTo}`]);
  }

  // Where the work is, in words.
  /** The agent's version that is beside the person's, with no agent yet to have merged it. */
  const sayBeside = (place: BoatPlace, deleted: boolean): boolean => {
    const st = load(place);
    const one = st?.pending ?? st?.note;
    if (!st || !one) return false;
    const at = st.mode === "git" ? `in git, at \`refs/plannotator/kept/${place.launchId}/${one.n}\`` : `in \`${keptHere(place, st.dir, one.n)}\``;
    const many = one.files.length !== 1;
    const what = one.strange
      ? `What ${deleted ? "this" : "the"} agent had on boat did not start from the copy of ${place.here} it was given, so nothing there was changed. Its version is kept ${at}.${deleted ? "" : " With its next message the agent gets your folder again."}`
      : one.files.length === 0
        ? `The agent's commits could not go on the branch in ${place.here}: what they changed is in the folder, not committed. They are kept ${at}.`
        : `You changed the same ${many ? "files" : "file"} in ${place.here} as the agent on boat: ${named(one.files)}. Yours ${many ? "are" : "is"} there; the agent's version is kept ${at}.${deleted ? "" : " The agent is told to merge it with its next message."}`;
    options.say?.(place, `beside-${one.n}-${createHash("sha256").update(what).digest("hex").slice(0, 8)}`, what, deleted);
    return true;
  };
  const waitsFile = (place: BoatPlace) => join(cameDir(place), "said");
  const sayWaits = (place: BoatPlace, error: unknown, deleted: boolean) => {
    if (deleted || !existsSync(waitsFile(place)))
      options.say?.(place, `waits-${waitingOf(place)[0]?.at ?? ""}${deleted ? "-deleted" : ""}`, `What the agent did on boat is on this computer, but can't go into ${place.here}: ${reason(error)}. The Inbox keeps it in \`${cameDir(place)}\`${deleted ? ` for ${KEPT_DAYS} days` : ""}, and puts it there as soon as it can.`, deleted);
    writeFileSync(waitsFile(place), "");
  };
  const sayIn = (place: BoatPlace, deleted: boolean) => {
    if (!existsSync(waitsFile(place))) return;
    rmSync(waitsFile(place), { force: true });
    options.say?.(place, `in-${Date.now()}`, `What the agent did on boat is in ${place.here} now.`, deleted);
  };

  /** Every parcel that waits, in order. One that went in just before the Inbox was killed changes nothing again: it is where both sides last met. */
  async function landNow(place: BoatPlace): Promise<void> {
    for (const came of waitingOf(place)) {
      const st = load(place);
      if (!st) throw new WorkKept("what it was told from is gone");
      try {
        const ours = await folderOf(place, st);
        await take(ours, readFileSync(cameFile(place, came.n, "pack")), came.M, [st.there.head, st.there.wip, ...tipsOf(st.there).values()]).catch((error) => Promise.reject(error instanceof GitError ? new WorkBroken(`what came is not whole: ${reason(error)}`) : error));
        await hold(ours, place, { "there-wip": came.M.wip, ...(st.there.wip ? { "there-old": st.there.wip } : {}) });
        await ours.alone(() => (st.own ? landOwn : land)(place, ours, st, came.M, came.strange));
      } catch (error) {
        throw error instanceof WorkKept ? error : new WorkKept(reason(error));
      }
      rmSync(cameFile(place, came.n, "json"), { force: true });
      rmSync(cameFile(place, came.n, "pack"), { force: true });
    }
  }

  /** What can't ever go in, and has no machine left to give it again: out of the way of what comes next, and said. */
  const setAside = (place: BoatPlace, error: unknown): void => {
    // Not in the launch's own folder, which goes with it.
    const to = join(dirname(load(place)!.dir), "kept", `${place.launchId}-came-${Date.now()}`);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(cameDir(place), to);
    options.say?.(place, `aside-${Date.now()}`, `What the agent did on boat can't go into ${place.here}: ${reason(error)}. Its machine is gone, so it can't be asked for again; what came is kept in \`${to}\`.`);
  };

  // One loop for every launch whose work waits; nothing runs while none does.
  const waits = new Map<string, BoatPlace>();
  let looping = false;
  let tries = 0;
  let closed = false;
  const loop = async (): Promise<void> => {
    if (looping) return;
    looping = true;
    while (waits.size > 0 && !closed) {
      await (options.wait ?? Bun.sleep)(AGAIN_MS[Math.min(tries++, AGAIN_MS.length - 1)]!);
      for (const [id, place] of [...waits]) {
        if (closed || !existsSync(place.dir)) waits.delete(id);
        else await landing.land(place).catch(() => {});
      }
    }
    looping = false;
  };

  const landing: BoatLanding = {
    waiting: (place) => waitingOf(place).length,
    beside: (place) => {
      const st = load(place);
      return !!st?.pending || !!st?.left;
    },
    doubtful: (place) => waitingOf(place).some((came) => !came.checked),
    land: (place) =>
      serial(`place:${place.dir}`, async () => {
        try {
          await landNow(place);
          waits.delete(place.launchId);
          sayIn(place, false);
        } catch (error) {
          sayWaits(place, error, false);
          landing.follow(place);
          throw error;
        }
      }),
    follow(place) {
      if (waits.has(place.launchId) || waitingOf(place).length === 0) return;
      waits.set(place.launchId, place);
      tries = 0;
      void loop();
    },
    finish: (place) =>
      serial(`place:${place.dir}`, async () => {
        waits.delete(place.launchId);
        try {
          await landNow(place);
          if (!sayBeside(place, true)) sayIn(place, true);
          if (load(place)?.left) options.say?.(place, "uncommitted", `What this agent did on boat and hadn't committed is kept in git in ${place.here}, at \`${leftRef(place)}\`.`, true);
        } catch (error) {
          // From the delete on, however long it waited for a living agent.
          const deleted = join(place.dir, "deleted-at");
          if (!existsSync(deleted)) writeFileSync(deleted, new Date().toISOString());
          if (Date.now() - Date.parse(readFileSync(deleted, "utf8")) < KEPT_DAYS * 24 * 60 * 60_000) {
            sayWaits(place, error, true);
            throw error;
          }
          options.log?.(`Inbox launch ${place.launchId}: its work waited ${KEPT_DAYS} days for ${place.here} and is dropped`);
        }
        // What our repository keeps for it goes: in ours alone, the person's folder may be gone by now.
        const dir = load(place)?.dir;
        if (!dir || !existsSync(dir)) return;
        const job = async () => {
          const all = (await git(["--git-dir", dir, "for-each-ref", "--format=%(refname)", "refs/l/"])).split("\n").filter(Boolean);
          const mine = all.filter((ref) => ref.startsWith(`${refs(place)}/`));
          if (mine.length === all.length) {
            folders.delete(dir);
            return rmSync(dir, { recursive: true, force: true });
          }
          await git(["--git-dir", dir, "update-ref", "--stdin"], { input: mine.map((ref) => `delete ${ref}\n`).join("") });
        };
        const ours = await folders.get(dir)?.catch(() => null);
        await (ours ? ours.alone(job) : job()).catch((error) => options.log?.(`Inbox launch ${place.launchId}: what was kept for it did not go: ${reason(error)}`));
      }),
    close() {
      closed = true;
    },
  };
  return { landing, parts: { load, save, folderOf, hold, take, identity, waitingOf, keepParcel, cameFile, landNow, setAside } };
}

/** The half that needs the agent's machine: the folder there as the one here, and what it did here. */
export function createLaunchBoatWork(options: LaunchBoatWorkOptions): LaunchBoatWork {
  const landing = (options.landing ?? createBoatLanding(options)) as LandingParts;
  const { load, save, folderOf, hold, take, identity, waitingOf, keepParcel, cameFile, landNow, setAside } = landing;
  const workDir = (place: BoatPlace) => `${dirname(place.there)}/.plannotator-work/${place.launchId}`;
  const keptDir = (place: BoatPlace, n: number) => `${workDir(place)}/kept-${n}`;

  const wordsOf = (note: WorkState["note"]): string | null => {
    if (!note) return null;
    const said: string[] = [];
    if (note.strange) return `The folder you worked in was not the copy you were given, so none of it went to the person. It is kept in ${note.dir}, and the folder is the person's again. Put back there what should be theirs.`;
    if (note.files.length) {
      const names = note.files.map((f) => `\`${f}\``).join(", ");
      said.push(
        `While you worked, the person changed the same ${note.files.length === 1 ? "file" : "files"} as you: ${names}. ` +
          `The folder now has their version, and yours is kept in ${note.dir}. Merge your changes into theirs.`,
      );
    }
    if (note.unlanded) said.push("Your commits could not go on the branch as they were, because it changed meanwhile: what they changed is in the folder, not committed.");
    return said.join(" ") || null;
  };
  const tellOf = (st: Pick<WorkState, "note" | "intro">): string | null => [st.intro, wordsOf(st.note)].filter(Boolean).join("\n\n") || null;

  /**
   * Where an agent with a branch of its own starts: its machine lost, at its own last state, uncommitted files included,
   * whatever happened here since; else where its start said (`boatFrom`), or at the checkout's last commit. Null: there is none yet.
   */
  const ownStart = async (ours: Folder, place: BoatPlace, found: WorkState | null): Promise<Side | null> => {
    const branch = place.branch!;
    if (found?.own && found.took) {
      const { head, tree } = found.there;
      // It ended on a commit that lacks some of its branch, or on none: the branch goes on, and what lay uncommitted there is kept.
      if (head && (await spawnGit(["--git-dir", ours.dir, "merge-base", "--is-ancestor", found.took, head], { ok: [1] })).code === 0) return { head, branch, tree };
      if (found.left) await ours.person(["update-ref", besideRef(place, "uncommitted"), leftRef(place)]);
      return { head: found.took, branch, tree: await ours.treeOf(found.took) };
    }
    const head = place.from?.commit ?? ((await ours.person(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { ok: [1] })) || null);
    return head ? { head, branch, tree: await ours.treeOf(head) } : null;
  };
  /** The `.env`s a project ignores: an agent that misses something misses these first. */
  const envsHere = async (ours: Folder, place: BoatPlace, tree: string) => {
    const known = await entriesAt(ours, tree, ENVS);
    return ENVS.filter((name) => !known.has(name) && existsSync(join(place.here, name)));
  };

  /**
   * Whether the agent's machine could push to the project's `origin`, with whatever sign-in boat gave that machine: a dry
   * run, which sends and changes nothing. The host it can't, or null: it can, there is none, or nobody could tell.
   */
  const refusedPush = async (place: BoatPlace): Promise<string | null> => {
    const out = await options
      .machine(place.machine)
      .run(
        [
          `cd ${q(place.there)}`,
          `u=$(git config --get remote.origin.url) || exit 0`,
          `t=""; command -v timeout >/dev/null && t="timeout 15"`,
          `try() { GIT_TERMINAL_PROMPT=0 $t git -c core.hooksPath=/dev/null "$@" push --dry-run origin HEAD:refs/heads/plannotator-push-check 2>&1 </dev/null; }`,
          // It can, or nobody answers (124): the start doesn't wait a second time.
          `e=$(try); case $? in 0|124) exit 0;; esac`,
          // A sign-in only GitHub's own command has (a token in boat's environment): git there uses it from now on, in this repository.
          `gh='!gh auth git-credential'`,
          `case "$u" in https://github.com/*) if command -v gh >/dev/null && try -c "credential.helper=$gh" >/dev/null; then git config credential.helper "$gh"; exit 0; fi;; esac`,
          `printf '%s\\n%s\\n' "$u" "$e"`,
        ].join("\n"),
        45,
      )
      .catch(() => "");
    const [url = "", ...said] = out.split("\n");
    if (!/could not read (?:Username|Password)|Authentication failed|Permission .*denied|Permission denied|Repository not found|returned error: 40[13]/i.test(said.join("\n"))) return null;
    const host = /^https?:\/\/([^/:]+)/.exec(url)?.[1] ?? "its remote";
    return host === "github.com" ? "GitHub" : host;
  };
  /** What the agent is told once, before its first turn, and the thread when it can't push. */
  const introOf = async (place: BoatPlace, own: string | null, again: boolean): Promise<string | null> => {
    const refused = await refusedPush(place);
    if (refused)
      options.say?.(
        place,
        `push-${place.machine}`,
        `This agent can't push to ${refused}: its boat machine has no sign-in that may. ${own ? `What it commits comes back to this computer as the branch \`${own}\`.` : "Its work comes back to your folder."}${refused === "GitHub" ? " To let agents push, connect GitHub on boat: https://boat.dev/dashboard?tab=environment" : ""}`,
      );
    const said: string[] = [];
    if (own)
      said.push(
        `You work on a branch of your own, \`${own}\`${again ? ". This is a new machine, with your work as it last came back from the one before. " : `, made from ${place.from?.says ?? "the last commit of the project's checkout"}. Changes in the checkout that were not committed are not here. `}` +
          `Commit what you hand over: after each turn your commits come back to that repository as this branch. Nothing of yours goes into the checkout itself, and what you leave uncommitted reaches nobody.`,
      );
    if (refused) said.push(`This machine has no sign-in that may push to ${refused}, or fetch there what is private. Say what has to be pushed or merged, and somebody with access does it.`);
    return said.join("\n\n") || null;
  };

  /** Says once which files stay on the side they are on for their name. */
  const sayStayed = (place: BoatPlace, told: string[], now: string[], where: "here" | "there"): string[] => {
    const fresh = now.filter((file) => !told.includes(`${where}:${file}`));
    if (fresh.length === 0) return told;
    options.say?.(place, `stayed-${where}-${createHash("sha256").update(fresh.join("\0")).digest("hex").slice(0, 12)}`, stayedWords(fresh, where));
    return [...told, ...fresh.map((file) => `${where}:${file}`)];
  };

  /** The same for new files that stay here for their size; with the words for the agent, which takes them for deleted otherwise. */
  const sayLarge = (place: BoatPlace, ours: Folder, told: string[], newMachine: boolean): { told: string[]; agent: string | null } => {
    const fresh = new Map([...ours.large].filter(([unit]) => !told.includes(`large:${unit}`)));
    if (fresh.size) options.say?.(place, `large-${createHash("sha256").update([...fresh.keys()].join("\0")).digest("hex").slice(0, 12)}`, largeWords(fresh, ours.repo.mode === "git" ? "What you commit goes along with your next message." : "If it needs one of up to 100 MB, attach that to a message."));
    const agent = newMachine ? ours.large : fresh;
    return {
      told: [...told, ...[...fresh.keys()].map((unit) => `large:${unit}`)],
      agent: agent.size ? `These new files of the project are too large to be copied to this machine, so they are not here: ${largeNames(agent)}. They are still in the person's folder: they were not deleted. If you need one, say which.` : null,
    };
  };

  /** What a machine that has `known` lacks of `now`: the commits (a shallow tip at first), the files, and who and where from. */
  async function pack(ours: Folder, now: Side, known: string[], also: string | null): Promise<Parcel> {
    const wip = await ours.p(["commit-tree", now.tree, ...(now.head ? ["-p", now.head] : []), "-m", "Uncommitted work"], { env: { ...PLANNOTATOR, GIT_AUTHOR_DATE: "@0 +0000", GIT_COMMITTER_DATE: "@0 +0000" } });
    let commits: string[] = [];
    if (now.head) {
      commits = known.length ? (await ours.p(["rev-list", `--max-count=${WALK + 1}`, now.head, "--not", ...known])).split("\n").filter(isSha) : [now.head];
      if (commits.length > WALK) commits = [now.head];
    }
    // A commit it has stands for its files only when it is a parent: its tree is named too, or what it has goes again.
    const list = await spawnGit(["--git-dir", ours.dir, "rev-list", "--objects", "--no-walk", ...commits, wip, ...(also ? [also] : []), ...(known.length ? ["--not", ...known, ...known.map((k) => `${k}^{tree}`)] : [])]);
    const bytes = (await spawnGit(["--git-dir", ours.dir, "pack-objects", "-q", "--stdout"], { input: list.out })).out;
    return { wip, commits, pack: bytes, who: await identity(ours), remotes: known.length || ours.repo.mode === "plain" ? [] : await remotesOf(ours) };
  }

  async function sendNow(place: BoatPlace, again = true): Promise<string | null> {
    // What came is in the folder first, so the folder there can be this one.
    await landNow(place).catch((error) => {
      if (!(error instanceof WorkBroken) || load(place)?.machine === place.machine) throw error;
      setAside(place, error);
    });
    const found = load(place);
    // A new machine in place of the one before has nothing of it: all of it goes, and nothing is taken for the agent's change.
    const st = found?.machine === place.machine ? found : null;
    const ours = await folderOf(place, st);
    // Its folder there is its own from the first send on: nothing of the checkout here goes over it.
    if (st?.own) return tellOf(st);
    const start = !st && place.branch && ours.repo.mode === "git" && (!found || found.own) ? await ownStart(ours, place, found) : null;
    const now = start ?? (await ours.now());
    // A branch of its own starts from a commit: nothing new of the checkout goes there, whatever its size.
    const large = start ? { told: found?.stayed ?? [], agent: null } : sayLarge(place, ours, found?.stayed ?? [], !st);
    const intro = [st?.intro, large.agent].filter(Boolean).join("\n\n") || null;
    if (st && !st.pending && !st.landing) {
      const inSync = st.here.tree === st.there.tree && st.here.branch === st.there.branch && st.here.head === st.there.head;
      if (inSync && now.tree === st.here.tree && now.head === st.here.head && now.branch === st.here.branch) {
        // What stayed for its size is in no tree: it alone is no reason to ask the machine anything, but both hear it.
        if (large.agent) save(place, { ...st, stayed: large.told, intro });
        return tellOf({ ...st, intro });
      }
    }
    const known = st ? [st.there.head, st.there.wip].filter(isSha) : [];
    // What a lost machine's agent still has to merge, for the new one.
    const also = st ? null : ((found?.pending ?? found?.note)?.tree ?? null);
    const { wip, commits, pack: bytes, who, remotes } = await ours.parcelFor([now.head, now.tree, also, ...known].join(" "), () => pack(ours, now, known, also));
    const machine = options.machine(place.machine);
    let packed: { inline: Uint8Array } | { path: string } = { inline: bytes };
    if (bytes.length > INLINE) {
      const path = `${workDir(place)}/in.pack`;
      await machine.put(path, bytes);
      packed = { path };
    }
    // On a new machine the agent hasn't what it was told to merge: that goes there again.
    const pending = st ? st.pending : (found?.pending ?? found?.note ?? null);
    const n = pending?.n ?? 0;
    const kept = pending ? { dir: keptDir(place, n), tree: pending.tree, paths: [...(await entriesAt(ours, pending.tree, pending.files)).keys()] } : null;
    const stayed = sayStayed(place, large.told, await (start ? envsHere(ours, place, now.tree) : ours.stayed()).catch(() => []), "here");
    const next: WorkState = {
      ...(start ? { own: place.branch!, took: found?.own ? found.took : now.head, ...(now.tree === (await ours.treeOf(now.head)) ? {} : { left: true as const }) } : {}),
      v: 1,
      mode: ours.repo.mode,
      format: ours.repo.format,
      dir: ours.dir,
      machine: place.machine,
      mark: wip,
      here: start && found?.own ? { ...now, head: found.here.head } : now,
      there: { ...now, wip, ...(start ? { tips: `${now.head} ${place.branch}` } : {}) },
      pending: null,
      note: pending
        ? { ...pending, files: [...new Set([...(st?.note?.files ?? []), ...pending.files])].sort(), unlanded: pending.unlanded || !!st?.note?.unlanded, dir: keptDir(place, n) }
        : (st?.note ?? null),
      kept: found?.kept ?? 0,
      landing: null,
      ...(stayed.length ? { stayed } : {}),
      intro,
    };
    if (st) save(place, { ...st, sending: next });
    const answer = (
      await machine.run(sendScript({ w: workDir(place), d: place.there, mode: ours.repo.mode, format: ours.repo.format, expect: st?.there ?? null, target: now, wip, pack: packed, commits, kept, who, remotes }))
    ).trim().split("\n").pop();
    if (answer === "changed") {
      if (!again) throw new Error("The folder on the agent's machine changed while its work was being sent.");
      await fetchNow(place);
      return sendNow(place, false);
    }
    if (answer !== "sent" && answer !== "already") throw new Error(`The work did not reach the agent's machine (${answer ?? "no answer"}).`);
    await hold(ours, place, { here: now.head, "here-tree": now.tree, "there-wip": wip });
    save(place, next);
    // A machine new to it: what it can't do there is known before its first turn, not from a command that fails later.
    if (!st && next.mode === "git" && now.head) {
      const said = await introOf(place, next.own ?? null, !!found?.own);
      if (said) save(place, Object.assign(next, { intro: [said, next.intro].filter(Boolean).join("\n\n") }));
    }
    return tellOf(next);
  }

  async function remotesOf(ours: Folder): Promise<[string, string][]> {
    const names = (await ours.person(["remote"])).split("\n").filter((name) => /^[A-Za-z0-9][\w./-]*$/.test(name));
    const all = await Promise.all(names.map(async (name) => [name, remoteThere((await ours.person(["remote", "get-url", name]).catch(() => "")).trim())] as const));
    return all.flatMap(([name, url]) => (url ? [[name, url] as [string, string]] : []));
  }

  /**
   * What the agent did since the last parcel comes to this computer. Resolves once it is here, whole; until then its
   * machine is the only one that has it.
   */
  async function fetchNow(place: BoatPlace): Promise<void> {
    const found = load(place);
    // Nothing was ever sent to this machine: nothing there started from the person's folder.
    if (!found || found.machine !== place.machine) return;
    const { sending, ...before } = found;
    let st: WorkState = before;
    const waiting = waitingOf(place);
    // Our repository reads the person's: not reachable while the folder is away.
    const ours = await folderOf(place, st).catch((error) => (error instanceof WorkKept ? null : Promise.reject(error)));
    // Those that came while it was not are looked at now. From one that lacks something on, the machine is asked again.
    let since: WorkState["there"] = st.there;
    let sound = waiting.length;
    if (ours)
      for (const [at, came] of waiting.entries()) {
        if (!came.checked && !(await take(ours, readFileSync(cameFile(place, came.n, "pack")), came.M, [since.head, since.wip, ...tipsOf(since).values()]).then(() => true, () => false))) {
          sound = at;
          break;
        }
        since = came.M;
      }
    else since = waiting.at(-1)?.M ?? since;
    const broken = waiting.slice(sound);
    const machine = options.machine(place.machine);
    const out = (await machine.run(bringScript({ w: workDir(place), d: place.there, mode: st.mode, format: st.format, expect: since, own: st.own }))).split("\n");
    const held = Buffer.from(out.find((l) => l.startsWith("held "))?.slice(5) ?? "", "base64").toString("utf8").split("\0").filter((name) => name && !name.endsWith("/"));
    const stayed = sayStayed(place, st.stayed ?? [], held, "there");
    if (stayed.length) st = { ...st, stayed };
    const word = out.map((l) => l.trim()).filter(Boolean).pop();
    if (word === "none" || word === "sending") return save(place, { ...st, ...(sending ? { sending } : {}) });
    if (word === "same") return save(place, { ...st, note: null, intro: null });
    const field = (k: string) => {
      const line = out.find((l) => l.startsWith(`${k} `));
      return line === undefined ? null : line.slice(k.length + 1);
    };
    const M = { head: field("head") || null, tree: field("tree") ?? "", wip: field("wip") ?? "", branch: field("branch") || null, ...(st.own ? { tips: Buffer.from(field("tips") ?? "", "base64").toString("utf8") } : {}) };
    if (!isSha(M.tree) || !isSha(M.wip) || (M.head && !isSha(M.head))) throw new BoatScriptError("The agent's machine answered with something that is not its work.");
    if (M.branch && (await spawnGit(["check-ref-format", `refs/heads/${M.branch}`], { ok: [1] })).code !== 0) M.branch = null;
    const packLine = field("pack");
    const pack = packLine !== null ? new Uint8Array(Buffer.from(packLine, "base64")) : await machine.get(field("packfile") ?? "");
    // Cut short on its way: a fault of the line, so it is asked for again.
    if (!wholePack(pack, st.format)) throw new BoatLineError("The agent's work came only in part.");
    // The send whose answer was lost did arrive: what came back is told from that one.
    if (sending && field("sent") === sending.mark) st = { ...sending, ...(st.stayed ? { stayed: st.stayed } : {}) };
    // All that it names is there: asked of git while our repository can be reached. A fault in it is in what the machine
    // has, which stays the only copy; one of this computer's own is no reason to wake the machine again and again.
    if (ours) await take(ours, pack, M, [since.head, since.wip, ...tipsOf(since).values()]).catch((error) => Promise.reject(error instanceof GitError ? new BoatScriptError(`what it gave is not whole: ${reason(error)}`) : error));
    save(place, st);
    keepParcel(place, { M, strange: field("sent") !== st.mark, ...(ours ? { checked: true as const } : {}) }, pack);
    // This one has all that those lacked.
    for (const came of broken) for (const kind of ["json", "pack"] as const) rmSync(cameFile(place, came.n, kind), { force: true });
  }

  return {
    send: (place) =>
      serial(`place:${place.dir}`, () => sendNow(place)).catch((error) => {
        if (error instanceof WorkKept) void landing.land(place).catch(() => {});
        throw error;
      }),
    async bring(place) {
      await serial(`place:${place.dir}`, () => fetchNow(place));
      // It is here: whether it can go into the folder now is no matter of its machine's.
      await landing.land(place).catch(() => {});
    },
    sent: (place) => load(place)?.machine === place.machine,
    landing,
  };
}
