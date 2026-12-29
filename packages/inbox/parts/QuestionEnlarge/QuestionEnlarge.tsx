/**
 * A question card grows into a dialog that fills the window (the owner, 2026-12-19: "for this question just to become
 * fuller screen as a dialogue so that I can see a bigger picture and select from there"): its pictures large, its
 * choices beside them. "Enlarge" sits at the card's top right, after its state, on every card.
 *
 * The dialog draws the thread's own card again (`draw`: parts/MessageBodyView.tsx with `only`), over the same
 * answers and through the same pick, so a pick, a note or half-typed words there are the card's, on this computer or
 * a linked one. Decide (decisions/DecisionCard.tsx) and an attached file (FileQuestionEnlarge.tsx) draw theirs the same
 * way. Not inside the dialog.
 *
 * The dialog's code arrives while the window is idle once a card has drawn; a press before that keeps the card
 * as it is, loads it, then draws it. Never React.lazy (lazyParts.tsx says why).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { QuestionFootContext, QuestionFootProvider, type QuestionFootTools } from '@plannotator/ui/components/QuestionFoot';
import { whenIdle } from '../../fileStage';
import { Tip } from '../../components/Tip';
import { Icon } from '../../icons';
import type { MessageActsRef } from '../messageActs';
import type { EnlargeDialogProps } from './EnlargeDialog';

/** True inside the dialog: its card offers no Enlarge. */
export const QuestionEnlarged = createContext(false);

let Dialog: ComponentType<EnlargeDialogProps> | null = null;
let loading: Promise<void> | null = null;
const load = (): Promise<void> =>
  (loading ??= import('./EnlargeDialog').then(
    (mod) => void (Dialog = mod.EnlargeDialog),
    () => void (loading = null),
  ));

/** What the card's handlers do from inside the dialog: an answer stays in it; anything that opens elsewhere closes it first. */
const STAYS = new Set(['pick', 'markAction', 'noteChips', 'noteUnanchored', 'repaintHits']);
export function leavingActs(acts: MessageActsRef, leave: () => void): MessageActsRef {
  return {
    get current() {
      return new Proxy(acts.current, {
        get(target, name) {
          const value = Reflect.get(target, name);
          if (typeof value !== 'function' || STAYS.has(String(name))) return value;
          return (...args: unknown[]) => {
            leave();
            return (value as (...all: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    },
  };
}

type Press = (key: string, from: HTMLElement, keyboard: boolean) => void;

function EnlargeButton({ questionKey, onPress }: { questionKey: string; onPress: Press }) {
  useEffect(() => whenIdle(() => void load()), []);
  return (
    <Tip content="Enlarge">
      <button type="button" className="ib-qx-open" aria-label="Enlarge" aria-haspopup="dialog" data-question-enlarge={questionKey} onClick={(event) => onPress(questionKey, event.currentTarget, event.detail === 0)}>
        <Icon name="expand" size={15} />
      </button>
    </Tip>
  );
}

let opened = 0;

export function QuestionEnlarge({ draw, children }: { draw: (key: string, leave: () => void) => ReactNode; children: ReactNode }) {
  const inside = useContext(QuestionEnlarged);
  const outer = useContext(QuestionFootContext);
  const [open, setOpen] = useState<{ key: string; from: HTMLElement; keyboard: boolean; n: number } | null>(null);
  const press = useCallback<Press>((key, from, keyboard) => {
    const show = () => setOpen({ key, from, keyboard, n: ++opened });
    if (Dialog) show();
    else void load().then(() => Dialog && from.isConnected && show());
  }, []);
  const offers = !inside;
  const tools = useMemo<QuestionFootTools | null>(() => {
    if (!offers) return outer;
    return {
      ...outer,
      heading: (question) => <EnlargeButton questionKey={question.question.key} onPress={press} />,
    };
  }, [offers, outer, press]);
  const closed = useCallback(() => setOpen(null), []);
  const Shown = open ? Dialog : null;
  return (
    <QuestionFootProvider value={tools}>
      {children}
      {open && Shown && (
        <QuestionFootProvider value={outer}>
        <Shown key={open.n} name={open.from.closest('fieldset')?.querySelector('[data-question-part="prompt"]')?.textContent ?? ''} from={open.from} keyboard={open.keyboard} onClosed={closed}>
          {(leave) => draw(open.key, leave)}
        </Shown>
        </QuestionFootProvider>
      )}
    </QuestionFootProvider>
  );
}
