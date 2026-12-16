# Motion in the Inbox

React picks the state. CSS or the Web Animations API plays the frames. Keep the same element and key when a status line, timestamp or count updates. Start a new entrance only when the thing entering has changed.

- Draw the artwork once. Animate `transform` or `opacity` on a snug wrapper. For a sprite, move the strip with `steps()` inside a clipped frame, as the sidebar Tater does. For a ring, turn the whole drawing. Moving a path inside an SVG can still repaint. Avoid promoting every copy with `will-change`.
- Keep each figure’s seeded timing, phase and gestures. Pause a loop while hidden and resume it in place. For marks, reuse `watchMarkMotion` and `useCoveredMarks` in `packages/inbox/agents/motion.ts`. Intersection alone misses a pane covered by another view. Stop gesture timers too, and cancel owned animations and observers on unmount.
- Under `prefers-reduced-motion: reduce`, show a readable still state. Change the preference while the loop is running. Check that forced colors and a narrow row keep labels readable.

Run `bun run test:sandbox packages/ui/scripts/inbox-motion.test.ts packages/inbox/agents/agentMotion.test.tsx packages/inbox/agents/rexMark.test.tsx`. The CSS check follows named loops across Inbox stylesheets. Keep the name and iteration count in the same rule. The figure tests inspect the properties sent to Web Animations. The existing checklist sweep is the only known CSS repaint. Keep it until a replacement matches every frame. Give a new animation engine equivalent coverage.

**Verify in a trace.** Use the same synthetic rows, viewport, device scale and refresh rate before and after. Compare a still page, each family alone and the whole scene in Chromium and WebKit. Count paints and main-thread time per second alongside layer count and graphics memory. Block the page for 200 ms and inspect presented frames. Sample the browser from outside the page. A page timer stalls with the main thread. Pair the target with a plain rotating or sliding shape so you can tell if the entire display stalled. Repeat offscreen, under a covering view and in a hidden tab.

For visual parity, sample both versions at the same times and seed. Compare pixels at display size, including fine strokes, text edges, clipping and the loop boundary. Show both recordings side by side, slowed equally. If any pose or frame differs, keep the change out. Leave visual changes to a Claude agent and the person’s explicit approval.
