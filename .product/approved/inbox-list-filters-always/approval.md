# The list's views always shown, as quiet chips

Approved: 2026-12-18 (owner, in the Inbox).

## The owner's words
"I have a feeling these filters should be on for both lists by default, an d instead of done we have a way to toggle
all of these filters off to get whatever list (which would also be the default)". Then picked "2 · Quiet chips" from
four designed takes.

## What was approved
- The row of the list's views (Recent activity, Not seen, Last sent) is always shown at the top of the thread list, on
  Simple list and Smart groups. Nothing picked is the plain list, the default. No Done.
- The look: a slim row under the header, each view an icon, a word and its count ("Not seen 5"; the word alone at 0),
  muted with no ground at rest. Short names beside a thread and on a phone: Recent, Not seen, Sent.
- The one on has a soft ground, full ink and its own small x at its right end; the x, or pressing the chip again,
  turns it off.

## Added by the owner the same day
- "there should be an option in that drop down to allow users to hide the filter buttons that you know you know, the
  recent not seen and sent": the filter menu's last row, "Filter row", ticked while the chips show (the default),
  hides or shows them, remembered per browser as the list's view is. Hidden, the views stay in the menu and the
  funnel's hover list, and the funnel's accent colour shows a view is on.
- "I've never really used this scent [Sent] filter. So if I'm not using it, why would users, you know?": the row
  holds Recent activity and Not seen; Last sent stays in the menu and joins the row at its end only while it is on.

- "It should be new and then pipe, recent and not seen as the buttons. And new is just the newest sorting. But for
  recent and not seen, they should have tooltip hovers": the row is New | Recent · Not seen, New lit while no view
  is on, no x; each view has a one-line tooltip.
- "we could do is like sort by what needs you… It'd be recent, not seen, and needs you. But I'll leave that up to
  you": added as Needs you, the rows that wait on the person (the sidebar's and Decide's rule), with its count.

## Decided while building (2026-12-18)
- Names keep room for their bold and a count for two digits ("99+" past 99), so a pick or a count change moves no
  chip. Short words at every width, no icons (with icons the four do not fit a list beside a thread).
- Only the ground fades (opacity, 160 ms); none for a pick by keys or with reduced motion. Focus stays on the chip
  after a second press.
- On a phone each chip is a 44 px target.
- The funnel's hover list stays as it was: with the chips hidden it is the quick way to a view.

## Replaces
inbox-list-view-switch (2026-12-04): the bar shown only while a view is on, with Done.

## Pictures
.ops/keep/list-filters-always/final/v3b/ (after-*.png, after-clip5.webm, after-clip.gif) and, for before,
.ops/keep/list-filters-always/final/before-*.png.

## 2026-12-19: the row redone, not yet approved

The owner on the row above: "Something doesn't feel elegant about this.", "look at the weird padding and the way the
numbers are kinda far from each other. Also, do we need the numbers?" The same day they took every number out of the
thread header ("just opt to show no numbers").

- No number is drawn in the row. A view's tooltip leads with it ("2 threads waiting on you") and its name keeps it for a
  screen reader. This replaces "with its count" and "a count for two digits" above.
- Every item is one shape, the word alone; the one on has full ink and its bold, a hover lifts the ink part of the way,
  and nothing has a ground. The row's left edge is the rows' own. This replaces "a soft ground" above.
- Tooltips open under the row.
- A second look, quiet chips with one ground for the one on, is behind `?views=b` (`packages/inbox/viewsLook.ts`) until
  the owner picks; it is deleted before this merges.
