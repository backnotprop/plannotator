/**
 * A box on a picture in the Inbox store: kept only inside the picture, in its own pixels. What would regress: a box
 * that reaches past an edge (or starts before it) saved and sent, so the agent crops outside the picture.
 */
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordInboxAttachments } from "@plannotator/shared/inbox/attachments";
import { png } from "../../tests/e2e/phone-touch";
import { startInboxServer, type InboxServer } from "./inbox";

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the store keeps a box inside the picture and refuses one past any edge", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-region-")));
  roots.push(root);
  const server = await startInboxServer({ dataDir: join(root, "data") });
  servers.push(server);
  const store = server.store;
  const project = store.ensureProject({ name: "harbor", root });
  writeFileSync(join(root, "today.png"), png(740, 420, [40, 90, 160]));
  const attachments = await recordInboxAttachments(store.dir, ["today.png"], { base: root, at: new Date().toISOString() });
  const message = store.sendMessage({ project_id: project.id, author: { kind: "agent", host: "claude-code", session: "s", name: "Claude Code" }, subject: "Dock", body: "The dock.", attachments }).message;
  const picture = message.attachments![0]!;
  const save = (id: string, box: { x: number; y: number; w: number; h: number }) =>
    store.saveAnnotation({ attachment_id: picture.id, version: "current", annotation: { id, blockId: "", startOffset: 0, endOffset: 0, type: "COMMENT", text: "Here.", originalText: "", createdA: 1, imageRegion: { v: 1, src: "today.png", sourceLine: null, box, naturalWidth: 740, naturalHeight: 420 } } });

  expect(save("whole", { x: 0, y: 0, w: 740, h: 420 }).annotation).toMatchObject({ imageRegion: { box: { x: 0, y: 0, w: 740, h: 420 } } });
  for (const [id, box] of [["left", { x: -1, y: 0, w: 10, h: 10 }], ["top", { x: 0, y: -1, w: 10, h: 10 }], ["right", { x: 731, y: 0, w: 10, h: 10 }], ["bottom", { x: 0, y: 411, w: 10, h: 10 }]] as const) {
    expect(() => save(id, box)).toThrow(/a box inside the picture/);
  }
});
