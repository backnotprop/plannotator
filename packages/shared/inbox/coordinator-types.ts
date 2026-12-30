/**
 * The `coordinator` experimental switch's record (docs/agent-guides/inbox-coordinator.md): off by default, this
 * computer only. Kept in one small file, `inbox/coordinators.json` (packages/server/inbox-coordinators.ts), never in
 * the store's records, so nothing of it streams to a linked computer. Fields are only ever added.
 */

import type { InboxLookListed } from "@plannotator/core/inbox-looks";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import type { InboxLaunchNotReady, InboxRun } from "@plannotator/core/inbox-types";
import type { CoordinatorNotRunning } from "./coordinator-wake";
import type { CoordinatorFacePick } from "./coordinator-tot";

/** The agent the person picked for a coordinator that has not taken its chat yet (server inbox-coordinator-switch.ts). */
export interface InboxCoordinatorSwitching {
  message_id: string;
  launch_id: string;
  /** The agent's host id. */
  agent: string;
  /** Its start failed: the person presses its own Try again, picks again, or leaves the coordinator as it is. */
  over: boolean;
  run: InboxRun | null;
}

/**
 * The Inbox's last wake of a coordinator whose session had ended (coordinator-wake.ts): when, and what it was for (the
 * held threads with urgent news, and how many reminders). Kept until its session took the note or ran again.
 */
export interface CoordinatorWoke {
  at: string;
  threads: string[];
  reminders: number;
}

/**
 * The Inbox's wakes of a coordinator in a row that each ended again with no word from the person in its chat
 * (coordinator-wake.ts, `COORDINATOR_WAKE_CAP`): how many, and when the first went. Gone once they Restart it or write there, or once its
 * session did its work after a wake (wrote in its chat, ran a command).
 */
export interface CoordinatorWakeStreak {
  count: number;
  since: string;
}

/** One thread a coordinator holds. Live while it has neither `done_at` nor `released_at` and its coordinator has not ended. */
export interface InboxCoordinatorThread {
  thread_id: string;
  /** `started`: a new agent it started; `sent`: a new thread it opened to an agent already running; `adopted`: an existing thread it took on. */
  how: "started" | "sent" | "adopted";
  /** The linked computer the thread lives on (inbox-coordinator-linked.ts). Absent: this one. */
  machine?: string;
  /** The coordinator's message this thread hangs under, when there is one. */
  from_message_id: string | null;
  added_at: string;
  done_at?: string | null;
  /** Folded by the coordinator, independently of an Inbox snooze. */
  quiet_at?: string;
  /** `adopted` because the person had it join (`coordinators join`): news to it at once, unlike its own adopt. */
  handed_at?: string;
  /**
   * The coordinator's correction of how the thread reads (`correct`, coordinator-correct.ts): `waiting` where it read stuck,
   * `working` where it read merged, with its why. Kept until `--clear` or the next correction; it holds only until its
   * agent does something new or fails (`correctionOf`); `stuck`, for `waiting`: the key of why it read stuck then
   * (coordinator-stuck.ts), so another reason ends it.
   */
  corrected?: { as: "waiting" | "working"; why?: string; at: string; stuck?: string } | null;
  released_at?: string | null;
  /**
   * What the Inbox's watch last told the coordinator of this thread (inbox-coordinator-watch.ts), and when: its state
   * (`CoordinatorWatchState`) and what made it that state (`key`: the newest question still waiting, what says it is
   * finished, the failure; kept as a short hash, `coordinatorWatchHash`), so the same state is told once and a new one
   * is told again; `person`: the person's newest message there it was told of; `seen`: what the last note showed of it
   * (coordinator-watch.ts `fingerprint`: the state, then each field hashed); `finished`: the hash of the last finish told,
   * so a later turn that ends on the same reason is not told again; `reported`, `silent`, `asked`: the hash of the last
   * report, silence and question told, the same way; `crashed`: when a failure or stop was last told; `ended`: when the watch first saw the thread's current stop, finish or failure (`key`: `coordinatorEndKey`), which dates its `stopped` or `finished` event.
   */
  told?: { state: string; at: string; key?: string; person?: string; seen?: string; finished?: string; reported?: string; silent?: string; asked?: string; crashed?: string; ended?: { key: string; at: string } } | null;
  /** The coordinator's short line on where the thread is (`COORDINATOR_CAPS.status_line`), and when it wrote it. */
  status_line?: { text: string; at: string } | null;
  /** Oldest first. Whether one was answered since is read from the thread, never stored here. */
  passed_up?: InboxCoordinatorPassedUp[];
}

