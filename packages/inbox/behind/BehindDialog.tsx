import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RefMarkIcon } from '../board/RefMark';
import { Modal } from '../components/Updates';
import { HostMark, Icon } from '../icons';
import { usePhone } from '../phone';
import { StepsPie } from '../steps/StepsMarks';
import { behindApi, type BehindAnswer, type BehindPressAnswer, type BehindRow } from './behindApi';
import { BehindAutoSwitch } from './BehindAutoSwitch';
import { BEHIND_HOW_NO, BEHIND_HOW_SCHEDULE, BEHIND_HOW_YES, BEHIND_WORDS } from './behindWords';

/** The lead column: the PR's mark and number, or the checklist's pie and n/m. */
function Signal({ row }: { row: BehindRow }) {
  const s = row.signal;
  if (s.kind === 'pr' || (s.kind === 'done' && s.label)) {
    // A finished thread's PR shows its own state: merged, or closed unmerged.
    const state = s.kind === 'pr' ? s.state : (s.state ?? 'merged');
    return (
      <span className="ib-fb-sig">
        <span className="ib-prc" data-state={state}>
          <RefMarkIcon kind="pr" state={state} size={15} />
        </span>
        <span className="ib-fb-num">{s.label}</span>
      </span>
    );
  }
  return (
    <span className="ib-fb-sig">
      <StepsPie done={s.done} total={s.total} size={14} />
      <span className="ib-fb-num">
        {s.done}/{s.total}
      </span>
    </span>
  );
}

/** Where focus goes when the pill that opened the dialog is gone (Nudge all took the count to 0): the sidebar foot. */
const sidebarFoot = (): HTMLElement | null => document.querySelector<HTMLElement>('.ib-side .ib-cpill') ?? document.querySelector<HTMLElement>('.ib-side button');

/** With "Nudge on its own" on, what is left to the person: a thread nudged 3 times, and a session that ended. */
const needsPerson = (row: BehindRow): boolean => row.ended || row.action === 'stuck';

/** The threads a press skipped that its answer no longer lists (not behind now): they leave the dialog. */
const pressGone = (result: BehindPressAnswer): string[] => result.skipped.filter((id) => !result.rows.some((r) => r.id === id));

let pressSeq = 0;
const pressKey = (what: string) => `behind-${what}-${Date.now().toString(36)}-${++pressSeq}`;

/**
 * Fallen behind (owner-approved 2026-11-30, design M1 "One screen, one switch"): one sheet of aligned rows (signal,
 * agent, thread, age, action). Nudge shows on every row, quiet until the row is hovered or focused; about nine rows
 * show, then the list scrolls under the title row and the foot. A session that ended sits last, on two lines, with
 * "Resume <agent>" always shown. The foot: "Nudge on its own" and, while it is off, "Nudge all N".
 * A row's name opens its thread and closes the dialog.
 */
