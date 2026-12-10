import faceA from '../assets/agent-marks/assistant-a.png';
import faceB from '../assets/agent-marks/assistant-b.png';
import faceC from '../assets/agent-marks/assistant-c.png';
import './assistant.css';

/**
 * The Inbox assistant's mark: the Plannotator guy, the agents' "Face" picture (assets/tab-icon/face-256.png, the
 * mascot's head in his goggles), with the goggles' lenses shaded so it stands apart from an ordinary agent wherever it
 * is a sender or a destination (New message's To, its Settings section, the line on a thread it placed a message in).
 * It fills the same box as an agent's mark. The lenses take the theme's primary violet and secondary teal (their light
 * values); each look is the Face picture with only its light-blue lens pixels recoloured, at 96 px.
 *
 * Three looks for the owner to pick from; one line picks it:
 *   A: violet lenses;  B: one lens violet, one teal;  C: violet into teal across both.
 */
export type AssistantMarkLook = 'A' | 'B' | 'C';
export const ASSISTANT_MARK_LOOK: AssistantMarkLook = 'A';

const FACES: Readonly<Record<AssistantMarkLook, string>> = { A: faceA, B: faceB, C: faceC };

export function AssistantMark({ size = 16, look = ASSISTANT_MARK_LOOK }: { size?: number; look?: AssistantMarkLook }) {
  return <img className="ib-amk" data-assistant-mark={look} src={FACES[look]} width={size} height={size} alt="" draggable={false} />;
}
