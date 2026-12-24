/**
 * What a person does in the Inbox, one entry each. To add one: give it an id, where it starts (`from`), what gets it
 * ready without being timed (`ready`), the one real input that is timed (`press`), and what must then be on screen
 * (`done`, a selector or an expression over the page; it must be false before the press, or the entry fails).
 *
 *   { id: "usage", says: "Open Usage", from: "list", press: click("[data-accounts-nav]"), done: shown("[data-accounts]") }
 */
import type { Kind } from "./world";
import type { World } from "./drive";

type Step = (w: World) => Promise<void>;
export interface Action {
  id: string;
  says: string;
  group: "thread" | "back" | "press" | "send" | "views" | "sidebar" | "file" | "messages" | "scroll" | "row" | "search" | "compose" | "menu" | "place" | "window";
  /** `fresh`: a page just loaded. A thread's kind: that thread open. */
  from: "fresh" | "list" | Kind;
  on?: "computer" | "phone";
  /** An engine this input cannot be made in. */
  not?: "webkit" | "chromium";
  ready?: Step;
  press: Step;
  done: string | ((w: World) => string);
  /** Look at every nth frame only: for a scroll, where looking would cost the frames it counts. */
  every?: number;
  /** An animation that is meant to be there. */
  motion?: string;
}

const row = (kind: Kind) => (w: World) => `.ib-lbody [data-thread-id="${w.threads[kind]}"]`;
export const shown = (selector: string) => `__look.drawn(${JSON.stringify(selector)})`;
const gone = (selector: string) => `!__look.drawn(${JSON.stringify(selector)})`;
const pane = (w: World, kind: Kind) => `section.ib-pane[data-thread-id="${w.threads[kind]}"]`;
const threadShown = (kind: Kind) => (w: World) => shown(`${pane(w, kind)} .ib-message .ib-body, ${pane(w, kind)} .ib-body`);
export const click = (selector: string | ((w: World) => string)): Step => (w) => w.tap(typeof selector === "string" ? selector : selector(w));
export const key = (keys: string): Step => (w) => w.page.keyboard.press(keys);
const listShown = `(!document.querySelector("section.ib-pane") && ${shown(".ib-lbody [data-thread-id]")})`;
const back = click('[data-phone-back], [data-stack-back], section.ib-pane [aria-label="Close the thread"]');
const opened = (kind: Kind): Step => async (w) => {
  await w.openThread(kind);
  await w.toList();
};
const inRow = (kind: Kind, item: string): Step => async (w) => {
  await w.rightClick(row(kind)(w));
  await w.wait(shown(item));
};
export const replyOpen: Step = async (w) => {
  if (await w.is(shown(".ib-rbox textarea"))) return;
  await w.tap(".ib-pfoot [data-reply-button]");
  await w.wait(shown(".ib-rbox textarea"));
};
const scrollAt = (selector: string) => `Math.round(document.querySelector(${JSON.stringify(selector)}).scrollTop)`;
const file = (n: number) => `(section.ib-pane .ib-att-t):${n}`;
const WHEELS = 40;

const open = (kind: Kind, says: string): Action[] => [
  { id: `open-${kind}`, says: `Open ${says}, first time`, group: "thread", from: "list", press: click(row(kind)), done: threadShown(kind) },
  { id: `open-${kind}-again`, says: `Open ${says}, again`, group: "thread", from: "list", ready: opened(kind), press: click(row(kind)), done: threadShown(kind) },
];

