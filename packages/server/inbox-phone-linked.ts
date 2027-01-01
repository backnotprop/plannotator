/**
 * A paired phone on what lives on a linked computer (docs/agent-guides/inbox-machines.md, "A paired phone").
 *
 * The phone sends the routes it always sent. The door hands each one here once the phone's own allowlist took it, so
 * nothing a phone may not do on this computer opens on the other. What the route or its body names (a thread, a
 * message, a file, a comment, a project, an agent) says whose it is: this computer's goes to the window's route as
 * before, a linked computer's through the window's own forward and its outbox (`/api/inbox/m/<machine>/…`), under the
 * phone's key. What two computers claim goes to neither. What names nothing (a list of agents, of skills) takes
 * `?machine=<id>`, which also settles what this computer cannot tell.
 */
import { basename, dirname } from "node:path";
import { inboxMarkupsDir, isInboxMarkupName } from "@plannotator/shared/inbox/markups";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { readInboxUpload } from "@plannotator/shared/inbox/uploads";
import { inboxBlobPath } from "@plannotator/shared/inbox/attachments";
import { inboxPressesTrust } from "./inbox-compose";
import { INBOX_WINDOW_ONLY_BODY } from "./inbox-cross-site";
import { MACHINE_ASSET_ROUTE, MACHINE_VIEW_ROUTE } from "./inbox-machine-page";
import type { HeldKind, MachineFrame, MachineView } from "./inbox-machines";
import type { OutboxEntry } from "./inbox-outbox";
import type { PeerLink } from "./inbox-peer-link";

type Json = Record<string, unknown>;
type Kind = "threads" | "messages" | "attachments" | "annotations" | "projects" | "sessions" | "later" | "uploads" | "markups" | "assets";
type Named = { kind: Kind; id: string };

/** One request to this Inbox's own window handler, as the phone. `headers`: besides the ones the door sends. */
export type PhoneAsk = (windowPath: string, search: string, body?: string | null, headers?: Record<string, string>) => Promise<Response>;

export interface PhoneLinkedDeps {
  storeDir: string;
  selfId: () => string;
  peers: () => PeerLink[];
  nameOf: (machine: string) => string | null;
  holds: (kind: HeldKind, id: string) => boolean;
  /** A session live on this computer. */
  liveHere: (session: string) => boolean;
  held: (key: string) => OutboxEntry | null;
  heldWrites: (machine: string) => OutboxEntry[];
  /** The phone heard the refusal itself: no notice waits in the window. */
  dismiss: (key: string) => void;
  /** The linked computer a message not read here yet is on, asked of each (inbox-machine-agent-read.ts). */
  find: (ask: { message_id: string; limit: number }) => Promise<{ machine: string; answer: { thread_id?: unknown } } | null>;
}

