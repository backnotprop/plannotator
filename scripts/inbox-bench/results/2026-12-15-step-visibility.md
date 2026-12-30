# The live checklist after a resize, December 15

In the [production fixture](../README.md) with 1,000 ordinary threads,
the pane stopped resizing within a second. The window still recalculated
styles about 60 times per second. A separate trace showed no further
resize callbacks or DOM changes. Pausing the current step's shimmer alone
took full-screen renderer work from 996 to 7 ms in 2.4 seconds. Resuming
took it back to 1,212 ms. After Back the same experiment gave 1,048, 232
and 1,810 ms.

Moving a mask across the text also cut the cost, but changed the weight
of the highlighted letters in Chromium and occasionally doubled them in
WebKit and Firefox. That experiment is excluded. The window keeps the
original paint and two-second timing. It pauses the animation out of
view or when the page loses focus. Step changes still arrive.

## What changed

![Chromium before and after, with loss and return of window focus](step-visibility.gif)

The recording uses the live label's CSS in an isolated fixture and the
window's visibility callback on the right. The two sides start together.
The right pauses on blur and resumes from its own position, so the phases
can differ on return. WebKit and Firefox also used this same paint path.
Tests in the compiled window check a linked step leaving and reentering
the viewport, blur, focus, reduced motion and an arriving step.

## Production pairs

On one Linux host, build main at `a173e25c26` and the change on top of it.
Run in both orders, then main first again. In a 1440 × 900 Chromium
window, open the newest thread, click the divider for full screen, then
use the full-screen Back button to show the list beside the thread.
For each click, time the first visible target plus one frame. Allow 1.2 s
to settle, then measure 2.4 s focused, dispatch window blur and measure
another 2.4 s after 200 ms, then do the same with focus. Synthetic events
keep the browser foregrounded to isolate the effect of pausing the sweep.
Check the actual animation state. All three builds with the change paused
on blur and resumed on focus.

All numbers are milliseconds, main → change. Work is Chromium renderer
task time, excluding GPU, server and battery use. The state of the
window can change how much other work happens in a real session.

| Measurement | Pair 1 | Pair 2 | Pair 3 |
|---|---:|---:|---:|
| Inbox start | 1758 → 1339 | 648 → 1027 | 687 → 1658 |
| Full screen visible | 325 → 372 | 178 → 181 | 261 → 726 |
| Full screen work, focused | 603 → 906 | 213 → 270 | 341 → 1343 |
| Full screen work, blurred | 575 → 1 | 275 → 0 | 247 → 5 |
| Full screen work, refocused | 412 → 494 | 327 → 220 | 179 → 1064 |
| Back visible | 164 → 156 | 136 → 122 | 118 → 294 |
| Back work, focused | 952 → 1005 | 758 → 605 | 665 → 1054 |
| Back work, blurred | 1187 → 187 | 863 → 71 | 764 → 245 |
| Back work, refocused | 1270 → 1032 | 1090 → 449 | 776 → 730 |
| Step visible | 108 → 124 | 81 → 57 | 58 → 107 |

The consistent saving is during blur. The focused sweep still incurs its
paint cost. Full-screen click and initial focused work were slower in all
three pairs. The third pair also differed by nearly a second at startup,
before there was a live step. The second host below repeats these checks.

## Second host after the server changes

Main at `7d8e3b0fe4` and the same change, with the candidate first in
pairs 1 and 3. The timings below again give main first in each cell.

| Measurement | Pair 1 | Pair 2 | Pair 3 |
|---|---:|---:|---:|
| Inbox start | 728 → 757 | 720 → 777 | 818 → 800 |
| Full screen visible | 196 → 209 | 212 → 227 | 227 → 207 |
| Full screen work, focused | 232 → 152 | 318 → 203 | 361 → 230 |
| Full screen work, blurred | 177 → 0 | 258 → 0 | 499 → 0 |
| Full screen work, refocused | 173 → 213 | 270 → 239 | 437 → 421 |
| Back visible | 124 → 123 | 131 → 118 | 128 → 146 |
| Back work, focused | 573 → 383 | 607 → 631 | 487 → 723 |
| Back work, blurred | 662 → 106 | 607 → 97 | 610 → 156 |
| Back work, refocused | 633 → 379 | 509 → 601 | 495 → 740 |
| Step visible | 57 → 56 | 62 → 53 | 70 → 74 |

Here the median full-screen click was 212 → 209 ms and Back was
128 → 123 ms. Focused work varied in both directions across the hosts.
Blurred work fell in every pair in both views.
