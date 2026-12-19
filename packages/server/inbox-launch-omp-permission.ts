/**
 * Oh My Pi's approval prompts as cards in the launch's thread, on a launch without full permissions (#4763).
 *
 * Oh My Pi asks before a call over RPC with a `select` (tools/approval.ts `requestApproval`, rpc-mode.ts
 * `requestRpcSelect`): its title is `Allow tool: <name>` and the call's detail lines; its options are its own labels
 * (`approvalChoiceLabels`): each grant, each grant's "Always" label, the approve-this-call-only label ("Approve Once"
 * beside grants, else "Approve"), any "Approve … for this session", and "Deny" last. Answering Cancel is a Deny there,
 * so the agent just failed; now the person answers it in the thread:
 *
 * - A prompt of exactly that shape is a card (`createLaunchQuestions`, as OpenCode's): Allow once, which answers the
 *   approve-this-call-only label (never a grant that remembers), and Deny. Anything else stays Cancel with its note.
 * - The card shows the whole prompt: `Allow tool: bash` with one `Command:` line is the command card; any other prompt
 *   is the tool's card with every line of the title, as OpenCode's unknown asks are drawn. A prompt Oh My Pi already
 *   cut (`truncateForPrompt`'s `[…<n>ch elided…]` in a long command, content or MCP arguments) is never a card: the
 *   person would approve what they cannot see, so it stays Cancel with its note, as an oversized prompt does.
 * - No "in <folder>" line: Oh My Pi's bash takes its own `cwd`, which its prompt does not show.
 * - Deny with a reason: Deny, then the reason as a `steer` (Oh My Pi's RPC queues it for the turn's next step).
 * - The card is withdrawn when Oh My Pi closes the dialog itself (an `extension_ui_request` `cancel` naming it: the
 *   turn was aborted or the dialog timed out), when its process ends, and on Stop or Delete.
 *
 * The Inbox's own tool and every prompt of a launch with full permissions are answered before this (`ompApprovalAnswer`).
 */
import { createHash } from "node:crypto";
import { INBOX_PERMISSION_NO_LONGER_WAITING, inboxPermissionDrawsAsBuiltIn, type InboxPermissionEvent, type InboxPermissionOptions, type InboxPermissionQuestion } from "@plannotator/core/inbox-permission";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { LaunchHostPermissions, LaunchPermissionContext } from "./inbox-launch-host";
import { createLaunchQuestions, openPermissionQuestions } from "./inbox-launch-permission";

/** The card's terms: no session modes, no Terminal hand-off, no session choice; Allow once and Deny; no folder line. */
export const OMP_PERMISSION_TERMS: InboxPermissionOptions = { modes: false, full: false, fullPermissions: false, allowHere: true, terminal: false, note: null, handoff: null, folderLine: false };

/** What Oh My Pi writes where it cut a value for its prompt (tools/approval.ts `truncateForPrompt`). */
const ELIDED = /\[…\d+ch elided…\]/;

/** Oh My Pi's approval prompt, read from its dialog. */
export interface OmpApprovalPrompt {
  /** The dialog's id, which the answer names. */
  id: string;
  tool: string;
  /** The whole title, every line. */
  title: string;
  /** The approve-this-call-only label this prompt offers. */
  once: "Approve Once" | "Approve";
}

const TITLE = /^Allow tool: (\S+)$/;

/**
 * The dialog when it is Oh My Pi's approval prompt in exactly its own shape (`approvalChoiceLabels`) and shown whole
 * (nothing in it cut by Oh My Pi, `ELIDED`), else null.
 */
export function ompApprovalPrompt(event: Record<string, unknown>): OmpApprovalPrompt | null {
  const { method, id, title, options } = event;
  if (method !== "select" || typeof id !== "string" || !id || typeof title !== "string" || !Array.isArray(options)) return null;
  if (ELIDED.test(title)) return null;
  if (!options.every((option): option is string => typeof option === "string")) return null;
  const tool = TITLE.exec(title.split("\n", 1)[0]!)?.[1];
  if (!tool || options.indexOf("Deny") !== options.length - 1) return null;
  const onceAt = options.includes("Approve Once") ? options.indexOf("Approve Once") : options.indexOf("Approve");
  if (onceAt < 0) return null;
  // Before it: each grant, then each grant's "Always" label; "Approve Once" exactly when there are grants.
  const grants = options.slice(0, onceAt);
  if ((options[onceAt] === "Approve Once") !== grants.length > 0 || grants.length % 2 !== 0) return null;
  if (!grants.slice(grants.length / 2).every((label) => label.startsWith("Always "))) return null;
  // After it: at most the session choice, then Deny.
  const between = options.slice(onceAt + 1, -1);
  if (between.length > 1 || between.some((label) => !/^Approve .+ for this session$/.test(label))) return null;
  return { id, tool, title, once: options[onceAt] as OmpApprovalPrompt["once"] };
}

/** `Allow tool: bash` and one `Command:` line (a compound one is rows). */
const BASH = /^Allow tool: bash\nCommand: (.+)$/;

