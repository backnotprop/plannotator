/**
 * The agent marks' face picker (FaceFan.tsx, opened from AgentMark.tsx) and where its choices sit (fanLayout.ts).
 *
 * What this catches: a pointer only passing over a mark opening the picker (or a rest on it not opening it); a click or
 * a tap not opening it, changing the face, or a second click not closing it; a choice not kept for its agent or not
 * shown on the mark; the logo of an agent with no rig (T3 Code) not counting as its mark; the picker staying open
 * after Escape or after the pointer has left the mark and the fan; the keys not opening it or not moving along its
 * arcs; a long press on a touch screen not opening it; reduced motion still moving the choices; a choice placed off the
 * window or two choices closer than a target and its gap.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server, no fetch.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fanLayout, FAN_OPTIONS } from './fanLayout';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

let reduce = false;
if (hasDom) {
  const query = (media: string) => ({ media, get matches() { return reduce && media.includes('reduce'); }, addEventListener() {}, removeEventListener() {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
}

const { AgentMark } = (hasDom ? await import('./AgentMark') : {}) as typeof import('./AgentMark');
const fan = (hasDom ? await import('./FaceFan') : {}) as typeof import('./FaceFan');
const faces = (hasDom ? await import('./agentFaces') : {}) as typeof import('./agentFaces');
const motion = (hasDom ? await import('./motion') : {}) as typeof import('./motion');

const ART = Object.fromEntries((motion.AGENT_FACES ?? []).filter((face) => face !== 'agent').map((face) => [face, `<i data-art="${face}"></i>`])) as Parameters<typeof motion.setAgentFaceArt>[0];

let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  if (!hasDom) return;
  reduce = false;
  window.localStorage.clear();
  faces.resetAgentFaces();
  motion.setAgentFaceArt(ART);
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host = null;
  document.body.innerHTML = '';
});

function mount() {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<div className="ib-sbagent"><AgentMark id="ses_1" host="claude-code" name="Invoice retries" /></div>));
  const icon = document.querySelector<HTMLButtonElement>('[data-agent-icon="ses_1"]')!;
  // happy-dom lays nothing out: the mark at the sidebar's left, half way down a 1024 × 768 window.
  icon.getBoundingClientRect = () => ({ left: 15, top: 370, width: 28, height: 28, right: 43, bottom: 398, x: 15, y: 370, toJSON: () => ({}) }) as DOMRect;
  return icon;
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}
async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await wait(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const group = () => document.querySelector<HTMLElement>('[role="radiogroup"]');
const choice = (face: string) => document.querySelector<HTMLButtonElement>(`[data-face-choice="${face}"]`);
const pointer = (el: EventTarget, type: string, at: { x?: number; y?: number; kind?: string } = {}) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerType: at.kind ?? 'mouse', clientX: at.x ?? 0, clientY: at.y ?? 0, pointerId: 1 });
  act(() => void el.dispatchEvent(event));
};
// React's onPointerEnter / onPointerLeave come from pointerover / pointerout.
const enter = (el: Element, kind = 'mouse') => pointer(el, 'pointerover', { kind, x: 29, y: 384 });
const leave = (el: Element) => {
  const event = new Event('pointerout', { bubbles: true });
  Object.assign(event, { pointerType: 'mouse', relatedTarget: document.body });
  act(() => void el.dispatchEvent(event));
};
// A pointer's click (detail 1); element.click() is a key's or a screen reader's (detail 0).
const press = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })));
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));

test.skipIf(!hasDom)('a rest of the pointer on the mark opens the picker; a pointer only passing over opens nothing', async () => {
  const icon = mount();
  enter(icon);
  await wait(120);
  leave(icon);
  await wait(fan.FAN_DWELL_MS + 100);
  expect(group()).toBeNull();
  expect(icon.getAttribute('aria-expanded')).toBe('false');
  enter(icon);
  await wait(fan.FAN_DWELL_MS - 150);
  expect(group()).toBeNull();
  await until(() => group() !== null, 'the picker');
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  // A labelled radio group: every face, the one shown checked; nothing took focus from where it was.
  expect(group()!.getAttribute('aria-label')).toBe('Icon for Invoice retries');
  const radios = [...group()!.querySelectorAll('[role="radio"]')];
  // Along the arcs: the kinds inside (the agent's own mark, Transparent, Face, "Your own…", "Sets"), then the Glass colours.
  expect(radios.map((r) => r.getAttribute('data-face-choice'))).toEqual(['agent', 'transparent', 'totman', 'own', 'sets', ...motion.AGENT_FACES.filter((f) => f.startsWith('glass') || f === 'yellow')]);
  expect(choice('agent')!.getAttribute('aria-checked')).toBe('true');
  expect(choice('agent')!.getAttribute('aria-label')).toBe('Claude Code');
  expect(choice('glass-blue')!.getAttribute('aria-label')).toBe('Blue glass');
  expect(group()!.contains(document.activeElement)).toBe(false);
});

test.skipIf(!hasDom)('the logo of an agent with no rig (T3 Code) is its mark: the pointer going onto it still rests, and a press on it is a press on the mark', async () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<div className="ib-sbagent"><AgentMark id="ses_t3" host="t3" name="Invoice retries" /></div>));
  const icon = document.querySelector<HTMLElement>('[data-agent-icon="ses_t3"]')!;
  const logo = icon.querySelector('[data-agent-mark="ses_t3"] svg')!;
  enter(icon);
  // From the mark's edge onto the logo, as a browser says it: out of one, into the other.
  const out = new Event('pointerout', { bubbles: true });
  Object.assign(out, { pointerType: 'mouse', relatedTarget: logo });
  act(() => void icon.dispatchEvent(out));
  await until(() => group() !== null, 'the picker');
  // The rest opened it: the first press on the logo keeps it, the second closes it.
  press(logo);
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  press(logo);
  expect(icon.getAttribute('aria-expanded')).toBe('false');
});

test.skipIf(!hasDom)('a choice is kept for its agent and shown on its mark, and the picker closes', async () => {
  const icon = mount();
  enter(icon);
  await until(() => group() !== null, 'the picker');
  act(() => choice('glass-blue')!.click());
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'the picker to close');
  // Kept for a reload (the paint copy; the Inbox keeps it too: agentFacesEverywhere.test.tsx).
  expect(JSON.parse(window.localStorage.getItem(faces.AGENT_FACES_PAINT_KEY)!).faces).toEqual({ ses_1: { face: 'glass-blue', sessions: [] } });
  await until(() => document.querySelector<HTMLElement>('[data-agent-mark="ses_1"]')!.dataset.face === 'glass-blue', 'the mark to show it');
  // Read back on a new draw (a reload's), and offered as the checked one.
  act(() => root!.unmount());
  document.body.innerHTML = '';
  faces.resetAgentFaces();
  const again = mount();
  await until(() => document.querySelector<HTMLElement>('[data-agent-mark="ses_1"]')!.dataset.face === 'glass-blue', 'the kept face');
  key(again, 'Enter');
  await until(() => group() !== null, 'the picker');
  expect(choice('glass-blue')!.getAttribute('aria-checked')).toBe('true');
  // Only the face shown carries the mark (the dot is drawn from aria-checked, below).
  expect([...document.querySelectorAll('[aria-checked="true"]')].map((el) => el.getAttribute('data-face-choice'))).toEqual(['glass-blue']);
});

// The owner, 2026-11-09: the faces rest on the glass, the face shown has a dot under it; no well behind a face and
// no outline ring for the shown one (the Inbox's rule: a selection is a fill or a mark, never a border).
test("the face shown is marked by a dot under it, and nothing puts a well or an outline behind a face", async () => {
  const css = await Bun.file(new URL('./agents.css', import.meta.url)).text();
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1]!.trim(), body: m[2]! }));
  const dot = rules.find((r) => r.sel.split(',').some((one) => one.trim() === '.am-fan-i[aria-checked="true"]::after'));
  expect(dot).toBeDefined();
  expect(dot!.body).toMatch(/content:\s*""/);
  expect(dot!.body).toMatch(/border-radius:\s*50%/);
  for (const r of rules.filter((x) => /\.am-fan-i\b/.test(x.sel) && !/:focus-visible|::after/.test(x.sel))) {
    expect(r.body).not.toMatch(/(^|;|\s)(outline|box-shadow)\s*:/);
    expect(r.body).not.toMatch(/(^|;|\s)border\s*:(?!\s*(0|none)\s*;)/);
    expect(r.body).not.toMatch(/(^|;|\s)background(-color)?\s*:(?!\s*none\s*;)/);
  }
});

test.skipIf(!hasDom)('Escape closes it, and so does the pointer leaving the mark and the fan (after a short grace); the way to a choice does not', async () => {
  const icon = mount();
  enter(icon);
  await until(() => group() !== null, 'the picker');
  // Escape with focus anywhere closes it, and is used up: the window's own Escape (closing a thread) skips it.
  const seen: boolean[] = [];
  const later = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
  document.addEventListener('keydown', later);
  key(document.body, 'Escape');
  document.removeEventListener('keydown', later);
  expect(seen).toEqual([true]);
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'Escape to close it');
  // The pointer still resting there (the plate gone from under it, the mark entered again without a move): it stays
  // closed; a move on the mark is a new rest.
  enter(icon);
  await wait(fan.FAN_DWELL_MS + 100);
  expect(icon.getAttribute('aria-expanded')).toBe('false');
  pointer(icon, 'pointermove', { x: 30, y: 385 });
  await until(() => icon.getAttribute('aria-expanded') === 'true', 'a move to open it again');
  key(document.body, 'Escape');
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'Escape again');
  leave(icon);
  enter(icon);
  await until(() => icon.getAttribute('aria-expanded') === 'true', 'the picker again');
  // On the way from the mark out to a choice (to its right, inside the fan's reach): it stays.
  pointer(document, 'pointermove', { x: 29 + 60, y: 384 - 20 });
  await wait(fan.FAN_GRACE_MS + 80);
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  // Out over the thread list: gone after the grace.
  pointer(document, 'pointermove', { x: 700, y: 384 });
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'the picker to close');
  // A scroll elsewhere (the list) leaves it open; the sidebar scrolling the mark away closes it.
  const list = document.createElement('div');
  document.body.append(list);
  leave(icon);
  enter(icon);
  await until(() => icon.getAttribute('aria-expanded') === 'true', 'the picker again');
  act(() => void list.dispatchEvent(new Event('scroll')));
  await wait(20);
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  act(() => void host!.dispatchEvent(new Event('scroll')));
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'a scroll of the sidebar to close it');
});

test.skipIf(!hasDom)('keyboard: Enter on the mark opens it on the face shown; the arrows move along the arcs; Enter chooses and focus comes back', async () => {
  const icon = mount();
  act(() => icon.focus());
  key(icon, 'Enter');
  await until(() => group() !== null && document.activeElement === choice('agent'), 'focus on the face shown');
  key(document.activeElement!, 'ArrowDown');
  expectFocusOn(choice('transparent'), 'Transparent');
  key(document.activeElement!, 'ArrowUp');
  key(document.activeElement!, 'ArrowUp');
  expect(document.activeElement!.getAttribute('data-face-choice')).toBe(fan.fanArcs(29, 384, 1024, 768).faces.flat().at(-1)!);
  key(document.activeElement!, 'Home');
  expectFocusOn(choice('agent'), "the agent's own mark (Home)");
  // One tab stop in the group: the focused choice.
  expect([...group()!.querySelectorAll('[tabindex="0"]')].map((el) => el.getAttribute('data-face-choice'))).toEqual(['agent']);
  act(() => choice('totman')!.focus());
  act(() => choice('totman')!.click());
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'the choice to close it');
  expect(faces.agentFaceOf('ses_1')).toBe('totman');
  await until(() => document.activeElement === icon, 'focus back on the mark');
});

// The owner, 2026-11-12: "clicking should just open the sundial too". A click never changes the face.
test.skipIf(!hasDom)('a click opens the picker and changes no face; a second click on the mark (or on the plate over it) closes it, and it stays closed while the pointer rests there', async () => {
  const icon = mount();
  act(() => faces.keepAgentFace('ses_1', 'glass-blue'));
  pointer(icon, 'pointerdown', { x: 29, y: 384 });
  press(icon);
  await until(() => group() !== null, 'a click to open it');
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  expect(faces.agentFaceOf('ses_1')).toBe('glass-blue');
  expect(choice('glass-blue')!.getAttribute('aria-checked')).toBe('true');
  // A second click on the mark itself: closed, nothing chosen.
  pointer(icon, 'pointerdown', { x: 29, y: 384 });
  press(icon);
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'a second click to close it');
  expect(faces.agentFaceOf('ses_1')).toBe('glass-blue');
  // The pointer resting and moving on the mark opens nothing again until it leaves.
  pointer(icon, 'pointermove', { x: 30, y: 385 });
  await wait(fan.FAN_DWELL_MS + 60);
  expect(icon.getAttribute('aria-expanded')).toBe('false');
  // Open again; the plate lies over the mark, so a click there (on no choice) is the mark's own second click.
  press(icon);
  await until(() => group() !== null && icon.getAttribute('aria-expanded') === 'true', 'a click to open it again');
  const plate = document.querySelector('.am-fan')!;
  act(() => void plate.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 29, clientY: 384 })));
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'a click on the plate over the mark to close it');
  expect(faces.agentFaceOf('ses_1')).toBe('glass-blue');
});

test.skipIf(!hasDom)('a click on a picker the pointer opened by resting keeps it open (the click the rest beat); the next click closes it', async () => {
  const icon = mount();
  enter(icon);
  await until(() => group() !== null, 'the picker');
  press(icon);
  await wait(40);
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  press(icon);
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'the next click to close it');
  expect(faces.agentFaceOf('ses_1')).toBe('agent');
});

test.skipIf(!hasDom)("a tap opens the finger's picker and changes no face; a long press opens it too and its lift does not close it", async () => {
  const icon = mount();
  // A touch: no hover opening, ever.
  enter(icon, 'touch');
  await wait(fan.FAN_DWELL_MS + 60);
  expect(group()).toBeNull();
  pointer(icon, 'pointerdown', { kind: 'touch', x: 29, y: 384 });
  pointer(icon, 'pointerup', { kind: 'touch', x: 29, y: 384 });
  press(icon);
  await until(() => group() !== null, 'a tap to open it');
  expect(document.querySelector('.am-fan')!.hasAttribute('data-touch')).toBe(true);
  expect(faces.agentFaceOf('ses_1')).toBe('agent');
  key(document.body, 'Escape');
  await until(() => icon.getAttribute('aria-expanded') === 'false', 'Escape to close it');
  pointer(icon, 'pointerdown', { kind: 'touch', x: 29, y: 384 });
  await until(() => icon.getAttribute('aria-expanded') === 'true', 'a long press to open it');
  pointer(icon, 'pointerup', { kind: 'touch', x: 29, y: 384 });
  press(icon);
  await wait(40);
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  expect(faces.agentFaceOf('ses_1')).toBe('agent');
});

// A slow phone's second tap landed on Ice glass while it still travelled out over the mark (a 240 ms clock had said
// the choices were in place): a press that began before they rest chooses nothing.
test.skipIf(!hasDom)('a tap that began before the choices rest chooses nothing; once they rest, a tap on one chooses it', async () => {
  const icon = mount();
  pointer(icon, 'pointerdown', { kind: 'touch', x: 29, y: 384 });
  pointer(icon, 'pointerup', { kind: 'touch', x: 29, y: 384 });
  press(icon);
  await until(() => group() !== null, 'a tap to open it');
  expect(document.querySelector('.am-fan')!.hasAttribute('data-opening')).toBe(true);
  pointer(choice('glass-ice')!, 'pointerdown', { kind: 'touch' });
  press(choice('glass-ice')!);
  await wait(40);
  expect(faces.agentFaceOf('ses_1')).toBe('agent');
  expect(icon.getAttribute('aria-expanded')).toBe('true');
  await until(() => !document.querySelector('.am-fan')!.hasAttribute('data-opening'), 'the choices to rest');
  pointer(choice('glass-ice')!, 'pointerdown', { kind: 'touch' });
  press(choice('glass-ice')!);
  await until(() => faces.agentFaceOf('ses_1') === 'glass-ice', 'the tap to choose Ice glass');
});

test.skipIf(!hasDom)('reduced motion: the choices appear in place, with no travel', async () => {
  reduce = true;
  const icon = mount();
  enter(icon);
  await until(() => group() !== null, 'the picker');
  expect(document.querySelector('.am-fan')!.hasAttribute('data-still')).toBe(true);
});

// The owner saw the row's Glass as a sharp square while the fan showed a rounded tile: the rounding was the fan's own
// CSS, the picture square. It is in the picture now, the same picture in the row and in the fan.
test.skipIf(!hasDom)("every Glass colour is the same rounded tile in the row as in the fan, the rounding in the picture itself", async () => {
  const art = await import('./faceArt');
  motion.setAgentFaceArt(art.AGENT_FACE_ART);
  const icon = mount();
  const tileOf = (src: string) => {
    expect(src.startsWith('data:image/svg+xml,')).toBe(true);
    const svg = new DOMParser().parseFromString(decodeURIComponent(src.slice('data:image/svg+xml,'.length)), 'image/svg+xml');
    const side = Number(svg.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[2]);
    // Every layer of the tile (its glass, its highlight, its rims) has round corners: nothing square shows past it.
    const layers = [...svg.querySelectorAll('rect')].filter((r) => Number(r.getAttribute('width')) > side * 0.9);
    expect(layers.length).toBeGreaterThanOrEqual(4);
    for (const r of layers) expect(Number(r.getAttribute('rx'))).toBeGreaterThanOrEqual(side * 0.15);
    return svg.querySelector('[data-tile]')!.getAttribute('rx');
  };
  const glass = motion.AGENT_FACES.filter((f): f is Exclude<typeof f, 'agent'> => f.startsWith('glass') || f === 'yellow');
  expect(glass.length).toBe(10);
  for (const face of glass) {
    act(() => faces.keepAgentFace('ses_1', face));
    await until(() => !!document.querySelector(`.am-f-${face} img.am-art`), `the row's ${face}`);
    const row = document.querySelector<HTMLImageElement>(`.am-f-${face} img.am-art`)!;
    tileOf(row.getAttribute('src')!);
    // The row's picture and the fan's are the one picture.
    expect(row.getAttribute('src')).toBe(art.AGENT_FACE_SRC[face] as string);
  }
  enter(icon);
  await until(() => !!choice('glass-blue')?.querySelector('img'), 'the fan with its pictures');
  for (const face of glass) expect(choice(face)!.querySelector('img')!.getAttribute('src')).toBe(art.AGENT_FACE_SRC[face] as string);
});

test('the fan fits the window: every choice inside it, targets a pitch apart, opening away from an edge', () => {
  const check = (cx: number, cy: number, w: number, h: number, counts: number[]) => {
    const rings = fanLayout(cx, cy, w, h, counts);
    expect(rings.map((r) => r.length)).toEqual(counts);
    const all = rings.flat();
    const pad = FAN_OPTIONS.margin + FAN_OPTIONS.item / 2 - 0.5;
    for (const s of all) {
      expect(cx + s.x).toBeGreaterThanOrEqual(pad);
      expect(cx + s.x).toBeLessThanOrEqual(w - pad);
      expect(cy + s.y).toBeGreaterThanOrEqual(pad);
      expect(cy + s.y).toBeLessThanOrEqual(h - pad);
    }
    // Within an arc, neighbours at least a target and its gap apart (28 + 4).
    for (const ring of rings) for (let i = 1; i < ring.length; i++) expect(Math.hypot(ring[i]!.x - ring[i - 1]!.x, ring[i]!.y - ring[i - 1]!.y)).toBeGreaterThanOrEqual(FAN_OPTIONS.pitch - 0.5);
    return rings;
  };
  // Mid sidebar: a half circle opening right, its ends straight above and below the mark.
  const mid = check(29, 400, 1440, 900, [3, 10]);
  expect(mid[1]![0]!.x).toBeCloseTo(0, 0);
  expect(mid[1]![0]!.y).toBeLessThan(0);
  expect(mid[1]!.at(-1)!.y).toBeGreaterThan(0);
  // Near the top and the bottom, and on a phone: turned away from the edge, nothing cut off.
  const top = check(29, 30, 1440, 900, [3, 10]);
  expect(Math.min(...top[1]!.map((s) => s.y))).toBeGreaterThan(-30);
  const bottom = check(29, 880, 1440, 900, [3, 10]);
  expect(Math.max(...bottom[1]!.map((s) => s.y))).toBeLessThan(20);
  check(29, 30, 390, 760, [3, 5, 5]);
});

test("a finger's fan has finger-sized room: neighbours on an arc 44 px apart, inside a phone's window", () => {
  if (!hasDom) return;
  for (const cy of [120, 420, 780]) {
    const { spots } = fan.fanArcs(39, cy, 390, 844, true);
    for (const ring of spots) for (let i = 1; i < ring.length; i++) expect(Math.hypot(ring[i]!.x - ring[i - 1]!.x, ring[i]!.y - ring[i - 1]!.y)).toBeGreaterThanOrEqual(43.5);
    for (const s of spots.flat()) {
      expect(39 + s.x).toBeGreaterThanOrEqual(27.5);
      expect(39 + s.x).toBeLessThanOrEqual(390 - 27.5);
      expect(cy + s.y).toBeGreaterThanOrEqual(27.5);
      expect(cy + s.y).toBeLessThanOrEqual(844 - 27.5);
    }
  }
});

test.skipIf(!hasDom)("a 44 px face (the list's Agents view) draws at 44, and its picker's plate and arcs move out with it", async () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<div className="ib-agh"><AgentMark id="ses_big" host="claude-code" name="Ops" size={44} /></div>));
  const icon = document.querySelector<HTMLButtonElement>('[data-agent-icon="ses_big"]')!;
  expect(icon.querySelector('.am')!.getAttribute('data-size')).toBe('44');
  icon.getBoundingClientRect = () => ({ left: 8, top: 362, width: 44, height: 44, right: 52, bottom: 406, x: 8, y: 362, toJSON: () => ({}) }) as DOMRect;
  pointer(icon, 'pointerdown', { x: 30, y: 384 });
  press(icon);
  await until(() => group() !== null, 'a click on the big face to open its picker');
  // The plate's hole and the dial's arcs grow by half of what the face gained over the sidebar's 28 px button.
  expect((document.querySelector<HTMLElement>('.am-fan-dial')!.style.getPropertyValue('--grow'))).toBe('8px');
  const near = (spots: { x: number; y: number }[][]) => Math.min(...spots[0]!.map((s) => Math.hypot(s.x, s.y)));
  expect(near(fan.fanArcs(30, 384, 1024, 768, false, true, false, 8).spots)).toBeGreaterThan(near(fan.fanArcs(30, 384, 1024, 768).spots) + 7);
});

test.skipIf(!hasDom)("a face in the list keeps its fan inside the list's pane: the first agent at the pane's top left spills nothing over the sidebar", async () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<div className="ib-listcol"><div className="ib-agh"><AgentMark id="ses_top" host="claude-code" name="Ops" size={44} /></div></div>));
  const pane = document.querySelector<HTMLElement>('.ib-listcol')!;
  // A 1024 × 768 window, the list's pane from x 240 to 620; the face 18 px in from its left and 72 px down.
  pane.getBoundingClientRect = () => ({ left: 240, top: 0, width: 380, height: 768, right: 620, bottom: 768, x: 240, y: 0, toJSON: () => ({}) }) as DOMRect;
  const icon = document.querySelector<HTMLButtonElement>('[data-agent-icon="ses_top"]')!;
  icon.getBoundingClientRect = () => ({ left: 258, top: 72, width: 44, height: 44, right: 302, bottom: 116, x: 258, y: 72, toJSON: () => ({}) }) as DOMRect;
  pointer(icon, 'pointerdown', { x: 280, y: 94 });
  press(icon);
  await until(() => group() !== null, 'a click on the face to open its picker');
  const spots = [...document.querySelectorAll<HTMLElement>('.am-fan-i')].map((el) => ({ x: 280 + parseFloat(el.style.getPropertyValue('--x')), y: 94 + parseFloat(el.style.getPropertyValue('--y')) }));
  expect(spots.length).toBeGreaterThan(10);
  const pad = FAN_OPTIONS.margin + FAN_OPTIONS.item / 2 - 0.5;
  for (const s of spots) {
    expect(s.x).toBeGreaterThanOrEqual(240 + pad);
    expect(s.x).toBeLessThanOrEqual(620 - pad);
    expect(s.y).toBeGreaterThanOrEqual(pad);
  }
  // No choice on the face itself.
  for (const s of spots) expect(Math.hypot(s.x - 280, s.y - 94)).toBeGreaterThan(22 + FAN_OPTIONS.item / 2);
  expectNothingStopsTheBlur();
});

/** Nothing from the fan up is clipped, filtered or masked: any of them would leave the plate's blur nothing to blur. */
function expectNothingStopsTheBlur() {
  const plate = document.querySelector<HTMLElement>('.am-fan-plate');
  expect(plate).not.toBeNull();
  for (let el: HTMLElement | null = document.querySelector<HTMLElement>('.am-fan'); el; el = el.parentElement) {
    const style = getComputedStyle(el);
    for (const prop of ['clip-path', 'filter', 'mask', 'mask-image', '-webkit-mask-image']) {
      const value = el.style.getPropertyValue(prop) || style.getPropertyValue(prop);
      expect(value === '' || value === 'none' ? '' : `${el.className} ${prop}: ${value}`).toBe('');
    }
  }
}

test.skipIf(!hasDom)("the sidebar's fan: nothing above its plate is clipped, filtered or masked while it shows", async () => {
  const icon = mount();
  pointer(icon, 'pointerdown', { x: 29, y: 384 });
  press(icon);
  await until(() => group() !== null, 'a click on the mark to open its picker');
  expectNothingStopsTheBlur();
});
