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

## Decided while building (2026-12-18)
- Every chip keeps the x's room at rest, and a count keeps room for two digits ("99+" past 99), so a pick, a clear or
  a count change moves no chip.
- Only the ground fades (opacity, 160 ms); none for a pick by keys or with reduced motion. Focus stays on the chip
  after the x or a second press.
- The x is named "All threads"; on a phone it and each chip are 44 px targets.
- The funnel's hover list stays as it was: with the chips hidden it is the quick way to a view.

## Replaces
inbox-list-view-switch (2026-12-04): the bar shown only while a view is on, with Done.

## Pictures
.ops/keep/list-filters-always/final/ (after-*.png, before-*.png, after-clip.webm, after-clip.gif).