export interface InboxCoordinatorPassedUp {
  /** A question's id (`<message id>/<key>`), or the plan's message id. */
  id: string;
  kind: "question" | "plan";
  why?: string | null;
  /** The question's prompt or the plan's summary as it was then, whole. */
  prompt: string;
  from_message_id?: string | null;
  /** The coordinator's own question in its chat (`<message id>/<key>`) that stands for this one: the person answers that, so this is neither drawn nor counted beside it. */
  as?: string | null;
  at: string;
  /**
   * Only in the Inbox's answer to a window (packages/server/inbox-coordinator-brought.ts), never stored: where the item
   * stands now, read from the worker's own question or plan. Every count and card in the window reads this. Absent from
   * an older linked computer.
   */
  now?: InboxCoordinatorBroughtNow;
  /** Only in that answer too: a worker's permission prompt, put before the person by the Inbox, not by the coordinator. */
  permission?: true;
}

export interface InboxCoordinatorBroughtNow {
  state: "waiting" | "answered" | "replaced" | "closed" | "gone";
  answered_by?: "person" | "coordinator";
  /** The worker's thread's name. */
  thread_name?: string;
  /** The question record's revision: a window whose copy of the worker's thread holds another reads that thread again. */
  revision?: number;
  /** The person's saved pick, not sent yet, and the question's number in its message: the chat's Send delivers it. */
  picked?: { answer: QuestionAnswer; number: number };
}

/**
 * A thread or goal the person hid in the panel, or a part of the panel they folded: their view only. No agent's command
 * reads it, and the coordinator goes on tracking it.
 */
export interface InboxCoordinatorHidden {
  kind: "thread" | "ask" | "part";
  /** The thread's id, the goal's key, or the part (`COORDINATOR_PANEL_PARTS`). */
  id: string;
}

/** Parts of the panel that fold: the artifacts strip. */
export const COORDINATOR_PANEL_PARTS = ["artifacts"] as const;
export const isPanelPart = (value: unknown): value is (typeof COORDINATOR_PANEL_PARTS)[number] => (COORDINATOR_PANEL_PARTS as readonly unknown[]).includes(value);

/** A summary line the person cleared: its cleaned text, and when. */
export interface InboxCoordinatorCleared {
  text: string;
  at: string;
}

/** A project on a linked computer, ticked in "Looks after": that computer's id for it, with both names as they were then. */
export interface CoordinatorLinkedProject {
  machine: string;
  project: string;
  name: string;
  computer: string;
}

/** The welcome card reads each computer's own launch checks. An older Inbox sends none of these fields. */
export interface CoordinatorWorkerOffers {
  workers?: { agent: string; name: string; code?: InboxLaunchNotReady; boatOnly?: boolean; over_ssh?: boolean; notStartable?: boolean }[];
  workersPending?: boolean;
  launchOff?: boolean;
  /** Settings → Agents' "Start new sessions with full permissions" is not on for every agent here (on only because Claude Code follows its own setup counts as not). Absent from an older Inbox. */
  asksFirst?: boolean;
  /** It is on, but Claude Code still starts without it: its bypass notice not accepted here, or bypass mode turned off in its settings. */
  fullNote?: "needs_consent" | "bypass_off";
}