export const ACTIONS: Action[] = [
  { id: "first-list", says: "Load the page, until the first list", group: "back", from: "list", press: (w) => w.reload(".ib-lbody [data-thread-id]"), done: "false" },
  // Send, open and Back first: the slowest in the owner's own log.
  { id: "open-cold", says: "Open a short thread right after the page loads", group: "thread", from: "fresh", press: click(row("spare1")), done: threadShown("spare1") },
  ...open("short", "a short thread"),
  ...open("long", "a thread of 120 messages"),
  ...open("heavy", "a thread of 600 messages (3.6 MB)"),
  ...open("code", "a thread with code"),
  ...open("pictures", "a thread with pictures"),
  ...open("files", "a thread with files"),
  ...open("questions", "a thread with open questions"),
  { id: "open-coordinator", says: "Open a coordinator's chat from the sidebar", group: "thread", from: "list", on: "computer", press: click("[data-coordinator-nav]"), done: threadShown("coordinator") },
  { id: "next-thread", says: "Next thread (J)", group: "thread", from: "long", on: "computer", ready: (w) => w.markThread(), press: key("j"), done: (w) => w.otherThread() },
  { id: "previous-thread", says: "Previous thread (K)", group: "thread", from: "long", on: "computer", ready: (w) => w.markThread(), press: key("k"), done: (w) => w.otherThread() },
  { id: "switch-thread", says: "Click another row with a thread open", group: "thread", from: "short", on: "computer", press: click(row("spare2")), done: threadShown("spare2") },

  { id: "back-short", says: "Back to the list from a short thread", group: "back", from: "short", press: back, done: listShown },
  { id: "back-heavy", says: "Back to the list from the 3.6 MB thread", group: "back", from: "heavy", press: back, done: listShown },
  { id: "back-heavy-all", says: "Back from the 3.6 MB thread with every message open", group: "back", from: "heavy", ready: (w) => w.expandAll(), press: back, done: listShown },
  ...([100, 300, 1000] as const).map((n): Action => ({ id: `back-open-${n}`, says: `Back from ${n} messages like those of the 3.6 MB thread, every one open`, group: "press", from: `open${n}`, ready: (w) => w.expandAll(), press: back, done: listShown })),
  { id: "press-reply", says: "Reply, in the 3.6 MB thread with every message open", group: "press", from: "heavy", ready: (w) => w.expandAll(), press: click(".ib-pfoot [data-reply-button]"), done: shown(".ib-rbox textarea") },
  { id: "press-fold", says: "Fold a message, in the 3.6 MB thread with every message open", group: "press", from: "heavy", ready: async (w) => { await w.expandAll(); await w.countOpen(); }, press: click("section.ib-pane .ib-message[data-open] [data-fold-head]"), done: "document.querySelectorAll('section.ib-pane .ib-message[data-open]').length < window.__open" },
  { id: "press-menu", says: "The ⋯ menu, in the 3.6 MB thread with every message open", group: "press", from: "heavy", ready: (w) => w.expandAll(), press: click("section.ib-pane [data-thread-more]"), done: shown("[data-thread-menu]") },
  { id: "back-long-all", says: "Back from 120 messages, every one open", group: "back", from: "long", ready: (w) => w.expandAll(), press: back, done: listShown },
  { id: "back-talk-all", says: "Back from 456 short messages, every one open", group: "back", from: "talk", ready: (w) => w.expandAll(), press: back, done: listShown },
  { id: "back-coordinator", says: "Back to the Inbox from a coordinator's chat", group: "back", from: "coordinator", on: "computer", press: click(".ib-side [data-inbox-nav]"), done: listShown },
  { id: "back-many", says: "Back after 12 opens", group: "back", from: "list", ready: (w) => w.openMany(12), press: back, done: listShown },
  { id: "back-news", says: "Back with 12 threads' news waiting", group: "back", from: "long", ready: (w) => w.news(12), press: back, done: listShown },
  { id: "back-escape", says: "Back to the list with Escape", group: "back", from: "short", on: "computer", press: key("Escape"), done: listShown },

  { id: "reply-open", says: "Open the reply box", group: "send", from: "short", press: click(".ib-pfoot [data-reply-button]"), done: shown(".ib-rbox textarea") },
  { id: "send-short", says: "Send a reply in a short thread", group: "send", from: "short", ready: (w) => w.write(replyOpen, "Ship it on Monday."), press: click(".ib-rbox [data-reply-send]"), done: (w) => w.sent("Ship it on Monday.") },
  { id: "send-heavy", says: "Send a reply in the 3.6 MB thread", group: "send", from: "heavy", ready: (w) => w.write(replyOpen, "Hold the export back."), press: click(".ib-rbox [data-reply-send]"), done: (w) => w.sent("Hold the export back.") },
  { id: "pick-answer", says: "Pick an answer", group: "send", from: "questions", press: click("section.ib-pane [data-question-option]"), done: `!!document.querySelector("section.ib-pane [data-question-option] :checked, section.ib-pane [data-question-option] [aria-checked=true], section.ib-pane [data-question-option][data-checked]")` },
  { id: "send-answer", says: "Send the picked answer", group: "send", from: "questions", ready: (w) => w.write(replyOpen, "As picked."), press: click(".ib-rbox [data-reply-send]"), done: (w) => w.sent("As picked.") },

  { id: "view-priority", says: "List view: Priority", group: "views", from: "list", press: click("[data-view-switch-to=priority]"), done: `!!document.querySelector("[data-view-switch-to=priority][aria-pressed=true]")` },
  { id: "view-recent", says: "List view: Recent", group: "views", from: "list", press: click("[data-view-switch-to=recent]"), done: `!!document.querySelector("[data-view-switch-to=recent][aria-pressed=true]")` },
  { id: "view-unseen", says: "List view: Not seen", group: "views", from: "list", press: click("[data-view-switch-to=notSeen]"), done: `!!document.querySelector("[data-view-switch-to=notSeen][aria-pressed=true]")` },
  { id: "view-new", says: "List view: back to New", group: "views", from: "list", ready: async (w) => { await w.tap("[data-view-switch-to=notSeen]"); await w.rest(); }, press: click("[data-view-switch-new]"), done: `!!document.querySelector("[data-view-switch-new][aria-pressed=true]")` },
  { id: "refresh", says: "Refresh with news waiting", group: "views", from: "list", on: "computer", ready: (w) => w.newThread(), press: click(".ib-side [data-inbox-nav]"), done: (w) => shown(`.ib-lbody [data-thread-id="${w.made}"]`) },

  { id: "sidebar-project", says: "Sidebar: a project", group: "sidebar", from: "list", on: "computer", press: click(".ib-projs .ib-proj"), done: `location.hash.includes("project=") && ${shown(".ib-lbody [data-thread-id]")}` },
  { id: "sidebar-inbox", says: "Sidebar: from a project back to Inbox", group: "sidebar", from: "list", on: "computer", ready: async (w) => { await w.tap(".ib-projs .ib-proj"); await w.wait(`location.hash.includes("project=")`); await w.rest(); }, press: click(".ib-side [data-inbox-nav]"), done: `!location.hash.includes("project=") && ${shown(".ib-lbody [data-thread-id]")}` },
  { id: "sidebar-close", says: "Close the sidebar", group: "sidebar", from: "list", on: "computer", press: key("ControlOrMeta+b"), done: `document.querySelector(".ib-sb")?.dataset.state === "collapsed"`, motion: "the sidebar slides" },
  { id: "sidebar-open", says: "Open the sidebar", group: "sidebar", from: "list", on: "computer", ready: async (w) => { await w.page.keyboard.press("ControlOrMeta+b"); await w.rest(); }, press: key("ControlOrMeta+b"), done: `document.querySelector(".ib-sb")?.dataset.state === "expanded"`, motion: "the sidebar slides" },
  { id: "sidebar-close-thread", says: "Close the sidebar beside an open thread", group: "sidebar", from: "long", on: "computer", press: key("ControlOrMeta+b"), done: `document.querySelector(".ib-sb")?.dataset.state === "collapsed"`, motion: "the sidebar slides" },
  { id: "sheet-open", says: "Phone: open the sidebar sheet", group: "sidebar", from: "list", on: "phone", press: click(".ib-lhead .ib-sb-trigger"), done: shown(".ib-sb-sheet [data-inbox-nav]"), motion: "the sheet slides in" },
  { id: "sheet-close", says: "Phone: pick Inbox in the sheet", group: "sidebar", from: "list", on: "phone", ready: async (w) => { await w.tap(".ib-lhead .ib-sb-trigger"); await w.wait(shown(".ib-sb-sheet [data-inbox-nav]")); await w.rest(); }, press: click(".ib-sb-sheet [data-inbox-nav]"), done: gone(".ib-sb-sheet"), motion: "the sheet slides out" },

  { id: "file-markdown", says: "Open an attached Markdown file", group: "file", from: "files", press: click(file(1)), done: `${shown("[data-attachment-pane] h1, [data-attachment-pane] h2")}` },
  { id: "file-html", says: "Open an attached HTML page", group: "file", from: "files", press: click(file(2)), done: shown("[data-attachment-pane] iframe") },
  { id: "file-picture", says: "Open an attached picture", group: "file", from: "files", press: click(file(4)), done: `[...document.querySelectorAll("[data-attachment-pane] img, [data-image-lightbox] img, dialog[open] img")].some((i) => i.complete && i.naturalWidth > 200)` },
  { id: "file-video", says: "Open an attached video", group: "file", from: "files", press: click(file(5)), done: `[...document.querySelectorAll("[data-attachment-pane] video")].some((v) => v.readyState >= 2)` },
  { id: "file-next", says: "Step to the next file", group: "file", from: "files", on: "computer", ready: (w) => w.openFile(1), press: key("]"), done: shown("[data-attachment-pane] iframe") },
  { id: "file-close", says: "Close a file", group: "file", from: "files", ready: (w) => w.openFile(1), press: (w) => w.tap('[data-full-view-exit], [data-file-back], [data-attachment-pane] [aria-label^="Close"]'), done: gone("[data-attachment-pane]") },

  { id: "message-fold", says: "Fold a message", group: "messages", from: "long", press: click("section.ib-pane .ib-message[data-open] [data-fold-head]"), ready: (w) => w.countOpen(), done: "document.querySelectorAll('section.ib-pane .ib-message[data-open]').length < window.__open" },
  { id: "message-unfold", says: "Unfold a message", group: "messages", from: "long", ready: async (w) => { await w.tap("section.ib-pane .ib-message[data-open] [data-fold-head]"); await w.rest(); await w.countOpen(); }, press: click("section.ib-pane .ib-fline[data-fold-head]"), done: "document.querySelectorAll('section.ib-pane .ib-message[data-open]').length > window.__open" },
  { id: "expand-all", says: "Expand all, 120 messages", group: "messages", from: "long", on: "computer", ready: (w) => w.countOpen(), press: click("[data-expand-all]"), done: "document.querySelectorAll('section.ib-pane .ib-message[data-open]').length > window.__open + 10" },
  { id: "expand-all-heavy", says: "Expand all, 600 messages", group: "messages", from: "heavy", on: "computer", ready: (w) => w.countOpen(), press: click("[data-expand-all]"), done: "document.querySelectorAll('section.ib-pane .ib-message[data-open]').length > window.__open + 10" },

  { id: "scroll-thread", says: "Scroll the 3.6 MB thread by wheel", group: "scroll", from: "heavy", on: "computer", every: 6, ready: async (w) => { await w.expandAll(); await w.over(".ib-pbody"); }, press: (w) => w.wheel(-240, WHEELS), done: (w) => w.wheeled() },
  { id: "scroll-thread-key", says: "Page up in the 120 message thread", group: "scroll", from: "long", on: "computer", ready: async (w) => { await w.expandAll(); await w.focus(".ib-pbody"); await w.page.evaluate(`(() => { const el = document.querySelector(".ib-pbody"); el.scrollTop = el.scrollHeight / 2; window.__top = Math.round(el.scrollTop); })()`); await w.rest(); }, press: key("PageUp"), done: `${scrollAt(".ib-pbody")} !== window.__top` },
  { id: "scroll-list", says: "Scroll the list by wheel", group: "scroll", from: "list", on: "computer", every: 6, ready: (w) => w.over(".ib-lbody"), press: (w) => w.wheel(240, WHEELS), done: (w) => w.wheeled() },
  { id: "swipe-list", says: "Phone: swipe the list", group: "scroll", from: "list", on: "phone", not: "webkit", every: 6, press: (w) => w.swipe(".ib-lbody", -5000), done: (w) => w.wheeled() },
  { id: "swipe-thread", says: "Phone: swipe the 120 message thread", group: "scroll", from: "long", on: "phone", not: "webkit", every: 6, press: (w) => w.swipe(".ib-pbody", 5000), done: (w) => w.wheeled() },

  { id: "row-menu", says: "A row's menu", group: "row", from: "list", on: "computer", press: (w) => w.rightClick(row("spare3")(w)), done: shown("[data-row-action=archive]") },
  { id: "row-archive", says: "Archive from the row's menu", group: "row", from: "list", on: "computer", ready: inRow("spare3", "[data-row-action=archive]"), press: click("[data-row-action=archive]"), done: (w) => gone(row("spare3")(w)), motion: "the row leaves, the rows below close up" },
  { id: "archive-undo", says: "Undo the archive", group: "row", from: "list", on: "computer", ready: async (w) => { await inRow("spare4", "[data-row-action=archive]")(w); await w.tap("[data-row-action=archive]"); await w.wait(gone(row("spare4")(w))); await w.rest(300, 1500); }, press: click("[data-toast-undo]"), done: (w) => shown(row("spare4")(w)) },
  { id: "row-snooze", says: "Snooze until tomorrow", group: "row", from: "list", on: "computer", ready: async (w) => { await inRow("spare5", "[data-row-action=snooze]")(w); await w.tap("[data-row-action=snooze]"); await w.wait(shown("[data-snooze-choice=tomorrow]")); await w.rest(); }, press: click("[data-snooze-choice=tomorrow]"), done: (w) => gone(row("spare5")(w)), motion: "the row leaves, the rows below close up" },
  { id: "row-pin", says: "Pin a thread", group: "row", from: "list", on: "computer", ready: async (w) => { await inRow("spare6", "[data-row-action=pin]")(w); await w.page.evaluate("window.__pins = document.querySelectorAll('[data-pinned-row]').length"); }, press: click("[data-row-action=pin]"), done: "document.querySelectorAll('[data-pinned-row]').length !== window.__pins" },

  { id: "search-open", says: "Open Search", group: "search", from: "list", press: (w) => (w.phone ? w.tap(".ib-lhead .ib-lhead-search, [data-open-search]") : w.page.keyboard.press("ControlOrMeta+k")), done: shown("dialog[data-search-palette] input") },
  // First of its group: the run's Inbox has just started, and nobody searched in it yet.
  { id: "search-cold", says: "Search: open it and type \"queue\", the first search since the Inbox started (240 ms of it is the typing)", group: "search", from: "list", press: async (w) => { await (w.phone ? w.tap(".ib-lhead .ib-lhead-search, [data-open-search]") : w.page.keyboard.press("ControlOrMeta+k")); await w.wait(shown("dialog[data-search-palette] input")); await w.page.keyboard.type("queue", { delay: 60 }); }, done: `document.querySelector("dialog[data-search-palette] input")?.value === "queue" && !document.querySelector(".ib-sp-list[data-dim]") && !document.querySelector("[data-search-indexing]") && ${shown("dialog[data-search-palette] [data-result-id]")}` },
  { id: "search-letter", says: "Search: a letter, the index built", group: "search", from: "list", ready: async (w) => { await w.indexReady(); await w.typeAllButOne(); }, press: key("e"), done: `document.querySelector("dialog[data-search-palette]").innerText !== window.__was && !document.querySelector("[data-search-indexing]") && !!document.querySelector("dialog[data-search-palette] [role=option]")` },
  { id: "search-letter-news", says: "Search: a letter, a message arrived just before", group: "search", from: "list", ready: async (w) => { await w.indexReady(); await w.typeAllButOne(); await w.arrive(); }, press: key("e"), done: `document.querySelector("dialog[data-search-palette]").innerText !== window.__was && !document.querySelector("[data-search-indexing]") && !!document.querySelector("dialog[data-search-palette] [role=option]")` },
  { id: "search-type", says: "Search: type a word's last letter", group: "search", from: "list", ready: async (w) => { await w.openSearch(); await w.page.keyboard.type("queu", { delay: 60 }); await w.rest(); await w.page.evaluate("window.__was = document.querySelector('dialog[data-search-palette]').innerText"); }, press: key("e"), done: `document.querySelector("dialog[data-search-palette]").innerText !== window.__was && ${shown("[data-result-id]")}` },
  { id: "search-result", says: "Search: open a result", group: "search", from: "list", ready: async (w) => { await w.openSearch(); await w.page.keyboard.type("Billing rewrite", { delay: 40 }); await w.wait(shown("[data-result=thread]")); await w.rest(); }, press: click("[data-result=thread]"), done: shown("section.ib-pane .ib-body") },

  { id: "compose", says: "New message", group: "compose", from: "list", press: click(".ib-side [data-open-compose], .ib-lhead [data-open-compose], [data-open-compose]"), done: shown("dialog[data-compose] textarea") },
  { id: "compose-close", says: "Close New message", group: "compose", from: "list", on: "computer", ready: async (w) => { await w.tap("[data-open-compose]"); await w.wait(shown("dialog[data-compose] textarea")); await w.rest(); }, press: key("Escape"), done: gone("dialog[data-compose]") },
  { id: "compose-to", says: "New message: open the To list", group: "compose", from: "list", on: "computer", ready: async (w) => { await w.tap("[data-open-compose]"); await w.wait(shown("dialog[data-compose] textarea")); await w.rest(); }, press: click(".ib-cp-tobtn"), done: shown("[data-recipient-list], dialog[data-compose] [role=listbox], [role=option]") },

  { id: "thread-menu", says: "The thread's ⋯ menu", group: "menu", from: "short", press: click("section.ib-pane [data-thread-more]"), done: shown("[data-thread-menu]") },
  { id: "filter-menu", says: "The list's filter menu", group: "menu", from: "list", press: click("[data-list-filter]"), done: shown("[data-list-filter-menu]") },
  { id: "tidy-menu", says: "The list's options menu", group: "menu", from: "list", press: click("[data-tidy-menu]"), done: shown("[data-tidy-menu-popup]") },
  { id: "shortcuts", says: "Keyboard shortcuts", group: "menu", from: "list", on: "computer", press: key("?"), done: shown("dialog[open]") },
  { id: "questions-list", says: "The list of open questions", group: "menu", from: "questions", press: click(".ib-pfoot [data-open-questions]"), done: shown("[data-open-questions-list]") },
  { id: "artifacts-thread", says: "The thread's files (Shift+O)", group: "menu", from: "files", on: "computer", press: key("Shift+O"), done: shown("[data-artifacts-view], [data-links-view], [data-artifacts-panel], .ib-apanel, [role=grid]") },

  { id: "settings", says: "Open Settings", group: "place", from: "list", on: "computer", press: click(".ib-setrow .ib-nav"), done: `location.hash.startsWith("#settings") && ${shown("[data-settings-back]")}` },
  { id: "settings-section", says: "Settings: Appearance", group: "place", from: "list", on: "computer", ready: (w) => w.go("#settings", "[data-settings-back]"), press: (w) => w.tapText(".ib-snav button, .ib-snav a, nav button, nav a", "Appearance"), done: `location.hash.includes("settings/appearance")` },
  { id: "settings-archived", says: "Settings: Archived", group: "place", from: "list", on: "computer", ready: (w) => w.go("#settings", "[data-settings-back]"), press: (w) => w.tapText(".ib-snav button, .ib-snav a, nav button, nav a", "Archived"), done: shown("[data-archived-thread]") },
  { id: "settings-back", says: "Back from Settings", group: "back", from: "list", on: "computer", ready: (w) => w.go("#settings", "[data-settings-back]"), press: click("[data-settings-back]"), done: listShown },
  { id: "drafts", says: "Drafts", group: "place", from: "list", on: "computer", ready: async (w) => { await w.openThread("spare6"); await w.write(replyOpen, "A thought for later."); await w.toList(); await w.wait(shown("[data-drafts-nav]")); }, press: click("[data-drafts-nav]"), done: `location.hash.includes("draft")` },
  { id: "board", says: "The Board", group: "place", from: "list", on: "computer", press: click("[data-board-nav]"), done: shown(".ib-blanes .ib-bcard") },
  { id: "board-card", says: "Board: open a card", group: "place", from: "list", on: "computer", ready: (w) => w.go("#board", ".ib-blanes .ib-bcard"), press: click(".ib-blanes [data-card-open]"), done: shown("[data-card-panel]") },
  { id: "board-back", says: "From the Board to the Inbox", group: "back", from: "list", on: "computer", ready: (w) => w.go("#board", ".ib-blanes .ib-bcard"), press: click(".ib-side [data-inbox-nav]"), done: listShown },
  { id: "artifacts", says: "Artifacts", group: "place", from: "list", on: "computer", press: click("[data-artifacts-nav]"), done: shown("[data-wall-artifact], .ib-wall-tile") },

  { id: "resize-list", says: "Resize the window, the list", group: "window", from: "list", on: "computer", ready: (w) => w.size(1900, 1000), press: (w) => w.size(1300, 1000), done: "innerWidth === 1300" },
  { id: "resize-thread", says: "Resize the window, a long thread open", group: "window", from: "long", on: "computer", ready: (w) => w.size(1900, 1000), press: (w) => w.size(1300, 1000), done: "innerWidth === 1300" },
];
