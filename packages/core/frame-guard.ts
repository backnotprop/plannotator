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
 *   changed before the click, the press goes without answers (`unanswered: "changed"`). `plannotator.send` never
 *   answers anything, and no other key, scroll or click does.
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
    var pointed = function(e) { if (e.isTrusted) { drop(); mine = true; } };
    listen(window, 'pointerdown', pointed, true);
    listen(window, 'mousedown', pointed, true);
    // Leaving ends the focus a Tab brought: that Tab's word, here or still on its way, counts for nothing after it.
    listen(window, 'blur', function(e) { if (e.isTrusted && targetOf(e) === window) { drop(); mine = false; tabAt = -1e9; blurAt = clock(); } }, true);
    // When the focus event was made, on the wall clock the host's Tab time is on: now, less the event's age on the
    // frame's own monotonic clock (a page busy past TAB_MS runs this late). Not timeOrigin + timeStamp: that is the
    // monotonic clock read as a date, which drifts from Date.now() (seconds after a sleep, and per document), so it
    // would misjudge the host's Date.now() stamp.
    var perf = performance;
    var perfNow = callOf(perf.now);
    listen(window, 'focus', function(e) {
      if (!e.isTrusted || targetOf(e) !== window) return;
      focusStamp = stampOf(e);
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
    var watch = function(e) {
      if (!e.isTrusted) return;
      happening = e;
      var type = typeOf(e);
      if (type === 'keydown') {
        if (repeatOf(e)) return;
        if (mine) startPress();
        else if (stampOf(e) - focusStamp <= TAB_MS) { startPress(); press.held = true; }
        return;
      }
      if (!mine || press) return;
      if (type === 'click') {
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
    var pressStart = function(e) {
      pressedAt = null;
      var control = controlOf(e);
      if (!control) return;
      // What a person pressed is read and kept now, and what changed before this is not this press's.
      if (watcher) { try { watchTake(watcher); } catch (ex) {} }
      var r = objectOf(null);
      r.control = control;
      r.raw = attr(control, 'data-pn-answers');
      r.label = labelOf(control);
      // No watcher (an old engine): a change cannot be seen, so the press answers nothing.
      r.changed = !watcher;
      pressedAt = r;
    };
    listen(window, 'pointerdown', function(e) {
      if (!e.isTrusted) return;
      if (buttonOf(e) === 0) pressStart(e);
      else pressedAt = null;
    }, true);
    listen(window, 'keydown', function(e) {
      if (!e.isTrusted || repeatOf(e)) return;
      var k = keyOf(e);
      if (k === 'Enter' || k === ' ' || k === 'Spacebar') pressStart(e);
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
      // The control pressed, or one the page put in its place that answers the same and says the same words; one put in
      // its place that answers or says anything else answers nothing and says so.
      if (r && control) {
        var raw = attr(control, 'data-pn-answers');
        if (r.control === control || (raw === r.raw && labelOf(control) === r.label)) {
          c.label = r.label;
          if (r.raw !== null) {
            if (r.changed || raw !== r.raw || labelOf(control) !== r.label) c.unanswered = true;
            else { try { c.answers = parse(r.raw); } catch (ex) { c.answers = r.raw; } }
          }
        } else if (r.raw !== null || raw !== null) c.unanswered = true;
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
      if (!raw) raw = attr(el, 'aria-label') || attr(el, 'title') || '';
      return squash(Str(raw));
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
      if (took && took.answers !== undefined) msg.answers = took.answers;
      else if (took && took.unanswered) msg.unanswered = 'changed';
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
      if (!el || tagOf(el) === 'FORM') return;
      var raw = attr(el, 'data-pn-value');
      var value;
      if (raw !== null) { try { value = parse(raw); } catch (ex) { value = raw; } }
      send(attr(el, 'data-pn-action'), value, el, 'click', clicked && clicked.e === e ? clicked : null);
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
