import { useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { goalNote } from '../../shared/inbox/coordinator-goal-links';
import { useFileAway } from '../data/artifactMarks';
import { MarkLine, RemovedLine } from '../components/FileAway';
import type { InboxCoordinator, InboxCoordinatorAsk, InboxCoordinatorAskDetails, InboxCoordinatorAskLink, InboxCoordinatorAskPicture, InboxCoordinatorAskSource } from '../../shared/inbox/coordinator-types';
import { statusLineOf } from '../../shared/inbox/coordinator';
import { VideoPlayer } from '@plannotator/ui/components/video-timeline';
import { SpaceFileIcon } from '@plannotator/ui/components/space';
import { agentAppWords, PlacedHostMark } from '../agents/AgentPlace';
import { attachmentImageUrl, attachmentVideoUrl } from '../attachments';
import { RefMarkIcon } from '../board/RefMark';
import { titleOf } from '../components/rowParts';
import { useInboxQueryClient } from '../data/client';
import { useListModel } from '../data/queries/list';
import { whenTime } from '../format';
import { Icon } from '../icons';
import { usePhone } from '../phone';
import { machineOf, rememberMachine } from '../inboxUrl';
import { listRows } from '../threadRefs/useThreadRef';
import { pullStateWord } from '../threadPulls/model';
import type { WorkerTarget } from './CoordinatorScreen';
import type { CoordinatorLine, CoordinatorLines } from './useCoordinatorLines';
import { GoalMediaSwitch, GoalPicture } from './GoalResult';
import { goalRelease, useGoalPulls, type GoalPull } from './goalPulls';
import { goalAnswers } from './goalAnswers';
import { fileKindOf } from './coordinatorFiles';
import { goalWords } from './goalWords';
import { useGoalNote } from './askDetails';
import { GROUP_WORDS } from './CoordinatorMark';
import { panelGroupOf } from './useCoordinatorLines';
import { useHide } from './useHide';

interface Props {
  coordinator: InboxCoordinator;
  goal: InboxCoordinatorAsk;
  chat: InboxThread;
  lines: CoordinatorLines;
  active: boolean;
  /** Shows a message in the chat and marks it for a moment. */
  jump: (message: string) => void;
  /** A thread, a message in it or one of its files, wherever it is. */
  open: (target: WorkerTarget) => void;
}

const NO_ROWS: ReadonlyMap<string, never> = new Map<string, never>();

/** Its pictures. A result kept before `--show` took names has the pictures' ids alone, in the chat. */
function picturesOf(goal: InboxCoordinatorAsk, chat: InboxThread): InboxCoordinatorAskPicture[] {
  if (goal.pictures) return goal.pictures;
  const ids = goal.result?.media ?? [];
  const files = ids.length ? chat.messages.flatMap((m) => [...(m.inline_images ?? []), ...(m.attachments ?? [])]) : [];
  return ids.flatMap((id, i) => {
    const file = files.find((one) => one.id === id);
    return file?.kind === 'image' || file?.kind === 'video' ? [{ id, kind: file.kind, name: ids.length === 2 ? ['Before', 'After'][i]! : file.name, thread_id: chat.thread_id }] : [];
  });
}

/** One picture at a time under its names, as Review has them. One that cannot be read is not offered. */
export function Pictures({ pictures, done, takesComments }: { pictures: readonly InboxCoordinatorAskPicture[]; done: boolean; /** Whether a thread still takes a reply, and so comments on its pictures. */ takesComments?: (threadId: string) => boolean }) {
  const phone = usePhone();
  const [gone, setGone] = useState<readonly string[]>([]);
  const [chosen, setChosen] = useState<string>();
  const [size, setSize] = useState<{ w: number; h: number }>();
  const there = pictures.filter((picture) => !gone.includes(picture.id));
  // A finished goal opens on what there is now, not on how it was.
  const start = done && there.length > 1 && /^(before|today)$/i.test(there[0]!.name) ? 1 : 0;
  const picked = there.findIndex((picture) => picture.id === chosen);
  const at = picked < 0 ? start : picked;
  const picture = there[at];
  const away = useFileAway(picture?.id ?? '');
  if (!picture) return null;
  const lost = () => setGone([...gone, picture.id]);
  return <div className="ib-goal-show" style={{ '--names': there.length > 1 ? '44px' : '0px', ...(size ? { '--shape': size.h / size.w, '--tall': `${size.h}px` } : {}) } as CSSProperties}>
    {there.length > 1 && <GoalMediaSwitch labels={there.map((one) => one.name)} active={at} choose={(i) => setChosen(there[i]!.id)} />}
    <div className="ib-goal-media" onErrorCapture={lost} onLoadCapture={(event) => {
      const { naturalWidth, naturalHeight } = event.target as HTMLImageElement;
      if (naturalWidth) setSize({ w: naturalWidth, h: naturalHeight });
    }}>
      {away ? (
        <div className="ib-away-stage" data-file-away={away.mark.removed_at ? 'removed' : 'trashed'}>
          {away.mark.removed_at ? <RemovedLine mark={away.mark} fileId={picture.id} name={picture.name} place="stage" />
            : <MarkLine mark={away.mark} fileId={picture.id} name={picture.name} threadId={away.threadId} />}
        </div>
      ) : picture.kind === 'video' ? <VideoPlayer again key={picture.id} name={picture.name} src={attachmentVideoUrl(picture, 'sent')} fit="flow" tallest="min(52vh, 520px)" touch={phone} />
        : <GoalPicture src={attachmentImageUrl(picture, 'sent')} alt={picture.name} file={takesComments?.(picture.thread_id) ? { id: picture.id, name: picture.name, threadId: picture.thread_id, sent: true } : undefined} />}
    </div>
  </div>;
}

/** A note's lead word ("Decided: …", "Left: …"), set apart from what it leads. */
const LEAD = /^(\p{Lu}\p{L}*(?: \p{L}+)?):\s+/u;
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * What the coordinator wrote of it, a statement to a line, each ending in the messages it comes from (the person,
 * 2026-12-16: "generate a summary of the conversation and link to it, with citations if it's multiple messages"). Its
 * first line is left out when it comes from their message alone and their words are shown above: it says them again.
 */
function Talk({ note, there, open, quoted }: { note: InboxCoordinatorAskDetails; there: (source: InboxCoordinatorAskSource) => boolean; open: (source: InboxCoordinatorAskSource) => void; quoted?: string }) {
  const from = new Map((note.from ?? []).filter(there).map((source) => [source.message_id, source]));
  const said = goalNote(note.text).filter(({ from: ids }, i) => !(i === 0 && quoted && ids.length > 0 && ids.every((id) => id === quoted)));
  return said.map(({ words, from: ids }, i) => {
    const lead = LEAD.exec(words);
    // One link a name and time: the newest message of those.
    const cites = new Map(ids.flatMap((id) => from.get(id) ?? []).map((source) => [`${source.who ?? 'You'}, ${whenTime(source.at)}`, source]));
    return <p key={i} className="ib-goal-line">
      {lead && <span className="ib-goal-lead">{lead[1]}</span>}<span dir="auto">{lead ? upper(words.slice(lead[0].length)) : words}</span>
      {[...cites].map(([label, source]) =>
        <button key={source.message_id} type="button" className="ib-goal-cite" data-goal-from={source.message_id} onClick={() => open(source)}><span className="ib-sr">Show the message: </span>{label} <Icon name="arrowUpRight" size={12} /></button>)}
    </p>;
  });
}

/** "Codex · Done": the agent of a thread and where that thread is, as the panel has it. */
const threadWord = (line: CoordinatorLine | undefined) => line && [agentAppWords(line.thread.agent), GROUP_WORDS[panelGroupOf(line)]].filter(Boolean).join(' · ');

/** "Open", "Merged", or the release a merged one is in. */
const pullWord = (pull: GoalPull) => (pull.state === 'merged' && pull.release ? `In ${pull.release.replace(/^v/, '')}` : pull.state && pullStateWord(pull.state));

/**
 * One goal (the person, 2026-12-15: "you asked for this, here's what was done", "Goal pages should have any relevant
 * links"): what they asked, what was done or where it stands, its pictures, and the links that belong to it. What is not
 * known is left out, and so is a link whose thread is gone. Approved the same day, for the computer and the phone.
 */
export function GoalPage({ coordinator, goal, chat, lines, active, jump, open }: Props) {
  const list = useListModel(useInboxQueryClient());
  const hide = useHide(coordinator.id);
  const rows = list ? listRows(list) : NO_ROWS;
  const held = useMemo(() => [...lines.byId.keys(), chat.thread_id], [lines.byId, chat.thread_id]);
  const goals = coordinator.asks ?? [];
  const pulls = useGoalPulls(goal, goals, rows, held, active);
  const asked = chat.messages.find((m) => m.id === goal.message_id);
  const words = (goal.quote ?? (asked && goalWords(asked)))?.replace(/^["“]+|["”]+$/g, '');
  const done = goal.state === 'complete';
  const note = useGoalNote(coordinator.id, goal);
  const pictures = useMemo(() => picturesOf(goal, chat), [goal, chat]);
  // A picture is served by the computer its thread is on.
  useLayoutEffect(() => { for (const picture of pictures) rememberMachine([picture.id], machineOf(picture.thread_id)); }, [pictures]);

  const threads = (goal.threads ?? []).flatMap((id) => (rows.has(id) ? [rows.get(id)!] : []));
  const workers = (goal.threads ?? []).flatMap((id) => lines.byId.get(id) ?? []);
  const alone = workers.length === 1 ? statusLineOf(workers[0]!.entry)?.text : undefined;
  // Paused on purpose (`ask --pause`): why, above where it stands, until a state resumes it.
  const paused = done ? undefined : goal.paused?.why;
  const stands = done ? goal.result?.text : (goal.now?.text ?? alone);
  const release = done ? goalRelease(pulls) : null;
  const answer = useMemo(() => goalAnswers([goal], chat).get(goal.key), [goal, chat]);

  const there = (at: { thread_id: string; message_id: string }) => (at.thread_id === chat.thread_id ? chat.messages.some((m) => m.id === at.message_id) : rows.has(at.thread_id));
  const links = (goal.links ?? []).filter((link) => link.kind === 'pull' || link.kind === 'url' || there(link));
  const files = links.filter((link): link is Extract<InboxCoordinatorAskLink, { kind: 'file' | 'url' }> => link.kind === 'file' || link.kind === 'url');
  const messages = links.filter((link) => link.kind === 'message');
  const toSource = (at: InboxCoordinatorAskSource) => (at.thread_id === chat.thread_id ? jump(at.message_id) : open({ id: at.thread_id, messageId: at.message_id }));
  const hasNews = !!(stands || paused || release || answer || (!done && !goal.threads?.length));

  return <article className="ib-goal" data-goal={goal.key} aria-label={goal.name}>
    <div className="ib-goal-page">
      <h2 dir="auto">{goal.name}</h2>
      {coordinator.hidden && (() => {
        // A touch screen and the phone hide a goal here; a computer also from its row (coordinator.css `.ib-goal-hide`).
        const isHidden = coordinator.hidden.some((h) => h.kind === 'ask' && h.id === goal.key);
        return <button type="button" className="ib-goal-hide" onClick={() => hide('ask', goal.key, !isHidden)}><Icon name={isHidden ? 'eye' : 'eyeOff'} size={14} />{isHidden ? 'Unhide' : 'Hide'}</button>;
      })()}
      {(words || note) && <section className="ib-goal-talk">
        {words && (asked
          ? <button type="button" className="ib-goal-asked" data-goal-source={asked.id} onClick={() => jump(asked.id)}>
            <p><span dir="auto">“{words}”</span> <small>You, {whenTime(asked.created_at)} <Icon name="arrowUpRight" size={12} /></small><span className="ib-sr">, show it in the chat</span></p>
          </button>
          : <div className="ib-goal-asked"><p><span dir="auto">“{words}”</span></p></div>)}
        {note && <Talk note={note} there={there} open={toSource} quoted={words ? asked?.id : undefined} />}
      </section>}
      {hasNews && <section className="ib-goal-news">
        {paused && <p className="ib-goal-line"><span className="ib-goal-lead">Paused</span><span dir="auto">{paused}</span></p>}
        {stands && <p className="ib-goal-line"><span className="ib-goal-lead">{!done ? 'Now' : answer && !goal.threads?.length ? 'Answer' : 'Done'}</span><span dir="auto">{stands}</span></p>}
        {release && <a className="ib-goal-release" href={release.url} target="_blank" rel="noreferrer">Out in {release.name} <Icon name="arrowUpRight" size={13} /></a>}
        {answer && <button type="button" className="ib-goal-answer" data-goal-answer={answer.message_id} onClick={() => (answer.thread_id === chat.thread_id ? jump(answer.message_id) : open({ id: answer.thread_id, messageId: answer.message_id }))}>
          See the answer <Icon name="arrowUpRight" size={13} /></button>}
        {!done && !paused && !goal.threads?.length && <div className="ib-goal-who">No one is on it yet</div>}
      </section>}
      <Pictures key={goal.key} pictures={pictures} done={done} takesComments={(id) => id === chat.thread_id || rows.has(id)} />
      {files.length + pulls.length + threads.length + messages.length > 0 && <nav className="ib-goal-links" aria-label="Links">
        {files.map((link) => (link.kind === 'url'
          ? <a key={link.url} className="ib-goal-link" href={link.url} target="_blank" rel="noreferrer"><Icon name="globe" /><span dir="auto">{link.name}</span></a>
          : <button key={link.attachment_id} type="button" className="ib-goal-link" onClick={() => open({ id: link.thread_id, messageId: link.message_id, file: { id: link.attachment_id, version: 'current', focus: null }, fileName: link.name })}>
            <SpaceFileIcon path={link.name} kind={link.page ? 'html' : fileKindOf(link.name)} size={16} /><span dir="auto">{link.name}</span></button>))}
        {pulls.map((pull) =>
          <a key={pull.key} className="ib-goal-link" href={pull.url} target="_blank" rel="noreferrer" data-pull-state={pull.state ?? undefined}>
            <RefMarkIcon kind="pr" state={pull.state ?? 'unknown'} size={16} /><span dir="auto" title={pull.title ?? undefined}><i>{pull.label}</i>{pull.title && ` ${pull.title}`}</span>{pull.state && <em>{pullWord(pull)}</em>}</a>)}
        {threads.map((row) => <button key={row.thread_id} type="button" className="ib-goal-link" onClick={() => open({ id: row.thread_id })}><Mark line={lines.byId.get(row.thread_id)} /><span dir="auto">{titleOf(row)}</span><em>{threadWord(lines.byId.get(row.thread_id))}</em></button>)}
        {messages.map((link) => <button key={link.message_id} type="button" className="ib-goal-link" onClick={() => open({ id: link.thread_id, messageId: link.message_id })}>
          <Mark line={lines.byId.get(link.thread_id)} /><span dir="auto">{link.name}</span></button>)}
      </nav>}
    </div>
  </article>;
}

function Mark({ line }: { line: CoordinatorLine | undefined }) {
  return line?.thread.agent ? <span className="ib-goal-mark" aria-hidden="true"><PlacedHostMark agent={line.thread.agent} machine={line.machine} /></span> : <Icon name="comment" />;
}
