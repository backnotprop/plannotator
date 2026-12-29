/**
 * The threads a person opens, added on top of a seeded world (../seed.ts): one of each kind, the newest in the list, so
 * each is on screen when the window opens. `heavy` is as big as a real one that was slow to open (3.6 MB in one read).
 */
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { InboxAuthor } from "../../../packages/core/inbox-types";
import { recordInboxAttachments } from "../../../packages/shared/inbox/attachments";
import { captureInboxInlineImages } from "../../../packages/shared/inbox/inline-images";
import { InboxStore } from "../../../packages/shared/inbox/store";
import { png } from "../../../tests/e2e/phone-touch";
import type { PerfManifest } from "../seed";

export const KINDS = ["short", "long", "heavy", "code", "pictures", "files", "questions", "coordinator", "spare1", "spare2", "spare3", "spare4", "spare5", "spare6", "open100", "open300", "open1000", "talk"] as const;
export type Kind = (typeof KINDS)[number];
export type Threads = Record<Kind, string>;

const repo = resolve(import.meta.dir, "../../..");
const WORDS = "the retry queue drains once the worker holds its lease and the index follows the cursor so a deploy never waits for the cache while the export still reads the old schema".split(" ");
const text = (n: number, at: number) => Array.from({ length: n }, (_, i) => WORDS[(at * 7 + i * 5 + (i >> 3)) % WORDS.length]).join(" ");
const code = (lines: number, at: number) => `\`\`\`ts\n${Array.from({ length: lines }, (_, i) => (i % 6 === 0 ? `export async function step${at}_${i}(queue: Queue<Job>, limit = ${i}): Promise<number> {` : i % 6 === 5 ? "}" : `  const row${i} = await queue.take({ after: "${WORDS[(at + i) % WORDS.length]}", limit: ${i * 3} }); // ${text(4, i)}`)).join("\n")}\n\`\`\``;
const table = (rows: number) => ["| Step | Before | After |", "|---|---:|---:|", ...Array.from({ length: rows }, (_, i) => `| ${text(3, i)} | ${i * 31} ms | ${i * 17} ms |`)].join("\n");

/** A PDF of `pages` pages of text, with a true cross-reference table. */
function pdf(pages: number): Buffer {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, p) => `${4 + p * 2} 0 R`).join(" ")}] >>`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  for (let p = 0; p < pages; p++) {
    const stream = `BT /F1 12 Tf 60 740 Td 16 TL ${Array.from({ length: 40 }, (_, i) => `(${text(11, p * 40 + i)}) Tj T*`).join(" ")} ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + p * 2} 0 R >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let out = "%PDF-1.4\n";
  const at = objects.map((object, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return start;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const html = `<!doctype html><meta charset="utf-8"><title>Rollout</title><style>body{font:16px/1.6 system-ui;margin:0;padding:48px;max-width:900px}section{border:1px solid #ddd;border-radius:12px;padding:24px;margin:24px 0}</style><h1>Rollout</h1>${Array.from({ length: 24 }, (_, i) => `<section><h2>Stage ${i + 1}</h2><p>${text(60, i)}</p></section>`).join("")}`;

export async function addThreads(manifest: PerfManifest): Promise<Threads> {
  const store = InboxStore.open(manifest.dataDir);
  const project = manifest.projects.find((p) => p.exists)!;
  const root = join(project.root, "sweep");
  mkdirSync(root, { recursive: true });
  const file = (name: string, content: string | Buffer) => {
    writeFileSync(join(root, name), content);
    return join(root, name);
  };
  const shots = Array.from({ length: 8 }, (_, i) => file(`shot-${i}.png`, png(2880, 1800, [40 + ((i * 53) % 200), 90 + ((i * 29) % 160), 220 - ((i * 17) % 180)])));
  const host = "claude-code";
  const send = async (kind: string, body: string, input: { to?: string; subject?: string; files?: string[]; images?: string[] } = {}) => {
    const author: InboxAuthor = { kind: "agent", host, session: `ses_sweep_${kind}`, name: null };
    const at = new Date().toISOString();
    const shown = input.images ? `${body}\n\n${input.images.map((path, i) => `![Checkout, step ${i + 1}](${path})`).join("\n\n")}` : body;
    const images = input.images ? (await captureInboxInlineImages(store.dir, { body: shown, root: project.root, anywhere: true, sentAt: at })).images : undefined;
    const attachments = input.files ? await recordInboxAttachments(store.dir, input.files, { base: project.root, at }) : undefined;
    return store.sendMessage({ project_id: project.id, author, body: shown, ...(input.to ? { reply_to: input.to } : { subject: input.subject ?? kind }), ...(images ? { inline_images: images } : {}), ...(attachments ? { attachments } : {}), wakes: true }).message.id;
  };
  let key = 0;
  /** A thread of `count` messages, the person's reply after every fourth. */
  const thread = async (kind: string, subject: string, count: number, body: (i: number) => string, extra: (i: number) => { files?: string[]; images?: string[] } = () => ({})) => {
    const id = await send(kind, body(0), { subject, ...extra(0) });
    for (let i = 1; i < count; i++) {
      const last = await send(kind, body(i), { to: id, ...extra(i) });
      if (i % 4 !== 3 || i === count - 1) continue;
      const { reply } = store.sendReply(last, { words: text(18, i), idempotency_key: `sweep-${++key}` });
      store.recordDelivery(reply.id, { host, session: `ses_sweep_${kind}` });
    }
    return id;
  };
  const question = (i: number) => `:::question\nWhich way for part ${i + 1}, ${text(6, i)}?\n\n- [ ] Keep it as it is today\n- [ ] Move it behind the queue\n- [ ] Leave it out of this release\n:::`;
  const plain = (i: number) => `${text(40, i)}.\n\n- ${text(9, i)}\n- ${text(12, i + 1)}\n\n${text(50, i + 2)}.`;

  const step = (i: number) => `## Step ${i + 1}\n\n${text(420, i)}.\n\n${code(36, i)}\n\n${table(8)}\n\n${text(160, i + 3)}.`;
  // The same messages in three lengths: how a cost grows with what is open.
  const sized: Record<string, string> = {};
  for (const n of [1000, 300, 100]) sized[`open${n}`] = await thread(`open${n}`, `Export rewrite, ${n} steps`, n, step);
  // As most real threads are: many short messages, hardly any code.
  const talk = await thread("talk", "The release, talked through", 456, plain);
  const spares: string[] = [];
  for (let i = 0; i < 6; i++) spares.push(await thread(`spare${i + 1}`, `Queue ${i + 1}: ${text(5, i)}`, 5, plain));
  const coordinator = await thread("coordinator", "Release desk", 400, (i) => (i % 5 === 2 ? `${plain(i)}\n\n${table(5)}` : plain(i)));
  const heavy = await thread("heavy", "Billing rewrite, every step", 600, step);
  const long = await thread("long", "Search index, a long talk", 120, (i) => (i % 6 === 1 ? `${plain(i)}\n\n${code(10, i)}` : plain(i)));
  const codeId = await thread("code", "Three files to read", 6, (i) => `${text(20, i)}.\n\n${code(60, i)}\n\n\`\`\`json\n${JSON.stringify({ queue: text(3, i), limits: [i, 2, 3] }, null, 2)}\n\`\`\`\n\n\`\`\`sh\nbun run build --filter ${i}\n\`\`\``);
  const pictures = await thread("pictures", "Checkout pages, redrawn", 6, plain, (i) => ({ images: i < 5 ? [shots[i]!] : shots.slice(5, 8) }));
  copyFileSync(join(repo, "packages/review-editor/assets/edit-mode-demo.webm"), join(root, "walkthrough.webm"));
  const md = file("plan.md", `# Plan\n\n${Array.from({ length: 40 }, (_, i) => `## Part ${i + 1}\n\n${text(70, i)}.\n\n${i % 4 === 0 ? code(12, i) : i % 4 === 2 ? table(6) : `- ${text(8, i)}\n- ${text(10, i)}`}`).join("\n\n")}\n`);
  const files = await thread("files", "The plan and its files", 3, plain, (i) => (i === 2 ? { files: [md, file("rollout.html", html), file("report.pdf", pdf(12)), shots[0]!, join(root, "walkthrough.webm")] } : {}));
  const questions = await thread("questions", "Four choices before the release", 5, (i) => (i === 0 ? plain(0) : `${plain(i)}\n\n${question(i)}`));
  const short = await thread("short", "Two small fixes are in", 4, plain);

  const id = (n: string) => `coo_01KBZ0000000000000000000A${n}`;
  const managed = store.listRows().filter((row) => row.thread_id !== coordinator).slice(20, 80).map((row) => ({ thread_id: row.thread_id, how: "adopted", from_message_id: null, added_at: new Date().toISOString() }));
  writeFileSync(join(manifest.dataDir, "inbox", "coordinators.json"), JSON.stringify({ v: 1, coordinators: [{ id: id("B"), thread_id: coordinator, created_at: new Date().toISOString(), name: "Release desk", managed }] }));
  return { short, long, heavy, code: codeId, pictures, files, questions, coordinator, talk, ...sized, ...Object.fromEntries(spares.map((s, i) => [`spare${i + 1}`, s])) } as Threads;
}
