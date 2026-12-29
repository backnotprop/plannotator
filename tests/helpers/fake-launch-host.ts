/**
 * The launch engine's test fake (`LaunchHost`, packages/server/inbox-launch-host.ts): an in-memory agent whose sessions
 * a test connects, works and idles by hand. `start` makes a session that is not connected; the test works and idles it
 * (`poll`), and asks its permission questions (`ask`). `rexCommand` (Start in Rex) names a session it makes the same
 * way, run by nothing: the test connects it by hand, as a Rex tab's agent would. `faults` says what goes wrong. Registered through
 * `createInboxLaunch`'s `hosts` option, or `startInboxServer`'s `launchHosts`. `adopts`: it resumes a session it never
 * started (a reply's Resume row), as OpenCode's host does. `liveAfterStop`: a stopped session's last polls still read
 * live, as Claude Code's do until they age out (else, as OpenCode's, it is not live from the moment the stop begins).
 */
import type { InboxLaunchAgent, InboxMessage } from "@plannotator/core/inbox-types";
import type { LaunchHost, LaunchLive, LaunchTrustOffer } from "../../packages/server/inbox-launch-host";
import { createLaunchQuestions } from "../../packages/server/inbox-launch-permission";

/** Not an agent the product knows (`InboxLaunchAgent` is Claude Code's alone until the next agent widens it). */
export const FAKE = "fake-agent" as InboxLaunchAgent;