/** The computers "Looks after" lists: the coordinator's own first, then the ones linked to it, as it reads them now. */
export interface CoordinatorComputersWire {
  computers: (CoordinatorWorkerOffers & {
    machine: string;
    name: string;
    /** The window's own computer. */
    self?: true;
    /** It cannot be reached, or is too old to say: its projects are not known now. */
    away?: true;
    home: string | null;
    projects: { id: string; name: string; root: string }[];
  })[];
}

/** How a coordinator runs: the person's, from its page. */
export interface InboxCoordinatorSettings {
  /** Selected launch kinds on particular computers. Absent follows all ready workers. An empty list opts out. */
  workers?: { machine: string; agent: string }[];
  /** This coordinator's provider choices and shared rule. Absent follows linked providers. */
  cloud?: { providers: ("boat" | "conductor")[]; rule: string };
  /** The agent it starts new threads with (an agent host id such as `claude-code`); null: the Inbox's own choice. */
  starts_with: string | null;
  /** Every project, or these project ids. */
  looks_after: "all" | string[];
  /** With `looks_after: "all"`: the projects ticked too, whose files it opens (`coordinatorOpens`). A list of projects opens them all. */
  opens: string[];
  /** With a list of projects: the ones ticked on linked computers too. It starts agents there, and opens none of their files. Kept while it looks after every project. */
  linked?: CoordinatorLinkedProject[];
}

/** Only the editable answers travel with a draft or first goal. The saved values live on the coordinator itself. */
export type CoordinatorWelcome = Pick<InboxCoordinatorSettings, "workers" | "cloud"> & { instructions?: string | null };

/** `flagged`: an older build's, still in the log. */
export type InboxCoordinatorActivityKind = "started" | "adopted" | "released" | "done" | "status" | "flagged" | "told" | "woke" | "summary" | "note" | "stopped" | "restarted" | "closed" | "switched" | "passed_up" | "answered" | "planned";

/** One line of what the coordinator did. Appended only; the oldest fall off past `COORDINATOR_CAPS.activity`. */
export interface InboxCoordinatorActivity {
  kind: InboxCoordinatorActivityKind;
  thread_id: string | null;
  text: string;
  at: string;
  /** Another agent of the person's did it on the coordinator (`--of`), by name. Absent: the coordinator itself. */
  by?: string;
}

/** A request in the coordinator chat. Several requests can point to one message. */
export interface InboxCoordinatorAsk {
  key: string;
  message_id: string;
  name: string;
  state: "in-progress" | "open" | "complete";
  /** The held threads working on it (`ask --thread`). None: answered in the chat. */
  threads?: string[];
  /**
   * It has details (`ask --details`), last changed then. Every read of the record carries this mark and never their
   * text, which may be long: the window reads it for the asks in view (`InboxCoordinatorAskDetailsWire`), the
   * coordinator with `asks <key>`. Absent: none, or an older linked computer.
   */
  details_at?: string;
  /**
   * `ask --answer`: the message that told the person the outcome, in the chat or one of its threads. Kept while it is
   * complete. Absent: the window takes the coordinator's latest reply to the asked message, for one with no threads
   * (`goalAnswers`).
   */
  answer?: { thread_id: string; message_id: string };
  /** The last completion. Sent attachment ids, in before/after order. */
  result?: { text: string; media: string[] };
  /** `ask --now`: where an unfinished goal stands. Completing it takes it away: the result says it then. */
  now?: { text: string; at: string };
  /** `ask --quote`: the part of the person's message this goal answers, checked against it (`isQuoteOf`). */
  quote?: string;
  /** `ask --link`, in the order given (coordinator-goal-links.ts). */
  links?: InboxCoordinatorAskLink[];
  /** `ask --show`, in order, whatever its state. Absent on a result kept before these: its `result.media` are. */
  pictures?: InboxCoordinatorAskPicture[];
  /**
   * Flags the coordinator kept the goal open through (`ask <key> --keep "<why>"`), newest last, at most
   * `GOAL_KEPT_MAX`: a flag whose `fact` is here is not named again (coordinator-goal-flags.ts).
   */
  kept?: InboxCoordinatorGoalKeep[];
  /** The flag the batches last named it for, and how many times (coordinator-goal-flags.ts). */
  named?: { fact: string; times: number; at: string };
  /** Goals folded into this one (`ask <key> --into`), newest last, each as it was, so `ask <key> --unfold` puts it back. */
  folded?: InboxCoordinatorFold[];
  /**
   * Paused on purpose (`ask <key> --pause "<why>"`), and why: the Goals list shows it with a pause icon, the batches never
   * name it to check, and any `--state` resumes it (the person, 2026-12-16: "If it's paused, it's paused").
   */
  paused?: { why: string; at: string };
  /** When it was last completed: the shipped goals' order in the Goals list. Absent: not complete, or completed before this was kept. */
  completed_at?: string;
}
/**
 * One fold: the goal folded in, whole with its description and its place in the list, this goal's threads and description
 * before it, and the block the fold added to that description. Undone, the fold takes back only what it added: what
 * changed on this goal after it stays (ops, 2026-12-16).
 */
