import { describe, expect, test } from "bun:test";
import { applyOps } from "./apply";
import { lineOf, thingsBox, thingsOf } from "./reading";
import { boxOf, emptyScene, type Box, type CanvasElement, type CanvasScene } from "./scene";

// What `plannotator inbox canvas --do '[… {"connect": …}]'` makes, checked as the editor (Excalidraw 0.18) reads it:
// an arrow whose points are relative to its x,y with its size their bounds, bound at both ends to the shapes (each
// listing it back), its label a text inside it centred where the editor draws it, and as drawn, one line from the
// first shape, through its words, into the second: the editor hides the arrow under its label, so a label on a short
// arrow left a stub at a corner, words off to the side and a loose head (2026-11-26 and 2026-11-29).

const agent = { by: "Agent", now: 1_000 };
type P = [number, number];

/** The editor's line through an arrow's points: rough.js's curve (Catmull-Rom, ends repeated) when rounded with three or more, else straight. */
function drawn(arrow: CanvasElement): P[] {
  const p = arrow.points!.map(([x, y]) => [arrow.x + x!, arrow.y + y!] as P);
  const out: P[] = [p[0]!];
  const at = (i: number) => p[Math.max(0, Math.min(p.length - 1, i))]!;
  for (let i = 0; i + 1 < p.length; i++) {
    const [a, b] = [at(i), at(i + 1)];
    for (let s = 1; s <= 200; s++) {
      const t = s / 200;
      if (p.length < 3 || !arrow.roundness) {
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        continue;
      }
      const [before, after] = [at(i - 1), at(i + 2)];
      const c1 = [a[0] + (b[0] - before[0]) / 6, a[1] + (b[1] - before[1]) / 6];
      const c2 = [b[0] - (after[0] - a[0]) / 6, b[1] - (after[1] - a[1]) / 6];
      const u = 1 - t;
      out.push([0, 1].map((k) => u * u * u * a[k]! + 3 * u * u * t * c1[k]! + 3 * u * t * t * c2[k]! + t * t * t * b[k]!) as P);
    }
  }
  return out;
}

/** Where the editor centres an arrow's label: its middle point, or the middle of its middle stretch. */
function labelSpot(arrow: CanvasElement): P {
  const p = arrow.points!;
  const g = (i: number): P => [arrow.x + p[i]![0]!, arrow.y + p[i]![1]!];
  if (p.length % 2 === 1) return g(Math.floor(p.length / 2));
  const [a, b] = [g(p.length / 2 - 1), g(p.length / 2)];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

const inside = (b: Box, [x, y]: P, grow = 0) => x > b.x - grow && x < b.x + b.w + grow && y > b.y - grow && y < b.y + b.h + grow;
/** How far a point is from a box's outline grown by `gap`. */
function offOutline(b: Box, [x, y]: P, gap: number): number {
  const [l, r, t, bt] = [b.x - gap, b.x + b.w + gap, b.y - gap, b.y + b.h + gap];
  const dx = Math.max(l - x, 0, x - r);
  const dy = Math.max(t - y, 0, y - bt);
  if (dx > 0 || dy > 0) return Math.hypot(dx, dy);
  return Math.min(x - l, r - x, y - t, bt - y);
}

/** The drawn length before the line first goes under the label's cleared box, and after it last comes out. */
function legs(arrow: CanvasElement, label: CanvasElement): [number, number] {
  const pad = 5; // Excalidraw BOUND_TEXT_PADDING: the editor clears the label's box and this much around it
  const mask = { x: label.x - pad, y: label.y - pad, w: label.width + pad * 2, h: label.height + pad * 2 };
  const lead = (path: P[]) => {
    let n = 0;
    for (let i = 1; i < path.length; i++) {
      if (inside(mask, [(path[i - 1]![0] + path[i]![0]) / 2, (path[i - 1]![1] + path[i]![1]) / 2])) return n;
      n += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]);
    }
    return n;
  };
  const path = drawn(arrow);
  return [lead(path), lead([...path].reverse())];
}