/** What is known of whose an id is, at most this many, the oldest out first; one that is gone is asked for again. */
const KNOWN_MAX = 20_000;
const CONFLICT = "two";
const HELD_KINDS = new Set<Kind>(["threads", "messages", "attachments", "annotations", "projects"]);
/** Asked of every linked computer when this one has no such id and nothing says whose it is. */
const ASKED_ROUND = new Set<Kind>(["threads", "messages", "attachments", "later", "uploads", "markups", "assets"]);
const IN_ROUTE: readonly (readonly [RegExp, Kind])[] = [
  [/^threads\/(?!archived$|inbox$)([^/]+)/, "threads"],
  [/^messages\/([^/]+)\//, "messages"],
  [/^attachments\/([^/]+)\//, "attachments"],
  [/^annotations\/([^/]+)\//, "annotations"],
  [/^projects\/([^/]+)\//, "projects"],
  [/^cloud-moves\/([^/]+)\//, "sessions"],
  [/^later\/([^/]+)$/, "later"],
  [/^uploads\/([^/]+)\//, "uploads"],
  [/^markups\/([^/]+)$/, "markups"],
  [/^html-assets\/([^/]+)\//, "assets"],
];
/** The routes that name nothing and take `?machine=`. Any other one's answer to a linked computer says more than a phone's. */
const TAKES_MACHINE = /^(?:sessions|messages|skills(?:\/content)?|later|uploads|markups|annotations|tag-colours|super(?:\/(?!sources\/).+)?)$/;
const READ_NAMES = /^(?:threads\/[^/]+(?:\/attachments)?|later(?:\/[^/]+)?)$/;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : []);
const answer = (status: number, body: unknown): Response => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const waits = (response: Response) => response.status === 202 && response.headers.has("X-Plannotator-Outbox");

/** A linked computer as a phone reads it: nothing of how it is reached or paired. */
export function phoneMachine(machine: MachineView) {
  const { id, name, self, state, since, version, waiting, snoozes, marks, launch, message_deletions } = machine;
  return { id, name, self, state, since, version, waiting, snoozes, marks, launch, message_deletions };
}

/**
 * A paired phone's list keeps the keys it has always had (inbox-devices.test.ts pins them): no `tag_colours`, no
 * `tags_used` (phones do not tag), and "Show tag colors" off takes each tag's `look` away. With `machines=1`, the
 * linked computers as a phone reads them.
 */
export function phoneList<T extends { tags: readonly object[]; tag_colours: { show: boolean }; tags_used: boolean; machines?: readonly MachineView[] }>(list: T): Omit<T, "tag_colours" | "tags_used"> {
  const { tag_colours, tags_used: _tagsUsed, ...rest } = list;
  const tags = tag_colours.show ? list.tags : list.tags.map(({ look: _look, ...plain }: { look?: unknown }) => plain);
  return { ...rest, tags, ...(list.machines ? { machines: list.machines.map(phoneMachine) } : {}) } as Omit<T, "tag_colours" | "tags_used">;
}

/** What a phone's stream (`events?machines=1`) hears of the linked computers; null: nothing for a phone. */
export function phoneFrame(frame: MachineFrame): { event: string; data: unknown } | null {
  if (frame.event === "machine") return frame;
  if (frame.event === "machines") return { event: "machines", data: { machines: frame.data.machines.map(phoneMachine) } };
  // A held write's end: the same Send under its key answers the rest.
  if (frame.event === "outbox") return { event: "outbox", data: { key: frame.data.key, machine: frame.data.machine, state: frame.data.state, status: frame.data.status, thread: frame.data.thread } };
  return PHONE_REREADS.has(frame.event) ? { event: frame.event, data: {} } : null;
}
const PHONE_REREADS = new Set<string>(["snoozes", "pins", "priority", "tags"]);

function withBody(response: Response, body: string | Uint8Array<ArrayBuffer>, status = response.status): Response {
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  return new Response(body, { status, headers });
}

const conflict = () => answer(409, { error: "Two linked computers both claim this, so it goes to neither.", code: "machine_conflict" });

export function createInboxPhoneLinked(deps: PhoneLinkedDeps) {
  const known = new Map<string, { machine: string; thread: string | null }>();
  const peerOf = (machine: string) => deps.peers().find((peer) => peer.id === machine);

  /** `?machine=`: this computer or one linked to it, by its exact id; it goes into the address the request is sent on to. */
  const askedMachine = (url: URL): string | null => {
    const asked = url.searchParams.get("machine");
    if (asked !== null && asked !== deps.selfId() && !peerOf(asked)) throw new InboxError("machine_not_found", "No linked computer has that id.", { field: "machine" });
    return asked;
  };

  const learn = (machine: string, kind: Kind, id: unknown, thread: string | null = null) => {
    if (typeof id !== "string" || !id) return;
    const key = `${kind}:${id}`;
    const was = known.get(key);
    known.delete(key);
    known.set(key, { machine: was && was.machine !== machine && peerOf(was.machine) ? CONFLICT : machine, thread: thread ?? was?.thread ?? null });
    if (known.size > KNOWN_MAX) known.delete(known.keys().next().value!);
  };
  const learnMessage = (machine: string, message: Json) => {
    const thread = text(message.thread_id);
    learn(machine, "threads", thread, thread);
    learn(machine, "messages", message.id, thread);
    for (const file of objects(message.attachments)) learn(machine, "attachments", file.id, thread);
  };
  /** The ids an answer of that computer's gives as its own; never one it only mentions. */
  const learnFrom = (machine: string, said: Json) => {
    for (const from of [said, object(said.thread)]) {
      for (const message of [...objects(from.messages), object(from.message), object(from.reply)]) learnMessage(machine, message);
      for (const file of [...objects(from.attachments), ...objects(from.inline_images), ...objects(from.ghost_files)]) learn(machine, "attachments", file.id, text(file.thread_id));
      for (const comment of [...objects(from.annotations), object(from.annotation)]) learn(machine, "annotations", comment.id, text(comment.thread_id));
    }
    for (const later of Array.isArray(said.later) ? objects(said.later) : [object(said.later)]) learn(machine, "later", later.id, text(later.thread_id));
  };

  const threadOf = ({ kind, id }: Named): string | null => (kind === "threads" ? id : (known.get(`${kind}:${id}`)?.thread ?? null));

  /** Whose it is: `here`, a linked computer, `two`, or null when nothing says. */
  const ownerOf = ({ kind, id }: Named): string | null => {
    if (HELD_KINDS.has(kind) && deps.holds(kind as HeldKind, id)) return "here";
    if (kind === "sessions" && deps.liveHere(id)) return "here";
    const claims = new Set<string>();
    const was = known.get(`${kind}:${id}`);
    if (was && (was.machine === CONFLICT || peerOf(was.machine))) claims.add(was.machine);
    for (const peer of deps.peers()) {
      const list = peer.list;
      if (!list) continue;
      if (kind === "threads" || kind === "messages" ? peer.row(id) !== undefined : kind === "projects" ? list.projects.some((project) => project.id === id) : kind === "sessions" && lists(list.agents, id)) claims.add(peer.id);
    }
    return claims.size > 1 ? CONFLICT : ([...claims][0] ?? null);
  };

  const lists = (group: PeerList["agents"], session: string): boolean =>
    !!group && [...group.agents, ...(group.past_cap ?? [])].some((agent) => agent.session === session);

  const namedIn = (route: string): Named | null => {
    for (const [pattern, kind] of IN_ROUTE) {
      const id = pattern.exec(route)?.[1];
      if (id) return { kind, id };
    }
    return null;
  };

  /** A computer that never said what it holds and cannot be asked now: what nobody has may be there. */
  const unheard = () => deps.peers().find((peer) => !peer.list && peer.state !== "online" && peer.state !== "needs_update" && peer.state !== "revoked");
  const away = (machine: string) => answer(503, { error: `${deps.nameOf(machine) ?? "That computer"} cannot be reached now. Nothing was sent.`, code: "machine_offline", machine: { id: machine, name: deps.nameOf(machine) } });

  const trimmed = (said: Json): Json => (said.machine && typeof said.machine === "object" ? { ...said, machine: phoneMachine(said.machine as MachineView) } : said);

  // ── Reads ──

  const readThere = async (machine: string, route: string, search: URLSearchParams, ask: PhoneAsk): Promise<Response> => {
    const query = new URLSearchParams(search);
    // `trust_*`: what a folder would run, offered to the owner's own window only, never to a phone.
    for (const name of ["machine", "machines", "trust_agent", "trust_project"]) query.delete(name);
    const response = await ask(`/api/inbox/m/${machine}/${route}`, query.size > 0 ? `?${query}` : "");
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    const assets = MACHINE_ASSET_ROUTE.test(route) && response.status === 200 && /^text\/(html|css)/.test(type);
    if (assets || (MACHINE_VIEW_ROUTE.test(route) && response.ok)) {
      // The phone's shell reads a page's folder at the address this computer's own pages have.
      const bytes = Buffer.from(await response.arrayBuffer()).toString("latin1");
      for (const [, token] of bytes.matchAll(new RegExp(`/api/inbox/m/${machine}/html-assets/([^/"'\\\\]+)/`, "g"))) learn(machine, "assets", token);
      return withBody(response, Buffer.from(bytes.replaceAll(`/api/inbox/m/${machine}/html-assets/`, "/api/html-assets/"), "latin1"));
    }
    if (!type.includes("json") || (response.ok && !READ_NAMES.test(route))) return response;
    const body = await response.text();
    const said = object(parse(body));
    if (!response.ok) return withBody(response, JSON.stringify(trimmed(said)));
    learnFrom(machine, said);
    return withBody(response, body);
  };

  const read = async (route: string, url: URL, reads: boolean, own: () => Promise<Response>, ask: PhoneAsk): Promise<Response> => {
    const search = url.searchParams;
    const here = async () => {
      const response = await own();
      if (route === "threads" || search.get("machines") !== "1" || !response.ok) return response;
      const body = await response.text();
      const said = object(parse(body));
      return withBody(response, Array.isArray(said.machines) ? JSON.stringify({ ...said, machines: said.machines.map(phoneMachine) }) : body);
    };
    const asked = askedMachine(url);
    const inRoute = namedIn(route);
    if (asked !== null && asked !== deps.selfId()) {
      if (!inRoute && !TAKES_MACHINE.test(route)) throw new InboxError("validation_error", "machine: not taken here.", { field: "machine" });
      return readThere(asked, route, search, ask);
    }
    if (asked !== null || deps.peers().length === 0) return here();
    const thread = route === "later" || route === "skills" || route === "skills/content" ? text(search.get("thread")) : null;
    const named = inRoute ?? (thread ? { kind: "threads" as const, id: thread } : null);
    const owner = named && ownerOf(named);
    if (owner === CONFLICT) return conflict();
    if (!named || owner === "here") return here();
    if (owner) return readThere(owner, route, search, ask);
    const local = await here();
    if (!inRoute || local.status !== 404 || !ASKED_ROUND.has(named.kind)) return local;
    const answers = await Promise.all(deps.peers().filter((peer) => peer.state === "online").map(async (peer) => ({ peer, response: await readThere(peer.id, route, search, ask) })));
    const found = answers.filter(({ response }) => response.status < 400 || response.status === 416);
    for (const one of answers) if (found.length !== 1 || one !== found[0]) void one.response.body?.cancel().catch(() => {});
    if (found.length > 1) return conflict();
    if (found.length === 1) {
      learn(found[0]!.peer.id, named.kind, named.id);
      return found[0]!.response;
    }
    const maybe = reads ? unheard() : undefined;
    return maybe ? away(maybe.id) : local;
  };

  // ── Writes ──

  /** What a write names: in its route, else in its body. */
  const writeNames = (route: string, body: Json): Named | null => {
    const inRoute = namedIn(route);
    if (inRoute) return inRoute;
    const named = (kind: Kind, id: unknown): Named | null => (text(id) ? { kind, id: id as string } : null);
    if (route === "annotations") return named("attachments", body.attachment_id);
    if (route === "grid/hidden") return named("threads", body.thread);
    if (route === "pins") return named("threads", object(body.restore).thread_id);
    const sends = route === "messages" ? body : route === "later" ? object(body.request) : null;
    if (!sends) return null;
    const to = object(sends.to);
    return named("messages", body.message_id) ?? named("sessions", to.session) ?? named("projects", object(to.launch).project_id) ?? named("projects", sends.project_id);
  };

  const find = async (named: Named, ask: PhoneAsk): Promise<string | null> => {
    const online = deps.peers().filter((peer) => peer.state === "online");
    if (online.length === 0) return null;
    if (named.kind === "messages") {
      const found = await deps.find({ message_id: named.id, limit: 1 }).catch((error: unknown) => {
        if (error instanceof InboxError && error.code === "machine_conflict") known.set(`messages:${named.id}`, { machine: CONFLICT, thread: null });
        return null;
      });
      if (found) learn(found.machine, "messages", named.id, text(found.answer.thread_id));
    } else if (named.kind === "attachments" || named.kind === "later") {
      const route = named.kind === "later" ? `later/${named.id}` : `attachments/${named.id}/view`;
      for (const peer of online) {
        const response = await ask(`/api/inbox/m/${peer.id}/${route}`, "");
        void response.body?.cancel().catch(() => {});
        if (response.ok) learn(peer.id, named.kind, named.id);
      }
    }
    return ownerOf(named);
  };

  /**
   * The pictures and drawings a write names that the phone sent to this computer (it says no machine with a file), sent
   * on first and named as they are there; null while that computer is away. The files of a reply or a new message (`uploads`) go with the outbox's entry.
   */
  const carry = async (peer: PeerLink, route: string, body: Json, key: string): Promise<Json | null> => {
    const drawings = inboxMarkupsDir(deps.storeDir);
    const sent = new Map<string, string>();
    const files = new Map<string, () => Promise<string>>();
    const post = async (to: string, query: Record<string, string>, type: string, path: string, pick: (said: Json) => unknown): Promise<string> => {
      const response = await peer.request(to, `?${new URLSearchParams(query)}`, { method: "POST", headers: { "Content-Type": type }, body: Bun.file(path), timeoutMs: 10 * 60_000 });
      const said = object(await response.json().catch(() => null));
      const there = text(pick(said));
      if (!response.ok || !there) throw new InboxError(text(said.code) ?? "file_not_sent", text(said.error) ?? `A picture could not be sent to ${deps.nameOf(peer.id) ?? "that computer"}. Nothing was sent.`);
      return there;
    };
    const look = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(look);
      else if (value && typeof value === "object") Object.values(value).forEach(look);
      else if (typeof value === "string" && !files.has(value)) {
        const name = basename(value);
        if (isInboxMarkupName(name) && dirname(value) === drawings) {
          files.set(value, () => post("markups", { idempotency_key: `${key}:${name}` }, name.endsWith(".jpg") ? "image/jpeg" : `image/${name.split(".")[1]}`, value, (said) => said.path));
        } else if (value.startsWith("upl_")) {
          // An answer's picture: `<upl_…>/<file name>`.
          const [id, ...file] = value.split("/") as [string, ...string[]];
          const upload = readInboxUpload(deps.storeDir, id);
          if (upload) files.set(value, async () => [await post("uploads", { name: upload.name, idempotency_key: `${key}:${id}` }, "application/octet-stream", inboxBlobPath(deps.storeDir, upload.sha256), (said) => object(said.upload).upload_id), ...file].join("/"));
        }
      }
    };
    const { uploads, ...rest } = body;
    const withEntry = route === "messages" || /^messages\/[^/]+\/reply$/.test(route);
    look(withEntry ? rest : body);
    if (files.size === 0) return body;
    if (peer.state !== "online") return null;
    for (const [value, send] of files) sent.set(value, await send());
    const put = (value: unknown): unknown =>
      Array.isArray(value) ? value.map(put) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, one]) => [name, put(one)])) : typeof value === "string" ? (sent.get(value) ?? value) : value;
    return withEntry && uploads !== undefined ? { ...(put(rest) as Json), uploads } : (put(body) as Json);
  };

  const writeThere = async (machine: string, route: string, body: Json, named: Named | null, ask: PhoneAsk): Promise<Response> => {
    if (inboxPressesTrust(body.to) || inboxPressesTrust(object(body.request).to)) return answer(403, INBOX_WINDOW_ONLY_BODY);
    const peer = peerOf(machine);
    const key = text(body.idempotency_key) ?? "";
    let sends = body;
    const reply = /^messages\/[^/]+\/reply$/.test(route);
    const held = deps.held(key);
    // A retry of one already held is answered by that one, whatever this copy says.
    if (held && reply) sends = { ...body, seen_through_seq: body.seen_through_seq ?? held.body.seen_through_seq };
    if (peer && !held) {
      if (reply && body.seen_through_seq === undefined) {
        // An app that says nothing of what the person saw: what this computer knew of that one at the press.
        if (!peer.list) return away(machine);
        sends = { ...sends, seen_through_seq: peer.list.cursor };
      }
      // A file's bytes are never held: with that computer away the write waits with the phone.
      const carried = await carry(peer, route, sends, key);
      if (!carried) return away(machine);
      sends = carried;
    }
    const thread = named && threadOf(named);
    const response = await ask(`/api/inbox/m/${machine}/${route}`, "", JSON.stringify(sends), thread ? { "X-Plannotator-Thread": thread } : {});
    const raw = await response.text();
    const said = object(parse(raw));
    const state = response.headers.get("X-Plannotator-Outbox");
    if (response.status === 202 && state !== null && state !== "queued" && state !== "sending") {
      const code = state === "cancelled" ? "cancelled" : state === "parked" ? "may_have_been_delivered" : "not_delivered";
      return answer(409, { ...trimmed(said), error: state === "cancelled" ? "This was cancelled on the computer." : `This may not have reached ${deps.nameOf(machine) ?? "that computer"}.`, code });
    }
    if (!response.ok) {
      if (state === "refused") deps.dismiss(key);
      return withBody(response, JSON.stringify(trimmed(said)));
    }
    if (response.status === 202) return withBody(response, JSON.stringify(trimmed(said)));
    // Left alone there, as the thread moved on since this computer last heard: a phone that named no time of its own
    // (`newest_at`) never asked for that, so it hears a refusal. One that did gets the answer it gets here.
    if (body.newest_at === undefined && (typeof said.skipped === "string" || said.kept === true)) {
      return answer(409, { ...said, error: "An agent wrote in this thread meanwhile, so nothing was changed.", code: "thread_moved_on" });
    }
    learnFrom(machine, said);
    return withBody(response, raw);
  };

  /** A write that names several threads, each computer's own part. Null: this write names one thing or none. */
  const partsOf = (route: string, body: Json): { owners: Map<string, unknown[]>; part: (items: unknown[]) => Json } | null => {
    const field = route === "pins" ? "order" : route === "grid/seen" ? "seen" : route === "threads/inbox" ? "items" : null;
    const items = field && body[field];
    const owners = new Map<string, unknown[]>();
    if (route === "threads/inbox" && typeof body.undo === "string") {
      // That computer's own part of the move: the write that took it there says so.
      for (const peer of deps.peers()) if (deps.heldWrites(peer.id).some((entry) => entry.route === route && entry.body.move === body.undo)) owners.set(peer.id, []);
      return owners.size === 0 ? null : { owners: owners.set("here", []), part: () => body };
    }
    if (!Array.isArray(items)) return null;
    for (const item of items) {
      const id = field === "order" ? item : field === "seen" ? object(item).thread : object(item).id;
      const owner = (typeof id === "string" && ownerOf({ kind: "threads", id })) || "here";
      owners.set(owner, [...(owners.get(owner) ?? []), item]);
    }
    return { owners, part: (some) => ({ ...body, [field!]: some }) };
  };

  const write = async (route: string, url: URL, body: Json, reads: boolean, here: (body?: Json) => Promise<Response>, ask: PhoneAsk): Promise<{ response: Response; record: boolean }> => {
    const settled = (response: Response) => ({ response, record: !waits(response) });
    const asked = askedMachine(url);
    const named = writeNames(route, body);
    if (asked !== null && asked !== deps.selfId()) {
      if (!named && !TAKES_MACHINE.test(route)) throw new InboxError("validation_error", "machine: not taken here.", { field: "machine" });
      return settled(await writeThere(asked, route, body, named, ask));
    }
    if (asked !== null || deps.peers().length === 0) return settled(await here());
    const parts = partsOf(route, body);
    if (parts && (parts.owners.size > 1 || !parts.owners.has("here"))) {
      if (parts.owners.has(CONFLICT)) return settled(conflict());
      return settled(await writeParts(route, body, parts, here, ask));
    }
    if (parts || !named) return settled(await here());
    const before = deps.held(text(body.idempotency_key) ?? "");
    let owner = ownerOf(named) ?? (before?.route === route && peerOf(before.machine) ? before.machine : null);
    if (owner === null) owner = await find(named, ask);
    if (owner === CONFLICT) return settled(conflict());
    if (owner && owner !== "here") return settled(await writeThere(owner, route, body, named, ask));
    const response = await here();
    if (owner === "here" || response.status !== 404) return settled(response);
    // Nobody here knows it, and a linked computer may: nothing is kept under the key, so the same Send lands once it is known.
    const maybe = reads ? unheard() : undefined;
    return { response: maybe ? away(maybe.id) : response, record: false };
  };

  const writeParts = async (route: string, body: Json, { owners, part }: NonNullable<ReturnType<typeof partsOf>>, here: (body?: Json) => Promise<Response>, ask: PhoneAsk): Promise<Response> => {
    const key = text(body.idempotency_key) ?? "";
    const answers = await Promise.all(
      [...owners].map(async ([owner, items]) => {
        const response = owner === "here" ? await here(part(items)) : await writeThere(owner, route, { ...part(items), idempotency_key: `${key}:${owner}` }, null, ask);
        return { owner, response, said: object(parse(await response.text())) };
      }),
    );
    const done: Json = {};
    for (const { response, said } of answers) {
      if (!response.ok || response.status === 202) continue;
      for (const [name, value] of Object.entries(said)) {
        const was = done[name];
        done[name] = Array.isArray(was) && Array.isArray(value) ? [...was, ...value] : name === "seen" ? { ...object(was), ...object(value) } : (was ?? value);
      }
    }
    const refused = answers.filter(({ response }) => !response.ok);
    if (refused.length > 0) {
      const first = refused[0]!;
      const status = refused.some(({ response }) => response.status >= 500) ? 503 : refused.length === answers.length ? first.response.status : 409;
      if (refused.length === answers.length) return answer(status, first.said);
      return answer(status, { error: text(first.said.error) ?? "Some of it was not done.", code: "partly_done", done, refused: refused.map(({ owner, response, said }) => ({ machine: owner === "here" ? deps.selfId() : owner, status: response.status, code: said.code, error: said.error })) });
    }
    const held = answers.find(({ response }) => response.status === 202);
    if (held) return Response.json({ ...done, outbox: held.said.outbox, machine: held.said.machine }, { status: 202, headers: { "Cache-Control": "no-store", "X-Plannotator-Outbox": held.response.headers.get("X-Plannotator-Outbox") ?? "queued" } });
    return answer(200, done);
  };

  /** Where a file goes (`uploads`, `markups`): this computer, or the one the phone names. Any other raw route is this one's. */
  const fileRoute = (route: string, url: URL): { path: string; search: string } | null => {
    const asked = askedMachine(url);
    if (asked === null || asked === deps.selfId()) return null;
    const query = new URLSearchParams(url.search);
    query.delete("machine");
    return { path: `/api/inbox/m/${asked}/${route}`, search: `?${query}` };
  };

  /** A message of a linked computer's that notified the phone: an answer from its lock screen finds its way. */
  const pushed = (machine: string, summary: { thread_id: string; message_id: string }) => learnMessage(machine, { id: summary.message_id, thread_id: summary.thread_id });

  return { read, write, fileRoute, pushed };
}

export type InboxPhoneLinked = ReturnType<typeof createInboxPhoneLinked>;
type PeerList = NonNullable<PeerLink["list"]>;

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
