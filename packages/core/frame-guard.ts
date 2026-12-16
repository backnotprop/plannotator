/**
 * The frame guard: the first script in a framed page, and the only way a person's link click (bridge protocol 2)
 * or a person's action in the page (artifact-action.ts) reaches the host. Here in core so both hosts put the same
 * guard in their documents: ui's HtmlViewer (re-exported from ui's linkGuard.ts, which explains the link half) and
 * the Inbox's served embed document (html-embed.ts `withEmbedActions`).
 *
 * - It makes a MessageChannel and offers one end to the host at once (`plannotator-bridge-link-offer`, with the key
 *   of this load). It keeps the other end in its closure: no page script can ever reach it.
 * - The key is the load's: inline, or `__pnk` in a served frame's query (taken out of the address here; the page can
 *   still read it in its navigation timing entry, which gains it nothing: this offer, made before any page script
 *   runs, is the one the host takes for that key). A document the frame navigated to itself has no key and offers nothing.
 * - Every built-in it uses later is read now, before a page script can replace it.
 *
 * Actions (`actions` true: only when the host asked for them for this load):
 * - A person's press is a trusted click, key press (not auto-repeat) or main-button pointer release, or a trusted change of a `<select>`, while the
 *   frame has the person's own focus: a real pointer press in it, or focus that came in with their Tab in the host
 *   (the host says when they pressed it, on the port; a key pressed as focus comes in waits in the frame for that
 *   word, at most TAB_MS, and is sent with it or dropped). Focus the page took with its own focus() never counts. A press lasts for the task it was
 *   dispatched in and carries ONE send: a label's forwarded click, or Enter's click, shares it.
 * - A send leaves only while a trusted click, key press, submit or change is being dispatched (its eventPhase is not
 *   0) and the press is unspent. So a timer, `element.click()`, `dispatchEvent`, `requestSubmit()` from a timer and a
 *   window `postMessage` never get out, and a click that submits a form (click, then submit) sends once.
 * - `[data-pn-action]` sends on a person's click (after the page's own handlers; one that cancelled the click wins),
 *   `<form data-pn-action>` on its submit (after the page's own submit handlers; one that cancelled it wins), which the
 *   guard always cancels (nothing reloads or navigates). Password fields are never sent.
 *   `window.plannotator.send(name, value)` sends from the page's own handler and answers whether it left; the host's
 *   answer (did it land) comes as a `plannotator-ack` event on the window, `detail` `{ id, action, ok, reason,
 *   answered? }`. `data-pn-answers` on the control pressed says what the press also answers in the page's thread
 *   (artifact-action.ts `answers`): only for the person's click (Enter or Space on it included) or the submit it
 *   makes, on a real control (a button, link, input, summary, label, a button-like role, or a `data-pn-action`). The
 *   guard reads the control, its `data-pn-answers` and its label when the press starts (pointer down, or the key
 *   down), in its first window listener, before any page script of that press, and sends from that record: if either
 *   changed before the click, the press goes without answers (`unanswered: "changed"`). Enter or Space answers only
 *   on a control the person moved to themselves and can see (`chosen` and `seeable` below): where the browser's own
 *   focus landed for their Tab, pointer press or arrow key (or their Tab in from the host), not a page's focus(), and
 *   drawn where they see it at the press. Enter in a form's field they moved to answers with the form's default
 *   button, the one the browser presses, when it looks like a normal control (PLAIN_SIDE, PLAIN_OPACITY). Anything
 *   else still presses and answers nothing (`unanswered: "moved"`). A control with no `data-pn-answers` at the press
 *   that has them once the page's own handlers of that click ran answers with them (its Send set them from the
 *   picks), only while it still says what it said at the press and the person used another control or field of the
 *   page since their last answered press; else `unanswered: "changed"` (and those answers stay late for its next
 *   press). Answers that cannot be read (not JSON, or another shape) send the press with `unanswered: "unreadable"`.
 *   A control with `data-pn-answers` and no `data-pn-action` sends with its label as the action (its accessible name
 *   when it shows no words, else its kind). A key held down is one press.
 *   `plannotator.send` never answers anything, and no other key, scroll or click does.
 * - The envelope has no prototype, and every built-in the guard calls later is captured here, before page script.
 *
 * Files (`files` true, with actions): an `<img src="name">` draws that picture of the page's own message, near the
 * screen only (PAGE_FILES_MESSAGE, PAGE_FILE_MESSAGE). The host decides what a name is: the page only names one.
 * One ask per name and width for the load: a picture named again draws from the same blob: address, or waits on that
 * ask, and one whose file did not load is the page's own address again with no new ask.
 *
 * A dependency-free string, like BRIDGE_SCRIPT and the sandbox shim: no backslashes, backticks or closing script tag.
 */

/** What the guard sends on its port for one gesture. Additive to bridge protocol 2 (no version bump). */
export const ARTIFACT_ACTION_MESSAGE = "plannotator-bridge-action";

/**
 * Host to guard, on the same port, for each action: `{ type, id, ok, reason? }` (whether it landed). The guard hands
 * it to the page as a `plannotator-ack` event on its window (`detail` `{ id, action, ok, reason }`).
 */
export const ARTIFACT_ACK_MESSAGE = "plannotator-bridge-action-ack";

/**
 * Host to guard: `{ type, at }`, the person's Tab (or Shift+Tab) in the host, pressed at `at` (Date.now()), moved focus
 * into this frame, so focus that came in with it is theirs. Sent to that frame only.
 */
export const ARTIFACT_FOCUS_MESSAGE = "plannotator-bridge-focus";

/**
 * Host to guard: `{ type, at }`, the person pressed a pointer or moved focus somewhere else in the host window (another
 * frame included) at `at` (Date.now()). What they had chosen in the page is theirs no more, until their next pointer
 * press in it or their Tab into it: so focus the page takes back after they left counts for nothing, whether or not
 * the browser blurred the frame (Playwright's Firefox does not).
 */
export const ARTIFACT_AWAY_MESSAGE = "plannotator-bridge-away";

/**
 * Host to guard, once per load (files on): `{ type, files: [{ name, width?, height? }] }`, the pictures of the page's
 * own message, by name. A page names one in an `<img src>` (`harbor-001.png`).
 */
export const PAGE_FILES_MESSAGE = "plannotator-bridge-files";

/**
 * Guard to host: `{ type, req, name, px }`, one of those files near the screen, drawn `px` device pixels wide (0: not
 * laid out). Host to guard: `{ type, req, blob? }`, its bytes, or none (it is not one of them, or did not load).
 */
export const PAGE_FILE_MESSAGE = "plannotator-bridge-file";

/** The frame's one offer per load: `{ type, key }`, with the port the guard keeps the other end of. */
export const LINK_OFFER_MESSAGE = "plannotator-bridge-link-offer";

/** What the guard sends on that port for a person's click: `{ type, href }` (the raw href, at most 2048 chars). */
export const LINK_CLICK_MESSAGE = "plannotator-bridge-link-click";

/** The query parameter that carries a served frame's key (removed by the guard). */
export const LINK_KEY_PARAM = "__pnk";

/** A load's key: 32 hex characters. */
export const LINK_KEY_RE = /^[0-9a-f]{32}$/;