/** Everything the editor needs of one connection, checked; answers the arrow, its two shapes and its label. */
function checkConnection(scene: CanvasScene, fromWords: string, toWords: string, words?: string) {
  const els = scene.elements.filter((e) => !e.isDeleted);
  const shapeOf = (w: string) => {
    const text = els.find((e) => e.type === "text" && e.originalText === w && e.containerId)!;
    return els.find((e) => e.id === text.containerId)!;
  };
  const from = shapeOf(fromWords);
  const to = shapeOf(toWords);
  const arrow = els.find((e) => e.type === "arrow" && e.startBinding?.elementId === from.id && e.endBinding?.elementId === to.id)!;
  expect(arrow).toBeDefined();
  // Points relative to x,y, starting at 0,0; the size is their bounds; every number a number.
  const p = arrow.points!;
  expect(p[0]).toEqual([0, 0]);
  for (const n of [arrow.x, arrow.y, arrow.width, arrow.height, ...p.flat()]) expect(Number.isFinite(n)).toBe(true);
  const xs = p.map((q) => q[0]!), ys = p.map((q) => q[1]!);
  expect(arrow.width).toBe(Math.max(...xs) - Math.min(...xs));
  expect(arrow.height).toBe(Math.max(...ys) - Math.min(...ys));
  // Bound both ends, each shape listing the arrow back, and no label holding it.
  for (const [binding, shape] of [[arrow.startBinding!, from], [arrow.endBinding!, to]] as const) {
    expect(Math.abs(binding.focus ?? NaN)).toBeLessThanOrEqual(1);
    expect(binding.gap).toBeGreaterThan(0);
    expect(shape.type).not.toBe("text");
    expect(shape.boundElements).toContainEqual({ id: arrow.id, type: "arrow" });
  }
  expect(els.filter((e) => e.boundElements?.some((b) => b.id === arrow.id)).map((e) => e.id).sort()).toEqual([from.id, to.id].sort());
  // The ends lie on the two outlines, at the binding's gap, on the side that faces the other shape.
  const [fb, tb] = [boxOf(from), boxOf(to)];
  const start: P = [arrow.x, arrow.y];
  const end: P = [arrow.x + p[p.length - 1]![0]!, arrow.y + p[p.length - 1]![1]!];
  expect(offOutline(fb, start, arrow.startBinding!.gap ?? NaN)).toBeLessThan(1.5);
  expect(offOutline(tb, end, arrow.endBinding!.gap ?? NaN)).toBeLessThan(1.5);
  const c = (b: Box): P => [b.x + b.w / 2, b.y + b.h / 2];
  const toward = (b: Box, q: P, other: Box) => (q[0] - c(b)[0]) * (c(other)[0] - c(b)[0]) + (q[1] - c(b)[1]) * (c(other)[1] - c(b)[1]);
  expect(toward(fb, start, tb)).toBeGreaterThan(0);
  expect(toward(tb, end, fb)).toBeGreaterThan(0);
  // As drawn, the line never runs through either shape.
  for (const q of drawn(arrow).slice(1, -1)) for (const b of [fb, tb]) expect(inside(b, q)).toBe(false);
  // No text lies over the line as drawn (the editor would hide it there), but a label the arrow holds, checked below.
  for (const t of els.filter((e) => e.type === "text" && e.containerId !== arrow.id)) {
    for (const q of drawn(arrow)) expect(inside(boxOf(t), q, 5)).toBe(false);
  }
  // A read of the board names the connection by its words, and lists them as no thing of their own.
  const thing = thingsOf(scene).find((t) => t.kind === "arrow" && t.elementIds[0] === arrow.id)!;
  expect(thing.words).toBe(words ?? "");
  expect(lineOf(thing, scene, thingsOf(scene))).toContain(words ? JSON.stringify(words) : "->");
  if (words) expect(thingsOf(scene).filter((t) => t.words === words).map((t) => t.kind)).toEqual(["arrow"]);
  if (!words) return { arrow, from, to, label: undefined, beside: false };
  const held = els.find((e) => e.type === "text" && e.containerId === arrow.id);
  const apart = els.find((e) => e.type === "text" && !e.containerId && e.customData?.labelOf === arrow.id);
  // One label, in one of two forms.
  expect([held, apart].filter(Boolean)).toHaveLength(1);
  if (apart) {
    // Beside a short arrow: the arrow is one straight line, its words a text of their own by its middle, grouped with
    // it, on no shape and off its line, and not held by it (the editor would hide the arrow under them).
    const label = apart;
    expect(label.originalText).toBe(words);
    expect(thing.elementIds).toEqual([arrow.id, label.id]);
    expect(p).toHaveLength(2);
    expect(arrow.boundElements ?? []).not.toContainEqual({ id: label.id, type: "text" });
    expect(label.groupIds?.[0]).toBeTruthy();
    expect(arrow.groupIds).toContain(label.groupIds![0]!);
    const lb = boxOf(label);
    for (const shape of els.filter((e) => e.type === "rectangle" || e.type === "ellipse" || e.type === "diamond")) {
      const b = boxOf(shape);
      expect(lb.x + lb.w <= b.x - 2 || lb.x >= b.x + b.w + 2 || lb.y + lb.h <= b.y - 2 || lb.y >= b.y + b.h + 2).toBe(true);
    }
    for (const q of drawn(arrow)) expect(inside(lb, q, 2)).toBe(false);
    const mid: P = [arrow.x + p[1]![0]! / 2, arrow.y + p[1]![1]! / 2];
    // Near it: just clear of the taller of two things side by side (64 for a note of 120 beside a box), not off by the far side.
    expect(offOutline(lb, mid, 0)).toBeLessThanOrEqual(72);
    return { arrow, from, to, label, beside: true };
  }
  // The label is a text inside the arrow, listed by it, centred where the editor draws it, on no shape.
  const label = held!;
  expect(label.originalText).toBe(words);
  expect(arrow.boundElements).toContainEqual({ id: label.id, type: "text" });
  const [mx, my] = labelSpot(arrow);
  expect(Math.abs(label.x + label.width / 2 - mx)).toBeLessThanOrEqual(1);
  expect(Math.abs(label.y + label.height / 2 - my)).toBeLessThanOrEqual(1);
  for (const shape of els.filter((e) => e.type === "rectangle" || e.type === "ellipse" || e.type === "diamond")) {
    const b = boxOf(shape);
    expect(label.x + label.width < b.x || label.x > b.x + b.w || label.y + label.height < b.y || label.y > b.y + b.h).toBe(true);
  }
  // One arrow through its words: a real stretch of line out of the first shape before them, and into the second after.
  const [lead, tail] = legs(arrow, label);
  expect(Math.round(Math.min(lead, tail))).toBeGreaterThanOrEqual(60);
  return { arrow, from, to, label, beside: false };
}