export interface InboxCoordinatorFold {
  goal: InboxCoordinatorAsk;
  details: string | null;
  threads: string[];
  own_details: string | null;
  at: string;
  /** Where the folded goal stood in the list: the number, for when its neighbour is gone. */
  index?: number;
  /** The goal just before it then (null: it was first). Unfolded, it goes back after that goal, wherever it is now. */
  after?: string | null;
  /** What the fold added to this goal's description, as kept. */
  block?: string;
  /** The links it brought to this goal (`goalLinkKey`). */
  links?: string[];
}
export interface InboxCoordinatorGoalKeep {
  fact: string;
  why: string;
  at: string;
  /** `--waits-on`: the question or action item (`<message id>/<key>`) it waits on. The newest keep's counts. */
  waits_on?: string;
}

/** One picture or film of a goal's page, from a message of the coordinator's chat or of one of its threads. */
export interface InboxCoordinatorAskPicture {
  id: string;
  name: string;
  kind: "image" | "video";
  /** The thread the message is in: its computer has the picture. */
  thread_id: string;
}

/**
 * One link of a goal. A pull request is named by its key alone (`InboxThreadPull.pull`): its state and title are read
 * from whichever thread has it on its list. `message_id` is the message the file came in.
 */
export type InboxCoordinatorAskLink =
  | { kind: "pull"; pull: string; url: string; name?: string }
  /** `page`: an HTML page; another file is a document. */
  | { kind: "file"; thread_id: string; message_id: string; attachment_id: string; name: string; page?: true }
  | { kind: "message"; thread_id: string; message_id: string; name: string }
  | { kind: "url"; url: string; name: string };

/** What the person wants, what was decided and what is left, as the coordinator last wrote it. */
export interface InboxCoordinatorAskDetails {
  /** One statement to a line; a line may end in the messages it comes from, `[msg_ABC, msg_DEF]` (`goalNote`). */
  text: string;
  at: string;
  /** Those messages, read when the text was written. Absent: it names none, or it is from before they were kept. */
  from?: InboxCoordinatorAskSource[];
}

/** A message a goal's note comes from: where it is, who wrote it and when, so a window need not read its thread. */
export interface InboxCoordinatorAskSource {
  message_id: string;
  thread_id: string;
  at: string;
  /** Absent: the person. */
  who?: string;
}

/** `GET /api/inbox/coordinators/:id/asks?keys=<key>,…`: by key, those that have details now. */
export interface InboxCoordinatorAskDetailsWire {
  serverSession: string;
  details: Record<string, InboxCoordinatorAskDetails>;
}

/** `file`: a message's first attachment in the chat or a held thread; `path`: a file on this computer, shown as one the chat's newest message names. */
export type InboxCoordinatorOpenedWhat =
  | { kind: "thread"; thread_id: string }
  | { kind: "file"; thread_id: string; attachment_id: string }
  | { kind: "path"; path: string; message_id: string };

export interface InboxCoordinatorOpened {
  what: InboxCoordinatorOpenedWhat;
  name: string;
  at: string;
}

