/** Settings → Agents' "Start new agents in" (packages/server/inbox-launch.ts `settingsState`): its fields and its save. */
import { post, type InboxLaunchSettings } from '../../api';
import { inboxUrl } from '../../inboxUrl';

declare module '../../api' {
  interface InboxLaunchSettings {
    /** Where new agents start: the Inbox (in the background), Rex or T3 Code. Absent from an older Inbox. */
    start_in?: 'inbox' | 'rex' | 't3' | 'orca' | 'herdr';
    /** Rex's app is attached on this computer now (only in this computer's own Settings answer). */
    rex_here?: boolean;
    /** Rex on that computer is a server with no app beside it (Linux, FreeBSD): "not here" means its server is not running. */
    rex_headless?: true;
    /** With `rex_here` false: the Rex server there is another account's (a shared server), where agents never start. */
    rex_shared?: true;
    /** The agents that can start in Rex. */
    rex_agents?: string[];
    /** T3 Code's `t3` is on this computer (only in this computer's own Settings answer). */
    t3_here?: boolean;
    /** With `t3_here`: T3 Code is open now; new agents start in the background until it is. */
    t3_open?: boolean;
    /** The agents that can start in T3 Code. */
    t3_agents?: string[];
    /** Orca's command is on this computer (only in this computer's own Settings answer). */
    orca_here?: boolean;
    /** With `orca_here`: Orca is open now; new agents start in the background until it is. */
    orca_open?: boolean;
    /** With `orca_here`: this Orca is too old for the commands a reply to its chat needs (the row says to update it). */
    orca_old?: true;
    /** The agents that can start in Orca. */
    orca_agents?: string[];
    /** Modern Herdr is on this computer, or its core answers (only in this computer's own Settings answer). */
    herdr_here?: boolean;
    /** Herdr Core answers now; new agents start in the background until it does. */
    herdr_open?: boolean;
    /** That core is too old to start agents from the Inbox (the row says to update it). */
    herdr_old?: true;
    /** The agents that can start in Herdr (Rex's: the same command). */
    herdr_agents?: string[];
  }
}

/** Save the choice; the answer is the launch settings as they stand. */
export const launchStartIn = (startIn: 'inbox' | 'rex' | 't3' | 'orca' | 'herdr') => post<{ launch: InboxLaunchSettings }>(inboxUrl('/launch/settings'), { start_in: startIn });