const CLOSE = new Set(["right, close", "left, close", "above, close", "below, close"]);

describe("an agent's connection, as the editor draws it", () => {
  test("a note placed below a box and connected with a label: one arrow from the box, through its words, into the note", () => {
    // The 2026-11-29 board: a person's "Client" box, then an agent's note below it and a labelled connection.
    const made = applyOps(emptyScene(), [
      { add: "box", text: "Client", at: [-230, -143], size: [220, 120] },
      { add: "note", text: "Idempotency key per checkout", below: "Client" },
      { connect: "Client", to: "Idempotency key per checkout", label: "sends key" },
    ], agent);
    expect(made.ok).toBe(true);
    const { arrow, beside } = checkConnection(made.scene, "Client", "Idempotency key per checkout", "sends key");
    // One short straight arrow down through the gap, from the box's bottom to the note's top, its words beside it.
    expect(beside).toBe(true);
    const client = boxOf(made.scene.elements.find((e) => e.type === "rectangle")!);
    expect(arrow.y).toBeGreaterThan(client.y + client.h);
    expect(arrow.points![1]![1]).toBeGreaterThan(0);
  });

  test("the four connections of the 2026-11-29 board: the close two straight with words beside, the far two as before", () => {
    let scene = emptyScene();
    for (const ops of [
      [{ add: "box", text: "Client", at: [0, 0], size: [220, 120] }, { add: "note", text: "Idempotency key per checkout", below: "Client" }, { connect: "Client", to: "Idempotency key per checkout", label: "sends key" }],
      [{ add: "box", text: "Checkout", at: [1000, 0] }, { add: "box", text: "Payments API", rightOf: "Checkout" }, { connect: "Checkout", to: "Payments API", label: "charges card" }],
      [{ add: "box", text: "Order worker", at: [0, 700] }, { add: "box", text: "Inventory", at: [-320, 480] }, { connect: "Order worker", to: "Inventory", label: "reserves stock" }],
      [{ add: "box", text: "Retry queue", at: [1000, 700] }, { add: "box", text: "Dead letters", at: [1700, 1200] }, { connect: "Retry queue", to: "Dead letters", label: "after 5 tries" }],
    ]) {
      const made = applyOps(scene, ops, agent);
      expect(made.ok).toBe(true);
      scene = made.scene;
    }
    expect(checkConnection(scene, "Client", "Idempotency key per checkout", "sends key").beside).toBe(true);
    expect(checkConnection(scene, "Checkout", "Payments API", "charges card").beside).toBe(true);
    // Far apart: the straight arrow with its label on its middle, the same points as before.
    const far = (a: string, b: string, words: string) => {
      const { arrow, beside } = checkConnection(scene, a, b, words);
      expect(beside).toBe(false);
      return arrow.points!.map(([x, y]) => [arrow.x + x!, arrow.y + y!]);
    };
    expect(far("Order worker", "Inventory", "reserves stock")).toEqual([[37, 694], [-185, 550]]);
    expect(far("Retry queue", "Dead letters", "after 5 tries")).toEqual([[1143, 770], [1742, 1194]]);
  });

  test("new words on a close connection change its one label in place; removing it removes both", () => {
    let scene = applyOps(emptyScene(), [
      { add: "box", text: "Checkout", at: [0, 0] },
      { add: "box", text: "Payments API", rightOf: "Checkout" },
      { connect: "Checkout", to: "Payments API", label: "charges card" },
    ], agent).scene;
    const first = checkConnection(scene, "Checkout", "Payments API", "charges card");
    expect(first.beside).toBe(true);
    for (const [name, words] of [["charges card", "charges the card once, with its idempotency key"], [first.arrow.id.slice(0, 8), "pays"]]) {
      const made = applyOps(scene, [{ set: name, text: words }], agent);
      expect(made.ok).toBe(true);
      scene = made.scene;
      const now = checkConnection(scene, "Checkout", "Payments API", words);
      expect(now.arrow.id).toBe(first.arrow.id);
      expect(now.label!.id).toBe(first.label!.id);
      expect(scene.elements.filter((e) => e.type === "text" && !e.isDeleted && (e.containerId === now.arrow.id || e.customData?.labelOf === now.arrow.id))).toHaveLength(1);
    }
    const gone = applyOps(scene, [{ remove: "pays" }], agent);
    expect(gone.ok).toBe(true);
    for (const id of [first.arrow.id, first.label!.id]) expect(gone.scene.elements.find((e) => e.id === id)?.isDeleted).toBe(true);
    expect(thingsOf(gone.scene).map((t) => t.kind).sort()).toEqual(["box", "box"]);
  });

  test("a close connection whose ends move apart gets its label back on it, and beside it again when they come close", () => {
    let scene = applyOps(emptyScene(), [
      { add: "box", text: "Client", at: [0, 0] },
      { add: "box", text: "Payments", below: "Client" },
      { connect: "Client", to: "Payments", label: "sends key" },
    ], agent).scene;
    const start = checkConnection(scene, "Client", "Payments", "sends key");
    expect(start.beside).toBe(true);
    for (const [move, beside] of [[{ move: "Payments", at: [0, 600] }, false], [{ move: "Payments", rightOf: "Client" }, true]] as const) {
      const made = applyOps(scene, [move], agent);
      expect(made.ok).toBe(true);
      scene = made.scene;
      const now = checkConnection(scene, "Client", "Payments", "sends key");
      expect(now.beside).toBe(beside);
      expect(now.label!.id).toBe(start.label!.id);
      // Held again, it is in no group of the label's; beside again, it shares one.
      if (!beside) expect(now.arrow.groupIds ?? []).toEqual([]);
    }
  });

  const cases: [string, Record<string, unknown>][] = [
    ["right, close", { rightOf: "Client" }],
    ["left, close", { leftOf: "Client" }],
    ["above, close", { above: "Client" }],
    ["below, close", { below: "Client" }],
    ["right, with room", { at: [520, 10] }],
    ["above and to the left", { at: [-300, -220] }],
    ["far off on a diagonal", { at: [700, 500] }],
  ];
  for (const [name, place] of cases) {
    for (const words of ["sends key", "retries with a fresh idempotency key", undefined]) {
      test(`${name}, ${words ? `labelled "${words}"` : "no label"}`, () => {
        const made = applyOps(emptyScene(), [
          { add: "box", text: "Client", at: [0, 0] },
          { add: "box", text: "Payments", ...place },
          { connect: "Client", to: "Payments", ...(words ? { label: words } : {}) },
        ], agent);
        expect(made.ok).toBe(true);
        const { arrow, beside } = checkConnection(made.scene, "Client", "Payments", words);
        // Without words, an arrow is the straight line between the two, as before.
        if (!words) expect(arrow.points).toHaveLength(2);
        // Two close things: too short to carry words on it, so they go beside it. Far off, short words go on it.
        if (words && CLOSE.has(name)) expect(beside).toBe(true);
        if (words === "sends key" && !CLOSE.has(name)) expect(beside).toBe(false);
      });
    }
  }

  test("a connection still holds after either end is moved: it follows, bound and labelled as before", () => {
    let scene = applyOps(emptyScene(), [
      { add: "box", text: "Client", at: [0, 0] },
      { add: "note", text: "Idempotency key per checkout", below: "Client" },
      { connect: "Client", to: "Idempotency key per checkout", label: "sends key" },
    ], agent).scene;
    for (const move of [{ move: "Idempotency key per checkout", at: [600, 300] }, { move: "Client", at: [-500, 400] }, { move: "Idempotency key per checkout", rightOf: "Client" }]) {
      const made = applyOps(scene, [move], agent);
      expect(made.ok).toBe(true);
      scene = made.scene;
      checkConnection(scene, "Client", "Idempotency key per checkout", "sends key");
    }
  });

  test("two things that overlap still get an arrow the editor can bind; a thing joined to itself is refused", () => {
    const made = applyOps(emptyScene(), [
      { add: "box", text: "Client", at: [0, 0], size: [300, 200] },
      { add: "box", text: "Inner", at: [200, 150] },
      { connect: "Client", to: "Inner", label: "holds" },
    ], agent);
    expect(made.ok).toBe(true);
    const arrow = made.scene.elements.find((e) => e.type === "arrow")!;
    const xs = arrow.points!.map((q) => q[0]!), ys = arrow.points!.map((q) => q[1]!);
    expect(arrow.width).toBe(Math.max(...xs) - Math.min(...xs));
    expect(arrow.height).toBe(Math.max(...ys) - Math.min(...ys));
    // Too short to hold its words: they stand beside it, and a read still gives them as the arrow's.
    const label = made.scene.elements.find((e) => e.customData?.labelOf === arrow.id)!;
    expect(label.originalText).toBe("holds");
    expect(thingsOf(made.scene).find((t) => t.kind === "arrow")?.words).toBe("holds");
    const self = applyOps(made.scene, [{ connect: "Client", to: "Client" }], agent);
    expect(self.ok).toBe(false);
  });

  test("an arrow binds to a person's box, not to its label, whichever the board lists first", () => {
    // A person's box whose label the editor stored before the box.
    const scene: CanvasScene = {
      ...emptyScene(),
      elements: [
        { id: "labelA01", type: "text", x: 40, y: 40, width: 60, height: 25, text: "Client", originalText: "Client", containerId: "shapeA01", version: 1, versionNonce: 1 },
        { id: "shapeA01", type: "rectangle", x: 0, y: 0, width: 220, height: 120, boundElements: [{ id: "labelA01", type: "text" }], version: 1, versionNonce: 1 },
        { id: "shapeB01", type: "rectangle", x: 600, y: 0, width: 220, height: 120, boundElements: [{ id: "labelB01", type: "text" }], version: 1, versionNonce: 1 },
        { id: "labelB01", type: "text", x: 640, y: 40, width: 60, height: 25, text: "Server", originalText: "Server", containerId: "shapeB01", version: 1, versionNonce: 1 },
      ],
    };
    const made = applyOps(scene, [{ connect: "Client", to: "Server" }], agent);
    expect(made.ok).toBe(true);
    const arrow = made.scene.elements.find((e) => e.type === "arrow")!;
    expect(arrow.startBinding?.elementId).toBe("shapeA01");
  });
});

