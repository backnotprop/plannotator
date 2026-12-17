# Canvas Decide (prototype, not for merge)

The Decide page as one adaptive canvas screen: a WebGL2 stage draws every surface, picture and transition; the card's words and choices are real HTML drawn into the GPU with HTML-in-Canvas (`<canvas content="drawable">`, `texElementSubImage2D`, `paint` event) where Chrome has it, and float over the stage as plain HTML everywhere else. The answer field is always real HTML.

- `index.html`: the whole prototype. `?mode=overlay` forces the plain-HTML path, `?hud` shows path and frame rate, `?record` steps time by hand for exact recordings.
- `tools/`: run on a build machine (`offload run ... -- bash tools/run.sh` from a folder holding `src/index.html`): inlines Inter, photographs every layout in both paths, records a 60 fps video frame by frame.
