import { useId } from 'react';
import { LIST_VIEW_OPTIONS, useListView, type ListView } from '../listView';

/** What each layout is, in a line under the choices (the ⋮ menu's View says the names only). */
const WORDS: Record<ListView, string> = {
  grouped: 'Smart groups: threads placed under Stopped on you, Waiting on you, New and Quiet.',
  list: 'Simple list: one list, newest first, with the same rows and badges.',
  agents: 'Agents: each agent with its threads under it.',
  unified: 'Conversations: one row per conversation, newest first, with Unread and Needs attention filters. Unread and attention are separate, and a conversation stays until you archive it.',
};

/**
 * Settings → Rows: the Inbox's layout, the same choice as the list's ⋮ menu → View, kept the same way (per browser,
 * never on the server), so it holds across restarts and is set once on each device.
 */
export function InboxLayoutSetting() {
  const [view, setView] = useListView();
  const label = useId();
  const help = useId();
  return (
    <section className="ib-lay" data-inbox-layout="">
      <h2 id={label}>Inbox layout</h2>
      <span className="ib-seg" role="radiogroup" aria-labelledby={label} aria-describedby={help}>
        {LIST_VIEW_OPTIONS.map((option) => (
          <label key={option.value} className="ib-seg-o" data-on={view === option.value ? '' : undefined}>
            <input type="radio" name="ib-inbox-layout" value={option.value} checked={view === option.value} onChange={() => setView(option.value)} />
            {option.label}
          </label>
        ))}
      </span>
      <p id={help} className="ib-lay-help">
        {WORDS[view]}
      </p>
    </section>
  );
}
