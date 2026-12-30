import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import {
  INBOX_AGENT_LABELS,
  inboxToolCostText,
  type InboxAgentId,
  type InboxAgentRow,
  type InboxAgentsModel,
  type InboxHostSessions,
  type InboxNoteAgentId,
  type InboxOpenSession,
  type InboxToolHostId,
} from '@plannotator/core/inbox-types';
import { inboxApi, type InboxLaunchSettings } from '../api';
import { CURSOR_RULES_PLACE, noteCopiedByHand, noteWithoutMarkers, sentence, tidyReason } from '../agents';
import { HARNESSES, type ConnectContext } from '../harnesses';
import { FoldChev } from '@plannotator/ui/components/inbox-thread/FoldChev';
import { HostMark, Icon } from '../icons';
import { ConnectPicker } from './ConnectPicker';
import { LaunchSettingsFile } from './LaunchSettingsFile';
import { T3AgentGroup } from './T3AgentGroup';
import { CommandLine, CopyCommand, Fold, OpenCodeQuiet, OpenCodeWords, openCodeCommand, ReloadCopy, ReloadLead, type ReloadSpec } from './RestartNote';
import type { InboxReloadRuntime } from '@plannotator/core/inbox-types';
import { clockTime, dateTime, dayWords, formatCount } from '../format';
import { codexAccountLine, openCodeUsageLine } from '../codexAccount';
import { useUsageReads } from '../usageReads';
import { hostLabel } from '../compose/model';
import { launchStartIn } from '../data/actions/launchStartIn';
import { StartInLogo } from '../compose/StartsIn';
import { INBOX_REX_SERVER_AWAY_SETTINGS, INBOX_REX_SHARED_AGAIN, INBOX_T3_NOT_HERE_SETTINGS } from '@plannotator/core/inbox-run-line';
import { INBOX_ORCA_MISSING_SETTINGS, INBOX_ORCA_NOT_HERE_SETTINGS, INBOX_ORCA_TOOL_AGENTS, INBOX_ORCA_TOO_OLD } from '@plannotator/core/inbox-launch-choice';

/** The agents New thread starts, as Settings names them in "Start new agents in". */
const REX_LAUNCH_AGENTS = ['claude-code', 'pi', 'codex', 'opencode'];
/** "Claude Code and Pi", "Codex, OpenCode and Pi". */
const listWords = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Whether any host has an open session that needs a restart or an update: Settings' Agents dot. */
export function agentsNeedRestart(model: InboxAgentsModel | null | undefined): boolean {
  return Object.values(model?.sessions ?? {}).some((host) => (host?.outdated ?? 0) > 0);
}

/**
 * The Inbox tool switches Orca's agent list depends on (INBOX_ORCA_TOOL_AGENTS: OpenCode, Pi, Oh My Pi), as one
 * string: it changes exactly when one of them flips, so "Start new agents in" reads its list again.
 */
export function orcaToolSwitchesKey(model: InboxAgentsModel | null | undefined): string {
  return (model?.agents ?? [])
    .filter((row) => INBOX_ORCA_TOOL_AGENTS.includes(row.id))
    .map((row) => `${row.id}:${row.tool?.on ?? '-'}:${row.reach.on}`)
    .join(' ');
}

/** "9:14 AM" today, "yesterday, 6:02 PM", "Oct 3, 6:02 PM". */
function sinceText(iso: string): string {
  const day = dayWords(iso);
  const time = clockTime(iso);
  if (day === 'today') return time;
  // A dated day: the locale joins it with its time (never "12月1日, 6:02").
  return day === 'yesterday' ? `${day}, ${time}` : dateTime(iso);
}

/** The head's state when sessions need something: "Connected · 2 need a reload". */
function sessionsState(id: InboxToolHostId, sessions: InboxHostSessions | undefined): string | null {
  if (!sessions || sessions.outdated === 0) return null;
  const n = sessions.outdated;
  if (id === 'pi') return n === 1 ? '1 needs a reload' : `${n} need a reload`;
  if (sessions.sessions.some((s) => s.outdated?.fix === 'update_plugin' || (id === 'opencode' && s.outdated?.fix === 'update_extension'))) return 'plugin needs an update';
  return n === 1 ? '1 needs a reload' : `${n} need a reload`;
}

/**
 * Settings → Agents' "Open sessions" row. For Claude Code sessions on an older
 * plugin (simplified 2026-10-21, owner: "simple buttons win"): one large line,
 * "Type /reload-plugins in each of these N Claude Code sessions." with Copy;
 * then the sessions as a short list; the manual path (/exit and a restart
 * command per session) folded behind "Still listed after reloading?".
 */
function OpenSessions({ id, sessions }: { id: InboxToolHostId; sessions: InboxHostSessions }) {
  const stale = sessions.sessions.filter((s) => s.outdated);
  const versions = [...new Set(stale.map((s) => s.plugin))];
  const what = id === 'pi' ? 'extension' : 'plugin';
  // OpenCode reports its plugin since "reload-hosts"; an older OpenCode connection says nothing.
  const reports = id !== 'opencode' || sessions.sessions.some((s) => s.plugin);
  const older =
    stale.length === 0
      ? reports
        ? ' · up to date'
        : ''
      : versions.length === 1 && versions[0]
        ? ` · ${stale.length} on ${what} ${versions[0]}`
        : ` · ${stale.length} on an older ${what}`;
  const runningOnly = id !== 'claude-code' && stale.length === 0 && sessions.sessions[0]?.plugin ? ` · ${what} ${sessions.sessions[0].plugin}` : '';
  // Pi, Oh My Pi and OpenCode 2 sessions whose connection says which command loads the new code.
  const reloadable = stale.filter((s) => s.outdated?.runtime && s.outdated.runtime !== 'claude-code');
  // Pi sessions on a connection older than the on-disk report: the update line, for them alone (beside any reloadable ones).
  const legacy = id === 'pi' ? stale.filter((s) => !s.outdated?.runtime) : [];
  let sub: ReactNode = null;
  if (legacy.length > 0) {
    const first = legacy[0]!;
    sub = (
      <>
        Run <code>pi update --extensions</code>, then <code>/reload</code> in {legacy.length === 1 ? 'that session' : `each of those ${legacy.length}`}
        {legacy.length === 1 ? ` (${first.project ?? 'Pi'}, since ${sinceText(first.started_at)})` : ''}.
      </>
    );
  }
  const reload = id === 'claude-code' && stale.length > 0;
  const updating = stale.some((s) => s.outdated?.fix === 'update_plugin');
  return (
    <div className="ib-agrow" data-agent-sessions={id}>
      <span className="ib-agk">Open sessions</span>
      <span className="ib-agv">
        {formatCount(sessions.running)} running
        {older}
        {runningOnly}
      </span>
      <span className="ib-agr" />
      {sub && (
        <span className="ib-agsub ib-agwarn">
          <Icon name="refresh" />
          <span>{sub}</span>
        </span>
      )}
      {reloadable.length > 0 && <HostReload sessions={reloadable} />}
      {reload && (
        <div className="ib-rl" data-reload-sessions="">
          <ReloadLead
            where={stale.length === 1 ? 'in this Claude Code session' : `in each of these ${stale.length} Claude Code sessions`}
            updateCommand={updating ? (sessions.update_command ?? null) : null}
          />
          <ul className="ib-rw-sess" aria-label="Claude Code sessions on the older plugin">
            {stale.map((s) => (
              <li key={s.session}>
                <SessionRow session={s} />
              </li>
            ))}
          </ul>
          <Fold question="Still listed after reloading?">
            <p className="ib-rl-manual" data-restart-fallback="">
              Type <code>/exit</code> in any session still listed, then run its restart command. <span className="ib-rw-warn">/exit stops a turn it is working on.</span>
            </p>
            <ul className="ib-rw-sess" aria-label="Restart commands">
              {stale.map((s) => (
                <li key={s.session}>
                  <SessionRow session={s} restart />
                </li>
              ))}
            </ul>
          </Fold>
        </div>
      )}
    </div>
  );
}