/** The card's event: the command card for a bash prompt of one command line, else the tool with every line of the title. */
export function ompPermissionEvent(prompt: Pick<OmpApprovalPrompt, "tool" | "title">, session: string, cwd: string | null): InboxPermissionEvent {
  const base = { session_id: session, cwd, permission_mode: null, permission_suggestions: [] };
  const command = BASH.exec(prompt.title)?.[1];
  if (command !== undefined && command !== "(missing)") return { ...base, tool_name: "Bash", tool_input: { command } };
  // A name from the title never makes it a card drawn in a built-in tool's own way.
  const name = inboxPermissionDrawsAsBuiltIn(prompt.tool) ? `tool: ${prompt.tool}` : prompt.tool;
  return { ...base, tool_name: name, tool_input: { prompt: prompt.title.split("\n") } };
}

/** The process a prompt came from. */
export interface OmpCardTarget {
  readonly launchId: string;
  readonly session: string;
  readonly exited: boolean;
  readonly proc: { readonly pid: number };
}

/** A card's key: the launch, the process and the dialog's id. */
export function ompPermissionKey(target: OmpCardTarget, requestId: string): string {
  return `omp-${createHash("sha256").update(JSON.stringify([target.launchId, target.proc.pid, requestId])).digest("hex")}`;
}

interface Pending<T extends OmpCardTarget> {
  key: string;
  target: T;
  prompt: OmpApprovalPrompt;
  event: InboxPermissionEvent;
  messageId: string;
  question: InboxPermissionQuestion;
}

export interface OmpApprovalCards<T extends OmpCardTarget> extends LaunchHostPermissions {
  /** A dialog: true when it is an approval prompt now carded (or already), false when it is not one to card. */
  asked(target: T, event: Record<string, unknown>): boolean;
  /** Oh My Pi closed the dialog itself (`cancel` naming it). */
  cancelled(target: T, requestId: string): void;
  processEnded(target: T): void;
}

/**
 * The cards of one Oh My Pi host. `respond` answers a dialog (a label, or null: Cancel); false when the process is
 * gone. `steer` gives the session a message for its turn's next step (a Deny's reason). `agent` is the launches'
 * `agent` and `name` the cards' author name.
 */
export function createOmpApprovalCards<T extends OmpCardTarget>(
  options: LaunchPermissionContext & {
    agent: string;
    name: string;
    respond: (target: T, requestId: string, value: string | null) => boolean;
    steer: (target: T, text: string) => void;
  },
): OmpApprovalCards<T> {
  const log = options.log ?? (() => {});
  const pending = new Map<string, Pending<T>>();
  const questions = createLaunchQuestions({ store: options.store, name: options.name, displayFolder: options.displayFolder, onChange: options.onChange, log, remembered: options.remembered });
  const terms: InboxPermissionOptions = { ...OMP_PERMISSION_TERMS, shownPath: options.displayFolder };
  const drop = (p: Pending<T>) => {
    pending.delete(p.key);
    questions.withdraw(p.messageId, INBOX_PERMISSION_NO_LONGER_WAITING);
  };

  return {
    asked(target, event) {
      const prompt = ompApprovalPrompt(event);
      const root = prompt ? options.rootOf(target.launchId) : null;
      if (!prompt || !root) return false;
      const key = ompPermissionKey(target, prompt.id);
      if (pending.has(key)) return true;
      const permission = ompPermissionEvent(prompt, target.session, root.launch!.folder);
      if (questions.allowedBefore(root, permission, terms)) {
        options.respond(target, prompt.id, prompt.once);
        return true;
      }
      const question = questions.questionFor(root, permission, terms);
      const messageId = questions.ask(root, permission, key, question);
      if (!messageId) return false;
      pending.set(key, { key, target, prompt, event: permission, messageId, question });
      options.onChange();
      return true;
    },

    cancelled(target, requestId) {
      const p = pending.get(ompPermissionKey(target, requestId));
      if (p) drop(p);
    },

    processEnded(target) {
      for (const p of [...pending.values()]) if (p.target === target) drop(p);
    },

    sweep() {
      for (const p of [...pending.values()]) {
        if (p.target.exited) {
          drop(p);
          continue;
        }
        const done = questions.settled(p.messageId, p.event, p.question, terms);
        if (!done) continue;
        pending.delete(p.key);
        // Withdrawn while Oh My Pi still waits: Cancel, its Deny, so it never waits on a card that is gone.
        const value = done.status === "decided" ? (done.choice === "deny" ? "Deny" : p.prompt.once) : null;
        if (options.respond(p.target, p.prompt.id, value)) {
          log(`Inbox launch ${p.target.launchId}: Oh My Pi approval ${p.prompt.id} answered ${value ?? "Cancel"}`);
          // Oh My Pi's answer is a label only: the reason follows as a steer, read with the denied call's result.
          if (done.status === "decided" && done.choice === "deny" && done.reason) options.steer(p.target, `The person denied that in the Inbox: ${done.reason}`);
        }
        options.onChange();
      }
      // A card no dialog waits on any more (an Inbox started again): withdrawn.
      const held = new Set([...pending.values()].map((p) => p.messageId));
      for (const root of options.roots()) {
        if (root.launch!.agent !== options.agent) continue;
        for (const { message } of openPermissionQuestions(options.store, root)) if (!held.has(message.id)) questions.withdraw(message.id, INBOX_PERMISSION_NO_LONGER_WAITING);
      }
    },

    withdrawAll(root: InboxMessage) {
      for (const p of [...pending.values()]) if (p.target.launchId === root.launch!.id) pending.delete(p.key);
      questions.withdrawAll(root);
    },

    forget(launchId) {
      for (const p of [...pending.values()]) if (p.target.launchId === launchId) pending.delete(p.key);
    },
  };
}