export function fakeLaunchHost(options: { adopts?: boolean; agent?: InboxLaunchAgent; liveAfterStop?: boolean; reportsPlace?: boolean; reportsEnd?: boolean } = {}) {
  const calls: string[] = [];
  /** What the test makes go wrong. `trusted`: the folders it does not trust are the ones `trusted` says no to. */
  // `startGate`: a start waits on it, its session made after.
  // `resumeGate`: a resume waits on it (a start under way); `resumeFails`: a resume answers that failure's words.
  const faults: { resumeThrows: boolean; startGate?: Promise<void> | null; gate: Promise<void> | null; resumeGate: Promise<void> | null; resumeFails: string | null; stopFails?: string; stopExit?: number; untrusted: boolean; resumeUntrusted: boolean; offer: LaunchTrustOffer | null; trusted: (folder: string) => boolean } = {
    resumeThrows: false,
    gate: null,
    resumeGate: null,
    resumeFails: null,
    untrusted: false,
    resumeUntrusted: false,
    offer: null,
    trusted: () => true,
  };
  let questions: ReturnType<typeof createLaunchQuestions> | null = null;
  const sessions = new Map<string, { ref: string; live: LaunchLive | null; state: "running" | "stopped" }>();
  const byRef = (ref: string) => [...sessions.values()].find((s) => s.ref === ref);
  const host: LaunchHost = {
    // `agent`: it stands in for that agent (one T3 Code runs, say), in place of its real host.
    agent: options.agent ?? FAKE,
    name: "Fake Agent",
    shellNames: [],
    available: async () => ({ ok: true, version: "1.0.0" }),
    startOf: () => ({ full: false, ownMode: false, bypass: false }),
    trusts: (folder) => faults.trusted(folder),
    trustOffer: () => faults.offer,
    async start(_launch, input) {
      calls.push(`start ${input.name}`);
      await faults.startGate;
      if (faults.untrusted) return { ok: false, code: "untrusted", text: "The folder isn't trusted yet." };
      const ref = `f${sessions.size + 1}`;
      sessions.set(`session-${ref}`, { ref, live: null, state: "running" });
      return { ok: true, session: `session-${ref}`, ref };
    },
    async rexCommand(launch, input) {
      calls.push(`rexCommand ${input.resume ? (input.fresh ? "fresh" : "resume") : "new"}`);
      const session = input.resume && launch.session ? launch.session : `session-r${sessions.size + 1}`;
      if (!sessions.has(session)) sessions.set(session, { ref: session, live: null, state: "running" });
      return { ok: true, session, ref: session, command: `cd '${launch.folder}' && exec fake-agent --session ${session}` };
    },
    sessions: async () => (ref) => {
      const session = byRef(ref);
      return session ? { status: session.live?.busy ? "busy" : "idle", state: session.state, waitingFor: null } : "absent";
    },
    live: (session) => sessions.get(session)?.live ?? null,
    ...(options.adopts ? { adopts: (session: string) => session.startsWith("ses-") } : {}),
    ...(options.reportsPlace ? { reportsPlace: true as const } : {}),
    async resume(launch) {
      calls.push(`resume ${launch.session_ref}`);
      if (faults.resumeThrows) throw new Error("the host broke");
      if (faults.resumeUntrusted) return { exitCode: 1, text: "", failure: { code: "untrusted", text: "The folder isn't trusted yet." } };
      await faults.resumeGate;
      if (faults.resumeFails) return { exitCode: 1, text: "", failure: { code: "failed", text: faults.resumeFails } };
      // A session it never started (adopted): known from now on, by its own id.
      if (!byRef(launch.session_ref!)) sessions.set(launch.session_ref!, { ref: launch.session_ref!, live: null, state: "running" });
      byRef(launch.session_ref!)!.state = "running";
      return { exitCode: 0, text: "", failure: null };
    },
    async stop(ref) {
      calls.push(`stop ${ref}`);
      const fails = faults.stopFails;
      if (fails) {
        await faults.gate;
        return { exitCode: 1, text: fails };
      }
      const session = byRef(ref)!;
      // As OpenCode's: not live from the moment the stop begins; the stop itself takes a while (`gate`).
      session.state = "stopped";
      if (!options.liveAfterStop) session.live = null;
      await faults.gate;
      // A host that ran the process answers with its exit code: 143 when SIGTERM ended it.
      return { exitCode: faults.stopExit ?? 0, text: "" };
    },
    ...(options.reportsEnd ? { processEnded: (ref: string) => byRef(ref)?.state === "stopped" } : {}),
    async remove(ref) {
      calls.push(`remove ${ref}`);
      await faults.gate;
      return { exitCode: 0, text: "" };
    },
    purge: async (folder) => (calls.push(`purge ${folder}`), { exitCode: 0, text: "" }),
    attach: (launch) => (launch.session_ref ? `fake attach ${launch.session_ref}` : null),
    terminal: (launch) => (calls.push(`terminal ${launch.session_ref}`), `fake attach ${launch.session_ref}`),
    // Pushed prompts: no hook route; its questions are written by the shared question code.
    permissions(ctx) {
      questions = createLaunchQuestions({ store: ctx.store, name: "Fake Agent", displayFolder: ctx.displayFolder, onChange: ctx.onChange, log: () => {} });
      return {
        sweep() {},
        withdrawAll(root) {
          calls.push(`withdrawAll ${root.launch!.session_ref}`);
          questions!.withdrawAll(root);
        },
      };
    },
  };
  /**
   * The session polls: live, busy or idle; each poll shows new life. An idle spell begins at the first idle poll after a
   * busy one. Only a session this host started or resumed: a name it does not know throws (`pollNew` is the other).
   */
  const poll = (session: string, busy: boolean, at: number) => {
    const s = sessions.get(session);
    if (!s) throw new Error(`fake host: no session ${session} (a session it never started is pollNew's)`);
    const idleSince = busy ? null : s.live?.busy === false ? (s.live.idleSince ?? at) : at;
    s.live = { busy, busySince: busy ? (s.live?.busySince ?? at) : null, polls: (s.live?.polls ?? 0) + 1, idleSince };
  };
  /**
   * The first poll of a session this host never started or resumed (one the person started by hand, say, after an
   * Inbox restart): known from here, counted from one. A name it already knows throws (that is `poll`).
   */
  const pollNew = (session: string, busy: boolean, at: number) => {
    if (sessions.has(session)) throw new Error(`fake host: ${session} is known already; poll it`);
    sessions.set(session, { ref: session.replace(/^session-/, ""), live: null, state: "running" });
    poll(session, busy, at);
  };
  /** The session takes an item as a turn (its connection's `delivered`), without saying busy. */
  const took = (session: string) => {
    const s = sessions.get(session)!;
    if (s.live) s.live = { ...s.live, taken: (s.live.taken ?? 0) + 1 };
  };
  /** The session asks to run a command: the question lands in the launch's thread. */
  const ask = (root: InboxMessage, session: string) => {
    const event = { session_id: session, tool_name: "Bash", tool_input: { command: "ls" }, cwd: root.launch!.folder, permission_suggestions: [], permission_mode: null };
    return questions!.ask(root, event, "req-1", questions!.questionFor(root, event, {}))!;
  };
  /** The session's process ended by itself (its Rex tab was closed): it stops polling. */
  const ended = (session: string) => {
    sessions.get(session)!.live = null;
  };
  return { host, calls, poll, pollNew, took, ask, faults, ended };
}
