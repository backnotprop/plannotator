/* PROTOTYPE: stands in for the server with what a made-up Inbox answered when this page was built. */
(() => {
  const recorded = __RECORDED__;
  const bytes = (b) => Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
  const jar = {};
  try { void document.cookie; } catch {
    Object.defineProperty(document, 'cookie', { configurable: true, get: () => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; '), set: (s) => { const [kv] = String(s).split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); } });
  }
  document.cookie = 'plannotator-inbox-sidebar-open=false';
  for (const name of ['localStorage', 'sessionStorage']) {
    try { void window[name]; } catch {
      const m = new Map();
      Object.defineProperty(window, name, { configurable: true, value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } } });
    }
  }
  try { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }); } catch {}
  const find = (method, url) => {
    const at = new URL(url, 'http://inbox.invalid');
    return recorded[method + ' ' + at.pathname + at.search] || recorded[method + ' ' + at.pathname];
  };
  const answered = new Set();
  // Picks, as a server would keep them: the thread it serves shows them, so Send has something to send.
  const picks = new Map();
  const json = (b) => JSON.parse(new TextDecoder().decode(bytes(b)));
  const ok = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const asked = (messageId, key) => {
    for (const [name, hit] of Object.entries(recorded)) {
      if (!/^GET \/api\/inbox\/threads\/[^/?]+(\?|$)/.test(name) || hit.status !== 200) continue;
      const q = json(hit.body).thread?.messages?.find((m) => m.id === messageId)?.questions?.find((x) => x.key === key);
      if (q) return q;
    }
  };
  const pick = (messageId, body) => {
    const questions = JSON.parse(body).questions.map(({ key, revision, answer }) => {
      const q = { ...(picks.get(messageId + '/' + key) ?? asked(messageId, key)), message_id: messageId };
      Object.assign(q, { state: answer ? 'picked' : 'open', answer, revision: revision + 1, picked_at: answer ? new Date().toISOString() : null, picked_by: answer ? { id: 'person', name: null } : null });
      picks.set(messageId + '/' + key, q);
      return q;
    });
    return ok({ message_id: messageId, questions, reply: null });
  };
  const withPicks = (body) => {
    const model = json(body);
    for (const m of model.thread.messages) m.questions = m.questions?.map((q) => picks.get(m.id + '/' + q.key) ?? q);
    return ok(model);
  };
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url ?? String(input);
    const path = new URL(url, 'http://inbox.invalid').pathname;
    if (!path.startsWith('/api/')) return real(input, init);
    const method = (init?.method ?? input.method ?? 'GET').toUpperCase();
    const sent = method === 'POST' && path.match(/\/messages\/([^/]+)\/reply$/);
    if (sent) answered.add(sent[1]);
    const picked = method === 'POST' && path.match(/\/messages\/([^/]+)\/picks$/);
    if (picked) return pick(picked[1], init.body);
    const hit = find(method, url);
    if (hit && method === 'GET' && hit.status === 200 && picks.size && /^\/api\/inbox\/threads\/[^/]+$/.test(path)) return withPicks(hit.body);
    // An answered card leaves the list, as it would with a server behind the page.
    if (hit && method === 'GET' && path.endsWith('/decisions') && answered.size) {
      const model = JSON.parse(new TextDecoder().decode(bytes(hit.body)));
      model.decisions = model.decisions.filter((d) => ![...answered].some((id) => d.message?.id === id || String(d.id).includes(id)));
      return new Response(JSON.stringify(model), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (hit) return new Response(hit.status === 204 || hit.status === 304 ? null : bytes(hit.body), { status: hit.status, headers: { 'content-type': hit.type } });
    return new Response(method === 'GET' ? '{}' : '{"ok":true}', { status: method === 'GET' ? 404 : 200, headers: { 'content-type': 'application/json' } });
  };
  window.EventSource = class extends EventTarget { constructor(u) { super(); this.url = u; this.readyState = 1; setTimeout(() => { const e = new Event('open'); this.onopen?.(e); this.dispatchEvent(e); }, 0); } close() { this.readyState = 2; } };
  // Pictures and clips are asked for by address: give them the recorded bytes.
  const swap = (el) => {
    const src = el.getAttribute && el.getAttribute('src');
    if (!src || !src.startsWith('/api/')) return;
    const hit = find('GET', src);
    if (hit) el.setAttribute('src', 'data:' + hit.type + ';base64,' + hit.body);
  };
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') swap(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) { swap(n); n.querySelectorAll('[src]').forEach(swap); }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
  if (!location.hash) location.hash = 'decide=a';
  addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.id = 'try-bar';
    bar.style.cssText = 'position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:4px;align-items:center;padding:6px 8px;border-radius:999px;background:#000c;color:#ddd;font:12px system-ui';
    bar.textContent = 'Made-up work · look ';
    for (const look of ['a', 'b', 'c']) {
      const b = document.createElement('button');
      b.textContent = look.toUpperCase();
      b.style.cssText = 'border:0;border-radius:999px;padding:4px 10px;background:#fff2;color:inherit;font:inherit;cursor:pointer';
      b.onclick = () => { location.hash = 'decide=' + look; };
      bar.appendChild(b);
    }
    // On a phone the top bar is full: the switch goes under it.
    if (innerWidth < 720) { bar.style.left = 'auto'; bar.style.transform = 'none'; bar.style.right = '14px'; bar.style.top = '66px'; bar.firstChild.textContent = ''; }
    document.body.appendChild(bar);
  });
})();
