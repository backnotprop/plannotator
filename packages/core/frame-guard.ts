/**
 * The frame guard: the first script in a framed page, and the only way a person's link click (bridge protocol 2)
 * or a person's action in the page (artifact-action.ts) reaches the host. Here in core so both hosts put the same
 * guard in their documents: ui's HtmlViewer (re-exported from ui's linkGuard.ts, which explains the link half) and
 * the Inbox's served embed document (html-embed.ts `withEmbedActions`).
 *
 * - It makes a MessageChannel and offers one end to the host at once (`plannotator-bridge-link-offer`, with the key
 *   of this load). It keeps the other end in its closure: no page script can ever reach it.
 * - The key is the load's: inline, or `__pnk` in a served frame's query (read and removed here before any page
 *   script sees it). A document the frame navigated to itself has no key and offers nothing.
 * - Every built-in it uses later is read now, before a page script can replace it.
 *
 * Actions (`actions` true: only when the host asked for them for this load):
 * - A person's press is a trusted click or key press, or a trusted change of a `<select>`. It lasts for the task it
 *   was dispatched in and carries ONE send.
 * - A send leaves only while a trusted click, key press, submit or change is being dispatched (its eventPhase is not
 *   0) and the press is unspent. So a timer, `element.click()`, `dispatchEvent`, `requestSubmit()` from a timer and a
 *   window `postMessage` never get out, and a click that submits a form (click, then submit) sends once.
 * - `[data-pn-action]` sends on a person's click (after the page's own handlers; one that cancelled the click wins),
 *   `<form data-pn-action>` on its submit, which the guard always cancels first (nothing reloads or navigates).
 *   Password fields are never sent. `window.plannotator.send(name, value)` sends from the page's own handler and
 *   answers whether it left.
 *
 * A dependency-free string, like BRIDGE_SCRIPT and the sandbox shim: no backslashes, backticks or closing script tag.
 */
import { ARTIFACT_ACTION_LABEL_MAX, ARTIFACT_ACTION_MESSAGE, ARTIFACT_ACTION_NAME_MAX } from "./artifact-action";

/** The frame's one offer per load: `{ type, key }`, with the port the guard keeps the other end of. */
export const LINK_OFFER_MESSAGE = "plannotator-bridge-link-offer";

/** What the guard sends on that port for a person's click: `{ type, href }` (the raw href, at most 2048 chars). */
export const LINK_CLICK_MESSAGE = "plannotator-bridge-link-click";

/** The query parameter that carries a served frame's key (removed by the guard). */
export const LINK_KEY_PARAM = "__pnk";

/** A load's key: 32 hex characters. */
export const LINK_KEY_RE = /^[0-9a-f]{32}$/;

