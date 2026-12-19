/**
 * "Focused on" (NewSuperRows.tsx, for a super thread with an agent: a watch's, or the one that reads its events): the
 * source's app as it is, then the apps the person added, each a value whose menu removes it, then "Add an app", the
 * "Any app" search (connected first). Its agent is told these apps and still reaches every app the person connected.
 */
import { useEffect, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxComposioToolkit } from '@plannotator/core/inbox-types';
import { Icon } from '../icons';
import { ComposioKeyField } from './ComposioKeyRow';
import { searchComposioApps } from './composioApps';
import { useSuperDialogMachine } from './dialogState';
import { SuperMark } from './rowLook';
import { superComputerName } from './superWhere';
import { ValueMenu, type Popup, type SuperDraft } from './NewSuperRows';
import { SUPER_WORDS as W } from './words';

type App = { slug: string; name: string };

const Named = ({ app }: { app: App }) => (
  <span className="sp-app-v">
    <SuperMark source={app.slug === 'github' ? 'github' : undefined} toolkit={app.slug} name={app.name} size={14} />
    {app.name}
  </span>
);

export function FocusApps({ draft, set, labelledBy, popup }: { draft: SuperDraft; set: (change: Partial<SuperDraft>) => void; labelledBy: string; popup: Popup }) {
  const added = draft.apps ?? [];
  const source: App | null = draft.app ?? (draft.local ? null : { slug: 'github', name: 'GitHub' });
  const [adding, setAdding] = useState(false);
  // After an app is added or removed, or the search is dropped with Escape, focus goes back to "Add an app" (the
  // control that had it is gone).
  const addButton = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(0);
  useEffect(() => {
    if (refocus) addButton.current?.focus();
  }, [refocus]);
  const back = () => {
    setAdding(false);
    setRefocus((n) => n + 1);
  };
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
          <Menu.Item className="ib-pmi" label={W.removeRepo(app.name)} onClick={() => {
              set({ apps: added.filter((a) => a.slug !== app.slug) });
              back();
            }} data-super-focus-remove={app.slug}>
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
            back();
          }}
          left={() => setAdding(false)}
          escaped={back}
        />
      ) : (
        <button ref={addButton} type="button" className="sp-pv sp-quiet" onClick={() => setAdding(true)} data-super-add-app="">
          <Icon name="plus" size={12} />
          {W.addApp}
        </button>
      )}
    </div>
  );
}

/**
 * The app search: one field, and the apps whose name has its words, as values to press. Escape or leaving it drops it.
 * A press on a result keeps focus in the field: Safari focuses no button it clicks, so the field's blur would drop the
 * search before the click lands. With no apps from Composio (no key, or the saved one not working) the key's field
 * takes the search's place, and a save or Remove searches again. Another computer's key goes in at that computer.
 */
function AddApp({ taken, add, left, escaped }: { taken: readonly string[]; add: (app: App) => void; left: () => void; escaped: () => void }) {
  const machine = useSuperDialogMachine();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; apps: InboxComposioToolkit[]; code: string | null; error: string | null } | null>(null);
  // Bumped by a save or Remove in the key's field, to search again.
  const [keyed, setKeyed] = useState(0);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        searchComposioApps(9, q).then(
          (read) => live && setFound({ q, ...read }),
          () => live && setFound({ q, apps: [], code: null, error: null }),
        );
      },
      q ? 200 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, keyed]);
  const apps = (found?.apps ?? []).filter((a) => !taken.includes(a.slug)).slice(0, 6);
  const needsKey = found?.code != null;
  const again = () => setKeyed((n) => n + 1);
  return (
    <div
      className="sp-app-add"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) left();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          // Drops the search, not the dialog.
          e.preventDefault();
          e.stopPropagation();
          escaped();
        }
      }}
    >
      {needsKey && !machine ? (
        <>
          <span className="sp-note" data-super-app-needs-key="">
            {W.focusNeedsKey}
          </span>
          <ComposioKeyField problem={found.code === 'key_missing' ? null : found.error} saved={again} removed={again} cancelled={escaped} />
        </>
      ) : (
        <>
          <input
            className="sp-repo-in"
            type="search"
            autoFocus
            value={q}
            placeholder={W.anyAppSearch}
            aria-label={W.addApp}
            onChange={(e) => setQ(e.target.value)}
            data-super-app-add-input=""
          />
          <div className="sp-app-found">
            {apps.map((app) => (
              <button key={app.slug} type="button" className="sp-pv" onMouseDown={(e) => e.preventDefault()} onClick={() => add({ slug: app.slug, name: app.name })} data-super-app-add={app.slug}>
                <Named app={app} />
              </button>
            ))}
            {needsKey && machine ? (
              <span className="sp-note" data-super-key-far="">
                {W.composioKeyThere(superComputerName(machine))}
              </span>
            ) : (
              found && found.q === q && apps.length === 0 && (
                <span className="sp-note" data-super-app-none="">
                  {W.anyAppNone}
                </span>
              )
            )}
          </div>
        </>
      )}
    </div>
  );
}
