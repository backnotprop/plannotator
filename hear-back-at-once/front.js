(() => {
  const q = new URLSearchParams(location.search), T = { v: 'mix', long: false };
  let evs = [], t0 = 0, skew = 0, raf, line, sentEl;
  const GOALS = {
    pic: { name: 'Goals with pictures', now: '2 of 3 steps done, its agent is testing the side panel', rx: /goals? with pict|picture|side panel/i },
    card: { name: 'Permission card on a phone', now: '1 of 3 steps done, its agent is writing the fix', rx: /permission|card|cut off/i },
    load: { name: 'Faster first load', now: '3 of 5 steps done, its agent is measuring on a slow computer', rx: /slow|load|fast/i },
    flip: { name: 'The chat flips one thing at a time', now: 'in review', rx: /flip|jump|lose my place/i },
  };
  const of = (w) => /new goal|export|pdf/i.test(w) ? null : Object.keys(GOALS).find((k) => GOALS[k].rx.test(w)) ?? null;
  /* The small agent's lines, word for word as the cheap model wrote them for this scene */
  const FREE = {
    pic: ['Goals with pictures: 2 of 3 steps done, currently testing the side panel. The coordinator is still working on it.', 'Goals with pictures: working, 2 of 3 steps done. The coordinator is testing the side panel now, and has been on the browser tests for 6 minutes.'],
    card: ['The permission card on your phone is the goal "Permission card on a phone," at step 1 of 3. The coordinator is writing the fix now.', "The permission card goal is working, on step 1 of 3, and the coordinator is currently writing the fix for the cut-off line it found. It's been on this for a while."],
    none: [null, 'The coordinator is running the browser tests now, and that step has taken 6 minutes so far.'],
  };
  const FREE_S = { pic: [1.7, 3.0], card: [3.7, 4.0], none: [3.7, 5.5] };
  const SHORT = {
    pic: 'That’s the goal with the pictures: 2 of 3 done. I’m checking the flipping chat, and look at this right after.',
    card: 'That’s the card on the phone. I’m giving your words to its agent now, then I go on with the flipping chat.',
    none: 'A new one: I’m logging it as a goal and look at it right after this check.',
  };
  const FULL = {
    pic: 'Two of three parts are done, and the side panel is being tested. One thing waits for you: question 1 above, where a picture should open.',
    card: 'You’re right, it’s still cut off on a small phone. Its agent has found the line and is writing the fix. You get a picture when it’s done.',
    none: 'It’s logged as a goal and has its own agent now. You see a picture before anything gets built.',
  };
  const check = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.75 6 6 9-13.5"/></svg>', clock = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v6l4 2m5-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/></svg>';
  const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  const now = () => (performance.now() - t0) / 1000 * (T.speed || 1) + skew;
  const stamp = (a) => { const c = a.querySelector('.ib-fl-tm [data-full-when]'); if (c) c.textContent = new Date(Date.now() + (now() * 1000 - (performance.now() - t0))).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); };
  const end = () => { IB.room(true); IB.feed.scrollTop = IB.feed.scrollHeight; };
  function say(html, about) {
    if (!line) { line = document.createElement('div'); line.className = 'fr-line fr-in'; IB.S.extra.at(-1) && sentEl.querySelector('.ib-msg').append(line); }
    if (html) line.dataset.h = html; if (about !== undefined) line.dataset.a = about;
    line.innerHTML = line.dataset.h + (line.dataset.a ? `<span class="fr-about fr-in">${line.dataset.a}</span>` : ''); end();
  }
  const drop = () => { line?.remove(); line = null; };
  function coordinator(text) {
    const a = IB.answer.cloneNode(true); a.hidden = false; a.querySelectorAll('.ib-co-context').forEach((e) => e.remove());
    a.querySelector('article p').textContent = text; a.classList.add('fr-in'); stamp(a); IB.put(a); end();
  }
  function helper(text) {
    const a = IB.answer.cloneNode(true); a.hidden = false; a.classList.add('fr-agent', 'fr-in'); a.setAttribute('aria-label', 'Inbox helper');
    a.querySelectorAll('.ib-co-context,.ib-fline').forEach((e) => e.remove()); a.querySelector('article p').textContent = text;
    a.querySelector('.ib-msg').insertAdjacentHTML('afterbegin', '<div class="fr-by"><b>Inbox helper</b><span>not the coordinator</span></div>'); IB.put(a); end();
  }
  const NUM = window.__NUM;
  function plan(words) {
    const k = of(words) ?? 'none', g = GOALS[k], L = T.long ? 1 : 0, e = [];
    const first = (t, f, co) => e.push({ t, f, first: true, co }), also = (t, f, co) => e.push({ t, f, co });
    const todayAt = L ? NUM.todayLong : NUM.todayShort, inAt = L ? NUM.inLong : NUM.inShort;
    const waits = `${clock}<span>Undelivered · Claude Code is working · goes in by itself in 5 min</span>`;
    const truth = `${check}<span>Delivered. The coordinator is ${L ? 'running the browser tests, 6 min so far' : 'checking that your place is kept'}, and reads this at its next step.</span>`;
    const full = (t) => [t, () => { drop(); coordinator(FULL[k]); IB.S.working = false; IB.sync(); end(); }, true];
    const old = () => { also(0, () => say(waits)); for (let m = 1; m < 5 && m * 60 < todayAt; m++) also(m * 60, () => say(`${clock}<span>Undelivered ${m} min · Claude Code is working · goes in by itself in ${5 - m} min</span>`)); if (todayAt > 300) also(303, () => say(`${check}<span>Delivered to Claude Code</span>`)); };
    if (T.v === 'today') { old(); first(...full(todayAt)); }
    if (T.v === '1') { also(0, () => say(`${check}<span>Delivered to Claude Code</span>`)); first(inAt, () => { drop(); coordinator(SHORT[k]); }, true); also(...full(Math.max(todayAt, inAt + 60))); }
    if (T.v === '2') { old(); const f = FREE[k][L]; if (f) first(FREE_S[k][L], () => helper(f)); (f ? also : first)(...full(todayAt)); }
    if (T.v === '3') { first(0.1, () => say(truth)); also(...full(todayAt)); }
    if (T.v === 'mix') { first(0.1, () => say(truth)); if (g) also(NUM.pick, () => say('', `This is about <b>${esc(g.name)}</b>: ${g.now}.`)); also(inAt, () => { drop(); coordinator(SHORT[k]); }, true); also(...full(Math.max(todayAt, inAt + 60))); }
    return e.sort((a, b) => a.t - b.t);
  }
  const post = (m) => parent !== window && parent.postMessage({ fr: m }, '*');
  function tick() {
    const n = now(); while (evs.length && evs[0].t <= n) { const e = evs.shift(); e.f(); post({ event: e.t, first: !!e.first, co: !!e.co, last: !evs.length }); }
    post({ now: n, speed: T.speed || 1, next: evs[0]?.t ?? null }); raf = evs.length ? requestAnimationFrame(tick) : 0;
  }
  window.__sent = (w) => { cancelAnimationFrame(raf); drop(); sentEl = IB.S.extra.at(-1); evs = plan(w); skew = 0; t0 = performance.now(); post({ sent: true }); tick(); };
  function scene() {
    cancelAnimationFrame(raf); evs = []; drop(); IB.S.extra.splice(0).forEach((e) => e.remove());
    document.querySelectorAll('[data-full-when]').forEach((x) => { x.textContent = x.textContent.replace('2:34 AM', '10:12 PM').replace('2:35 AM', '10:19 PM'); });
    IB.ACTS.splice(0, 5, ...Array(5).fill(T.long ? 'Running the browser tests · 6 min' : 'Checking that your place is kept'));
    IB.S.act = 1; IB.S.working = true; IB.S.act = 0; IB.mount(); IB.S.kept = true; IB.sync(true); end(); post({ reset: true });
  }
  window.FR = { set(m) { Object.assign(T, m); scene(); }, send: (t) => IB.send(t), skip() { if (evs.length) { skew += Math.max(0, evs[0].t - now() - .4); } } };
  window.__start = scene;
  addEventListener('message', (e) => { const m = e.data?.frSet; if (m?.skip) FR.skip(); else if (m?.send) FR.send(m.send); else if (m) FR.set(m); });
})();
