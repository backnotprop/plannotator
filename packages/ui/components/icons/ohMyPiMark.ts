/**
 * Oh My Pi's own mark, in its own colours in every theme, for the mark beside an Oh My Pi agent (inbox-thread/icons.tsx):
 * the π of its favicon (can1357/oh-my-pi packages/collab-web/public/favicon.svg, the same mark as its browser extension's
 * icon), MIT, Copyright (c) 2025 Mario Zechner, 2025-2026 Can Bölük, 2026 Stencil Labs, Inc. Drawn without the favicon's
 * dark tile, as its extension icon is: the tile vanished on a dark theme and sat as a heavy block on a light one, with the
 * π small inside it. The viewBox crops the favicon's 64-unit canvas to the π plus an even margin, so it stands as tall as
 * Pi's and Codex's marks. An image, like Antigravity's, so its gradient's id stays to itself however many show on a page.
 */
export const OH_MY_PI_MARK_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="9 13 46 46"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ed4abf" /><stop offset=".5" stop-color="#9b4dff" /><stop offset="1" stop-color="#5ad8e6" /></linearGradient></defs><path fill="url(#g)" d="M14 16h36v8H40v32h-8V24h-6v22h-8V24h-4z" /></svg>';

export const OH_MY_PI_MARK_DATA_URI = `data:image/svg+xml,${encodeURIComponent(OH_MY_PI_MARK_SVG)}`;