/** Two close boxes joined with words beside the arrow: the board, its arrow and the text beside it. */
function closePair() {
  const scene = applyOps(emptyScene(), [
    { add: "box", text: "Checkout", at: [0, 0] },
    { add: "box", text: "Payments API", rightOf: "Checkout" },
    { connect: "Checkout", to: "Payments API", label: "charges card" },
  ], agent).scene;
  const { arrow, label, beside } = checkConnection(scene, "Checkout", "Payments API", "charges card");
  expect(beside).toBe(true);
  return { scene, arrow, label: label! };
}

const copy = (scene: CanvasScene): CanvasScene => JSON.parse(JSON.stringify(scene));
const liveLabels = (scene: CanvasScene, arrowId: string) => scene.elements.filter((e) => !e.isDeleted && e.type === "text" && (e.containerId === arrowId || e.customData?.labelOf === arrowId));

describe("words beside an arrow, after the person's own edits", () => {
  test("the person gives the arrow a label of its own: it reads with theirs; the agent's new words then leave one label, read as the agent's", () => {
    for (const change of ["set", "move"] as const) {
      const { scene: start, arrow } = closePair();
      const scene = copy(start);
      // A double-click on the arrow: the editor adds a text it holds, in the arrow's groups, and the arrow lists it.
      const theArrow = scene.elements.find((e) => e.id === arrow.id)!;
      scene.elements.push({ id: "personLbl", type: "text", x: theArrow.x, y: theArrow.y - 12, width: 90, height: 25, text: "bills once", originalText: "bills once", containerId: arrow.id, groupIds: [...(theArrow.groupIds ?? [])], version: 1, versionNonce: 1 });
      theArrow.boundElements = [...(theArrow.boundElements ?? []), { id: "personLbl", type: "text" }];
      expect(thingsOf(scene).find((t) => t.kind === "arrow")?.words).toBe("bills once");
      const op = change === "set" ? { set: arrow.id.slice(0, 8), text: "charges the card once" } : { move: "Payments API", rightOf: "Checkout" };
      const made = applyOps(scene, [op], agent);
      expect(made.ok).toBe(true);
      const words = change === "set" ? "charges the card once" : "bills once";
      expect([change, liveLabels(made.scene, arrow.id).length]).toEqual([change, 1]);
      checkConnection(made.scene, "Checkout", "Payments API", words);
    }
  });

  test("a pasted copy of the arrow and its words is not the original's label: not folded into it, moved or removed with it", () => {
    const { scene: start, arrow, label } = closePair();
    // The editor's paste: new ids and new group ids, `customData` kept (so the copy still names the first arrow).
    const paste = (scene: CanvasScene) => {
      const out = copy(scene);
      const a = out.elements.find((e) => e.id === arrow.id)!;
      const t = out.elements.find((e) => e.id === label.id)!;
      out.elements.push(
        { ...a, id: "pastedArw", y: a.y + 500, groupIds: ["gPasted1"], startBinding: null, endBinding: null, boundElements: null },
        { ...t, id: "pastedTxt", y: t.y + 500, groupIds: ["gPasted1"] },
      );
      return out;
    };
    const pasted = paste(start);
    expect(thingsOf(pasted).filter((t) => t.words === "charges card").map((t) => t.kind).sort()).toEqual(["arrow", "text"]);
    // The person deletes the original's words: the copy does not become the original's label.
    const bare = copy(pasted);
    bare.elements.find((e) => e.id === label.id)!.isDeleted = true;
    expect(thingsOf(bare).find((t) => t.elementIds[0] === arrow.id)?.words).toBe("");
    // The agent's change to the original: the copy stays where the person pasted it, and is not removed with it.
    const pastedText = pasted.elements.find((e) => e.id === "pastedTxt")!;
    for (const op of [{ move: "Payments API", at: [0, 600] }, { set: arrow.id.slice(0, 8), text: "pays" }, { remove: arrow.id.slice(0, 8) }]) {
      const made = applyOps(bare, [op], agent);
      expect(made.ok).toBe(true);
      const now = made.scene.elements.find((e) => e.id === "pastedTxt")!;
      expect([JSON.stringify(op), !!now.isDeleted, now.x, now.y, now.originalText]).toEqual([JSON.stringify(op), false, pastedText.x, pastedText.y, "charges card"]);
    }
    const removed = applyOps(pasted, [{ remove: arrow.id.slice(0, 8) }], agent);
    expect(removed.scene.elements.find((e) => e.id === label.id)?.isDeleted).toBe(true);
    expect(removed.scene.elements.find((e) => e.id === "pastedTxt")?.isDeleted).toBeFalsy();
  });

  test("a picture of the arrow, or of the whole board, holds the words beside it", () => {
    const { scene, arrow, label } = closePair();
    const things = thingsOf(scene);
    const lb = boxOf(label);
    const holds = (b: Box) => b.x <= lb.x && b.y <= lb.y && b.x + b.w >= lb.x + lb.w && b.y + b.h >= lb.y + lb.h;
    expect(holds(thingsBox(scene, things.filter((t) => t.elementIds[0] === arrow.id)))).toBe(true);
    // The words above two boxes side by side lie past the top of both: the whole board's box reaches them too.
    expect(lb.y).toBeLessThan(Math.min(...things.filter((t) => t.kind === "box").map((t) => t.box.y)));
    expect(holds(thingsBox(scene, things))).toBe(true);
  });
});