/** The guard, as a function expression taking the key of this load (null: read `__pnk`) and whether actions are on. */
export const LINK_GUARD_FUNCTION = `(function(inlineKey, actions) {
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
    var href = msg && typeof msg.href === 'string' ? String(msg.href) : '';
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
    var typeOf = getterOf(Event.prototype, 'type');
    var preventedOf = getterOf(Event.prototype, 'defaultPrevented');
    var preventDefault = callOf(Event.prototype.preventDefault);
    var tagOf = getterOf(Element.prototype, 'tagName');
    var hasAttr = callOf(Element.prototype.hasAttribute);
    var queryAll = callOf(Element.prototype.querySelectorAll);
    var textOf = getterOf(HTMLElement.prototype, 'innerText');
    var submitterOf = getterOf(typeof SubmitEvent === 'function' ? SubmitEvent.prototype : null, 'submitter');
    var codeAt = callOf(String.prototype.charCodeAt);
    var charAt = callOf(String.prototype.charAt);
    var hex = callOf(Number.prototype.toString);
    var getRandom = callOf(Crypto.prototype.getRandomValues);
    var cryptoRef = crypto;
    var later = setTimeout;
    var FormDataRef = FormData;
    var eachField = callOf(FormData.prototype.forEach);
    var stringify = JSON.stringify;
    var parse = JSON.parse;
    var isArray = Array.isArray;
    var push = callOf(Array.prototype.push);
    var objectOf = Object.create;
    var KINDS = { click: 'click', keydown: 'key', submit: 'submit', change: 'change' };
    var happening = null;
    var press = null;
    var startPress = function() {
      var p = { spent: false };
      press = p;
      later(function() { if (press === p) press = null; }, 0);
    };
    var watch = function(e) {
      if (!e.isTrusted) return;
      happening = e;
      var type = typeOf(e);
      if (type === 'click' || type === 'keydown') startPress();
      else if (type === 'change' && !press) {
        var t = targetOf(e);
        if (t && nodeTypeOf(t) === 1 && tagOf(t) === 'SELECT') startPress();
      }
    };
    window.addEventListener('click', watch, true);
    window.addEventListener('keydown', watch, true);
    window.addEventListener('submit', watch, true);
    window.addEventListener('change', watch, true);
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
    var labelOf = function(el) {
      if (!el) return '';
      var raw = '';
      if (tagOf(el) === 'INPUT') raw = attr(el, 'value') || '';
      else { try { raw = textOf(el); } catch (ex) { raw = ''; } }
      if (!raw) raw = attr(el, 'aria-label') || attr(el, 'title') || '';
      return slice(squash(String(raw)), 0, ${ARTIFACT_ACTION_LABEL_MAX});
    };
    var controlOf = function(e) {
      var t = targetOf(e);
      if (t && nodeTypeOf(t) !== 1) t = parentOf(t);
      return t ? closest(t, 'button, a, input, select, textarea, label, summary, [role=button], [data-pn-action]') : null;
    };
    var newId = function() {
      var b = new Uint8Array(16);
      getRandom(cryptoRef, b);
      var s = 'act_';
      for (var i = 0; i < 16; i++) s += (b[i] < 16 ? '0' : '') + hex(b[i], 16);
      return s;
    };
    var send = function(action, value, control, kind) {
      if (typeof action !== 'string') return false;
      action = trim(action);
      if (action === '' || action.length > ${ARTIFACT_ACTION_NAME_MAX}) return false;
      var json;
      if (value !== undefined) { try { json = parse(stringify(value)); } catch (ex) { return false; } }
      var e = spend();
      if (!e) return false;
      var msg = { type: ACTION, v: 1, id: newId(), action: action, label: labelOf(control || controlOf(e)), gesture: kind || KINDS[typeOf(e)] || 'click' };
      if (json !== undefined) msg.value = json;
      try { portPost(port, msg); } catch (ex) { return false; }
      return true;
    };
    var fieldsOf = function(form, submitter) {
      var secret = objectOf(null);
      var hidden = queryAll(form, 'input[type=password]');
      for (var i = 0; i < hidden.length; i++) { var name = attr(hidden[i], 'name'); if (name) secret[name] = true; }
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
    // A form that sends is never submitted: cancelled first, before the page's handlers, so nothing reloads.
    window.addEventListener('submit', function(e) {
      var form = targetOf(e);
      if (!form || nodeTypeOf(form) !== 1 || !hasAttr(form, 'data-pn-action')) return;
      preventDefault(e);
      var submitter = submitterOf(e) || null;
      send(attr(form, 'data-pn-action'), fieldsOf(form, submitter), submitter || form, 'submit');
    }, true);
    window.addEventListener('click', function(e) {
      if (!e.isTrusted || preventedOf(e)) return;
      var t = targetOf(e);
      if (t && nodeTypeOf(t) !== 1) t = parentOf(t);
      var el = t ? closest(t, '[data-pn-action]') : null;
      if (!el || tagOf(el) === 'FORM') return;
      var raw = attr(el, 'data-pn-value');
      var value;
      if (raw !== null) { try { value = parse(raw); } catch (ex) { value = raw; } }
      send(attr(el, 'data-pn-action'), value, el, 'click');
    });
    try {
      Object.defineProperty(window, 'plannotator', {
        value: Object.freeze({ send: function(action, value) { return send(action, value, null, null); } }),
        enumerable: false,
        writable: false,
        configurable: false
      });
    } catch (ex) {}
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
export function linkGuardScriptTag(key: string, options: { actions?: boolean } = {}): string {
  if (!LINK_KEY_RE.test(key)) throw new Error("link guard: the key must be 32 hex characters");
  return `<script>${LINK_GUARD_FUNCTION}('${key}'${options.actions ? ", true" : ""});</script>`;
}

/** The guard for a served document whose key rides its address (`__pnk`), with actions on. */
export const ACTION_GUARD_SCRIPT_TAG = `<script>${LINK_GUARD_FUNCTION}(null, true);</script>`;