export interface InboxCoordinatorFile {
  /** `att_<ulid>`, and the folder under `coordinator-files/<coordinator>/` that holds it. */
  id: string;
  name: string;
  /** Its real path on the computer the coordinator lives on. */
  path: string;
  size: number;
  media_type?: string;
  at: string;
}

export interface InboxCoordinator {
  /** `coo_<ulid>`. */
  id: string;
  /** The chat: a thread on this computer the person started with an agent the Inbox launched. */
  thread_id: string;
  /** The person's name for it; null reads as the chat's thread name. */
  name: string | null;
  /** The Tot the person picked for its face, or `agent`: its agent's own icon (coordinator-tot.ts). Absent: follow its agent, falling back to the chat's id. */
  tot?: CoordinatorFacePick;
  managed: InboxCoordinatorThread[];
  /** Only in the Inbox's answer to a window: every `passed_up` item carries its `now`, and the permission prompts are there. Absent from an older linked computer. */
  says_now?: true;
  /** Independent of worker lifetimes, in the order the coordinator logged them. */
  asks?: InboxCoordinatorAsk[];
  /** What it put on the person's Review list, and what it left out, oldest first (docs/agent-guides/inbox-review.md). */
  review?: InboxLookListed[];
  created_at: string;
  ended_at?: string | null;
  /** The coordinator's "since you were last here" lines, and when it wrote them. */
  summary?: { text: string; at: string } | null;
  /** The summary lines the person cleared, newest last: not drawn, now or when written again (coordinator-cleared.ts). */
  cleared?: InboxCoordinatorCleared[];
  /** The person's own instructions for it, kept in the Inbox (never in an agent's files), and when they were saved. */
  instructions?: { text: string; at: string } | null;
  /** Absent: `COORDINATOR_DEFAULT_SETTINGS`. */
  settings?: InboxCoordinatorSettings;
  /** Files the person gave it in its Context tab, oldest first: kept in the Inbox's data on the computer it lives on, read whatever its project. */
  files?: InboxCoordinatorFile[];
  /** Once per coordinator, across windows, sessions and machines. Absent on older coordinators. */
  welcome?: "pending" | "done";
  /** Newest last. */
  activity?: InboxCoordinatorActivity[];
  /** The thread the coordinator last pointed the person at, and when: an open screen shows it while it is fresh. */
  pointed?: { thread_id: string; at: string } | null;
  /** What the coordinator last opened in a tab beside its chat (`open`), and when: an open screen opens it once per `at`. */
  opened?: InboxCoordinatorOpened | null;
  /**
   * Its last pass over the threads it holds: when it began, how many threads it looks at, and when it ended (null while
   * it runs). The screen says "checking N threads" only while a pass runs (begun in the last `COORDINATOR_PASS_STALE_MS`
   * and not ended), and "up to date" with the age of the last one that ended. `last_ended_at`: when the pass before
   * this one ended (kept when a new one begins), so a pass that never ends reads as the last look that did.
   */
  pass?: { started_at: string; threads: number; ended_at: string | null; last_ended_at?: string | null } | null;
  /**
   * On `GET /api/inbox/coordinators` only (never stored): the held threads whose agent is stopped now (the launch
   * engine's run line), so the list never draws one as working now. Absent from an older Inbox: none read as stopped.
   */
  stopped_threads?: string[];
  /** As `stopped_threads`: the held threads whose agent failed now (its start, its clone, its last turn, or its CLI is gone). */
  failed_threads?: string[];
  /**
   * On `GET /api/inbox/coordinators` only (never stored): the held threads that are stuck now, each with why (null: no
   * words for it), as the commands and the notices read them (coordinator-stuck.ts). The list's Stuck is these and no
   * others. Absent from an older Inbox: `failed_threads` then.
   */
  stuck_threads?: Record<string, string | null>;
  /**
   * On `GET /api/inbox/coordinators` only (never stored): its own session is not running and urgent news waits for it
   * that the Inbox could not wake it for (coordinator-wake.ts). Absent: running, or nothing needs it, or an older Inbox.
   */
  not_running?: CoordinatorNotRunning;
  /**
   * On `GET /api/inbox/coordinators` only (never stored): its chat's agent session now (the thread's owner,
   * `store.threadOwner`), launched by the Inbox or not; the window draws its face. Absent: none, or an older Inbox.
   */
  chat_agent?: { session: string; host: string | null };
  /**
   * On the same answer only: every session known to have been its chat's agent, the one now first (the agents a switch
   * took it from, and the ids a conversation had before), so its page shows the rules any of them saved. Absent: an older Inbox.
   */
  chat_sessions?: string[];
  /** On the same answer only: the project its chat is in. */
  sits_in?: string;
  /** On the window's read only (`machines=1`, never stored): the linked computer it lives on; its writes go there. Absent: this computer's. */
  machine?: string;
  /** On `GET /api/inbox/coordinators` only (never stored): a switch its new agent has not taken yet. Absent: none, or an older Inbox. */
  switching?: InboxCoordinatorSwitching;
  /** The folders its ticked projects open by (a project's root, or the worktree or subfolder picked of it), whoever is its agent. Absent: never settled yet. */
  folders?: string[];
  /** The chat's newest switch that was settled (its note), so it is settled once, over a restart too. */
  switched?: { message_id: string; at: string };
  /** The reminders it set (`remind`), oldest first; one is gone once it fires or is forgotten. */
  reminders?: InboxCoordinatorReminder[];
  /** When the Inbox's watch last woke it with a note or a digest, and when the last digest went (over a restart, the pace holds and a digest says since when); `reports_from`: an agent's words up to then are no report to tell (written before the watch told reports). */
  watched?: { wake_at?: string; digest_at?: string; reports_from?: string; /** The end of the last asks window a note named messages from: none before it is named again. */ asks_to?: string; /** When the last note went: a slip before it is never told again (`coordinatorSlipLine`). */ slips_to?: string; checklist_at?: string; /** The pace of its batches (coordinator-batch.ts): full ones in a row, and how often the gap was broken lately. */ pace?: { full: number; early: number }; woke?: CoordinatorWoke | null; streak?: CoordinatorWakeStreak | null };
  /**
   * What the person hid in its panel, oldest first. The Inbox's answer to a window always has it, empty included: one
   * without it is from an Inbox too old to hide.
   */
  hidden?: InboxCoordinatorHidden[];
}

