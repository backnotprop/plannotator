/**
 * A row's picture before its project's name: the picture or icon set for the project, else the logo it keeps in its own
 * folder (a linked computer's project asks that computer), else a mark made from its name. The mark is there from the
 * first frame in the same box, so a logo that loads moves nothing.
 */
import { useContext, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { ProjectMark, projectIconOf, useGivenRowMarks } from '../letterMarks';
import { projectPictureUrl, useKnownProjects } from '../projectPictures';
import { TOUR_PROJECT_ID } from '../tour/project';
import { ProjectInitials } from './projectInitials';
import { KnownProjectsRead } from './rowParts';

const LOGO = { what: 'projects', style: 'inline', logo: true } as const;
/** As long as the server keeps "no logo here": a computer that was away, or a logo added since, is asked again. */
const ASK_AGAIN_MS = 5 * 60_000;
/** What each address answered (a list draws the same few projects again and again): it has a picture, or when it had none. */
const answered = new Map<string, true | number>();

const hasNone = (url: string) => {
  const was = answered.get(url);
  return typeof was === 'number' && Date.now() - was <= ASK_AGAIN_MS;
};

/** The mark stands in until its picture has loaded once. */
function OwnPicture({ url, name }: { url: string; name: string }) {
  const [has, setHas] = useState<boolean | undefined>(() => answered.get(url) === true || undefined);
  const settle = (found: boolean) => {
    answered.set(url, found || Date.now());
    setHas(found);
  };
  return (
    <>
      {has !== false && <img src={url} alt="" decoding="async" data-own={has ? '' : undefined} onLoad={() => settle(true)} onError={() => settle(false)} />}
      {!has && <ProjectInitials name={name} />}
    </>
  );
}

type PictureProps = { row: InboxListRow; /** What the row says in place of its project: a cloud session's repository. */ name?: string | null };

/** A list hears the projects for all its rows; a picture drawn alone hears them itself. */
export function RowPicture(props: PictureProps) {
  return useContext(KnownProjectsRead) === null ? <LonePicture {...props} /> : <Picture {...props} />;
}
function LonePicture(props: PictureProps) {
  useKnownProjects();
  return <Picture {...props} />;
}

function Picture({ row, name: said }: PictureProps) {
  const name = said ?? row.project.name;
  const github = !!useGivenRowMarks()?.marks.github;
  if (projectIconOf(row.project_id)) return <ProjectMark projectId={row.project_id} name={name} size={16} className="ib-rpic-set" />;
  const url = projectPictureUrl(row.project_id, { ...LOGO, github });
  if (!url || row.project_id === TOUR_PROJECT_ID || hasNone(url)) return <ProjectInitials name={name} />;
  return (
    <span className="ib-rpic" aria-hidden="true">
      <OwnPicture key={url} url={url} name={name} />
    </span>
  );
}
