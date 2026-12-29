/**
 * Path-keyed annotate drafts (packages/shared/annotate-draft.ts), driven over
 * HTTP against a real annotate server. Shared by the Bun suite
 * (annotate-draft.test.ts) and the Pi mirror
 * (apps/pi-extension/server/serverAnnotate-drafts.test.ts), so both runtimes
 * answer the same scenarios.
 *
 * Every test runs under a temp PLANNOTATOR_DATA_DIR; nothing touches the
 * real ~/.plannotator.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { annotateFileDraftKey } from "../shared/annotate-draft";
import { contentHash, loadDraft, saveDraft } from "../shared/draft";

export interface DraftScenarioServer {
  url: string;
  stop: () => void;
}

export type StartDraftScenarioServer = (options: {
  markdown: string;
  filePath: string;
  mode?: "annotate" | "annotate-folder";
  folderPath?: string;
  /** Bearer token for /api/host/* (#1709); absent leaves host control off. */
  hostControlToken?: string;
}) => Promise<DraftScenarioServer>;

const HOST_TOKEN = "annotate-draft-scenarios-host-token-0123456789abcdef";

const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_ANNOTATE_HISTORY",
] as const;

const comment = (id: string, text = id) => ({
  id,
  blockId: "",
  startOffset: 0,
  endOffset: 4,
  type: "COMMENT",
  text,
  originalText: "Body",
  createdA: 1,
});

const draftBody = (generation: number, ids: string[]) => ({
  annotations: ids.map((id) => comment(id)),
  globalAttachments: [],
  draftGeneration: generation,
  ts: Date.now(),
});

const idsOf = (body: { annotations?: { id: string }[] }) => (body.annotations ?? []).map((a) => a.id);
/** A document's copy on GET: `found` on a 200, else the status. No copy is a
 *  normal `200 { found: false }`, never a 404 the browser logs as a failure. */
const copyFound = async (baseUrl: string, path: string) => {
  const res = await fetch(`${baseUrl}/api/draft/document?path=${encodeURIComponent(path)}`);
  return res.status === 200 ? ((await res.json()) as { found?: boolean }).found : res.status;
};

