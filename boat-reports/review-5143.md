Fix first — Send can pull readers back down after they scroll up, and a late completion can skip most of a long reply.

### High — Small upward scrolls still get undone

`packages/inbox/followEnd.ts:94-104,173` and `packages/inbox/components/Thread.tsx:1853-1867`

Two paths defeat the reader's scroll.

- The scroll handler updates `last` before ignoring changes of at most one pixel. Sixty successive one-pixel steps never release the hold. In the new test at `packages/inbox/followEnd.test.ts:142`, growing the content by 120 px moves the reader from 2340 to 2520.
- A single 10 px scroll does set `away` and stop the hold. But `arrived()` then returns false, handing the arrival back to the ordinary follow logic. The scroll listener still recorded `atEndRef=true` because `atEnd` allows 24 px (`packages/inbox/seenOnSight.ts:32,134-143`). With the new first lines ending 80 px below the viewport, `followBy` returns 92 and ThreadPane scrolls down. The existing 10 px test only grows the simulated content. It never runs that arrival handler.

Accumulate movement against the last accepted position. After a reader leaves the end, suppress ordinary arrival scrolling too until they return to the end or send again. Exercise a small scroll followed by an actual agent arrival in ThreadPane.

### High — A Send with only picks or files overrides scrolling during the request

`packages/inbox/components/Thread.tsx:3013-3019,3132-3142,3284-3288`

Send accepts question picks and uploads with empty words. That path skips the initial `toEnd()`. A person can scroll up while the reply POST (3252) or attachment reload is outstanding. The completion calls `toEnd()` unconditionally for empty words, clearing even a recorded `away` and starting persistent following at the bottom (`packages/inbox/followEnd.ts:75-82,229-232`). The previous one-time completion scroll now also holds the reader there through later changes.

Start following at the press for every valid Send. Use the same cancellation-aware completion for each. Test with a delayed picks-only response and a scroll before release.

### Medium — Send completion resets a long reply or a file reading position

`packages/inbox/followEnd.ts:75-88,167-169` and `packages/inbox/components/Thread.tsx:3280-3288`

The thread refresh and attachment read can finish at different times. While `reloadFiles()` awaits the attachments request (`packages/inbox/data/queries/files.ts:17-24`), an arrival can set `first`, or opening a file can call `stopHold()` without an upward scroll (Thread.tsx:1705,1734). Neither sets `away`. The later `landed()` calls `start()`, which clears the first-message limit and reactivates a stopped hold.

The new tests at `packages/inbox/followEnd.test.ts:151,161` reproduce both sequences. Completion takes a 1500 px reply from its first line at 3000 to 3900. After the file layout adds 400 px of wrapping, completion moves the reader from 2400 to 2800.

Have completion settle the existing hold only if still active. Preserve the arrival anchor, press state and explicit cancellation.

### Low — The browser test passes when the long reply is entirely below the screen

`tests/e2e/inbox-send-lands-at-end.spec.ts:288-293`

The test checks DOM attachment and only a lower bound on the reply's top. A top 900 px below the viewport's top passes `>= -2` even in an 800 px window. Assert an upper bound near the expected landing as well, allowing the phone's 6 px inset (`packages/inbox/threadPlace.ts:67`). Also start frame sampling before Send. Lines 256-265 start it only after the working line and a 1.2 s wait, missing any initial half-scroll.

### Scope and verification

Reviewed 4682fba8c against the origin/main merge base f94688319, excluding the coordinator reply-box stack through 1ffb45e83. Checked the eight remaining files, the Inbox and testing guides, ordinary and coordinator pane wiring, the floating foot, phone offsets, wheel, touch and keyboard listeners, focus and announcements, and local and linked completion paths. Both owners use the same scroll logic. The added observers track mounted panes and direct children, with incremental changes and a press timeout. I found no new polling or scan across the thread list, or changes to theme colors or draft persistence.

Ran `bun install --frozen-lockfile` and only `bun run test:sandbox packages/inbox/followEnd.test.ts`. All six original tests passed. The three added cases failed as described. They simulate geometry and events. I did not run the compiled two-Inbox browser spec, measure 1,000 agents, or verify physical touch, keyboard, screen reader or light/dark rendering on devices.