const RUNTIME_LABEL: Record<InboxReloadRuntime, string> = { 'claude-code': 'Claude Code', pi: 'Pi', 'oh-my-pi': 'Oh My Pi', opencode: 'OpenCode' };

/**
 * Pi, Oh My Pi and OpenCode 2 sessions on older code (owner approval
 * "reload-hosts"): per runtime and command, one large line with Copy
 * ("Type /reload in each of these 2 Pi sessions.", "Type /restart in this Oh
 * My Pi session.", "Run opencode2 reload."), the update first when the
 * package on disk is behind too (OpenCode 2: `opencode2 plugin update <its
 * spec>` alone, or the pin to change), then the sessions as a short list.
 * OpenCode's reload carries one quiet line on what it cancels; its server
 * restart is folded.
 */
function HostReload({ sessions }: { sessions: InboxOpenSession[] }) {
  const groups = new Map<string, InboxOpenSession[]>();
  for (const s of sessions) {
    const o = s.outdated!;
    const key = `${o.runtime}|${o.reload_command ?? ''}|${o.fix === 'update_extension' ? (o.update_command ?? '') : ''}|${o.pinned_spec ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return (
    <>
      {[...groups.entries()].map(([key, group]) => {
        const o = group[0]!.outdated!;
        const runtime = o.runtime!;
        const name = RUNTIME_LABEL[runtime];
        const reload: ReloadSpec = { command: o.reload_command ?? '/reload', where: o.reload_where ?? 'session' };
        const n = group.length;
        const where = n === 1 ? `in this ${name} session` : `in each of these ${n} ${name} sessions`;
        const what = "Plannotator's extension";
        // OpenCode 2: one short line with its command and Copy (an update reloads by itself), the pin first when there is one.
        const command =
          runtime === 'opencode'
            ? openCodeCommand({ fix: o.fix, updateCommand: o.update_command ?? null, reloadCommand: o.reload_command ?? 'opencode2 reload', pinnedSpec: o.pinned_spec ?? null })
            : null;
        return (
          <div className="ib-rl" data-reload-sessions={runtime} key={key}>
            {command ? (
              <>
                <p className="ib-rl-lead ib-rl-line" data-reload-lead={o.pinned_spec ? 'pin' : 'restart'} data-reload-command={command}>
                  <span>
                    <OpenCodeWords command={command} pinnedSpec={o.pinned_spec ?? null} pinTo={o.pin_to ?? null} />
                  </span>
                  {!o.pinned_spec && <ReloadCopy command={command} />}
                </p>
                <OpenCodeQuiet command={command} updatesAll={o.update_scope === 'all'} className="ib-rl-quiet" />
              </>
            ) : (
              <ReloadLead where={where} updateCommand={o.fix === 'update_extension' ? (o.update_command ?? null) : null} reload={reload} what={what} />
            )}
            <ul className="ib-rw-sess" aria-label={`${name} sessions on older code`}>
              {group.map((s) => (
                <li key={s.session}>
                  <SessionRow session={s} />
                </li>
              ))}
            </ul>
            {command === 'opencode2 reload' && o.fallback_command && (
              <Fold question="Still listed after reloading?">
                <div className="ib-rl-manual" data-restart-fallback="">
                  Restart OpenCode's background server:
                  <CommandLine text={o.fallback_command} label="Copy the command that restarts OpenCode's background server" />
                  <span className="ib-rw-warn">It stops any turn an OpenCode session is working on.</span>
                </div>
              </Fold>
            )}
          </div>
        );
      })}
    </>
  );
}

/** One session: its project, since when, idle or working. With `restart`, its Copy restart. */
function SessionRow({ session, restart }: { session: InboxOpenSession; restart?: boolean }) {
  const state = session.busy === true ? 'working' : session.busy === false ? 'idle' : null;
  const meta = [`since ${sinceText(session.started_at)}`, state].filter(Boolean).join(' · ');
  return (
    <div className="ib-rw-srow" {...(restart ? { 'data-session-restart': session.session } : { 'data-session-row': session.session })}>
      <span className="ib-rw-sw">
        <span className="ib-rw-sp" title={session.folder ?? undefined}>
          {session.project ?? 'A session'}
        </span>
        <span className="ib-rw-sm">{meta}</span>
      </span>
      {restart &&
        (session.restart_command ? (
          <CopyCommand text={session.restart_command} short="Copy restart" label={`Copy restart: the command that restarts the ${session.project ?? 'Claude Code'} session started ${sinceText(session.started_at)}`} />
        ) : (
          <span className="ib-rw-sm">
            run <code>claude --resume</code> in its folder
          </span>
        ))}
    </div>
  );
}

type Change = { reach?: boolean; tool?: boolean; reminder?: boolean; note?: boolean };

function Switch({ on, label, disabled, busy, onClick }: { on: boolean; label: string; disabled?: boolean; busy?: boolean; onClick: () => void }) {
  // While a change to this agent is saving, a second click is ignored (aria-busy), never queued.
  return (
    <button
      type="button"
      role="switch"
      className="ib-sw"
      aria-checked={on}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={() => !busy && onClick()}
    />
  );
}

/** A row's sub-line with the shared-switch sentence after it. */
function withShared(sub: string | null, shared: string | undefined): string | null {
  if (!shared) return sub;
  return sub ? `${sub} ${shared}` : shared;
}

/** Said under Oh My Pi's and Pi's switch when both are found: one key in config.json turns both. */
export const SHARED_SWITCH_WORDS = 'Oh My Pi and Pi share this switch.';

/** How an agent reaches the Inbox, beside its name. */
function viaOf(row: InboxAgentRow): string {
  if (row.reach.kind === 'tool') return row.id === 'pi' || row.id === 'oh-my-pi' ? "Plannotator's extension" : "Plannotator's plugin";
  if (row.reach.kind === 'mcp') return 'MCP server';
  return 'connected yourself';
}

/** Words a group's head and its "Your replies" row share with the T3 Code group (T3AgentGroup.tsx). */
export const agentWords = {
  connected: 'Connected',
  notConnected: 'Not connected',
  replies: 'Your replies',
  repliesWake: 'arrive as a new turn',
  repliesCheck: "seen when it checks the Inbox; it can't be woken",
} as const;

function stateOf(row: InboxAgentRow): { text: string; tone: 'on' | 'off' | 'bad' } {
  switch (row.reach.state) {
    case 'connected':
      return { text: agentWords.connected, tone: 'on' };
    case 'removed':
      return { text: 'Removed outside Plannotator', tone: 'bad' };
    case 'elsewhere':
      return { text: 'Connected in another folder', tone: 'off' };
    case 'foreign':
      return { text: 'Has its own entry', tone: 'bad' };
    case 'unreadable':
      return { text: "Can't read its config", tone: 'bad' };
    case 'manual':
      return { text: 'Connect yourself', tone: 'off' };
    case 'not_connected':
      return { text: agentWords.notConnected, tone: 'off' };
    default:
      return { text: 'Off', tone: 'off' };
  }
}

/**
 * What happens to the person's reply, for an agent that reaches the Inbox:
 * Plannotator's own connection puts it into the session as a new turn; an
 * agent reached through MCP (or OpenCode 1, which has the tool but no wake)
 * reads it when it next checks. Null when the agent does not reach the Inbox,
 * or when it is not known.
 */
export function repliesOf(row: InboxAgentRow): { text: string; wakes: boolean } | null {
  if (!row.reach.on) return null;
  if (row.reach.kind === 'tool') {
    if (row.tool?.mod_off) return null;
    if (row.id === 'opencode' && row.plugin?.generation === '1') return { text: "seen when it checks the Inbox; OpenCode 1 can't be woken", wakes: false };
    return { text: agentWords.repliesWake, wakes: true };
  }
  // Codex: the Inbox wakes it itself (`codex queue`) when it found a Codex that can (the server's `wakes`).
  if (row.reach.kind === 'mcp' && row.wakes === true) return { text: agentWords.repliesWake, wakes: true };
  if (row.reach.kind === 'mcp') return { text: agentWords.repliesCheck, wakes: false };
  return null;
}

/** Agents whose instructions live in their own settings, not a file. */
const NO_NOTE_FILE: Partial<Record<InboxAgentId, string>> = {
  kiro: 'Kiro CLI has no global instructions file, so there is no file to add a note to.',
  muse: "Muse Code's user rules file has no documented place, so there is no file to add a note to.",
};

/**
 * What a switch left off means for that agent, one quiet line under its row
 * while it is off (owner, 2026-11-07: "If they turn off the Inbox tool, then
 * it's game over. … Let 'em know. Even reminders."). No dialog, no confirm.
 * Only under an agent found on this computer (owner, 2026-11-09): an agent the
 * page marks "Not found on this computer" gets none.
 */
export const offWords = {
  reach: (label: string) => `Off: ${label} can't send you messages or read your replies here.`,
  /** The Inbox tool off while its MCP server still reaches the Inbox (Claude Code or Pi connected through MCP). */
  toolBesideMcp: (label: string) => `Off: ${label} reaches you only through its MCP server above.`,
  reminder: (label: string) => `Off: ${label} isn't told the Inbox exists when a session starts, so it rarely uses it.`,
  note: (label: string) => `Off: ${label} isn't told when to send you decisions and finished work.`,
};

type OffKind = 'reach' | 'tool' | 'reminder' | 'note';

export function Row({
  k,
  v,
  r,
  sub,
  warn,
  na,
  off,
  data,
  states,
}: {
  k: string;
  v: ReactNode;
  r?: ReactNode;
  sub?: ReactNode;
  warn?: boolean;
  na?: boolean;
  /** The off line: what this switch being off means, shown only while it is off. */
  off?: { kind: OffKind; text: string } | null;
  data?: Record<`data-${string}`, string>;
  /** States to act on, each a warning line of its own under `sub` (the data attribute is on its words). */
  states?: { text: ReactNode; data: Record<`data-${string}`, string> }[];
}) {
  return (
    <div className={`ib-agrow${na ? ' ib-agna' : ''}`} {...data}>
      <span className="ib-agk">{k}</span>
      <span className="ib-agv">{v}</span>
      <span className="ib-agr">{r}</span>
      {off && (
        <span className="ib-agsub" data-agent-off={off.kind}>
          <Icon name="info" />
          <span>{off.text}</span>
        </span>
      )}
      {sub && (
        <span className={`ib-agsub${warn ? ' ib-agwarn' : ''}`}>
          <Icon name={warn ? 'warn' : 'info'} />
          <span>{sub}</span>
        </span>
      )}
      {states?.map((state) => (
        <span key={Object.keys(state.data)[0]} className="ib-agsub ib-agwarn ib-agstate">
          <Icon name="warn" />
          <span {...state.data}>{state.text}</span>
        </span>
      ))}
    </div>
  );
}

/**
 * Codex's account, read-only, as the window last read it (usageReads.ts; the row asks nothing itself): the plan or
 * API key and how much of its limits is used, or that Codex is not signed in and the command that signs in.
 * Plannotator never signs in for the person. No row until a read answers, nor when it could not be read.
 */
function CodexAccountRow() {
  const account = useUsageReads().codex?.read ?? null;
  const line = codexAccountLine(account);
  if (!line) return null;
  return (
    <Row
      k="Account"
      v={line.value}
      sub={
        line.signIn ? (
          <>
            Run <code>codex login</code> in Terminal to sign in.
          </>
        ) : (
          line.limits
        )
      }
      data={{ 'data-codex-account': account?.state === 'signed_in' ? account.kind : 'signed_out' }}
    />
  );
}

/**
 * OpenCode's usage, read-only, as the window last read it (usageReads.ts): OpenCode Go and how much of its windows is
 * used. No row until a read answers, nor without a Console login: OpenCode may well use other providers, and has
 * nothing to say here then.
 */
function OpenCodeUsageRow() {
  const usage = useUsageReads().opencode?.read ?? null;
  const line = openCodeUsageLine(usage);
  if (!line) return null;
  return <Row k="Usage" v={line.value} sub={line.limits} data={{ 'data-opencode-usage': usage?.state === 'signed_in' && usage.go ? 'go' : 'console' }} />;
}

function AgentGroup({
  row,
  noteText,
  onChange,
  pending,
  busy,
  sessions,
  extra,
  settling,
  shared,
}: {
  row: InboxAgentRow;
  /** Oh My Pi and Pi both found: they read one `inboxTool` key, said under the switch that writes it. */
  shared?: string;
  /** A run is still connecting the agents (`model.connecting`): the switches may still turn on, so no off line yet. */
  settling?: boolean;
  /** Rows after its own (Claude Code: launch's settings file and "Scratch folders", launch only). */
  extra?: ReactNode;
  noteText: string;
  onChange: (change: Change) => void;
  pending: Set<string>;
  busy: boolean;
  /** Its open sessions that poll the Inbox now (Claude Code, Pi, OpenCode). */
  sessions?: InboxHostSessions;
}) {
  const [show, setShow] = useState(false);
  const id = useId();
  const base = row.detected ? stateOf(row) : { text: 'Not found on this computer', tone: 'off' as const };
  const needs = row.id === 'claude-code' || row.id === 'pi' || row.id === 'opencode' ? sessionsState(row.id, sessions) : null;
  const state = needs ? { text: `${base.text} · ${needs}`, tone: 'bad' as const } : base;
  // An off line shows only under an agent found on this computer (the header's status is not "Not found on this
  // computer"), and only once that is known and settled: never in, then out.
  const offLine = (kind: OffKind, text: string) => (row.detected === true && !settling ? { kind, text } : null);
  // DeepSeek Harness decides once, when it starts (its plugin), never per session.
  const next = row.id === 'dsh' ? 'when DeepSeek Harness next starts' : row.id === 'openclaw' ? "OpenClaw's next message" : `${row.label}'s next session`;
  const reach = row.reach;
  const reachValue =
    reach.kind === 'tool' ? (
      <>
        the <code>plannotator_inbox</code> tool
      </>
    ) : reach.kind === 'mcp' ? (
      reach.state === 'elsewhere' ? (
        <span data-reach-elsewhere="">
          Connected in <code>{reach.path}</code>. Turn on to move it here.
        </span>
      ) : reach.state === 'removed' ? (
        <>
          <code>plannotator-inbox</code> is no longer in <code>{reach.path}</code>. Plannotator won't add it back on its own; turn this on to add it.
        </>
      ) : reach.state === 'foreign' ? (
        <>
          <code>{reach.path}</code> has its own <code>plannotator-inbox</code> entry, so Plannotator leaves it alone.
        </>
      ) : reach.state === 'unreadable' ? (
        <>
          <code>{reach.path}</code> can't be read ({reach.reason}), so Plannotator leaves it alone.
        </>
      ) : (
        <>
          <code>plannotator-inbox</code>
          {reach.path ? (
            <>
              {' '}
              in <code>{reach.path}</code>
            </>
          ) : null}
        </>
      )
    ) : (
      'Add it yourself: "Not found on this computer" below has its command.'
    );
  // Pi and OpenCode send the tool whole with every request (Claude Code defers it behind tool search): the measured cost.
  const cost = row.id === 'pi' || row.id === 'opencode' ? `Adds the tool to every ${row.label} request: ${inboxToolCostText(row.id)}.` : null;
  // Claude Code's mod off: its plugin gives no tool, so there is nothing to switch (the reason shows instead).
  const modOff = row.tool?.mod_off === true;
  // Why the last try at connecting it by itself failed.
  const failedWhy = reach.kind === 'mcp' && reach.state === 'not_connected' && reach.reason ? `Couldn't connect: ${sentence(tidyReason(reach.reason))}` : null;
  // Claude Code's MCP entry is one the person added by hand (`claude mcp add`): Plannotator never writes or removes it.
  const handMcp = row.id === 'claude-code' && reach.kind === 'mcp';
  const replies = repliesOf(row);
  const reachSwitchable = (reach.kind === 'tool' || reach.kind === 'mcp') && reach.state !== 'foreign' && reach.state !== 'unreadable' && !modOff && !handMcp;
  const note = row.note;
  const noteOn = note?.state === 'added' || note?.state === 'edited';
  const noteState = note
    ? note.state === 'added' || note.state === 'edited'
      ? note.created
        ? 'created by Plannotator'
        : 'marked section'
      : note.state === 'absent'
        ? note.create
          ? 'would create'
          : 'no note yet'
        : note.state === 'manual'
          ? 'copy yourself'
          : note.state === 'unavailable'
          ? 'no file yet'
          : ''
    : '';
  const noteSub =
    noteOn && note?.reason
      ? note.reason
      : note?.state === 'edited'
      ? "You edited this note, so Plannotator won't update it. Turning it off removes it as you left it."
      : note?.state === 'manual' || note?.state === 'unavailable' || note?.state === 'damaged' || note?.state === 'refused'
        ? note.reason
        : note?.shared_with && note.shared_with.length > 0
          ? `This file is shared with ${note.shared_with.map((id) => INBOX_AGENT_LABELS[id]).join(' and ')}: one section, kept while either has it on.`
          : note?.target
            ? `This file is a link to ${note.target}; the note goes there.`
            : null;

  return (
    <div className="ib-agent" data-agent={row.id}>
      <div className="ib-aghead">
        <HostMark host={row.id} big />
        <b>{row.label}</b>
        <span className="ib-agvia">{viaOf(row)}</span>
        <span className={`ib-agstate${state.tone === 'off' ? ' ib-agoff' : state.tone === 'bad' ? ' ib-agbad' : ''}`}>
          <span className="ib-agdot" />
          {state.text}
        </span>
      </div>
      <Row
        k="Reaches the Inbox"
        v={reachValue}
        // Connected under another QWEN_HOME still reaches the Inbox from there: its value says where, so no off line.
        off={reachSwitchable && !reach.on && reach.state !== 'elsewhere' ? offLine('reach', offWords.reach(row.label)) : null}
        // Oh My Pi without Plannotator's extension: turning it on runs `omp plugin install` (the reason names it).
        sub={failedWhy ?? withShared((modOff || reach.state === 'not_connected' || (row.id === 'oh-my-pi' && reach.reason !== null)) && reach.kind === 'tool' ? reach.reason : reach.kind === 'tool' ? cost : null, reach.kind === 'tool' ? shared : undefined)}
        warn={modOff && reach.kind === 'tool'}
        r={
          reachSwitchable ? (
            <>
              {pending.has(`${row.id}:reach`) && <span className="ib-agpending">{next}</span>}
              <Switch on={reach.on} label={`Reaches the Inbox: ${row.label}`} disabled={reach.locked} busy={busy} onClick={() => onChange({ reach: !reach.on })} />
            </>
          ) : null
        }
      />
      {replies && <Row k={agentWords.replies} v={replies.text} data={{ 'data-agent-replies': replies.wakes ? 'wake' : 'check' }} />}
      {row.tool && reach.kind !== 'tool' && (
        <Row
          k="The Inbox tool"
          sub={withShared(cost, shared)}
          off={row.tool.on ? null : offLine('tool', reach.on ? offWords.toolBesideMcp(row.label) : offWords.reach(row.label))}
          v={
            <>
              the <code>plannotator_inbox</code> tool, with Plannotator&apos;s {row.id === 'pi' ? 'extension' : 'plugin'}
            </>
          }
          r={
            <>
              {pending.has(`${row.id}:tool`) && <span className="ib-agpending">{next}</span>}
              <Switch on={row.tool.on} label={`The Inbox tool: ${row.label}`} disabled={row.tool.locked || modOff} busy={busy} onClick={() => onChange({ tool: !row.tool!.on })} />
            </>
          }
        />
      )}
      {row.reminder && (
        <Row
          k="Reminder at session start"
          v={row.reminder.needs_tool ? 'Needs the tool' : 'one line when a session starts'}
          // "Needs the tool" already says why; the tool's own off line says what that means.
          off={!row.reminder.on && !row.reminder.needs_tool ? offLine('reminder', offWords.reminder(row.label)) : null}
          r={
            <>
              {pending.has(`${row.id}:reminder`) && <span className="ib-agpending">{next}</span>}
              <Switch
                on={row.reminder.on}
                label={`Reminder at session start: ${row.label}`}
                disabled={row.reminder.locked || row.reminder.needs_tool}
                busy={busy}
                onClick={() => onChange({ reminder: !row.reminder!.on })}
              />
            </>
          }
        />
      )}
      {note ? (
        <>
          <Row
            k="Note in its instructions"
            v={
              <>
                {note.path ? <code>{note.path}</code> : noteCopiedByHand(row) ? `${CURSOR_RULES_PLACE} in ${row.label}` : null}
                {noteState && <> · {noteState}</>}
                <button type="button" className="ib-lnk" aria-expanded={show} aria-controls={`${id}-note`} onClick={() => setShow((open) => !open)}>
                  {show ? 'Hide' : noteCopiedByHand(row) ? 'Show note' : 'Show'}
                </button>
              </>
            }
            r={
              note.state === 'absent' || note.state === 'added' || note.state === 'edited' ? (
                <>
                  {pending.has(`${row.id}:note`) && <span className="ib-agpending">{next}</span>}
                  <Switch on={noteOn} label={`Note in its instructions: ${row.label}`} busy={busy} onClick={() => onChange({ note: !noteOn })} />
                </>
              ) : null
            }
            off={note.state === 'absent' ? offLine('note', offWords.note(row.label)) : null}
            sub={noteSub}
            warn={(note.state === 'unavailable' || note.state === 'damaged' || note.state === 'refused') && noteSub !== null}
          />
          {show && (
            <div className="ib-agrow ib-agnote" id={`${id}-note`}>
              <span />
              <div className="ib-cbox">
                {noteCopiedByHand(row) && (
                  <p>
                    Copy this text into {CURSOR_RULES_PLACE} in {row.label}. Plannotator can't see, update or remove that copy.
                  </p>
                )}
                <pre>{noteCopiedByHand(row) ? noteWithoutMarkers(noteText) : noteText}</pre>
              </div>
            </div>
          )}
        </>
      ) : NO_NOTE_FILE[row.id] ? (
        <Row k="Note in its instructions" v={NO_NOTE_FILE[row.id]} na />
      ) : null}
      {extra}
      {sessions && sessions.running > 0 && (row.id === 'claude-code' || row.id === 'pi' || row.id === 'opencode') && (
        <OpenSessions id={row.id} sessions={sessions} />
      )}
    </div>
  );
}

/**
 * Settings → Agents (the approved "inbox-agent-awareness" design, 08-09):
 * one group per agent found on this computer with up to three switches,
 * Reaches the Inbox, Reminder at session start (Claude Code, Pi, OpenCode)
 * and Note in its instructions; the agents not found folded behind the
 * harness picker. Every change applies to that agent's next session.
 */
export function AgentsSettings({
  model,
  onModel,
  context,
  launch,
  reviewOnly,
}: {
  model: InboxAgentsModel;
  onModel: (next: InboxAgentsModel) => void;
  context: ConnectContext | null;
  /** The Inbox for code review only (reviewOnly.ts): no Reminder at session start rows. */
  reviewOnly?: boolean;
  /** Starting agents from New thread (`SettingsModel.launch`): its switch, and while on the launch rows. Absent: no launch rows. */
  launch?: InboxLaunchSettings | null;
}) {
  const [launchState, setLaunchState] = useState(launch ?? null);
  const [launchBusy, setLaunchBusy] = useState(false);
  // `rex_here` (and `rex_shared` with it), and T3 Code's `t3_here` and `t3_open`, come only from this pane's own read (the
  // window's settings model never asks): kept across the model's changes.
  useEffect(() => setLaunchState((was) => (launch ? { ...launch, rex_here: was?.rex_here, rex_shared: was?.rex_shared, t3_here: was?.t3_here, t3_open: was?.t3_open, orca_here: was?.orca_here, orca_open: was?.orca_open, orca_old: was?.orca_old } : null)), [launch?.enabled, launch?.full_permissions, launch?.follows, launch?.needs_consent, launch?.bypass_off, launch?.own_mode, launch?.scratch_dir, launch?.settings_file]);
  // The Inbox tool switches of the agents Orca takes only while theirs is on (OpenCode, Pi and, through Pi's, Oh My Pi):
  // flipping one changes `orca_agents`, so the launch rows are read again.
  const orcaToolKey = orcaToolSwitchesKey(model);
  // Shown: the switches as they stand now (full permissions never set: it follows the login shell, read again here).
  useEffect(() => {
    if (!launch) return;
    let live = true;
    inboxApi
      .launchSettingsRead()
      .then((read) => live && setLaunchState(read.launch))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [launch?.enabled, orcaToolKey]);
  /** A save's answer: it never asks Rex or T3 Code (`rex_here`, `t3_here` absent), so the pane keeps what its own read said. */
  const takeLaunch = (next: InboxLaunchSettings) =>
    setLaunchState((was) => ({
      ...next,
      ...(next.rex_here !== undefined ? {} : { rex_here: was?.rex_here, rex_shared: was?.rex_shared }),
      ...(next.t3_here !== undefined ? {} : { t3_here: was?.t3_here, t3_open: was?.t3_open }),
      ...(next.orca_here !== undefined ? {} : { orca_here: was?.orca_here, orca_open: was?.orca_open, orca_old: was?.orca_old }),
    }));
  // "Start agents from New thread": config.json `inboxLaunch.enabled`, read live (New thread's New session rows follow).
  const toggleEnabled = async () => {
    if (!launchState || launchBusy) return;
    setLaunchBusy(true);
    setError(null);
    try {
      const next = (await inboxApi.launchEnabled(!launchState.enabled)).launch;
      takeLaunch(next);
      // Turned on: the full-permissions row as a launch would start now (the login shell, read once it was on).
      if (next.enabled) {
        void inboxApi
          .launchSettingsRead()
          .then((read) => setLaunchState((was) => (was?.enabled ? read.launch : was)))
          .catch(() => {});
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLaunchBusy(false);
    }
  };
  // "Start new agents in" (`inboxLaunch.startIn`): in the background, Rex, or T3 Code. Rex is offered while it is on that
  // computer (`rex_here`: a Mac's app attached there; on Linux or FreeBSD, `rex_headless`, this account's own Rex
  // server answering), T3 Code while its `t3` is (`t3_here`), each also while it is the choice (so it can be turned
  // back); the agents that can't run there say so.
  const pickStartIn = async (next: 'inbox' | 'rex' | 't3' | 'orca' | 'boat') => {
    if (!launchState || launchBusy || launchState.start_in === next) return;
    setLaunchBusy(true);
    setError(null);
    try {
      takeLaunch((await launchStartIn(next)).launch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLaunchBusy(false);
    }
  };
  const inRex = launchState?.start_in === 'rex';
  const inT3 = launchState?.start_in === 't3';
  const rexNames = (launchState?.rex_agents ?? []).map(hostLabel);
  const notRexNames = REX_LAUNCH_AGENTS.filter((id) => !(launchState?.rex_agents ?? []).includes(id)).map(hostLabel);
  const t3Names = (launchState?.t3_agents ?? []).map(hostLabel);
  const notT3Names = REX_LAUNCH_AGENTS.filter((id) => !(launchState?.t3_agents ?? []).includes(id)).map(hostLabel);
  const offersRex = rexNames.length > 0 && (!!launchState?.rex_here || inRex);
  const offersT3 = t3Names.length > 0 && (!!launchState?.t3_here || inT3);
  // Orca, as T3 Code: while its command is on this computer (`orca_here`) or while it is the choice.
  const inOrca = launchState?.start_in === 'orca';
  const orcaNames = (launchState?.orca_agents ?? []).map(hostLabel);
  const notOrcaNames = REX_LAUNCH_AGENTS.filter((id) => !(launchState?.orca_agents ?? []).includes(id)).map(hostLabel);
  const offersOrca = orcaNames.length > 0 && (!!launchState?.orca_here || inOrca);
  // boat, as New thread's "Starts in": while this computer has it linked (`boat_here`) or while it is the choice.
  const offersBoat = (launchState?.boat_agents ?? []).length > 0 && (!!launchState?.boat_here || launchState?.start_in === 'boat');
  const places = ['inbox' as const, ...(offersRex ? ['rex' as const] : []), ...(offersT3 ? ['t3' as const] : []), ...(offersOrca ? ['orca' as const] : []), ...(offersBoat ? ['boat' as const] : [])];
  const placeWords = { inbox: 'In the background', rex: 'Rex', t3: 'T3 Code', orca: 'Orca', boat: 'boat' } as const;
  const startInRow =
    launchState?.enabled && (offersRex || offersT3 || offersOrca || offersBoat) ? (
      <Row
        k="Start new agents in"
        v={
          <span className="ib-seg" role="group" aria-label="Start new agents in">
            {places.map((where) => (
              <button key={where} type="button" className="ib-seg-o" aria-pressed={(launchState.start_in ?? 'inbox') === where} data-on={(launchState.start_in ?? 'inbox') === where ? '' : undefined} disabled={launchBusy} onClick={() => void pickStartIn(where)} data-launch-start-in={where}>
                {where === 'boat' && <StartInLogo id="boat" />}
                {placeWords[where]}
              </button>
            ))}
          </span>
        }
        sub={
          <>
            {offersRex && !inT3 && !inOrca && (
              <span className="block" data-launch-start-in-rex="">
                In Rex, each new agent runs in its own tab of a Rex session for its project, and keeps running there after the Inbox closes. {listWords(rexNames)} can start in Rex
                {notRexNames.length > 0 ? `; ${listWords(notRexNames)} always ${notRexNames.length === 1 ? 'starts' : 'start'} in the background.` : '.'}
              </span>
            )}
            {offersT3 && !inRex && !inOrca && (
              <span className="block" data-launch-start-in-t3="">
                In T3 Code, each new agent runs as a thread of T3 Code for its project, and keeps running there after the Inbox closes. {listWords(t3Names)} can start in T3 Code
                {notT3Names.length > 0 ? `; ${listWords(notT3Names)} always ${notT3Names.length === 1 ? 'starts' : 'start'} in the background.` : '.'}
              </span>
            )}
            {inRex && launchState.rex_here === false && (
              <span className="block" data-launch-rex-away="">
                {launchState.rex_shared ? INBOX_REX_SHARED_AGAIN : launchState.rex_headless ? INBOX_REX_SERVER_AWAY_SETTINGS : "Rex isn't open on this computer now, so new agents start in the background until it is."}
              </span>
            )}
            {inT3 && launchState.t3_open === false && (
              <span className="block" data-launch-t3-away="">
                {INBOX_T3_NOT_HERE_SETTINGS}
              </span>
            )}
            {offersOrca && !inRex && !inT3 && (
              <span className="block" data-launch-start-in-orca="">
                In Orca, each new agent runs as a chat of Orca for its project, and keeps running there after the Inbox closes. {listWords(orcaNames)} can start in Orca
                {notOrcaNames.length > 0 ? `; ${listWords(notOrcaNames)} always ${notOrcaNames.length === 1 ? 'starts' : 'start'} in the background.` : '.'}
              </span>
            )}
            {offersBoat && !inRex && !inT3 && !inOrca && (
              <span className="block" data-launch-start-in-boat="">
                On boat, each new agent runs on a machine of its own on your boat account. {listWords((launchState.boat_agents ?? []).map(hostLabel))} can start there; the others start in the background.
              </span>
            )}
          </>
        }
        // Orca's states to act on: each its own warning line (closed, not on this computer, too old).
        states={[
          ...(inOrca && launchState.orca_open === false ? [{ text: INBOX_ORCA_NOT_HERE_SETTINGS, data: { 'data-launch-orca-away': '' } }] : []),
          ...(inOrca && launchState.orca_here === false ? [{ text: INBOX_ORCA_MISSING_SETTINGS, data: { 'data-launch-orca-missing': '' } }] : []),
          ...(inOrca && launchState.orca_old ? [{ text: INBOX_ORCA_TOO_OLD, data: { 'data-launch-orca-old': '' } }] : []),
        ]}
        data={{ 'data-launch-start-in-row': launchState.start_in ?? 'inbox' }}
      />
    ) : null;
  const toggleFull = async () => {
    if (!launchState || launchBusy) return;
    setLaunchBusy(true);
    setError(null);
    try {
      takeLaunch((await inboxApi.launchSettings(!launchState.full_permissions)).launch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLaunchBusy(false);
    }
  };
  const launchNames = launchState?.supported_agents ? listWords(launchState.supported_agents.map(hostLabel))
    : 'Claude Code, Codex, OpenCode, Pi, Oh My Pi, Vibe, Antigravity, Muse Code, Grok Build, Kiro, Copilot CLI, Devin CLI and Droid';
  const fullRow = launchState?.enabled ? (
    <Row
      k="Start new sessions with full permissions"
      v={!launchState.full_permissions ? 'Asks first' : launchState.follows ? 'Claude Code only' : 'Full permissions'}
      sub={
        <>
          Agents you start from New thread work without asking first. Applies to the next session you start.
          {!launchState.full_permissions && (
            <span className="block" data-launch-claude-mode={launchState.own_mode ? 'own' : 'auto'}>
              {launchState.own_mode ? 'Claude Code: starts in your default mode.' : 'Claude Code: starts in auto mode.'}
            </span>
          )}
          {launchState.follows && (
            <span className="block" data-launch-follows={launchState.follows}>
              {launchState.follows === 'shell'
                ? "Claude Code: uses your shell's setting until you change it. Other agents ask first until then."
                : 'Claude Code: uses your Claude Code settings until you change it. Other agents ask first until then.'}
            </span>
          )}
          {launchState.full_permissions && launchState.bypass_off && (
            <span className="block" data-launch-bypass-off="">
              Claude Code: bypass mode is turned off in your Claude Code settings, so its sessions start without it.
            </span>
          )}
          {launchState.full_permissions && launchState.needs_consent && (
            <span className="block" data-launch-needs-consent="">
              Claude Code: accept its bypass notice once in Terminal to use this. Until then its sessions start without it.
            </span>
          )}
          <span className="block" data-launch-full-none="">
            Pi never asks. T3 Code and Orca use their own setting.
          </span>
        </>
      }
      data={{ 'data-launch-full-row': '' }}
      r={<Switch on={launchState.full_permissions} label="Start new sessions with full permissions" busy={launchBusy} onClick={() => void toggleFull()} />}
    />
  ) : null;
  const enabledRow = launchState && !launchState.unsupported ? (
    <div className="ib-agent ib-aglaunch" data-launch-enabled-group="">
      <Row
        k="Start agents from New thread"
        v={launchNames}
        sub={`New thread can start ${launchState.supported_agents ? launchNames : 'Claude Code, Codex, OpenCode, Pi, Oh My Pi, Vibe, Antigravity, Muse Code, Grok Build, Kiro, Copilot CLI, Devin CLI or Droid'} in a folder you pick. Turn off to only message sessions that are already running.`}
        data={{ 'data-launch-enabled-row': launchState.enabled ? 'on' : 'off' }}
        r={<Switch on={launchState.enabled} label="Start agents from New thread" busy={launchBusy} onClick={() => void toggleEnabled()} />}
      />
      {fullRow}
      {startInRow}
    </div>
  ) : fullRow ? (
    <div className="ib-agent ib-aglaunch">{fullRow}</div>
  ) : null;
  // "Scratch folders": where New thread's "New scratch folder" makes each one (`inboxLaunch.scratchDir`).
  const [scratchEdit, setScratchEdit] = useState<string | null>(null);
  const saveScratch = async () => {
    if (scratchEdit === null || launchBusy) return;
    setLaunchBusy(true);
    setError(null);
    try {
      takeLaunch((await inboxApi.launchScratchDir(scratchEdit.trim() || null)).launch);
      setScratchEdit(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLaunchBusy(false);
    }
  };
  const scratchRow =
    launchState?.enabled && launchState.scratch_dir_shown !== undefined ? (
      <Row
        k="Scratch folders"
        v={
          scratchEdit === null ? (
            <code data-launch-scratch-dir="">{launchState.scratch_dir_shown}</code>
          ) : (
            <input
              className="ib-agpath"
              type="text"
              aria-label="Scratch folders"
              placeholder="Empty: the default"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={scratchEdit}
              readOnly={launchBusy}
              data-launch-scratch-input=""
              onChange={(event) => setScratchEdit(event.target.value)}
              // Enter does not save (no new keys in the Inbox): only the Save button does.
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.preventDefault();
              }}
            />
          )
        }
        sub={
          <>
            New scratch folders are made here, named after their thread. A change applies to new folders only. Pick a folder outside any git
            repository.
          </>
        }
        data={{ 'data-launch-scratch-row': '' }}
        r={
          scratchEdit === null ? (
            <button type="button" className="ib-btn ib-sm" data-launch-scratch-change="" onClick={() => setScratchEdit(launchState.scratch_dir_shown ?? '')}>
              Change
            </button>
          ) : (
            <>
              <button type="button" className="ib-btn ib-sm ib-ghost" onClick={() => setScratchEdit(null)}>
                Cancel
              </button>
              <button type="button" className="ib-btn ib-sm ib-pri" disabled={launchBusy} data-launch-scratch-save="" onClick={() => void saveScratch()}>
                Save
              </button>
            </>
          )
        }
      />
    ) : null;
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  // The three Plannotator hosts stay listed (their Inbox tool switch) even when not found on this computer.
  const shown = model.agents.filter((row) => row.detected || row.tool);
  const piAndOmp = model.agents.some((row) => row.id === 'pi' && row.detected) && model.agents.some((row) => row.id === 'oh-my-pi' && row.detected);
  const detected = model.agents.filter((row) => row.detected);
  const undetected = model.agents.filter((row) => !row.detected && !row.tool);
  // T3 Code runs Claude and Codex threads: its group follows theirs.
  const t3After = (shown.find((row) => row.id === 'codex') ?? shown.find((row) => row.id === 'claude-code'))?.id;

  const change = async (agent: InboxAgentId, input: Change) => {
    if (busy.has(agent)) return;
    setError(null);
    setBusy((current) => new Set([...current, agent]));
    try {
      const next = await inboxApi.saveAgent(agent, input);
      onModel(next);
      if (next.error) setError(next.error);
      else setPending((current) => new Set([...current, ...Object.keys(input).map((key) => `${agent}:${key}`)]));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(agent);
        return next;
      });
    }
  };

  return (
    <div data-settings-agents="">
      {model.tool_env !== null && (
        <div className="ib-callout" role="note" data-tool-locked="">
          <Icon name="lock" />
          <span>
            <code>PLANNOTATOR_INBOX_TOOL={model.tool_env ? '1' : '0'}</code> is set in this Inbox's environment, so the Inbox tool stays{' '}
            {model.tool_env ? 'on' : 'off'} in Claude Code, Pi and OpenCode, and so does their reminder. Notes and MCP servers are not affected.
          </span>
        </div>
      )}
      {model.connect_env_off && (
        <div className="ib-callout" role="note">
          <Icon name="info" />
          <span>
            <code>PLANNOTATOR_INBOX_CONNECT=0</code> is set, so <code>plannotator inbox</code> doesn't connect agents by itself. The switches below still work.
          </span>
        </div>
      )}
      {model.notes_env_off && (
        <div className="ib-callout" role="note">
          <Icon name="info" />
          <span>
            <code>PLANNOTATOR_INBOX_NOTES=0</code> is set, so Plannotator offers no notes and adds none. A note already written is listed below, where you can turn it off.
          </span>
        </div>
      )}
      {error && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
      <div className="ib-agents">
        {enabledRow}
        {shown.map((row) => (
          <Fragment key={row.id}>
          <AgentGroup
            // Code review only sends no reminder at session start (reviewOnly.ts): no switch that would read off and snap back.
            row={reviewOnly ? { ...row, reminder: null } : row}
            noteText={model.note_texts?.[row.id as InboxNoteAgentId] ?? model.note_text}
            pending={pending}
            busy={busy.has(row.id)}
            settling={model.connecting}
            onChange={(input) => void change(row.id, input)}
            {...((row.id === 'pi' || row.id === 'oh-my-pi') && piAndOmp ? { shared: SHARED_SWITCH_WORDS } : {})}
            {...(row.id === 'claude-code' && launchState?.enabled ? { extra: <><LaunchSettingsFile launch={launchState} busy={launchBusy} onLaunch={takeLaunch} onError={setError} />{scratchRow}</> } : {})}
            {...(row.id === 'codex' && row.detected ? { extra: <CodexAccountRow /> } : {})}
            {...(row.id === 'opencode' && row.detected ? { extra: <OpenCodeUsageRow /> } : {})}
            {...(model.sessions && (row.id === 'claude-code' || row.id === 'pi' || row.id === 'opencode') && model.sessions[row.id] ? { sessions: model.sessions[row.id] } : {})}
          />
          {row.id === t3After && model.t3 && <T3AgentGroup t3={model.t3} />}
          </Fragment>
        ))}
        {detected.length === 0 && (
          <div className="ib-agrow ib-agna">
            <span className="ib-agk">No agent found on this computer</span>
          </div>
        )}
        <button type="button" className="ib-amore" aria-expanded={more} aria-controls="ib-aundet" onClick={() => setMore((open) => !open)} data-fold-row="">
          Not found on this computer
          <span className="ib-mut">
            {undetected.length} agent{undetected.length === 1 ? '' : 's'} · connect one yourself
          </span>
          <FoldChev open={more} />
        </button>
        {more && context && (
          <div className="ib-aundet" id="ib-aundet">
            <ConnectPicker harnesses={HARNESSES} initial="vscode" context={context} icons />
          </div>
        )}
      </div>
      <p className="ib-note">
        <Icon name="info" />
        <span>
          Plannotator never overwrites a note you edited, and <code>plannotator uninstall</code> removes everything it added here.
        </span>
      </p>
    </div>
  );
}
