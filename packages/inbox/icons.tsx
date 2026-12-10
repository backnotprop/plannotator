/**
 * Moved to @plannotator/ui (packages/ui/components/inbox-thread/icons.tsx) unchanged, so a
 * host of the shared thread parts draws the same marks. This path re-exports it so every
 * existing import and test keeps working.
 *
 * But for `HostMark` and `AuthorMark`, which are the Inbox's own here: given an agent (a session id or an agent's id),
 * they draw the face the person chose for it in the sidebar (agents/agentFaces.ts), a still picture, and ui's mark
 * otherwise. Only an icon of one agent passes one; a kind of agent (Settings, the tour, "New Claude Code session")
 * keeps its plain mark.
 */
import { inboxMarkFaceHost, isInboxMarkFace, type InboxAuthor } from '@plannotator/core/inbox-types';
import { inboxMarkHost } from '@plannotator/core/agents';
import { listedMarkHost, useListOhMyPi, useMarkHost } from './agents/ohMyPiMark';
import { HostMark as UiHostMark, Icon } from '@plannotator/ui/components/inbox-thread/icons';
import { isScriptAuthor } from './scriptAuthor';
import { memo, type CSSProperties, type ReactNode } from 'react';
import { listedRexMark, RexMark, useListRexMarks, useRexMarkOf, type ShownMark } from './agents/rexMark';
import { ProjectFaceMark, shownAgentFace, useShownAgentFace } from './agents/projectFace';
import { agentFaceOf, agentTakesTiles } from './agents/agentFaces';
import { useListAgentFaces } from './agents/listFaces';
import { useGivenRowMarks } from './letterMarks';
import { usePictureWorld } from './pictureWorld';
import { useAgentFaceSources } from './agents/faceArtLoad';
import { isOwnFace, type AgentFace, type OurFace, type OwnFace } from './agents/faceChoices';
import { ownIconSrc } from './agents/ownIcons';
import { useImageRetry } from './agents/useImageRetry';
import { isSetFace, setArtStyle, setFaceParts, setIconSrc, useSetLook, type SetFace } from './agents/iconSets';

export * from '@plannotator/ui/components/inbox-thread/icons';

/**
 * The mark for an agent host; with `agent`, that agent's chosen face when it has one, else, with Settings → Rows' Agent
 * icons "From the project name", its project's tile (agents/projectFace.tsx).
 */
export function HostMark(asked: HostMarkProps) {
  // In a list's rows: the agents' marks, their faces, the Oh My Pi sessions and the Rows look, heard once for every row
  // (rowParts.tsx `ListRows`).
  const marks = useListRexMarks();
  const given = useGivenRowMarks();
  const faces = useListAgentFaces();
  const omp = useListOhMyPi();
  const world = usePictureWorld();
  if (!marks || !given || faces === null || !omp) return <OwnHostMark {...asked} />;
  // A `pi` session that runs in Oh My Pi draws Oh My Pi's mark (agents/ohMyPiMark.ts).
  const props = { ...asked, host: listedMarkHost(omp, asked.host, asked.agent) };
  // `useShownAgentFace`, read as the icon draws: the list draws its icons again when any face changes.
  const { agent } = props;
  const kept = world ? ((agent ? world.faces.get(agent) : undefined) ?? 'agent') : agentFaceOf(agent);
  const face = agent ? shownAgentFace(kept, given.projectIcons && agentTakesTiles(agent)) : kept;
  return <ListedHostMark {...props} rex={asked.noStatus ? null : listedRexMark(marks, agent)} face={face} />;
}

/** `noStatus`: its agent's status mark is shown elsewhere (a coordinator chat's top face, coordinator/statusOnTop.ts). */
type HostMarkProps = { host: string | null | undefined; big?: boolean; agent?: string | null; script?: boolean; noStatus?: boolean };

/**
 * A list icon drawn from its own mark and face: when any agent's mark or face changes, every icon above reads the list's
 * values again, but only an icon whose own mark (one shared object per mark, agents/rexMark.tsx) or face changed draws.
 */
const ListedHostMark = memo(function ListedHostMark({ rex, face, ...props }: HostMarkProps & { rex: ShownMark | null; face: AgentFace }) {
  return drawHostMark(props, rex, face);
});

function OwnHostMark({ host: asked, big, agent, script, noStatus }: HostMarkProps) {
  // A `pi` session that runs in Oh My Pi draws Oh My Pi's mark (agents/ohMyPiMark.ts).
  const host = useMarkHost(asked, agent);
  // An agent started in Rex carries its pane's status on the icon's corner (agents/rexMark.tsx); any other: today's icon.
  const rex = useRexMarkOf(noStatus ? null : agent);
  const face = useShownAgentFace(agent);
  return drawHostMark({ host, big, agent, script }, rex, face);
}