export function defineAnnotateDraftScenarios(runtime: string, start: StartDraftScenarioServer): void {
  describe(`${runtime} annotate drafts follow the file`, () => {
    const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
    let root = "";
    let docDir = "";
    const servers: DraftScenarioServer[] = [];

    beforeEach(() => {
      for (const key of ENV_KEYS) saved[key] = process.env[key];
      root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-annotate-draft-")));
      process.env.PLANNOTATOR_DATA_DIR = join(root, "data");
      delete process.env.PLANNOTATOR_PORT;
      process.env.PLANNOTATOR_REMOTE = "0";
      process.env.PLANNOTATOR_AI = "disabled";
      process.env.PLANNOTATOR_ANNOTATE_HISTORY = "0";
      docDir = join(root, "docs");
      mkdirSync(docDir, { recursive: true });
    });

    afterEach(() => {
      for (const server of servers.splice(0)) server.stop();
      for (const key of ENV_KEYS) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key]!;
      }
      rmSync(root, { recursive: true, force: true });
    });

    /** Write the file with this text and open it alone. */
    async function openFile(name: string, text: string, hostControlToken?: string): Promise<DraftScenarioServer> {
      const filePath = join(docDir, name);
      writeFileSync(filePath, text);
      const server = await start({ markdown: text, filePath, ...(hostControlToken ? { hostControlToken } : {}) });
      servers.push(server);
      return server;
    }

    async function openFolder(): Promise<DraftScenarioServer> {
      const server = await start({ markdown: "", filePath: docDir, mode: "annotate-folder", folderPath: docDir });
      servers.push(server);
      return server;
    }

    function close(server: DraftScenarioServer): void {
      server.stop();
      servers.splice(servers.indexOf(server), 1);
    }

    const post = (server: DraftScenarioServer, path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${server.url}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
      });

    const saveDocuments = (
      server: DraftScenarioServer,
      documents: { path: string; annotations: unknown[] }[],
      headers: Record<string, string> = {},
    ) => post(server, "/api/draft/document", { documents }, headers);

    // A reader that keeps the session's roots (#2291): a tab on this machine
    // may keep copies of documents anywhere, as /api/doc serves it them.
    const FORWARDED = { "X-Forwarded-For": "192.0.2.10" };

    test("a comment comes back after the file is edited and the review reopened", async () => {
      const first = await openFile("notes.md", "# Notes\n\nBody v1\n");
      expect((await post(first, "/api/draft", draftBody(1, ["c1"]))).ok).toBe(true);
      close(first);

      const reopened = await openFile("notes.md", "# Notes\n\nBody v2, edited by the agent\n");
      const res = await fetch(`${reopened.url}/api/draft`);
      expect(res.status).toBe(200);
      const draft = await res.json();
      expect(idsOf(draft)).toEqual(["c1"]);
      // Server bookkeeping never reaches the client.
      expect(draft).not.toHaveProperty("patchKey");
      expect(draft).not.toHaveProperty("patchKeys");
      expect(draft).not.toHaveProperty("patchChanged");
    });

    test("a page left open from another file's review on the same address neither overwrites nor clears this one's draft", async () => {
      const mine = await openFile("mine.md", "# Mine\n");
      expect((await post(mine, "/api/draft", draftBody(1, ["mine"]))).ok).toBe(true);
      const key = (await fetch(`${mine.url}/api/draft`)).headers.get("Plannotator-Draft-Key")!.split("/")[0]!;
      expect((await post(mine, "/api/draft?key=another", draftBody(9, ["another file's"]))).status).toBe(409);
      expect((await fetch(`${mine.url}/api/draft?key=another&generation=9`, { method: "DELETE" })).status).toBe(409);
      expect(JSON.stringify(await (await fetch(`${mine.url}/api/draft`)).json())).toContain("mine");
      expect((await post(mine, `/api/draft?key=${key}`, draftBody(2, ["mine", "more"]))).ok).toBe(true);
    });

    test("different files with identical text save, restore and clear their own drafts", async () => {
      const text = "# Checklist\n\nBody\n";
      const alpha = await openFile("alpha.md", text);
      const beta = await openFile("beta.md", text);
      expect((await post(alpha, "/api/draft", draftBody(1, ["alpha"]))).ok).toBe(true);
      expect((await fetch(`${beta.url}/api/draft`)).status).toBe(204);
      expect((await post(beta, "/api/draft", draftBody(2, ["beta"]))).ok).toBe(true);
      close(alpha);
      close(beta);

      symlinkSync(join(docDir, "alpha.md"), join(docDir, "alpha-alias.md"));
      const reopenedAlpha = await openFile("alpha-alias.md", text);
      const reopenedBeta = await openFile("beta.md", text);
      expect(idsOf(await (await fetch(`${reopenedAlpha.url}/api/draft`)).json())).toEqual(["alpha"]);
      expect(idsOf(await (await fetch(`${reopenedBeta.url}/api/draft`)).json())).toEqual(["beta"]);
      expect((await post(reopenedAlpha, "/api/feedback", { feedback: "x", annotations: [comment("alpha")], draftGeneration: 3 })).ok).toBe(true);
      close(reopenedAlpha);

      const settledAlpha = await openFile("alpha.md", text);
      expect((await fetch(`${settledAlpha.url}/api/draft`)).status).toBe(204);
      expect(idsOf(await (await fetch(`${reopenedBeta.url}/api/draft`)).json())).toEqual(["beta"]);
      expect((await post(reopenedBeta, "/api/draft", draftBody(3, ["beta-updated"]))).ok).toBe(true);
    });

    test("a legacy path copy restores, and its decision deletes the old text-only copy it remembers", async () => {
      const oldText = "# Legacy\n\nBody\n";
      const legacyKey = contentHash(oldText);
      const legacy = draftBody(7, ["unknown-owner"]);
      saveDraft(legacyKey, legacy);
      saveDraft(annotateFileDraftKey(join(docDir, "older.md")), {
        ...draftBody(4, ["on-older"]), patchKey: legacyKey, patchKeys: [legacyKey],
      });

      const older = await openFile("older.md", "# Legacy\n\nEdited body\n");
      expect(idsOf(await (await fetch(`${older.url}/api/draft`)).json())).toEqual(["on-older"]);
      expect((await post(older, "/api/draft", draftBody(5, ["on-older"]))).ok).toBe(true);
      expect((await post(older, "/api/feedback", { feedback: "x", annotations: [comment("on-older")], draftGeneration: 8 })).ok).toBe(true);
      close(older);

      // The sent comments are not offered again to a file with the old text.
      expect(loadDraft(legacyKey)).toBeNull();
      const matching = await openFile("matching.md", oldText);
      expect((await fetch(`${matching.url}/api/draft`)).status).toBe(204);
    });

    test("an old text-only draft with no path copy comes back for its file and moves to it", async () => {
      const text = "# Old\n\nBody\n";
      const legacyKey = contentHash(text);
      saveDraft(legacyKey, draftBody(3, ["from-old-release"]));

      const first = await openFile("old.md", text);
      expect(idsOf(await (await fetch(`${first.url}/api/draft`)).json())).toEqual(["from-old-release"]);
      expect((await post(first, "/api/draft", draftBody(4, ["from-old-release", "added"]))).ok).toBe(true);
      close(first);

      // The save moved it under the file's keys: it follows an edit, and the
      // text-only copy is gone, so no other file with that text gets it.
      expect(loadDraft(legacyKey)).toBeNull();
      const edited = await openFile("old.md", "# Old\n\nEdited body\n");
      expect(idsOf(await (await fetch(`${edited.url}/api/draft`)).json())).toEqual(["from-old-release", "added"]);
    });

    test("a text-only copy another file's path copy claims is not offered to a file with the same text", async () => {
      const text = "# Shared\n\nBody\n";
      const sharedKey = contentHash(text);
      // Saved by an earlier version: alpha's comments under the text alone,
      // and alpha's path copy naming that key as its own.
      saveDraft(sharedKey, draftBody(2, ["alpha"]));
      saveDraft(annotateFileDraftKey(join(docDir, "alpha.md")), {
        ...draftBody(2, ["alpha"]), patchKey: sharedKey, patchKeys: [sharedKey],
      });

      const beta = await openFile("beta.md", text);
      expect((await fetch(`${beta.url}/api/draft`)).status).toBe(204);
      close(beta);

      // Alpha keeps its draft and, after a save on this version, still claims the key.
      const alpha = await openFile("alpha.md", text);
      expect(idsOf(await (await fetch(`${alpha.url}/api/draft`)).json())).toEqual(["alpha"]);
      expect((await post(alpha, "/api/draft", draftBody(3, ["alpha", "alpha-2"]))).ok).toBe(true);
      close(alpha);
      expect(loadDraft(sharedKey)).not.toBeNull();
      const betaAgain = await openFile("beta.md", text);
      expect((await fetch(`${betaAgain.url}/api/draft`)).status).toBe(204);
    });

    test("the content copy wins unless the path copy is strictly newer", async () => {
      const onA = await openFile("plan.md", "# Plan\n\nText A\n");
      await post(onA, "/api/draft", draftBody(3, ["a"]));
      close(onA);
      const onB = await openFile("plan.md", "# Plan\n\nText B\n");
      await post(onB, "/api/draft", draftBody(5, ["b"]));
      close(onB);

      // Back to text A: its own copy (generation 3) is older than the path
      // copy written on B (generation 5), so the newer comments win.
      const backOnA = await openFile("plan.md", "# Plan\n\nText A\n");
      expect(idsOf(await (await fetch(`${backOnA.url}/api/draft`)).json())).toEqual(["b"]);
      await post(backOnA, "/api/draft", draftBody(6, ["a2"]));
      close(backOnA);

      // Text B's own copy is now the older one.
      const backOnB = await openFile("plan.md", "# Plan\n\nText B\n");
      expect(idsOf(await (await fetch(`${backOnB.url}/api/draft`)).json())).toEqual(["a2"]);
    });

    test("a decision clears the draft under both keys and its tombstone guards both", async () => {
      const first = await openFile("spec.md", "# Spec\n\nv1\n");
      await post(first, "/api/draft", draftBody(1, ["c1"]));
      expect((await post(first, "/api/feedback", { feedback: "fix it", annotations: [comment("c1")], draftGeneration: 2 })).ok).toBe(true);
      close(first);

      // Neither the edited file nor the unchanged one gets the submitted comments back.
      const edited = await openFile("spec.md", "# Spec\n\nv2\n");
      const missing = await fetch(`${edited.url}/api/draft`);
      expect(missing.status).toBe(204);
      expect(Number(missing.headers.get("Plannotator-Draft-Generation"))).toBeGreaterThanOrEqual(2);
      // A stale tab's save at or below the decision's generation is refused
      // and reported; a newer one lands.
      const stale = await post(edited, "/api/draft", draftBody(2, ["ghost"]));
      expect(stale.status).toBe(409);
      // The refusal names the generation to save above (the client adopts it).
      const refusal = await stale.json();
      expect(refusal.ok).toBe(false);
      expect(refusal.draftGeneration).toBeGreaterThanOrEqual(2);
      expect((await fetch(`${edited.url}/api/draft`)).status).toBe(204);
      expect((await post(edited, "/api/draft", draftBody(3, ["fresh"]))).ok).toBe(true);
      close(edited);

      const unchanged = await openFile("spec.md", "# Spec\n\nv1\n");
      expect(idsOf(await (await fetch(`${unchanged.url}/api/draft`)).json())).toEqual(["fresh"]);
    });

    test("after the decision a save is refused as decided, even above the tombstone", async () => {
      const session = await openFile("decided.md", "# Decided\n\nv1\n");
      await post(session, "/api/draft", draftBody(5, ["sent"]));
      expect((await post(session, "/api/feedback", { feedback: "x", annotations: [comment("sent")], draftGeneration: 6 })).ok).toBe(true);

      // A second tab of the same review saves at a generation the tombstone
      // would let through.
      const late = await post(session, "/api/draft", draftBody(7, ["sent"]));
      expect(late.status).toBe(409);
      expect((await late.json()).decided).toBe(true);
      close(session);

      // The sent comments do not come back, on the same text or an edited one.
      const same = await openFile("decided.md", "# Decided\n\nv1\n");
      expect((await fetch(`${same.url}/api/draft`)).status).toBe(204);
      close(same);
      const edited = await openFile("decided.md", "# Decided\n\nv2\n");
      expect((await fetch(`${edited.url}/api/draft`)).status).toBe(204);
    });

    test("an agent close keeps the draft, its path copy and document copies, and a late save completes it", async () => {
      const linked = join(docDir, "linked.md");
      writeFileSync(linked, "# Linked\n");
      const session = await openFile("kept.md", "# Kept\n\nv1\n", HOST_TOKEN);
      await post(session, "/api/draft", draftBody(3, ["kept"]));
      await saveDocuments(session, [{ path: linked, annotations: [comment("kept-linked")] }]);

      const closed = await fetch(`${session.url}/api/host/close`, {
        method: "POST",
        headers: { Authorization: `Bearer ${HOST_TOKEN}` },
      });
      expect(closed.status).toBe(200);
      // The session draft and the linked document's copy both count.
      expect(await closed.json()).toEqual({ unsentAnnotations: 2 });

      // The tab's debounced save for a comment typed just before the close
      // arrives after it, and lands: an agent close deletes nothing, so the
      // kept draft must be complete. Same for a document copy.
      expect((await post(session, "/api/draft", draftBody(4, ["kept", "typed-at-close"]))).ok).toBe(true);
      expect((await saveDocuments(session, [{ path: linked, annotations: [comment("kept-linked"), comment("linked-at-close")] }])).ok).toBe(true);
      // The closed tab's "everything removed" DELETE deletes nothing.
      await fetch(`${session.url}/api/draft?generation=11`, { method: "DELETE" });
      close(session);

      // The next session, after the agent edited the file, gets the comments back.
      const reopened = await openFile("kept.md", "# Kept\n\nv2, edited\n");
      expect(idsOf(await (await fetch(`${reopened.url}/api/draft`)).json())).toEqual(["kept", "typed-at-close"]);
      const linkedCopy = await fetch(`${reopened.url}/api/draft/document?path=${encodeURIComponent(linked)}`);
      expect(idsOf(await linkedCopy.json())).toEqual(["kept-linked", "linked-at-close"]);
    });

    test("the reviewer's Close clears the path copy too", async () => {
      const first = await openFile("close.md", "# Close\n\nv1\n");
      await post(first, "/api/draft", draftBody(1, ["c1"]));
      expect((await fetch(`${first.url}/api/exit?generation=2`, { method: "POST" })).ok).toBe(true);
      close(first);
      const reopened = await openFile("close.md", "# Close\n\nv2\n");
      expect((await fetch(`${reopened.url}/api/draft`)).status).toBe(204);
    });

    test("local-file and folder sessions advertise document copies", async () => {
      const file = await openFile("advert.md", "# Advert\n");
      expect((await (await fetch(`${file.url}/api/plan`)).json()).documentDrafts).toBe(true);
      const folder = await openFolder();
      expect((await (await fetch(`${folder.url}/api/plan`)).json()).documentDrafts).toBe(true);
    });

    test("a URL session has no path copy, but its linked documents get copies", async () => {
      const server = await start({ markdown: "# Page\n", filePath: "https://example.invalid/page" });
      servers.push(server);
      // Linked documents get copies (linked-documents.scenarios.ts covers them).
      expect((await (await fetch(`${server.url}/api/plan`)).json()).documentDrafts).toBe(true);
      // The session draft is content-keyed only: a save is never refused as stale.
      expect((await post(server, "/api/draft", draftBody(1, ["u"]))).status).toBe(200);
    });

    test("a file's comments follow it from a folder session into a session on the file alone", async () => {
      const filePath = join(docDir, "a.md");
      writeFileSync(filePath, "# A\n\nBody\n");
      const folder = await openFolder();
      const res = await saveDocuments(folder, [{ path: filePath, annotations: [comment("from-folder")] }]);
      expect(res.ok).toBe(true);
      close(folder);

      const alone = await openFile("a.md", "# A\n\nBody, edited\n");
      expect(idsOf(await (await fetch(`${alone.url}/api/draft`)).json())).toEqual(["from-folder"]);
    });

    test("a file's comments follow it from a single-file session into a folder", async () => {
      const alone = await openFile("b.md", "# B\n\nBody\n");
      await post(alone, "/api/draft", draftBody(1, ["from-file"]));
      close(alone);

      const folder = await openFolder();
      const res = await fetch(`${folder.url}/api/draft/document?path=${encodeURIComponent(join(docDir, "b.md"))}`);
      expect(res.status).toBe(200);
      expect(idsOf(await res.json())).toEqual(["from-file"]);
    });

    test("a folder decision clears the files it covered and refuses later writes", async () => {
      const covered = join(docDir, "covered.md");
      const untouched = join(docDir, "untouched.md");
      writeFileSync(covered, "# C\n");
      writeFileSync(untouched, "# U\n");

      // An earlier session left comments on a file this session never opens.
      const earlier = await openFolder();
      await saveDocuments(earlier, [{ path: untouched, annotations: [comment("keep")] }]);
      close(earlier);

      const folder = await openFolder();
      await saveDocuments(folder, [{ path: covered, annotations: [comment("sent")] }]);
      expect((await post(folder, "/api/feedback", { feedback: "x", annotations: [comment("sent")] })).ok).toBe(true);
      expect((await saveDocuments(folder, [{ path: covered, annotations: [comment("late")] }])).status).toBe(409);
      close(folder);

      const next = await openFolder();
      expect(await copyFound(next.url, covered)).toBe(false);
      const kept = await fetch(`${next.url}/api/draft/document?path=${encodeURIComponent(untouched)}`);
      expect(idsOf(await kept.json())).toEqual(["keep"]);
    });

    // A page names itself with `?client=` (one id per page load), as the
    // editor does; a reload is a new page with a new id.
    const savePageDocuments = (server: DraftScenarioServer, page: string, documents: { path: string; annotations: unknown[] }[]) =>
      post(server, `/api/draft/document?client=${page}`, { documents });
    const readPageDocument = (server: DraftScenarioServer, page: string, path: string) =>
      fetch(`${server.url}/api/draft/document?path=${encodeURIComponent(path)}&client=${page}`);
    const copyIds = async (server: DraftScenarioServer, path: string) => {
      const res = await fetch(`${server.url}/api/draft/document?path=${encodeURIComponent(path)}`);
      if (res.status !== 200) return res.status;
      const body = await res.json();
      return body.found === false ? "none" : idsOf(body);
    };
    const offeredPaths = async (server: DraftScenarioServer) => {
      const res = await fetch(`${server.url}/api/draft`);
      if (res.status !== 200) return [];
      const body = (await res.json()) as { documents?: { path: string; annotations: { id: string }[] }[] };
      return (body.documents ?? []).map((d) => [d.path, idsOf(d)]);
    };
    const threeFiles = () => {
      const files = ["alpha.md", "beta.md", "gamma.md"].map((name) => join(docDir, name));
      for (const file of files) writeFileSync(file, `# ${file}\n\nBody\n`);
      return files;
    };

    // The reported loss: a comment on each of three files, the tab reloads
    // (or crashes and is reopened), only one file is opened again, and the
    // feedback is sent. Upstream offered nothing on the reload and the send
    // then deleted the two unopened files' copies.
    test("a folder reload offers every file's comments, and sending from the new page keeps the ones it never opened", async () => {
      const [alpha, beta, gamma] = threeFiles();
      const folder = await openFolder();
      await savePageDocuments(folder, "page-1", [
        { path: alpha, annotations: [comment("on-alpha")] },
        { path: beta, annotations: [comment("on-beta")] },
        { path: gamma, annotations: [comment("on-gamma")] },
      ]);

      // The reload: the new page's session draft load offers all three.
      expect(await offeredPaths(folder)).toEqual([
        [alpha, ["on-alpha"]],
        [beta, ["on-beta"]],
        [gamma, ["on-gamma"]],
      ]);

      // The new page opens gamma alone and sends.
      expect(idsOf(await (await readPageDocument(folder, "page-2", gamma)).json())).toEqual(["on-gamma"]);
      expect((await post(folder, "/api/feedback?client=page-2", { feedback: "x", annotations: [comment("on-gamma")] })).ok).toBe(true);
      close(folder);

      // Gamma was sent and is gone; alpha and beta were never sent: their
      // copies stay, and the next session offers them again.
      const next = await openFolder();
      expect(await copyIds(next, gamma)).toBe("none");
      expect(await copyIds(next, alpha)).toEqual(["on-alpha"]);
      expect(await copyIds(next, beta)).toEqual(["on-beta"]);
      expect(await offeredPaths(next)).toEqual([
        [alpha, ["on-alpha"]],
        [beta, ["on-beta"]],
      ]);
    });

    test("a folder page that restores every file's comments and sends clears them all", async () => {
      const files = threeFiles();
      const folder = await openFolder();
      await savePageDocuments(folder, "page-1", files.map((path, i) => ({ path, annotations: [comment(`c${i}`)] })));
      // Draft Recovered's Restore reads each copy under the new page's id.
      for (const path of files) expect((await readPageDocument(folder, "page-2", path)).status).toBe(200);
      expect((await post(folder, "/api/feedback?client=page-2", { feedback: "x", annotations: [] })).ok).toBe(true);
      close(folder);

      const next = await openFolder();
      expect((await fetch(`${next.url}/api/draft`)).status).toBe(204);
      for (const path of files) {
        expect(await copyFound(next.url, path)).toBe(false);
      }
    });

    test("one tab's decision keeps the comments another tab of the same session wrote", async () => {
      const [alpha, beta] = threeFiles();
      const folder = await openFolder();
      await savePageDocuments(folder, "tab-a", [{ path: alpha, annotations: [comment("from-a")] }]);
      await savePageDocuments(folder, "tab-b", [{ path: beta, annotations: [comment("from-b")] }]);
      expect((await post(folder, "/api/feedback?client=tab-b", { feedback: "x", annotations: [comment("from-b")] })).ok).toBe(true);
      close(folder);

      const next = await openFolder();
      expect(await copyIds(next, beta)).toBe("none");
      expect(await copyIds(next, alpha)).toEqual(["from-a"]);
    });

    test("the reviewer's Close from a reloaded page keeps what an earlier page wrote", async () => {
      const [alpha, beta] = threeFiles();
      const folder = await openFolder();
      await savePageDocuments(folder, "page-1", [{ path: alpha, annotations: [comment("kept")] }]);
      await savePageDocuments(folder, "page-2", [{ path: beta, annotations: [comment("closed")] }]);
      expect((await fetch(`${folder.url}/api/exit?client=page-2`, { method: "POST" })).ok).toBe(true);
      close(folder);

      const next = await openFolder();
      expect(await copyIds(next, beta)).toBe("none");
      expect(await copyIds(next, alpha)).toEqual(["kept"]);
    });

    test("a single-file session's reload offers its linked documents' comments", async () => {
      const linked = join(docDir, "linked.md");
      writeFileSync(linked, "# Linked\n");
      const session = await openFile("root.md", "# Root\n\n[linked](linked.md)\n");
      await savePageDocuments(session, "page-1", [{ path: linked, annotations: [comment("on-linked")] }]);
      // The root itself has no comments: the offer still comes back.
      expect(await offeredPaths(session)).toEqual([[linked, ["on-linked"]]]);
      expect((await post(session, "/api/feedback?client=page-2", { feedback: "x", annotations: [] })).ok).toBe(true);
      close(session);

      // Never opened by the deciding page, so never deleted by it.
      const reopened = await openFile("root.md", "# Root\n\n[linked](linked.md)\n");
      expect(await copyIds(reopened, linked)).toEqual(["on-linked"]);
    });

    test("sending a document with no comments clears its copy", async () => {
      const filePath = join(docDir, "cleared.md");
      writeFileSync(filePath, "# Cleared\n");
      const folder = await openFolder();
      await saveDocuments(folder, [{ path: filePath, annotations: [comment("gone")] }]);
      await saveDocuments(folder, [{ path: filePath, annotations: [] }]);
      expect(await copyFound(folder.url, filePath)).toBe(false);
    });

    test("paths outside the session, and a single-file session's own file, are refused", async () => {
      const outside = join(root, "elsewhere.md");
      writeFileSync(outside, "# Elsewhere\n");
      const folder = await openFolder();
      expect((await fetch(`${folder.url}/api/draft/document?path=${encodeURIComponent(outside)}`, { headers: FORWARDED })).status).toBe(403);
      const inside = join(docDir, "inside.md");
      writeFileSync(inside, "# Inside\n");
      const res = await saveDocuments(folder, [
        { path: outside, annotations: [comment("x")] },
        { path: inside, annotations: [comment("y")] },
      ], FORWARDED);
      const body = await res.json();
      expect(body.rejected).toEqual([outside]);
      expect(body.written).toBe(1);

      const alone = await openFile("own.md", "# Own\n");
      const own = await saveDocuments(alone, [{ path: join(docDir, "own.md"), annotations: [comment("z")] }]);
      expect((await own.json()).rejected).toEqual([join(docDir, "own.md")]);
      // A symlink alias of the session's own file is the same file.
      const alias = join(docDir, "own-alias.md");
      symlinkSync(join(docDir, "own.md"), alias);
      expect((await fetch(`${alone.url}/api/draft/document?path=${encodeURIComponent(alias)}`)).status).toBe(403);
    });

    test("only existing regular files get a copy, keyed by their real path", async () => {
      const folder = await openFolder();
      const missing = join(docDir, "missing.md");
      const subdir = join(docDir, "sub");
      mkdirSync(subdir);
      expect((await fetch(`${folder.url}/api/draft/document?path=${encodeURIComponent(missing)}`)).status).toBe(400);
      expect((await fetch(`${folder.url}/api/draft/document?path=${encodeURIComponent(subdir)}`)).status).toBe(400);
      const refused = await (await saveDocuments(folder, [{ path: missing, annotations: [comment("m")] }])).json();
      expect(refused.rejected).toEqual([missing]);

      const real = join(docDir, "real.md");
      const alias = join(docDir, "alias.md");
      writeFileSync(real, "# Real\n");
      symlinkSync(real, alias);
      await saveDocuments(folder, [{ path: alias, annotations: [comment("via-alias")] }]);
      const res = await fetch(`${folder.url}/api/draft/document?path=${encodeURIComponent(real)}`);
      expect(idsOf(await res.json())).toEqual(["via-alias"]);
    });
  });
}