/** Events a reminder or a `wait` can be for (coordinator-events.ts). */
export const COORDINATOR_EVENTS = ["asked", "answered", "person_wrote", "pr_opened", "pr_merged", "checks_done", "released", "failed", "stopped", "finished", "quiet"] as const;
export type CoordinatorEvent = (typeof COORDINATOR_EVENTS)[number];

/** A reminder the Inbox keeps for a coordinator: at a time, on an event in one of its threads, or after a thread is quiet. */
export interface InboxCoordinatorReminder {
  /** `rem_<ulid>`. */
  id: string;
  /** `at`: fires at `at`. `event`: once `thread_id` has `on` after `created_at`. `quiet`: once nothing moved there for `quiet_ms`. */
  kind: "at" | "event" | "quiet";
  at?: string | null;
  thread_id?: string | null;
  /** `event` for several threads (the first is `thread_id`): fires once, when all of them have come to `on`. */
  threads?: string[];
  on?: CoordinatorEvent | null;
  quiet_ms?: number | null;
  note: string | null;
  created_at: string;
}

/** A held thread's state, computed on read (never stored): packages/shared/inbox/coordinator.ts `coordinatorStateOf`. */
export type InboxCoordinatorThreadState = "released" | "done" | "failed" | "ended" | "needs_you" | "stale" | "quiet" | "moving";

/** `GET /api/inbox/coordinators`. */
export interface InboxCoordinatorsWire {
  serverSession: string;
  coordinators: InboxCoordinator[];
}