/** The guard, as a function expression taking the key of this load (null: read `__pnk`) and whether actions are on. */
export const LINK_GUARD_FUNCTION = `(function(inlineKey, actions, files) {
  if (window.__plannotatorLinkGuard) return;
  var host = window.parent;
  if (!host || host === window) return;
  var KEY_PARAM = '${LINK_KEY_PARAM}=';
  var isKey = function(value) { return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value); };
  var key = isKey(inlineKey) ? inlineKey : null;
  // A served frame's address carries its own key (new for every load the host
  // starts); the page never sees it.
  try {
    var search = location.search;
    if (search.indexOf(KEY_PARAM) >= 0) {
      var kept = [];
      var parts = search.slice(1).split('&');
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].indexOf(KEY_PARAM) === 0) {
          var value = parts[i].slice(KEY_PARAM.length);
          if (isKey(value)) key = value;
        } else if (parts[i] !== '') {
          kept.push(parts[i]);
        }
      }
      var own = location.href.split('#')[0].split('?')[0];
      try { history.replaceState(history.state, '', own + (kept.length ? '?' + kept.join('&') : '') + location.hash); } catch (ex) {}
    }
  } catch (ex) {}
  if (!key) return;
  var channel;
  try { channel = new MessageChannel(); } catch (ex) { return; }
  var port = channel.port1;
  var callOf = Function.prototype.bind.bind(Function.prototype.call);
  var getterOf = function(proto, name) {
    var d = proto && Object.getOwnPropertyDescriptor(proto, name);
    return d && typeof d.get === 'function' ? callOf(d.get) : function(target) { return target[name]; };
  };
  var Str = String;
  var portPost = callOf(Object.getPrototypeOf(port).postMessage);
  var phaseOf = getterOf(Event.prototype, 'eventPhase');
  var targetOf = getterOf(Event.prototype, 'target');
  var nodeTypeOf = getterOf(Node.prototype, 'nodeType');
  var parentOf = getterOf(Node.prototype, 'parentElement');
  var closest = callOf(Element.prototype.closest);
  var attr = callOf(Element.prototype.getAttribute);
  var trim = callOf(String.prototype.trim);
  var slice = callOf(String.prototype.slice);
  var indexOf = callOf(String.prototype.indexOf);
  var test = callOf(RegExp.prototype.test);
  var scriptHref = /^javascript:/i;
  var LINK_CLICK = 'plannotator-bridge-link-click';
  // The person's click being dispatched. First on the path of every click: a
  // window capture listener registered before any page script ran.
  var current = null;
  window.addEventListener('click', function(e) { if (e.isTrusted) current = e; }, true);
  function clickedElement() {
    var e = current;
    if (!e || phaseOf(e) === 0) return null;
    var target = targetOf(e);
    if (!target) return null;
    return nodeTypeOf(target) === 1 ? target : parentOf(target);
  }
  function follow(kind, msg) {
    var href = msg && typeof msg.href === 'string' ? Str(msg.href) : '';
    if (!href || href.length > 2048) return false;
    var el = clickedElement();
    if (!el) return false;
    if (kind === 'link') {
      var link = closest(el, 'a,area');
      if (!link) return false;
      var raw = attr(link, 'href');
      if (typeof raw !== 'string') raw = attr(link, 'xlink:href');
      if (typeof raw !== 'string') return false;
      raw = trim(raw);
      if (!raw || test(scriptHref, raw) || slice(raw, 0, 2048) !== href) return false;
    } else if (kind === 'form') {
      if (!closest(el, 'button, input')) return false;
      if (indexOf(href, '?') < 0 || indexOf(href, '#') >= 0) return false;
    } else {
      return false;
    }
    try { portPost(port, { type: LINK_CLICK, href: href }); } catch (ex) { return false; }
    return true;
  }
  if (actions === true) {
    var ACTION = '${ARTIFACT_ACTION_MESSAGE}';
    var ACK = '${ARTIFACT_ACK_MESSAGE}';
    var FOCUS = '${ARTIFACT_FOCUS_MESSAGE}';
    var AWAY = '${ARTIFACT_AWAY_MESSAGE}';
    var typeOf = getterOf(Event.prototype, 'type');
    var preventedOf = getterOf(Event.prototype, 'defaultPrevented');
    var preventDefault = callOf(Event.prototype.preventDefault);
    var repeatOf = getterOf(KeyboardEvent.prototype, 'repeat');
    var dataOf = getterOf(MessageEvent.prototype, 'data');
    var listen = callOf(EventTarget.prototype.addEventListener);
    var dispatch = callOf(window.dispatchEvent);
    var hasFocus = callOf(Document.prototype.hasFocus);
    var doc = document;
    var tagOf = getterOf(Element.prototype, 'tagName');
    var hasAttr = callOf(Element.prototype.hasAttribute);
    var textOf = getterOf(HTMLElement.prototype, 'innerText');
    var contentOf = getterOf(Node.prototype, 'textContent');
    var elementsOf = getterOf(HTMLFormElement.prototype, 'elements');
    var lengthOf = getterOf(HTMLCollection.prototype, 'length');
    var itemOf = callOf(HTMLCollection.prototype.item);
    var submitterOf = getterOf(typeof SubmitEvent === 'function' ? SubmitEvent.prototype : null, 'submitter');
    var codeAt = callOf(String.prototype.charCodeAt);
    var charAt = callOf(String.prototype.charAt);
    var lower = callOf(String.prototype.toLowerCase);
    var hex = callOf(Number.prototype.toString);
    var getRandom = callOf(Crypto.prototype.getRandomValues);
    var cryptoRef = crypto;
    var Bytes = Uint8Array;
    var later = setTimeout;
    var FormDataRef = FormData;
    var CustomEventRef = CustomEvent;
    var eachField = callOf(FormData.prototype.forEach);
    var stringify = JSON.stringify;
    var parse = JSON.parse;
    var isArray = Array.isArray;
    var push = callOf(Array.prototype.push);
    var objectOf = Object.create;
    var KINDS = objectOf(null);
    KINDS.click = 'click'; KINDS.keydown = 'key'; KINDS.submit = 'submit'; KINDS.change = 'change';
    // The person's own focus in this frame: a real pointer press in it, or focus that came in with their Tab in the
    // host (the host says when they pressed it; focus arriving within TAB_MS of that, either order, is theirs). Never
    // the page's own focus() otherwise: a key the person meant for the host is never theirs here. It ends when the
    // frame's window loses focus.
    var mine = false;
    // Focus coming in with the window's: the window's focus event (entering), then the element the browser focused
    // first after it, an edge stop and not a script's (entered); tabbedIn once the host said a Tab brought it.
    var entering = null;
    var entered = null;
    var tabbedIn = false;
    // The element the browser itself focused in this task (an engine may focus it before the window's own event).
    var recent = null;
    var clock = Date.now;
    var TAB_MS = 300;
    var tabAt = -1e9;
    var focusAt = -1e9;
    var blurAt = -1e9;
    // When the focus event was made, on the frame's own event clock: a key's own time is compared with it, so a key the
    // person pressed at once still counts when the page kept the frame busy past TAB_MS before it was handled.
    var focusStamp = -1e9;
    var stampOf = getterOf(Event.prototype, 'timeStamp');
    // Focus came in with the Tab: at or after its keydown (the host's clock; one machine, one clock), and soon after.
    var cameWithTab = function() { return focusAt >= tabAt - 2 && focusAt - tabAt <= TAB_MS; };
    // A pointer press or focus leaving settles held keys too: they were not shown to be the person's, so they go.
    // When the person last pressed in this frame (a pointer or a key), on the host's clock: a host's word that they
    // left, sent before it, is stale.
    var pressClock = -1e9;
    var pointed = function(e) { if (e.isTrusted) { drop(); mine = true; holding = false; pressClock = clock(); } };
    listen(window, 'pointerdown', pointed, true);
    listen(window, 'mousedown', pointed, true);
    // Leaving ends the focus a Tab brought: that Tab's word, here or still on its way, counts for nothing after it.
    listen(window, 'blur', function(e) { if (e.isTrusted && targetOf(e) === window) { drop(); mine = false; tabbedIn = false; entering = null; entered = null; tabAt = -1e9; blurAt = clock(); } }, true);
    // When the focus event was made, on the wall clock the host's Tab time is on: now, less the event's age on the
    // frame's own monotonic clock (a page busy past TAB_MS runs this late). Not timeOrigin + timeStamp: that is the
    // monotonic clock read as a date, which drifts from Date.now() (seconds after a sleep, and per document), so it
    // would misjudge the host's Date.now() stamp.
    var perf = performance;
    var perfNow = callOf(perf.now);
    listen(window, 'focus', function(e) {
      if (!e.isTrusted || targetOf(e) !== window) return;
      focusStamp = stampOf(e);
      entering = e;
      entered = recent && recent === activeOf(doc) && edgeStop(recent) ? recent : null;
      later(function() { if (entering === e) entering = null; }, 0);
      var age = 0;
      try { age = perfNow(perf) - focusStamp; } catch (ex) {}
      focusAt = clock() - (age > 0 ? age : 0);
      if (cameWithTab()) theirs();
    }, true);
    var sent = objectOf(null);
    // Sends of a key press made just after focus came in, before the host's word of a Tab arrived (it comes from
    // another process and can come after the key): kept here, sent once that word comes; dropped if it does not come
    // within TAB_MS, or the person presses in the frame or leaves it first.
    var held = null;
    var drop = function() {
      var list = held;
      held = null;
      if (!list) return;
      for (var i = 0; i < list.length; i++) answer(list[i].id, false, 'no_gesture');
    };
    var theirs = function() {
      mine = true;
      tabbedIn = true;
      // The first or last stop the browser brought focus to with this Tab is the person's own.
      if (entered && entered === activeOf(doc)) chosen = entered;
      var list = held;
      held = null;
      if (!list) return;
      for (var i = 0; i < list.length; i++) { try { portPost(port, list[i]); } catch (ex) {} }
    };
    var hold = function(msg) {
      if (!held) {
        var list = [];
        held = list;
        later(function() { if (held === list) drop(); }, TAB_MS);
      }
      push(held, msg);
    };
    var answer = function(id, ok, reason, answered) {
      if (!(id in sent)) return;
      var detail = objectOf(null);
      detail.id = id; detail.action = sent[id]; detail.ok = ok;
      if (typeof reason === 'string') detail.reason = reason;
      if (answered && typeof answered === 'object') { try { detail.answered = parse(stringify(answered)); } catch (ex) {} }
      delete sent[id];
      try { dispatch(window, new CustomEventRef('plannotator-ack', { detail: detail })); } catch (ex) {}
    };
    // The host's files for this page (files true), set below.
    var takeFiles = null;
    port.onmessage = function(m) {
      var d;
      // The captured getter; a host whose event is not the window's own kind (a test's) is read plainly.
      try { d = dataOf(m); } catch (ex) { d = m.data; }
      if (!d || typeof d !== 'object') return;
      if (takeFiles !== null && takeFiles(d)) return;
      if (d.type === AWAY) {
        var left = typeof d.at === 'number' && d.at === d.at ? d.at : clock();
        // A press in this frame after the host's word was sent is newer: the person came back.
        if (pressClock > left) return;
        chosen = null; byLabel = null; pending = null; recent = null; entering = null; entered = null; tabbedIn = false;
        tabAt = -1e9;
        if (left > blurAt) blurAt = left;
        return;
      }
      if (d.type === FOCUS) {
        var at = typeof d.at === 'number' && d.at === d.at ? d.at : clock();
        if (blurAt >= at - 2) return;
        tabAt = at;
        if (hasFocus(doc) && cameWithTab()) theirs();
        return;
      }
      if (d.type !== ACK || typeof d.id !== 'string') return;
      answer(d.id, d.ok === true, d.reason, d.answered);
    };
    var happening = null;
    var press = null;
    var buttonOf = getterOf(MouseEvent.prototype, 'button');
    var pointerIdGet = getterOf(typeof PointerEvent === 'function' ? PointerEvent.prototype : null, 'pointerId');
    var pointerIdOf = function(e) { try { return pointerIdGet(e); } catch (ex) { return undefined; } };
    // The last main-button release's press and pointer: a tap's click comes in a later task than its release.
    var release = null;
    var releaseId;
    var startPress = function() {
      var p = objectOf(null);
      p.spent = false;
      p.held = false;
      press = p;
      later(function() { if (press === p) press = null; }, 0);
    };
    // One press per gesture: a click forwarded from a label, or Enter's click after its keydown, shares the press
    // still open in that task. Every key press of the person's is a press of its own (keys typed fast can come before
    // that task's timer has run); auto-repeat never starts one.
    // A key held down: its repeats' clicks (Enter's) are that same press, until a key comes up or a pointer goes down.
    var holding = false;
    var watch = function(e) {
      if (!e.isTrusted) return;
      happening = e;
      var type = typeOf(e);
      if (type === 'keydown') {
        holding = repeatOf(e);
        if (holding) return;
        if (mine) startPress();
        else if (stampOf(e) - focusStamp <= TAB_MS) { startPress(); press.held = true; }
        return;
      }
      if (!mine || press) return;
      if (type === 'click') {
        if (holding) return;
        // The click of a release whose press was spent (the page sent from its pointerup) is that same gesture.
        var after = release;
        release = null;
        if (!(after && after.spent && pointerIdOf(e) === releaseId)) startPress();
      }
      else if (type === 'change') {
        var t = targetOf(e);
        if (t && nodeTypeOf(t) === 1 && tagOf(t) === 'SELECT') startPress();
      }
    };
    // A trusted change is not proof on its own (a page's click() on a checkbox makes one, and can switch the input's
    // type first), so a change counts only inside a press: a key's, a click's, or the person's own pointer release in
    // the frame, which a range's drag ends with. Only the main button's: a right or middle click sends nothing.
    listen(window, 'keyup', function(e) { if (e.isTrusted) holding = false; }, true);
    listen(window, 'pointerup', function(e) {
      if (!e.isTrusted || !mine || buttonOf(e) !== 0) return;
      if (!press) startPress();
      release = press;
      releaseId = pointerIdOf(e);
    }, true);
    listen(window, 'click', watch, true);
    listen(window, 'keydown', watch, true);
    listen(window, 'submit', watch, true);
    listen(window, 'change', watch, true);
    // What a press may answer. The control pressed (CONTROLS: the nearest at or above the press), its data-pn-answers
    // and its label, read when the press starts (a main-button pointer down, or Enter or Space down on the focused
    // control) in the guard's first window listener, before any page script of that press. A watcher sees the
    // attribute and the label's text change under the press, even one put back before the click. The click (Enter's
    // and Space's included) on that same control takes the record, again before the page's own listeners of it: a
    // change since the press start answers nothing and says so; anything else answers nothing at all.
    var CONTROLS = 'button, a, input, select, textarea, label, summary, [role=button], [role=link], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=tab], [role=checkbox], [role=radio], [role=switch], [data-pn-action]';
    var keyOf = getterOf(KeyboardEvent.prototype, 'key');
    var contains = callOf(Node.prototype.contains);
    var pressedAt = null;
    var clicked = null;
    var submitted = null;
    // One watcher on the whole document, made now (its options are read once, before page script can touch them). Only
    // what the press answers or the words it shows count as a change to the control pressed: its data-pn-answers set to
    // another value (even put back), or its words differing once a change inside it lands. A ripple, a class, a style
    // or an icon the page adds while the button is held is not one.
    var Watcher = typeof MutationObserver === 'function' ? MutationObserver : null;
    var recordTargetOf = Watcher ? getterOf(MutationRecord.prototype, 'target') : null;
    var recordTypeOf = Watcher ? getterOf(MutationRecord.prototype, 'type') : null;
    var recordOldOf = Watcher ? getterOf(MutationRecord.prototype, 'oldValue') : null;
    var seen = function(list) {
      var r = pressedAt;
      if (!r || r.changed || !list) return;
      var n = 0;
      try { n = list.length; } catch (ex) { r.changed = true; return; }
      for (var i = 0; i < n && !r.changed; i++) {
        try {
          var rec = list[i];
          var node = recordTargetOf(rec);
          if (!node || (node !== r.control && !contains(r.control, node))) continue;
          if (recordTypeOf(rec) === 'attributes') { if (node === r.control && (recordOldOf(rec) !== r.raw || attr(node, 'data-pn-answers') !== r.raw)) r.changed = true; }
          else if (labelOf(r.control) !== r.label) r.changed = true;
        } catch (ex) { r.changed = true; }
      }
    };
    var watcher = null;
    var watchTake = null;
    if (Watcher) {
      try {
        var watchOpts = objectOf(null);
        watchOpts.attributes = true; watchOpts.attributeFilter = ['data-pn-answers']; watchOpts.attributeOldValue = true; watchOpts.characterData = true; watchOpts.childList = true; watchOpts.subtree = true;
        watcher = new Watcher(seen);
        callOf(Watcher.prototype.observe)(watcher, doc, watchOpts);
        watchTake = callOf(Watcher.prototype.takeRecords);
      } catch (ex) { watcher = null; }
    }
    // The element the PERSON focused (chosen): Enter or Space answers only on it, and only while they can see it.
    // - Their press names where focus should go (pending), read in the guard's first listener of their own event from
    //   the document as the browser reads it: their pointer down, the nearest focusable at or above what they pressed
    //   (a label's control for a label); their Tab (Shift+Tab), the next (previous) stop in the page's tab order; their
    //   arrow key (Home, End) on a radio, or on an item of a menu, listbox, tab list, toolbar, grid or tree along its
    //   own axis, an item of that same group.
    // - It becomes chosen only by the first trusted focus that lands while that press lasts (its task; a pointer's until
    //   its release), on that element, made by the browser: no other event of the page still being dispatched (a
    //   page's focus() runs inside one of them). A group's roving item is the page's own focus(), so any item of it.
    // - Focus landing anywhere else drops the guess; focus leaving chosen ends it, and a script bringing focus back
    //   never restores it. Only the frame's window losing focus and getting it back on that same element does, and
    //   not once the host said the person pressed or focused something else in its window (AWAY): then only their
    //   next pointer press here or their Tab in.
    // - At the key press the element must be drawn where the person sees it (seeable below).
    var chosen = null;
    var startFrom = null;
    var queryDoc = callOf(Document.prototype.querySelectorAll);
    var bodyOf = getterOf(Document.prototype, 'body');
    var rootOf = getterOf(Document.prototype, 'documentElement');
    var countOf = getterOf(NodeList.prototype, 'length');
    var nodeAt = callOf(NodeList.prototype.item);
    var tabIndexOf = getterOf(HTMLElement.prototype, 'tabIndex');
    var matches = callOf(Element.prototype.matches);
    var position = callOf(Node.prototype.compareDocumentPosition);
    var shiftOf = getterOf(KeyboardEvent.prototype, 'shiftKey');
    var labelControlOf = getterOf(HTMLLabelElement.prototype, 'control');
    var checkedOf = getterOf(HTMLInputElement.prototype, 'checked');
    var formOf = getterOf(HTMLInputElement.prototype, 'form');
    var visible = typeof Element.prototype.checkVisibility === 'function' ? callOf(Element.prototype.checkVisibility) : null;
    var styleOf = getComputedStyle;
    var FOCUSABLE = 'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]';
    var WIDGETS = '[role=menu], [role=menubar], [role=listbox], [role=radiogroup], [role=tablist], [role=toolbar], [role=grid], [role=tree], [role=treegrid]';
    var NATIVE = 'a[href], area[href], button, input, select, textarea, summary, iframe';
    var indexOfEl = function(el) {
      var t = -1;
      try { t = tabIndexOf(el); } catch (ex) { t = hasAttr(el, 'tabindex') ? 0 : -1; }
      // An engine whose HTMLElement getter does not know a control's own default (a test DOM): the control's.
      return t < 0 && !hasAttr(el, 'tabindex') && matches(el, NATIVE) ? 0 : t;
    };
    var shown = function(el) {
      if (visible) { try { var o = objectOf(null); o.visibilityProperty = true; return visible(el, o); } catch (ex) {} }
      try { var st = styleOf(el); return st.display !== 'none' && st.visibility !== 'hidden'; } catch (ex2) { return false; }
    };
    var isRadio = function(el) { return tagOf(el) === 'INPUT' && typeAttr(el) === 'radio' && !!attr(el, 'name'); };
    var sameGroup = function(a, b) { return isRadio(a) && isRadio(b) && attr(a, 'name') === attr(b, 'name') && formOf(a) === formOf(b); };
    // The page's tab order now: positive tabindex first, then document order; one stop per named radio group (its
    // checked one, else its first, or its last going back).
    var tabOrder = function(back) {
      var all = queryDoc(doc, FOCUSABLE);
      var pos = [];
      var zero = [];
      var count = countOf(all);
      for (var i = 0; i < count; i++) {
        var el = nodeAt(all, i);
        var t = indexOfEl(el);
        if (!(t >= 0) || matches(el, ':disabled') || closest(el, '[inert]') || (tagOf(el) === 'INPUT' && typeAttr(el) === 'hidden') || !shown(el)) continue;
        if (t > 0) { var at = pos.length; push(pos, el); while (at > 0 && indexOfEl(pos[at - 1]) > t) { pos[at] = pos[at - 1]; pos[at - 1] = el; at--; } }
        else push(zero, el);
      }
      var list = [];
      var both = [pos, zero];
      for (var b = 0; b < 2; b++) for (var j = 0; j < both[b].length; j++) push(list, both[b][j]);
      var out = [];
      for (var k = 0; k < list.length; k++) {
        var r = list[k];
        if (isRadio(r)) {
          var group = [];
          var checked = null;
          for (var g = 0; g < list.length; g++) if (sameGroup(r, list[g])) { push(group, list[g]); if (checkedOf(list[g])) checked = list[g]; }
          if (r !== (checked || (back ? group[group.length - 1] : group[0]))) continue;
        }
        push(out, r);
      }
      return out;
    };
    var nextStop = function(from, back) {
      var list = tabOrder(back);
      var n = list.length;
      if (!n) return null;
      for (var i = 0; i < n; i++) if (list[i] === from) return back ? (i > 0 ? list[i - 1] : null) : (i < n - 1 ? list[i + 1] : null);
      if (!from || from === bodyOf(doc) || from === rootOf(doc)) return back ? list[n - 1] : list[0];
      // From a place no Tab stops at (text the person pressed, an element with tabindex -1): the next one after it.
      var best = null;
      for (var j = 0; j < n; j++) {
        if (indexOfEl(list[j]) !== 0) continue;
        var rel = position(from, list[j]);
        if (!back && (rel & 4)) return list[j];
        if (back && (rel & 2) && !(rel & 8)) best = list[j];
      }
      return best;
    };
    var edgeStop = function(el) {
      if (!el) return false;
      var list = tabOrder(false);
      if (list.length && (el === list[0] || el === list[list.length - 1])) return true;
      var back = tabOrder(true);
      return back.length > 0 && (el === back[0] || el === back[back.length - 1]);
    };
    var pointFocus = function(t) {
      for (var el = t; el && nodeTypeOf(el) === 1; el = parentOf(el)) {
        if ((indexOfEl(el) >= 0 || hasAttr(el, 'tabindex')) && !matches(el, ':disabled')) return el;
        if (tagOf(el) === 'LABEL') { try { var c = labelControlOf(el); if (c) return c; } catch (ex) {} }
      }
      return null;
    };
    var isItem = function(el) {
      if (!el || nodeTypeOf(el) !== 1 || closest(el, CONTROLS) !== el) return false;
      var tag = tagOf(el);
      if (tag === 'TEXTAREA' || tag === 'SELECT') return false;
      if (tag === 'INPUT') { var k = typeAttr(el); return k === 'radio' || k === 'checkbox' || k === 'button' || k === 'submit' || k === 'reset'; }
      return true;
    };
    var activeOf = getterOf(Document.prototype, 'activeElement');
    // The last of each event the browser dispatches around a press: a focus made while one of them is still being
    // dispatched was made by script inside it (the browser moves focus for a press only once its events are done).
    var flight = objectOf(null);
    var FLIGHT = ['keydown', 'keypress', 'keyup', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu', 'blur', 'focusout', 'focusin', 'change', 'input', 'beforeinput', 'select', 'selectstart', 'invalid', 'submit', 'reset', 'toggle', 'compositionend', 'touchstart', 'touchend'];
    var record = function(e) { flight[typeOf(e)] = e; };
    for (var fi = 0; fi < FLIGHT.length; fi++) listen(window, FLIGHT[fi], record, true);
    var midEvent = function(but) {
      for (var k in flight) { if (k === but) continue; try { if (phaseOf(flight[k]) !== 0) return true; } catch (ex) { return true; } }
      return false;
    };
    var pending = null;
    // Firefox focuses a label's control while the label's click is still being dispatched: that focus counts when the
    // press was on that label and nothing else is mid-dispatch, and only while the click was not cancelled (a page
    // that cancels it has stopped the browser's own focus; checked again at the key press).
    var byLabel = null;
    var labelFocus = function(g) {
      var c = flight.click;
      if (!c || midEvent('click')) return null;
      try {
        if (phaseOf(c) === 0 || preventedOf(c)) return null;
        var t = targetOf(c);
        if (t && nodeTypeOf(t) !== 1) t = parentOf(t);
        var lab = t ? closest(t, 'label') : null;
        return lab && labelControlOf(lab) === g ? c : null;
      } catch (ex) { return null; }
    };
    // A guess lasts while its press does: a key's task, a pointer's until the task after its release.
    var guess = function(p, timed) {
      pending = p;
      if (timed && p) later(function() { if (pending === p) pending = null; }, 0);
    };
    listen(window, 'focus', function(e) {
      if (!e.isTrusted) return;
      var g = targetOf(e);
      if (!g || g === window || nodeTypeOf(g) !== 1) return;
      // Focus again on what is chosen with no blur between (an engine that repeats it): nothing moved.
      if (g === chosen) return;
      var p = pending;
      var w = entering;
      pending = null; entering = null; chosen = null; byLabel = null;
      var made = !midEvent() && !(w && phaseOf(w) !== 0);
      recent = made ? g : null;
      if (made) later(function() { if (recent === g) recent = null; }, 0);
      // Focus that came in with the window's: its first or last stop, the browser's own, is the person's once the
      // host says their Tab brought it (theirs above), or at once when it already has.
      if (w) {
        entered = made && edgeStop(g) ? g : null;
        // Their Tab in (once the host says so), or their pointer press that brought the focus in with it.
        if ((entered && tabbedIn) || (made && p && !p.rove && g === p.el)) chosen = g;
        return;
      }
      entered = null;
      if (!p) return;
      if (p.rove) { if (g !== p.from && isItem(g) && (p.widget ? contains(p.widget, g) : sameGroup(p.from, g))) chosen = g; return; }
      if (g !== p.el) return;
      if (made) { chosen = g; return; }
      var c = labelFocus(g);
      if (c) { chosen = g; byLabel = c; }
    }, true);
    listen(window, 'blur', function(e) {
      if (e.isTrusted && targetOf(e) === chosen) chosen = null;
    }, true);
    // Arrow keys move along a group's own axis: a toolbar's, tab list's or menu bar's Left and Right (unless it says
    // vertical), a menu's, listbox's or tree's Up and Down (unless it says horizontal); a radio group and a grid all four.
    var alongAxis = function(w, k) {
      if (!w || k === 'Home' || k === 'End') return true;
      var role = attr(w, 'role');
      if (role === 'radiogroup' || role === 'grid' || role === 'treegrid') return true;
      var o = attr(w, 'aria-orientation');
      var vertical = o === 'vertical' || (o !== 'horizontal' && (role === 'menu' || role === 'listbox' || role === 'tree'));
      return vertical ? k === 'ArrowUp' || k === 'ArrowDown' : k === 'ArrowLeft' || k === 'ArrowRight';
    };
    // Drawn where the person sees it, read with the browser's own layout: shown, not faded out with its ancestors
    // (together at least a quarter opaque), a box of at least MIN_SIDE on each side, its centre in the view, and the
    // element hit there is it, something inside it, or a label of it. A checkbox or radio drawn by its label (the
    // native one hidden) counts by a label drawn so.
    var MIN_SIDE = 6;
    // The button Enter in a field presses is never the one the person looked at, so it must look like a normal control:
    // at least 16 px each side and half opaque (an 8 px button at 30% is not one).
    var PLAIN_SIDE = 16;
    var PLAIN_OPACITY = 0.5;
    var rectOf = callOf(Element.prototype.getBoundingClientRect);
    var hitAt = callOf(Document.prototype.elementFromPoint);
    var propOf = callOf(CSSStyleDeclaration.prototype.getPropertyValue);
    var rx = getterOf(DOMRectReadOnly.prototype, 'x');
    var ry = getterOf(DOMRectReadOnly.prototype, 'y');
    var rw = getterOf(DOMRectReadOnly.prototype, 'width');
    var rh = getterOf(DOMRectReadOnly.prototype, 'height');
    var hostOf = typeof ShadowRoot === 'function' ? getterOf(ShadowRoot.prototype, 'host') : null;
    var parentNodeOf = getterOf(Node.prototype, 'parentNode');
    var labelsOf = getterOf(HTMLInputElement.prototype, 'labels');
    var opaque = function(el, least) {
      var o = 1;
      for (var n = el; n; ) {
        var type = nodeTypeOf(n);
        if (type === 11 && hostOf) { n = hostOf(n); continue; }
        if (type !== 1) break;
        var st = styleOf(n);
        var raw = propOf(st, 'opacity');
        var v = raw === '' ? 1 : +raw;
        if (v === v) o *= v;
        // A filter's opacity() fades it the same way (a number, or a percentage).
        var f = propOf(st, 'filter');
        var at = f ? indexOf(f, 'opacity(') : -1;
        while (at >= 0) {
          var close = indexOf(f, ')', at);
          var arg = trim(slice(f, at + 8, close < 0 ? f.length : close));
          var pct = arg !== '' && charAt(arg, arg.length - 1) === '%';
          var fv = arg === '' ? 1 : +(pct ? slice(arg, 0, arg.length - 1) : arg) / (pct ? 100 : 1);
          if (fv === fv) o *= fv;
          at = close < 0 ? -1 : indexOf(f, 'opacity(', close);
        }
        if (propOf(st, 'display') === 'none') return false;
        n = parentNodeOf(n);
      }
      var vis = propOf(styleOf(el), 'visibility');
      return o >= least && vis !== 'hidden' && vis !== 'collapse';
    };
    var drawn = function(el, owner, plain) {
      try {
        if (!shown(el) || !opaque(el, plain ? PLAIN_OPACITY : 0.25)) return false;
        var r = rectOf(el);
        var w = rw(r), h = rh(r);
        var least = plain ? PLAIN_SIDE : MIN_SIDE;
        if (!(w >= least && h >= least)) return false;
        var hit = hitAt(doc, rx(r) + w / 2, ry(r) + h / 2);
        if (!hit) return false;
        if (hit === el || contains(el, hit)) return true;
        var lab = closest(hit, 'label');
        return !!lab && tagOf(owner) !== 'LABEL' && labelControlOf(lab) === owner;
      } catch (ex) { return false; }
    };
    var seeable = function(el, plain) {
      if (!el || nodeTypeOf(el) !== 1) return false;
      if (drawn(el, el, plain)) return true;
      if (tagOf(el) !== 'INPUT') return false;
      var kind = typeAttr(el);
      if (kind !== 'checkbox' && kind !== 'radio') return false;
      var labels;
      try { labels = labelsOf(el); } catch (ex) { return false; }
      var n = labels ? countOf(labels) : 0;
      for (var i = 0; i < n; i++) if (drawn(nodeAt(labels, i), nodeAt(labels, i))) return true;
      return false;
    };
    var ownFocus = function(e) {
      var t = targetOf(e);
      if (t && t === chosen) return seeable(t) && !(byLabel && preventedOf(byLabel));
      // Keys pressed as focus came in, before the host's word of the Tab: the first or last stop (the key is held).
      return !mine && stampOf(e) - focusStamp <= TAB_MS && edgeStop(t) && seeable(t);
    };
    var pressStart = function(e, moved, button) {
      pressedAt = null;
      var control = button || controlOf(e);
      if (!control) return;
      // What a person pressed is read and kept now, and what changed before this is not this press's.
      if (watcher) { try { watchTake(watcher); } catch (ex) {} }
      var r = objectOf(null);
      r.control = control;
      r.raw = attr(control, 'data-pn-answers');
      r.label = labelOf(control);
      // No watcher (an old engine): a change cannot be seen, so the press answers nothing.
      r.changed = !watcher;
      r.moved = moved === true;
      // Enter in a form's field: the button the browser presses for it; anything that fails says "moved".
      r.field = !!button;
      pressedAt = r;
    };
    // The button Enter in a form's field presses (the browser's implicit submission): the form's default button, the
    // first submit button of the form in tree order, when it can be pressed.
    var NO_FIELD = '|button|submit|reset|image|file|hidden|';
    var buttonTypeOf = getterOf(HTMLButtonElement.prototype, 'type');
    var defaultButton = function(t) {
      try {
        if (!t || nodeTypeOf(t) !== 1 || tagOf(t) !== 'INPUT' || indexOf(NO_FIELD, '|' + typeAttr(t) + '|') >= 0) return null;
        var form = formOf(t);
        var list = form ? elementsOf(form) : null;
        var n = list ? lengthOf(list) : 0;
        for (var i = 0; i < n; i++) {
          var c = itemOf(list, i);
          var tag = tagOf(c);
          var submits = tag === 'BUTTON' ? lower(Str(buttonTypeOf(c))) === 'submit' : tag === 'INPUT' && (typeAttr(c) === 'submit' || typeAttr(c) === 'image');
          if (submits) return matches(c, ':disabled') ? null : c;
        }
      } catch (ex) {}
      return null;
    };
    // What data-pn-answers says, as the host reads it (artifact-action.ts readArtifactAnswers): a question, its
    // pick and an optional note, or an action item and its mark (a note only with cant). Null: it cannot be read (not JSON, or another shape).
    var keysOf = Object.keys;
    var hasKey = function(list, name) { for (var i = 0; i < list.length; i++) if (list[i] === name) return true; return false; };
    var readAnswers = function(raw) {
      var v;
      try { v = parse(raw); } catch (ex) { return null; }
      if (!v || typeof v !== 'object' || isArray(v)) return null;
      var k = keysOf(v);
      var text = function(x) { return typeof x === 'string' && trim(x) !== ''; };
      if (hasKey(k, 'question')) {
        if (k.length !== (hasKey(k, 'note') ? 3 : 2) || !hasKey(k, 'pick') || !text(v.question)) return null;
        if (hasKey(k, 'note') && typeof v.note !== 'string') return null;
        var p = v.pick;
        if (typeof p === 'string') return v;
        if (!isArray(p)) return null;
        for (var i = 0; i < p.length; i++) if (typeof p[i] !== 'string') return null;
        return v;
      }
      if (!hasKey(k, 'item') || !hasKey(k, 'result') || !text(v.item)) return null;
      if (v.result === 'cant') return k.length === 3 && hasKey(k, 'note') && typeof v.note === 'string' ? v : null;
      return (v.result === 'done' || v.result === 'skip') && k.length === 2 ? v : null;
    };
    // The person's own input in this page since their last answered press: a trusted input or change, inside their
    // press, on what they focused or pressed; or their click on a control that sent nothing (a picture they toggle).
    var used = null;
    var touching = null;
    // Answers refused here stay late for that control's next press (a Continue whose last press set them): the person's
    // own input still has to come first.
    var refused = new WeakMap();
    var refusedOf = callOf(WeakMap.prototype.get);
    var refusedSet = callOf(WeakMap.prototype.set);
    var usedBefore = function(control, label) {
      var t = touching;
      touching = null;
      if (t && !(t.press && t.press.spent)) used = t;
      var u = used;
      return !!u && !!control && u.control !== control && !(label !== '' && u.label === label);
    };
    var typed = function(e) {
      if (!e.isTrusted || !mine || !press) return;
      var t = targetOf(e);
      if (!t || nodeTypeOf(t) !== 1 || (t !== chosen && t !== pointFocus(startFrom))) return;
      var u = objectOf(null);
      u.control = t; u.label = labelOf(t);
      used = u;
    };
    listen(window, 'input', typed, true);
    listen(window, 'change', typed, true);
    // A control with no data-pn-answers at its press that has them once the page's own handlers of its click ran (a
    // Send that reads the picks and sets what it answers): read now, when the press sends.
    // They count only when the control still says what it said at the press (a Next renamed Send answers nothing) and
    // the person used another control or field of this page since their last answered press (t.fresh): answers that
    // appeared only after the press are ones their own input could have made, never a step they first see after it.
    var lateAnswers = function(t) {
      if (!t || !t.late || t.answers !== undefined || t.unanswered) return;
      var raw = attr(t.control, 'data-pn-answers');
      if (raw === null) return;
      if (t.late !== 'answer') { t.unanswered = t.late; return; }
      if (!t.fresh || labelOf(t.control) !== t.label) { t.unanswered = 'changed'; refusedSet(refused, t.control, raw); return; }
      var got = readAnswers(raw);
      if (got) t.answers = got; else t.unanswered = 'unreadable';
    };
    listen(window, 'pointerdown', function(e) {
      if (!e.isTrusted) return;
      startFrom = targetOf(e);
      var to = pointFocus(startFrom);
      // Pressed on what already has focus: no focus event comes, and it is theirs as if it had.
      if (to && to === activeOf(doc)) { chosen = to; guess(null); }
      else guess(to ? { el: to, rove: false } : null, false);
      if (buttonOf(e) === 0) pressStart(e);
      else pressedAt = null;
    }, true);
    // A pointer's guess ends with the task after its release (a label's click focuses its control in the release's).
    var released = function(e) { if (e.isTrusted && pending && !pending.rove) guess(pending, true); };
    listen(window, 'pointerup', released, true);
    listen(window, 'click', released, true);
    listen(window, 'keydown', function(e) {
      if (!e.isTrusted) return;
      pressClock = clock();
      var k = keyOf(e);
      guess(null);
      if (k === 'Tab') {
        var from = targetOf(e);
        if ((!from || from === bodyOf(doc)) && startFrom) from = startFrom;
        startFrom = null;
        var next = nextStop(from, shiftOf(e));
        var t = objectOf(null);
        t.el = next; t.rove = false;
        if (next) guess(t, true);
      } else if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home' || k === 'End') {
        var on = targetOf(e);
        if (on === chosen && isItem(on)) {
          var r = objectOf(null);
          r.rove = true;
          r.from = on;
          r.widget = isRadio(on) ? null : closest(on, WIDGETS);
          if ((r.widget || isRadio(on)) && alongAxis(r.widget, k)) guess(r, true);
        }
      }
      if (repeatOf(e)) return;
      var field = k === 'Enter' ? defaultButton(targetOf(e)) : null;
      if (field) pressStart(e, !(ownFocus(e) && seeable(field, true)), field);
      else if (k === 'Enter' || k === ' ' || k === 'Spacebar') pressStart(e, !ownFocus(e));
      else pressedAt = null;
    }, true);
    listen(window, 'click', function(e) {
      if (!e.isTrusted) return;
      var r = pressedAt;
      pressedAt = null;
      if (r && watcher) { try { pressedAt = r; seen(watchTake(watcher)); } catch (ex) { r.changed = true; } pressedAt = null; }
      var control = controlOf(e);
      var c = objectOf(null);
      c.e = e; c.control = control; c.press = press; c.unanswered = false;
      c.label = labelOf(control);
      c.fresh = usedBefore(control, c.label);
      touching = c.press && control ? c : null;
      // The control pressed, or one the page put in its place that answers the same and says the same words; one put in
      // its place that answers or says anything else answers nothing and says so.
      if (r && control) {
        var raw = attr(control, 'data-pn-answers');
        // Enter in a field: what fails says to click it instead.
        var changed = r.moved || r.field ? 'moved' : 'changed';
        if (r.control === control || (raw === r.raw && labelOf(control) === r.label)) {
          c.label = r.label;
          var same = !r.changed && raw === r.raw && labelOf(control) === r.label;
          if (r.raw !== null) {
            if (r.moved || !same) c.unanswered = changed;
            else if (r.control === control && refusedOf(refused, control) === r.raw) c.late = 'answer';
            else { var got = readAnswers(r.raw); if (got) c.answers = got; else c.unanswered = 'unreadable'; }
          } else if (r.control === control) c.late = r.moved || !same ? changed : 'answer';
        } else if (r.raw !== null || raw !== null) c.unanswered = changed;
      }
      clicked = c;
    }, true);
    listen(window, 'submit', function(e) {
      if (!e.isTrusted) return;
      var form = targetOf(e);
      var s2 = objectOf(null);
      s2.e = e; s2.control = null; s2.press = press; s2.unanswered = false;
      s2.label = labelOf(submitterOf(e) || form);
      submitted = s2;
    }, true);
    var spend = function() {
      var e = happening;
      if (!e || phaseOf(e) === 0 || !press || press.spent) return null;
      press.spent = true;
      return e;
    };
    var squash = function(s) {
      var out = '';
      var gap = false;
      for (var i = 0; i < s.length; i++) {
        var c = codeAt(s, i);
        if (c <= 32 || c === 160) gap = out !== '';
        else { if (gap) out += ' '; gap = false; out += charAt(s, i); }
      }
      return out;
    };
    // An input's own type, read with the getter taken before page script ran: an attribute named type in another
    // namespace (which getAttribute can return first) never changes what the input is.
    var inputTypeOf = getterOf(HTMLInputElement.prototype, 'type');
    var typeAttr = function(el) { try { return lower(Str(inputTypeOf(el))); } catch (ex) { return ''; } };
    var labelOf = function(el) {
      if (!el) return '';
      var raw = '';
      if (tagOf(el) === 'INPUT') {
        var kind = typeAttr(el);
        if (kind === 'submit' || kind === 'button' || kind === 'reset') raw = attr(el, 'value') || '';
      } else {
        try { raw = textOf(el); } catch (ex) { try { raw = contentOf(el); } catch (ex2) { raw = ''; } }
      }
      var words = squash(Str(raw));
      // No words of its own (a checkbox, a picture button): its accessible name, as a screen reader would say it.
      if (words === '') words = squash(Str(attr(el, 'aria-label') || altOf(el) || attr(el, 'title') || labelTextOf(el) || (tagOf(el) === 'INPUT' ? attr(el, 'value') : '') || ''));
      return words;
    };
    var queryOne = callOf(Element.prototype.querySelector);
    var altOf = function(el) {
      var img = tagOf(el) === 'IMG' || (tagOf(el) === 'INPUT' && typeAttr(el) === 'image') ? el : queryOne(el, 'img[alt]');
      return img ? attr(img, 'alt') : '';
    };
    // The text of the labels of a field (a <label for> or one around it).
    var LABELLED = objectOf(null);
    LABELLED.INPUT = getterOf(HTMLInputElement.prototype, 'labels'); LABELLED.SELECT = getterOf(HTMLSelectElement.prototype, 'labels');
    LABELLED.TEXTAREA = getterOf(HTMLTextAreaElement.prototype, 'labels'); LABELLED.BUTTON = getterOf(HTMLButtonElement.prototype, 'labels');
    var labelTextOf = function(el) {
      var get = LABELLED[tagOf(el)];
      if (!get) return '';
      var out = '';
      try {
        var list = get(el);
        var n = list ? countOf(list) : 0;
        for (var i = 0; i < n && out === ''; i++) { var l = nodeAt(list, i); try { out = squash(Str(textOf(l))); } catch (ex) { out = squash(Str(contentOf(l))); } }
      } catch (ex) {}
      return out;
    };
    // What a control with no name at all is, in plain words: the row names the press by it.
    var KIND = objectOf(null);
    KIND.A = 'link'; KIND.SELECT = 'list'; KIND.TEXTAREA = 'text box'; KIND.SUMMARY = 'details'; KIND.LABEL = 'label';
    KIND.checkbox = 'checkbox'; KIND.radio = 'radio button'; KIND.image = 'picture button'; KIND.range = 'slider'; KIND['switch'] = 'switch';
    KIND.tab = 'tab'; KIND.option = 'option'; KIND.menuitem = 'menu item'; KIND.menuitemcheckbox = 'menu item'; KIND.menuitemradio = 'menu item'; KIND.link = 'link';
    var kindOf = function(el) {
      if (!el) return 'button';
      var tag = tagOf(el);
      var role = attr(el, 'role');
      if (tag === 'INPUT') { var k = typeAttr(el); return k in KIND ? KIND[k] : k === 'button' || k === 'submit' || k === 'reset' ? 'button' : 'field'; }
      if (role && role in KIND) return KIND[role];
      return tag in KIND ? KIND[tag] : 'button';
    };
    var controlOf = function(e) {
      var t = targetOf(e);
      if (t && nodeTypeOf(t) !== 1) t = parentOf(t);
      return t ? closest(t, CONTROLS) : null;
    };
    var newId = function() {
      var b = new Bytes(16);
      getRandom(cryptoRef, b);
      var s = 'act_';
      for (var i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + hex(b[i], 16);
      return s;
    };
    // took: the record of the press this send rides on (tookFor), whose label and answers it carries.
    var send = function(action, value, control, kind, took) {
      if (typeof action !== 'string') return false;
      action = trim(action);
      if (action === '') return false;
      var json;
      if (value !== undefined) { try { json = parse(stringify(value)); } catch (ex) { return false; } }
      var p = press;
      var e = spend();
      if (!e) return false;
      // No prototype: a setter the page put on Object.prototype never sees or rewrites the envelope.
      var msg = objectOf(null);
      msg.type = ACTION; msg.v = 1; msg.id = newId(); msg.action = action;
      // The label read before the page's own listeners of this click (or at its press), else the control's now.
      var t = took || (clicked && clicked.e === e ? clicked : null);
      msg.label = t ? t.label : labelOf(control || controlOf(e));
      msg.gesture = kind || KINDS[typeOf(e)] || 'click';
      if (json !== undefined) msg.value = json;
      lateAnswers(took);
      if (took && took.answers !== undefined) msg.answers = took.answers;
      else if (took && took.unanswered) msg.unanswered = took.unanswered;
      if (msg.answers !== undefined || msg.unanswered) { used = null; touching = null; }
      // Held for the host's word of a Tab: it has not left yet (false); its ack says whether it landed.
      if (p.held && !mine) {
        sent[msg.id] = action;
        hold(msg);
        return false;
      }
      try { portPost(port, msg); } catch (ex) { return false; }
      sent[msg.id] = action;
      return true;
    };
    var fieldsOf = function(form, submitter) {
      // Password fields are never sent: any case of type, and inputs outside the form tag that name it (form="id").
      var secret = objectOf(null);
      var controls = elementsOf(form);
      var count = controls ? lengthOf(controls) : 0;
      for (var i = 0; i < count; i++) {
        var c = itemOf(controls, i);
        if (c && tagOf(c) === 'INPUT' && typeAttr(c) === 'password') { var name = attr(c, 'name'); if (name) secret[name] = true; }
      }
      var out = objectOf(null);
      var data;
      try { data = new FormDataRef(form, submitter || undefined); } catch (ex) { data = new FormDataRef(form); }
      eachField(data, function(v, k) {
        if (typeof v !== 'string' || secret[k] === true) return;
        if (!(k in out)) out[k] = v;
        else if (isArray(out[k])) push(out[k], v);
        else out[k] = [out[k], v];
      });
      return out;
    };
    // A form that sends is never submitted (nothing reloads or navigates), and it sends after the page's own submit
    // handlers: one that cancelled the submit (its own check failed) sends nothing. Only a submit the browser fired.
    listen(window, 'submit', function(e) {
      var form = targetOf(e);
      if (!form || nodeTypeOf(form) !== 1 || !hasAttr(form, 'data-pn-action')) return;
      var cancelled = preventedOf(e);
      preventDefault(e);
      if (!e.isTrusted || cancelled) return;
      var submitter = submitterOf(e) || null;
      // The click that made this submit, on its submitter: its record; else the label read when the submit began.
      var took = submitter && clicked && clicked.control === submitter && clicked.press === press ? clicked : submitted && submitted.e === e ? submitted : null;
      send(attr(form, 'data-pn-action'), fieldsOf(form, submitter), submitter || form, 'submit', took);
    });
    listen(window, 'click', function(e) {
      if (!e.isTrusted || preventedOf(e)) return;
      var t = targetOf(e);
      if (t && nodeTypeOf(t) !== 1) t = parentOf(t);
      var el = t ? closest(t, '[data-pn-action]') : null;
      var took = clicked && clicked.e === e ? clicked : null;
      if (!el) {
        // A control that answers with no data-pn-action of its own: sent anyway, named by its words.
        lateAnswers(took);
        if (took && took.control && (took.answers !== undefined || took.unanswered)) send(took.label || kindOf(took.control), undefined, took.control, 'click', took);
        return;
      }
      if (tagOf(el) === 'FORM') return;
      var raw = attr(el, 'data-pn-value');
      var value;
      if (raw !== null) { try { value = parse(raw); } catch (ex) { value = raw; } }
      send(attr(el, 'data-pn-action'), value, el, 'click', took);
    });
    try {
      Object.defineProperty(window, 'plannotator', {
        // Never answers anything: only the pressed control's data-pn-answers does.
        value: Object.freeze({ send: function(action, value) { return send(action, value, null, null, null); } }),
        enumerable: false,
        writable: false,
        configurable: false
      });
    } catch (ex) {}
    var filesList = files;
    if (files === true || isArray(files)) {
      // The files of the page's own message, by name: an <img src="harbor-001.png"> (a name, not an address) waits
      // for the host's list of them; one there is drawn from the bytes the host hands over (a blob: address) once it
      // is near the screen, in a box of the file's own size until then; any other is let go as the page wrote it, so
      // it breaks (or loads) as it would and the page hears its own error event. Until then its load and error
      // events stay here, so the page's handlers hear only the file's own.
      var FILES = '${PAGE_FILES_MESSAGE}';
      var FILE = '${PAGE_FILE_MESSAGE}';
      var setAttr = callOf(Element.prototype.setAttribute);
      var rectOf = callOf(Element.prototype.getBoundingClientRect);
      var queryAll = callOf(Element.prototype.querySelectorAll);
      var docQueryAll = callOf(Document.prototype.querySelectorAll);
      var stopNow = callOf(Event.prototype.stopImmediatePropagation);
      var makeUrl = URL.createObjectURL;
      var weakGet = callOf(WeakMap.prototype.get);
      var weakSet = callOf(WeakMap.prototype.set);
      var decode = decodeURIComponent;
      var ceil = Math.ceil;
      var lastIndexOf = callOf(String.prototype.lastIndexOf);
      var PENDING = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      var recs = new WeakMap();
      var known = null;
      var asks = objectOf(null);
      var askSeq = 0;
      var io = null;
      var nameOf = function(src) {
        if (typeof src !== 'string') return null;
        src = trim(src);
        while (slice(src, 0, 2) === './') src = slice(src, 2);
        var first = charAt(src, 0);
        if (src === '' || first === '#' || first === '?') return null;
        // A path on the page's own server (an attached page's pictures come rewritten to its asset route): its name.
        if (first === '/') {
          if (charAt(src, 1) === '/') return null;
          src = slice(src, lastIndexOf(src, '/') + 1);
          if (src === '') return null;
        }
        var colon = indexOf(src, ':');
        var end = src.length;
        var marks = ['/', '?', '#'];
        for (var i = 0; i < 3; i++) { var at = indexOf(src, marks[i]); if (at >= 0 && at < end) end = at; }
        if (colon >= 0 && colon < end) return null;
        for (var k = 1; k < 3; k++) { var cut = indexOf(src, marks[k]); if (cut >= 0) src = slice(src, 0, cut); }
        try { return decode(src); } catch (ex) { return src; }
      };
      var show = function(r, src) { r.ours = src; setAttr(r.img, 'src', src); };
      var boxFor = function(f) {
        return f.w > 0 && f.h > 0 ? 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22' + f.w + '%22 height=%22' + f.h + '%22/%3E' : PENDING;
      };
      var release = function(r) {
        r.done = true;
        r.ours = null;
        setAttr(r.img, 'src', r.raw);
      };
      // near: the picture is on screen (the host loads those before the neighbours asked ahead).
      // One blob: address per name and width for this load (the host's copy that covers the drawn width, else the
      // whole picture): a picture named again draws from it, or waits on its one ask, and never asks again.
      var shared = objectOf(null);
      var widthFor = function(f, px) {
        var c = f && f.copies;
        if (px > 0 && c) for (var i = 0; i < c.length; i++) if (c[i] >= px) return c[i];
        return 0;
      };
      var live = function(r) { return !r.done && weakGet(recs, r.img) === r; };
      var draw = function(r, url) { r.real = true; r.url = url; show(r, url); };
      var ask = function(r, near) {
        if (r.asked || !live(r)) return;
        r.asked = true;
        if (io) io.unobserve(r.img);
        var ratio = window.devicePixelRatio;
        var px = ceil(rectOf(r.img).width * (typeof ratio === 'number' && ratio > 0 ? ratio : 1));
        var k = widthFor(known[r.name], px) + ':' + r.name;
        var s = shared[k];
        if (s && s.url) { draw(r, s.url); return; }
        if (s && s.failed) { release(r); return; }
        if (s) { push(s.waiting, r); return; }
        s = objectOf(null);
        s.url = null; s.failed = false; s.waiting = [r];
        shared[k] = s;
        var msg = objectOf(null);
        msg.type = FILE; msg.req = 'f' + (++askSeq); msg.name = r.name;
        msg.px = px;
        msg.near = near === true;
        asks[msg.req] = k;
        try { portPost(port, msg); } catch (ex) {}
      };
      // Near the screen: the picture and its neighbours in the page (a frame from another origin has no root margin).
      var nearby = function(img) {
        var own = weakGet(recs, img);
        if (own && known !== null && known[own.name]) ask(own, true);
        var all = docQueryAll(doc, 'img');
        for (var i = 0; i < all.length; i++) {
          if (all[i] !== img) continue;
          for (var j = i - 4; j <= i + 12; j++) {
            var o = j >= 0 && j < all.length ? weakGet(recs, all[j]) : null;
            if (o && known !== null && known[o.name]) ask(o);
          }
          return;
        }
      };
      // A page that scrolls itself (Full screen, the file pane): its own viewport is what the person sees, so the
      // pictures within a screen of it come in, also those an observer reported nothing for (WebKit, a frame that
      // opened in a dialog). A page as tall as its frame (an html block) has only the observer.
      var sweeping = false;
      var sweep = function() {
        sweeping = false;
        var root = doc.documentElement;
        var high = window.innerHeight;
        if (!root || known === null || !(high > 0) || root.scrollHeight <= high + 1) return;
        var all = docQueryAll(doc, 'img');
        for (var i = 0; i < all.length; i++) {
          var r = weakGet(recs, all[i]);
          if (!r || r.asked || r.done || !known[r.name]) continue;
          var box = rectOf(all[i]);
          if (box.bottom > -high && box.top < 2 * high) ask(r, box.bottom > 0 && box.top < high);
        }
      };
      var sweepSoon = function() { if (!sweeping) { sweeping = true; later(sweep, 60); } };
      listen(window, 'scroll', sweepSoon, true);
      listen(window, 'resize', sweepSoon, true);
      var place = function(r) {
        var f = known[r.name];
        if (!f) { release(r); return; }
        show(r, boxFor(f));
        if (io) io.observe(r.img); else ask(r);
        sweepSoon();
      };
      var claim = function(img) {
        var raw = attr(img, 'src');
        var r = weakGet(recs, img);
        // Our own address, or the page's own put back by release: nothing new.
        if (r && (r.ours !== null ? raw === r.ours : r.done && raw === r.raw)) return;
        if (r) { r.done = true; r.url = null; }
        var name = nameOf(raw);
        // Once the host's names are known, any other picture is left as the page wrote it.
        if (name === null || (known !== null && !known[name])) return;
        r = objectOf(null);
        r.img = img; r.raw = raw; r.name = name; r.ours = null; r.url = null; r.asked = false; r.real = false; r.done = false;
        weakSet(recs, img, r);
        if (known === null) show(r, PENDING); else place(r);
      };
      var visit = function(node) {
        if (!node || nodeTypeOf(node) !== 1) return;
        if (tagOf(node) === 'IMG') claim(node);
        var inner = queryAll(node, 'img');
        for (var i = 0; i < inner.length; i++) claim(inner[i]);
      };
      try {
        io = new IntersectionObserver(function(entries) {
          for (var i = 0; i < entries.length; i++) if (entries[i].isIntersecting) nearby(entries[i].target);
        });
      } catch (ex) { io = null; }
      try {
        new MutationObserver(function(list) {
          for (var i = 0; i < list.length; i++) {
            var m = list[i];
            if (m.type === 'attributes') { if (nodeTypeOf(m.target) === 1 && tagOf(m.target) === 'IMG') claim(m.target); continue; }
            for (var j = 0; j < m.addedNodes.length; j++) visit(m.addedNodes[j]);
          }
        }).observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      } catch (ex) {}
      var quiet = function(e) {
        var t = targetOf(e);
        var r = t && nodeTypeOf(t) === 1 ? weakGet(recs, t) : null;
        if (!r || r.done) return;
        // A stand-in's events stay here; the picture's own (its blob is kept for the load: others share it) go on.
        if (!r.real) stopNow(e);
      };
      listen(window, 'load', quiet, true);
      listen(window, 'error', quiet, true);
      var learn = function(list) {
        known = objectOf(null);
        for (var i = 0; i < list.length; i++) {
          var f = list[i];
          if (!f || typeof f.name !== 'string') continue;
          var size = objectOf(null);
          size.w = typeof f.width === 'number' ? ceil(f.width) : 0;
          size.h = typeof f.height === 'number' ? ceil(f.height) : 0;
          // The host's smaller copies of it, smallest first (PageFileName copies): which width a drawn size loads.
          size.copies = [];
          if (isArray(f.copies)) for (var c = 0; c < f.copies.length; c++) if (typeof f.copies[c] === 'number' && f.copies[c] > 0) push(size.copies, f.copies[c]);
          known[f.name] = size;
        }
      };
      // A host that built the document named its files in it (before any picture is parsed); a served one says later.
      if (isArray(filesList)) learn(filesList);
      takeFiles = function(d) {
        if (d.type === FILES) {
          if (known !== null) return true;
          learn(isArray(d.files) ? d.files : []);
          var all = docQueryAll(doc, 'img');
          for (var k = 0; k < all.length; k++) { var r = weakGet(recs, all[k]); if (r && !r.done) place(r); }
          return true;
        }
        if (d.type !== FILE || typeof d.req !== 'string') return false;
        var k2 = asks[d.req];
        delete asks[d.req];
        var s2 = typeof k2 === 'string' ? shared[k2] : null;
        if (!s2 || s2.url || s2.failed) return true;
        var list = s2.waiting;
        s2.waiting = [];
        var url = null;
        if (d.blob) { try { url = makeUrl(d.blob); } catch (ex) { url = null; } }
        // None (the host tried a few times): the pictures waiting on it go back to what the page wrote, and so does
        // any later one, with no new ask, until the page is opened again.
        if (url === null) s2.failed = true;
        else s2.url = url;
        for (var n = 0; n < list.length; n++) if (live(list[n])) { if (url === null) release(list[n]); else draw(list[n], url); }
        return true;
      };
    }
  }
  try {
    Object.defineProperty(window, '__plannotatorLinkGuard', {
      value: Object.freeze({ follow: follow }),
      enumerable: false,
      writable: false,
      configurable: false
    });
  } catch (ex) { return; }
  try { host.postMessage({ type: 'plannotator-bridge-link-offer', key: key }, '*', [channel.port2]); } catch (ex) {}
})`;

