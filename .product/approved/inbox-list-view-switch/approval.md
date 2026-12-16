# One-click switching between the list's views

Approved: 2026-12-04 (owner, in the Inbox), variant C ("Both") of three design variants.

## Why
The list's views (Recent activity, Not seen, Last sent) are places a person moves between many times a session, not a
filter set once. Each switch went through the Filter menu and cost several clicks.

## What was approved
- Resting the pointer on the list header's filter icon (about 220 ms) opens a short list: All threads, Recent
  activity, Not seen (with its count), Last sent, then "More filters…", which opens the full Filter menu. A pointer
  only passing over opens nothing; the list takes no focus and closes shortly after the pointer leaves. A click on the
  icon still opens the full Filter menu.
- While any of the three views is on, the slim bar under the header holds Recent activity, Not seen (with its count)
  and Last sent as one-click buttons, with Done at the right. The one that is on uses the sidebar's current-page look.
  Beside an open thread and on a phone the names shorten to Recent / Not seen / Sent. One row, no wrapping.
- The three are one choice: picking one turns the others off; picking the one that is on goes back to the whole list.
  In the full menu their rows are ticked while on and picking one closes the menu.
- "Show last sent" is renamed "Last sent".
- Not seen is still remembered across reloads; Recent activity and Last sent still end at a reload.
- For the three views, this record replaces the earlier rules "the badge counts one per pick", "no line or chip bar
  over the list" and "the Recent activity bar is for that view only".

## Decided while building (2026-12-04)
- The bar's buttons keep room for their bold name, so a button turning on moves none of the others.
- On a desktop the filter icon's "Filter" tooltip shows from the keyboard only; a resting mouse gets the short list
  instead, so the two never show together.
- The short list never opens on a touch screen or the phone layout, nor while the full menu or another menu or dialog
  is open. Escape closes it. It never takes focus, a hover included, so typing a reply under the pointer goes on; a
  click on a row gives focus back to where it was.
- Keyboard: Tab to the icon and Enter opens the full menu as before; the bar's buttons are ordinary buttons in the tab
  order with a pressed state. No new keyboard shortcut.
- A screen reader hears the view's name as one turns on, Not seen included (never for a Not seen restored on load).
- Not seen no longer adds to the filter icon's number: a view on gives the icon its accent colour alone, and the bar
  shows which view is on; the icon's name says it ("Filter, Not seen on"). Clear filters still clears it.
- Not seen with nothing unseen is still selectable; the list shows the filter's "No threads match" with Clear filters.
- A Not seen restored from the cookie on load shows the bar: it is the way out.
- The same on every list that has the filter (Inbox, a project, machine, agent or tag in the sidebar), with other
  filter picks still applying under a view.

## Out of scope
- New settings or keyboard shortcuts.
- Escape leaving Not seen (Escape still leaves Recent activity and Last sent only, as before).
