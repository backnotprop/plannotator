/** The highlight worker: makes the markup of code fences (fenceMarkup.ts). Started by index.ts, built inline by Vite. */
import { createFenceMarkup, type FenceMarkupRequest } from './fenceMarkup';

const make = createFenceMarkup();

self.addEventListener('message', (event: MessageEvent<FenceMarkupRequest>) => {
  void make(event.data).then((reply) => self.postMessage(reply));
});

self.postMessage('ready');