/** The guard's inline `<script>` for one load (inline path: first in the document). `actions`: the page may send actions. */
export function linkGuardScriptTag(key: string, options: { actions?: boolean; files?: boolean | readonly PageFileName[] } = {}): string {
  if (!LINK_KEY_RE.test(key)) throw new Error("link guard: the key must be 32 hex characters");
  // The host's files named in the document (no `<` of a name can end the script).
  const files = options.files === true ? ", true" : Array.isArray(options.files) ? `, ${JSON.stringify(options.files.map(({ name, width, height, copies }) => ({ name, width, height, copies }))).replace(/</g, "\\u003c")}` : "";
  return `<script>${LINK_GUARD_FUNCTION}('${key}'${options.actions ? `, true${files}` : ""});</script>`;
}

/** A file of the page's message as the guard knows it: its name, and its size in pixels when known. */
export interface PageFileName {
  name: string;
  width?: number;
  height?: number;
  /** The widths of the host's smaller copies of it, smallest first: the guard keeps one picture per name and width. */
  copies?: number[];
}

/** The guard for a served document whose key rides its address (`__pnk`), with actions and the message's files on. */
export const ACTION_GUARD_SCRIPT_TAG = `<script>${LINK_GUARD_FUNCTION}(null, true, true);</script>`;
