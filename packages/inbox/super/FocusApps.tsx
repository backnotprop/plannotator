/**
 * "Focused on" (NewSuperRows.tsx, for a super thread with an agent: a watch's, or the one that reads its events): the
 * source's app as it is, then the apps the person added, each a value whose menu removes it, then "Add an app", the
 * "Any app" search (connected first). Its agent is told these apps and still reaches every app the person connected.
 */
import { useEffect, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxComposioToolkit } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { readComposioApps } from './composioApps';
import { SuperMark } from './rowLook';
import { ValueMenu, type Popup, type SuperDraft } from './NewSuperRows';
import { SUPER_WORDS as W } from './words';

type App = { slug: string; name: string };

const Named = ({ app }: { app: App }) => (
  <span className="sp-app-v">
    <SuperMark source={app.slug === 'github' ? 'github' : undefined} toolkit={app.slug} name={app.name} size={14} />
    {app.name}
  </span>
);

/** The added apps' marks, after the source's in a super thread's top line. */
export function FocusMarks({ apps }: { apps: readonly { toolkit: string; toolkit_name?: string }[] }) {
  if (apps.length === 0) return null;
  return (
    <span className="sp-top-apps" aria-hidden="true" data-super-top-apps="">
      {apps.map((a) => (
        <SuperMark key={a.toolkit} toolkit={a.toolkit} name={a.toolkit_name ?? a.toolkit} size={14} />
      ))}
    </span>
  );
}

export function FocusApps({ draft, set, labelledBy, popup }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; labelledBy: string; popup: Popup }) {
  const added = draft.apps ?? [];
  const source: App | null = draft.app ?? (draft.local ? null : { slug: 'github', name: 'GitHub' });
  const [adding, setAdding] = useState(false);
  const taken = [...(source ? [source.slug] : []), ...added.map((a) => a.slug)];
  return (
    <div className="sp-repos sp-apps" role="group" aria-labelledby={labelledBy}>
      {source && (
        <span className="sp-app-src" data-super-focus-app={source.slug}>
          <Named app={source} />
        </span>
      )}
      {added.map((app) => (
        <ValueMenu key={app.slug} text={<Named app={app} />} labelledBy={labelledBy} kind="focus-app" popup={popup}>
          <Menu.Item className="ib-pmi" label={W.removeRepo(app.name)} onClick={() => set({ apps: added.filter((a) => a.slug !== app.slug) })} data-super-focus-remove={app.slug}>
            <Icon name="x" size={14} />
            {W.removeRepo(app.name)}
          </Menu.Item>
        </ValueMenu>
      ))}
      {adding ? (
        <AddApp
          taken={taken}
          add={(app) => {
            set({ apps: [...added, app] });
            setAdding(false);
          }}
          done={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="sp-pv sp-quiet" onClick={() => setAdding(true)} data-super-add-app="">
          <Icon name="plus" size={12} />
          {W.addApp}
        </button>
      )}
    </div>
  );
}

/** The app search: one field, and the apps whose name has its words, as values to press. Escape or leaving it drops it. */
function AddApp({ taken, add, done }: { taken: readonly string[]; add: (app: App) => void; done: () => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; apps: InboxComposioToolkit[] } | null>(null);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      readComposioApps(9, q).then(
        (apps) => live && setFound({ q, apps }),
        () => live && setFound({ q, apps: [] }),
      );
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  const apps = (found?.apps ?? []).filter((a) => !taken.includes(a.slug)).slice(0, 6);
  return (
    <div
      className="sp-app-add"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) done();
      }}
    >
      <input
        className="sp-repo-in"
        type="search"
        autoFocus
        value={q}
        placeholder={W.anyAppSearch}
        aria-label={W.addApp}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            // Drops the search, not the dialog.
            e.preventDefault();
            e.stopPropagation();
            done();
          }
        }}
        data-super-app-add-input=""
      />
      <div className="sp-app-found">
        {apps.map((app) => (
          <button key={app.slug} type="button" className="sp-pv" onClick={() => add({ slug: app.slug, name: app.name })} data-super-app-add={app.slug}>
            <Named app={app} />
          </button>
        ))}
        {found && found.q === q && apps.length === 0 && <span className="sp-note">{W.anyAppNone}</span>}
      </div>
    </div>
  );
}