export function BehindDialog({ answer, onAnswer, onClose, onOpenThread }: { answer: BehindAnswer; onAnswer: (next: BehindAnswer) => void; onClose: () => void; onOpenThread: (thread: string) => void }) {
  const titleId = useId();
  const phone = usePhone();
  const [how, setHow] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState<ReadonlySet<string>>(new Set());
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [allSent, setAllSent] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  const [error, setError] = useState<string | null>(null);
  const howId = useId();
  const leaving = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => leaving.current.forEach(clearTimeout), []);
  // "Nudge on its own": opened with it on, the dialog lists only what still needs the person (design M1, "On, a later
  // visit"): a thread nudged 3 times, and a session that ended. Flipped on here, the rows stay and turn "Nudged".
  const [auto, setAuto] = useState(answer.auto === true);
  const [saving, setSaving] = useState(false);
  const autoAtOpen = useRef(answer.auto === true);
  const shown = useRef(autoAtOpen.current ? answer.rows.filter(needsPerson) : answer.rows);
  // Rows stay where they were while the dialog is open; a Resume that started leaves.
  const rows = useMemo(() => {
    const now = new Map(answer.rows.map((r) => [r.id, r]));
    const kept = shown.current.map((r) => now.get(r.id) ?? r);
    const added = answer.rows.filter((r) => !shown.current.some((k) => k.id === r.id) && (!autoAtOpen.current || needsPerson(r)));
    shown.current = [...kept, ...added];
    return shown.current.filter((r) => !left.has(r.id));
  }, [answer, left]);
  const nudgeable = rows.filter((r) => r.action === 'nudge' && !busy.has(r.id));
  // Another window or a linked computer turned it: the switch follows, unless a flip here is saving.
  useEffect(() => {
    if (!saving && typeof answer.auto === 'boolean') setAuto(answer.auto);
  }, [answer.auto, saving]);
  // The foot keeps the height it had with its button once the switch turns on: without "Nudge all" beside it the
  // switch's line wraps onto fewer lines, and the sheet (its foot on the screen's edge) would jump under the finger.
  const foot = useRef<HTMLDivElement>(null);
  const footHeight = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el) return;
    if (!auto) {
      el.style.minHeight = '';
      footHeight.current = el.getBoundingClientRect().height;
    } else if (footHeight.current !== null) el.style.minHeight = `${footHeight.current}px`;
  });

  const flip = async () => {
    const next = !auto;
    setAuto(next);
    setSaving(true);
    setError(null);
    try {
      await behindApi.setAuto(next);
    } catch {
      // No answer: what is saved is read again (as it was when that read fails too). Saved after all, it goes on as
      // a save does; not saved, the switch goes back, wordless, the focus staying on it (only its state changes).
      if ((await behindApi.readAuto()) !== next) {
        setAuto(!next);
        setSaving(false);
        return;
      }
    }
    if (next) say(BEHIND_WORDS.autoLine);
    // Turned on, this computer nudged its own threads as it saved. A linked computer's rows are pressed here as Nudge
    // all would press them, so they turn at once; each is checked again there, so one that computer already nudged on
    // taking the switch is skipped, never nudged twice. Either way the list (and the pill's count) is read again.
    const far = next ? rows.filter((r) => r.machine && r.action === 'nudge').map((r) => r.id) : [];
    const result = far.length > 0 ? await behindApi.nudgeOnItsOwn(far, pressKey('auto')).catch(() => null) : null;
    const read = result ?? (await behindApi.list().catch(() => null));
    onAnswer({ ...(read ?? answer), auto: next });
    setSaving(false);
  };
  const say = (words: string) => setSaid((last) => (last === words ? `${words} ` : words));

  const nudge = async (ids: readonly string[], all: boolean) => {
    if (ids.length === 0) return;
    setError(null);
    setBusy((b) => new Set([...b, ...ids]));
    try {
      const result = await behindApi.nudge(ids, pressKey(all ? 'all' : 'one'));
      onAnswer(result);
      // What the server skipped shows what is true now: a row it still lists redraws from its answer (an ended
      // session, or nudged meanwhile); one it no longer lists leaves. Only what was sent is announced.
      const gone = pressGone(result);
      if (gone.length > 0) setLeft((l) => new Set([...l, ...gone]));
      if (all && result.nudged.length > 0) setAllSent(result.nudged.length);
      if (result.nudged.length > 0) say(all ? BEHIND_WORDS.sent(result.nudged.length) : BEHIND_WORDS.nudged);
    } catch {
      setError(BEHIND_WORDS.failed);
    } finally {
      setBusy((b) => new Set([...b].filter((id) => !ids.includes(id))));
    }
  };

  const resume = async (row: BehindRow) => {
    if (starting.has(row.id)) return;
    setError(null);
    setStarting((s) => new Set([...s, row.id]));
    try {
      // The same Inbox note a Nudge sends, to the session that ended: the thread's launch starts that session again
      // for it (never a message in the person's name).
      const result = await behindApi.resume(row.id, pressKey('resume'));
      if (!result.nudged.includes(row.id)) {
        // Not started (no longer ended, or no longer behind): the row shows what is true now.
        onAnswer(result);
        const gone = pressGone(result);
        if (gone.length > 0) setLeft((l) => new Set([...l, ...gone]));
        setStarting((s) => new Set([...s].filter((id) => id !== row.id)));
        return;
      }
      onAnswer(result);
      say(BEHIND_WORDS.starting);
      leaving.current.push(setTimeout(() => setLeft((l) => new Set([...l, row.id])), 1200));
    } catch {
      setStarting((s) => new Set([...s].filter((id) => id !== row.id)));
      setError(BEHIND_WORDS.failed);
    }
  };

  const action = (row: BehindRow) => {
    if (row.ended) {
      if (starting.has(row.id))
        return (
          <span className="ib-fb-done" data-fb-starting="">
            <span className="ib-spin" aria-hidden="true" />
            {BEHIND_WORDS.starting}
          </span>
        );
      if (row.action !== 'resume' || !row.agent) return null;
      return (
        <button type="button" className="ib-btn ib-sm ib-fb-resume" onClick={() => void resume(row)} data-fb-resume={row.id} aria-label={`${BEHIND_WORDS.resume(row.agent.name)}: ${row.name}`}>
          <Icon name="restart" size={14} />
          {BEHIND_WORDS.resume(row.agent.name)}
        </button>
      );
    }
    if (row.action === 'nudged')
      return (
        <span className="ib-fb-done" data-fb-nudged="">
          <Icon name="check" size={13} />
          {BEHIND_WORDS.nudged}
        </span>
      );
    const button = (
      <button type="button" className="ib-btn ib-sm ib-fb-nudge" disabled={busy.has(row.id)} onClick={() => void nudge([row.id], false)} data-fb-nudge={row.id} aria-label={`${BEHIND_WORDS.nudge} ${row.name}`}>
        {BEHIND_WORDS.nudge}
      </button>
    );
    // Nudged 3 times with no change: says so, beside the person's own Nudge.
    if (row.action === 'stuck')
      return (
        <>
          <span className="ib-fb-stuck">{BEHIND_WORDS.stuck}</span>
          {button}
        </>
      );
    return button;
  };

  const firstEnded = rows.findIndex((r) => r.ended);
  return (
    <Modal labelledBy={titleId} onClose={onClose} testId="fallen-behind" ownKeys initialFocus=".ib-fb-name" fallbackFocus={sidebarFoot} className={`ib-fb-dlg${phone ? ' ib-fb-phone' : ''}`}>
      <div className="ib-fb-head">
        <h2 id={titleId}>{BEHIND_WORDS.title}</h2>
        <span className="ib-fb-sp" />
        <button type="button" className="ib-fb-how" aria-expanded={how} aria-controls={how ? howId : undefined} onClick={() => setHow((v) => !v)}>
          {BEHIND_WORDS.how}
        </button>
        <button type="button" className="ib-iconbtn" aria-label="Close" onClick={onClose}>
          <Icon name="x" size={16} />
        </button>
      {/* The card hangs under the header (anchored to it), never over its own link. */}
      {how && (
        <div className="ib-fb-crit" id={howId} data-fb-how="">
          <div>
            <b>{BEHIND_WORDS.howYes}</b>
            <ul>{BEHIND_HOW_YES.map((line) => <li key={line}>{line}</li>)}</ul>
            <p className="ib-fb-crit-p">{BEHIND_HOW_SCHEDULE}</p>
          </div>
          <div>
            <b>{BEHIND_WORDS.howNo}</b>
            <ul>{BEHIND_HOW_NO.map((line) => <li key={line}>{line}</li>)}</ul>
          </div>
        </div>
      )}
      </div>
      <div className="ib-fb-body" role="list" aria-labelledby={titleId}>
        {rows.map((row, at) => {
          // A linked computer's row names its computer, as the list's label does for its rows (never this computer's).
          const ended = row.ended ? `${BEHIND_WORDS.ended}${row.machine_name ? ` · ${row.machine_name}` : ''}` : null;
          return (
          <div key={row.id} role="listitem" className="ib-fb-r" data-fb-row={row.id} data-machine={row.machine || undefined} data-ended={row.ended || undefined} data-first-ended={at === firstEnded && at > 0 ? '' : undefined} data-nudged={row.action === 'nudged' || undefined} data-stuck={row.action === 'stuck' || undefined}>
            <span className="ib-fb-c1" data-age={row.age} data-ended-word={ended ?? undefined} data-stuck-word={row.action === 'stuck' ? BEHIND_WORDS.stuck : undefined}>
              <Signal row={row} />
            </span>
            <span className="ib-atiles ib-fb-mk">{row.agent && <span className="ib-atile"><HostMark host={row.agent.host} /></span>}</span>
            <span className="ib-fb-nm">
              <button type="button" className="ib-fb-name" onClick={() => onOpenThread(row.id)} title={row.name}>
                {row.name}
              </button>
              {ended !== null ? <span className="ib-fb-sub">{ended}</span> : row.machine_name && <span className="ib-fb-sub" data-fb-machine="">{row.machine_name}</span>}
            </span>
            <span className="ib-fb-age">{row.age}</span>
            <span className="ib-fb-act">{action(row)}</span>
          </div>
          );
        })}
      </div>
      {error && (
        <p className="ib-error" role="alert">
          {error}
        </p>
      )}
      {/* One row: the switch at the left; while it is off, the one main button at the right (on: nothing left to press). */}
      <div className="ib-fb-foot" ref={foot}>
        <BehindAutoSwitch on={auto} busy={saving} onFlip={() => void flip()} />
        {!auto &&
          (allSent !== null && nudgeable.length === 0 ? (
            <button type="button" className="ib-btn ib-fb-sent" disabled>
              <Icon name="check" size={15} />
              {BEHIND_WORDS.sent(allSent)}
            </button>
          ) : (
            nudgeable.length > 0 && (
              <button type="button" className="ib-btn ib-pri ib-fb-all" onClick={() => void nudge(nudgeable.map((r) => r.id), true)} data-fb-all="">
                {BEHIND_WORDS.all(nudgeable.length)}
              </button>
            )
          ))}
      </div>
      <span className="ib-sr" aria-live="polite" data-fb-live="">
        {said}
      </span>
    </Modal>
  );
}