function drawHostMark({ host, big, agent, script }: HostMarkProps, rex: ShownMark | null, face: AgentFace) {
  if (script) return <ScriptMark big={big} />;
  return (
    <FaceOfMark host={host} big={big} face={face} agent={agent}>
      {rex && agent ? <RexMark mark={rex} seed={agent} size={big ? 30 : 16} /> : null}
    </FaceOfMark>
  );
}

/**
 * A given face in a mark's box (HostMark draws the agent's own; a preview draws one not kept yet). `agent`: whose
 * project a `project` face draws. `mark:<host>`: that host's mark (ui's neutral mark for a host it has none for).
 * `children`: drawn inside the box after the face (the Rex status mark).
 */
export function FaceOfMark({ host, big, face, agent, children }: { host: string | null | undefined; big?: boolean; face: AgentFace; agent?: string | null; children?: ReactNode }) {
  if (face === 'agent' || face === 'mark')
    return (
      <UiHostMark host={host} big={big}>
        {children}
      </UiHostMark>
    );
  if (isInboxMarkFace(face))
    return (
      <UiHostMark host={inboxMarkFaceHost(face)} big={big}>
        {children}
      </UiHostMark>
    );
  if (face === 'project')
    return (
      <ProjectFaceMark agent={agent} host={host} big={big}>
        {children}
      </ProjectFaceMark>
    );
  if (isOwnFace(face))
    return (
      <OwnMark key={face} face={face} host={host} big={big}>
        {children}
      </OwnMark>
    );
  if (isSetFace(face))
    return (
      <SetMark key={face} face={face} host={host} big={big}>
        {children}
      </SetMark>
    );
  return (
    <FaceMark face={face} big={big}>
      {children}
    </FaceMark>
  );
}

/**
 * An uploaded picture ("Your own…") as a still, as uploaded: scaled to fit the mark's whole tile, its own shape and
 * transparency kept (no crop, no tile colour behind it, no rounded mask), so a wide or tall one sits letterboxed in
 * the same box and no row changes size. Only ever an `<img>` of its address on this Inbox: an SVG runs nothing.
 * A picture that does not load (removed, kept on another machine) is the agent's own mark.
 */
function OwnMark({ face, host, big, children }: { face: OwnFace; host: string | null | undefined; big?: boolean; children?: ReactNode }) {
  const [failed, fail] = useImageRetry();
  if (failed)
    return (
      <UiHostMark host={host} big={big}>
        {children}
      </UiHostMark>
    );
  return (
    <span className={`ib-mk${big ? ' ib-big' : ''} ib-face ib-own`} data-agent-face={face}>
      <img src={ownIconSrc(face, true)} alt="" draggable={false} decoding="async" onError={fail} />
      {children}
    </span>
  );
}

/**
 * An icon from a set ("Sets"), as a still in the mark's tile (the same box as an uploaded picture's, so no row changes
 * size). Pixel art is drawn nearest-neighbour at a whole multiple of its native size (agents.css); a one-colour icon is
 * a mask filled with the theme's text colour, with a hidden image of the same address that says when it does not
 * load. Only ever the icon's address on this Inbox; one that does not load is the agent's own mark.
 */
function SetMark({ face, host, big, children }: { face: SetFace; host: string | null | undefined; big?: boolean; children?: ReactNode }) {
  const [failed, fail] = useImageRetry();
  const { set, icon } = setFaceParts(face);
  const look = useSetLook(set);
  if (failed)
    return (
      <UiHostMark host={host} big={big}>
        {children}
      </UiHostMark>
    );
  const src = setIconSrc(set, icon);
  return (
    <span
      className={`ib-mk${big ? ' ib-big' : ''} ib-face ib-set`}
      data-agent-face={face}
      data-pixel={look?.pixelated ? '' : undefined}
      data-mono={look?.mono ? '' : undefined}
      style={setArtStyle(look, src) as CSSProperties}
    >
      {look?.mono ? (
        <>
          <span className="ib-set-mono" aria-hidden="true" />
          <img hidden src={src} alt="" onError={fail} />
        </>
      ) : (
        <img src={src} alt="" draggable={false} decoding="async" onError={fail} />
      )}
      {children}
    </span>
  );
}

/**
 * A script's post (scriptAuthor.ts): a terminal (Heroicons command-line) in the mark's tile, where an agent's icon
 * would be. No face: no agent chose one, and no project tile stands in for it.
 */
export function ScriptMark({ big }: { big?: boolean }) {
  return (
    <span className={`ib-mk${big ? ' ib-big' : ''}`} data-script-mark="">
      <Icon name="terminal" />
    </span>
  );
}