describe("a connection on a crowded board", () => {
  // The limits guard the route budget (apply.ts ROUTE_BUDGET), not the machine: made in about 0.3 s, and 15 s with no
  // budget (one arrow; 20 took 4 to 6 min), measured on one machine on 2026-12-18. Ten times the time leaves a busy lane room.
  test("the search for room for its words stops in time: a labelled arrow on a board of 900 boxes is made within 3 s", () => {
    let scene = applyOps(emptyScene(), [
      { add: "box", text: "Gateway", at: [0, 0] },
      { add: "box", text: "Ledger", at: [2000, 0] },
    ], agent).scene;
    // A wall between the two that every bow around the middle runs into, so no spot is ever found, and 900 boxes
    // elsewhere on the board that every piece of every bow is checked against.
    const crowd: CanvasElement[] = [{ id: "wall0001", type: "rectangle", x: 1060, y: -1500, width: 20, height: 3000, version: 1, versionNonce: 1 }];
    for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) crowd.push({ id: `crowd${String(i * 30 + j).padStart(4, "0")}`, type: "rectangle", x: 6000 + i * 110, y: j * 75, width: 24, height: 18, version: 1, versionNonce: 1 });
    scene = { ...scene, elements: [...scene.elements, ...crowd] };
    const started = performance.now();
    const made = applyOps(scene, [{ connect: "Gateway", to: "Ledger", label: "settles every night" }], agent);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(made.ok).toBe(true);
    expect(thingsOf(made.scene).find((t) => t.kind === "arrow")?.words).toBe("settles every night");
  }, 20_000);

  test("the search has one budget for the whole --do: 20 labelled arrows on a board of 900 boxes are made within 5 s, each with its words", () => {
    const names = "ABCDEFGHIJKLMNOPQRST".split("");
    let scene = applyOps(emptyScene(), names.flatMap((n, i) => [
      { add: "box", text: `Gateway ${n}`, at: [0, i * 300] },
      { add: "box", text: `Ledger ${n}`, at: [2000, i * 300] },
    ]), agent).scene;
    // One wall between every pair, so no bow is ever clear, and 900 boxes elsewhere that every piece is checked against.
    const crowd: CanvasElement[] = [{ id: "wall0001", type: "rectangle", x: 1060, y: -1500, width: 20, height: 9000, version: 1, versionNonce: 1 }];
    for (let i = 0; i < 30; i++) for (let j = 0; j < 30; j++) crowd.push({ id: `crowd${String(i * 30 + j).padStart(4, "0")}`, type: "rectangle", x: 6000 + i * 110, y: j * 75, width: 24, height: 18, version: 1, versionNonce: 1 });
    scene = { ...scene, elements: [...scene.elements, ...crowd] };
    const started = performance.now();
    const made = applyOps(scene, names.map((n) => ({ connect: `Gateway ${n}`, to: `Ledger ${n}`, label: `settles ${n} nightly` })), agent);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(made.ok).toBe(true);
    // Past the budget an arrow keeps straight with its words beside it: still each arrow's words.
    const words = thingsOf(made.scene).filter((t) => t.kind === "arrow").map((t) => t.words).sort();
    expect(words).toEqual(names.map((n) => `settles ${n} nightly`));
  }, 20_000);
});