/** An author's mark: an agent's is its session's face when it has one; a script's post's is the terminal. */
export function AuthorMark({ author, big, noStatus }: { author: InboxAuthor | null | undefined; big?: boolean; noStatus?: boolean }) {
  const agent = author?.kind === 'agent' ? author : null;
  // An Oh My Pi session's messages are a `pi` author named "Oh My Pi": its own mark, after the session has gone too.
  return <HostMark host={inboxMarkHost(agent?.host ?? null, undefined, agent?.name)} big={big} agent={agent?.session ?? null} script={isScriptAuthor(agent)} noStatus={noStatus} />;
}

/**
 * A face as a still picture in a mark's box (no motion: only the sidebar's Agents rows move). Until the pictures'
 * script is in, the box stays empty: no wrong picture first, nothing moves.
 */
function FaceMark({ face, big, children }: { face: OurFace; big?: boolean; children?: ReactNode }) {
  const src = useAgentFaceSources(true)?.[face];
  return (
    <span className={`ib-mk${big ? ' ib-big' : ''} ib-face`} data-agent-face={face}>
      {typeof src === 'string' ? (
        <img src={src} alt="" draggable={false} />
      ) : src ? (
        <>
          <img className="ib-face-l" src={src.light} alt="" draggable={false} />
          <img className="ib-face-d" src={src.dark} alt="" draggable={false} />
        </>
      ) : null}
      {children}
    </span>
  );
}

/**
 * Plannotator's mark as a single-colour glyph: the bold P over its highlight bar, from the classic favicon
 * (`CLASSIC_FAVICON_SVG` in core, without its dark tile), drawn in `currentColor` in a 24 box. The P is solid and
 * the bar a tint of the same colour behind it, cut away around the P so the letter stays clean at 16 px.
 * Decorative (`aria-hidden`); the caller sizes and colours it (`className`).
 */
/**
 * IconBook, outline 16 px, of Pierre's icons 2.0 beta (Apache-2.0, https://github.com/pierrecomputer/pierre), colours
 * through currentColor: a plan card's mark (plan/PlanCard.tsx), on its band and its full plan's tile.
 */
export function PlanBookGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="none" aria-hidden="true" focusable="false" data-plan-book="">
      <path fill="currentColor" d="M12.5 0.375C13.3975 0.375 14.125 1.10254 14.125 2V11C14.125 11.6621 13.7283 12.2302 13.1602 12.4834C13.0631 12.5675 12.9688 12.6453 12.8818 12.7139C12.6484 12.8978 12.5 13.1814 12.5 13.5C12.5 13.8768 12.7087 14.2045 13.0166 14.375H13.5C13.8452 14.375 14.125 14.6548 14.125 15C14.125 15.3452 13.8452 15.625 13.5 15.625H4C2.82639 15.625 1.875 14.6736 1.875 13.5V3C1.875 1.55025 3.05025 0.375 4.5 0.375H12.5ZM4 12.625C3.51675 12.625 3.125 13.0168 3.125 13.5C3.125 13.9832 3.51675 14.375 4 14.375H11.7041C11.5749 14.1104 11.5 13.8143 11.5 13.5C11.5 13.1862 11.5724 12.8892 11.7012 12.625H4ZM4.5 1.625C3.74061 1.625 3.125 2.24061 3.125 3V11.5645C3.39199 11.4436 3.68785 11.375 4 11.375H4.5V1.625ZM5.5 11.375H12.5C12.7071 11.375 12.875 11.2071 12.875 11V2C12.875 1.79289 12.7071 1.625 12.5 1.625H5.5V11.375Z" />
    </svg>
  );
}

export function PlannotatorMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" data-plannotator-mark="">
      {/* Scaled about the middle so the P stands as tall as the cube beside it (12 of 16 px). */}
      <g transform="translate(12 12) scale(1.18) translate(-12 -12.2)">
      {/* The highlight bar, in two pieces: left of the stem, and right of it under the bowl. */}
      <path opacity="0.4" d="M3.6 11.2h1.3v6H3.6a1.4 1.4 0 0 1-1.4-1.4v-3.2a1.4 1.4 0 0 1 1.4-1.4ZM10.7 15h2.5a5.6 5.6 0 0 0 4.9-3.8h2.3a1.4 1.4 0 0 1 1.4 1.4v3.2a1.4 1.4 0 0 1-1.4 1.4h-9.7Z" />
      <path fillRule="evenodd" d="M6 4.5h7.1a4.7 4.7 0 0 1 0 9.4H9.6v5.6H6ZM9.6 7.6v3.2h3.1a1.6 1.6 0 0 0 0-3.2Z" />
      </g>
    </svg>
  );
}
