/* front-art (direction a, "Signal field").
   One material for five sections: a 9 px lattice of 1 px dots on a quiet panel. Only the dots that lie under a few
   curved tracks are drawn (ink at low alpha). Now and then a head of colour with a fading tail runs along a track.
   The tracks say what the section says:
     HERO   the three highlights of the heading are signals arriving.
     REPO   the clone row sends work out to the agents, and changes come back.
     DECIDE three people's answers meet at the answer card, and the call goes on to the list of decisions.
     FAN    each artifact feeds the plan in the centre, one card at a time, on the shelf's own 2.5 s beat.
     FOOTER people join a space: three lanes from the tiles into "Join the waitlist".
   One 2D canvas per section, drawn only while the section is on screen and the tab is visible, and only while
   something moves: at rest a field schedules no frame at all, one timeout wakes it for its next event.
   ?still=1 and reduced motion: one finished frame, nothing moves, no timers. Desktop only (>=1181px); phones are untouched.
   A canvas holds pixels only while its section is within ~600 px of the viewport; far away it is 0 x 0. */
(function () {
  var Q = new URLSearchParams(location.search);
  var STILL = Q.has("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  var root = document.querySelector(".sfd");
  if (!root) return;

  /* the shared material: every section uses exactly these */
  var PITCH = 9, R = 1, INK = "241,242,255", INK_A = 0.24, SPEED = 360, TAIL = 170, EDGE = 30, CORNER = 18, BUILD = 900, PULSE = 800;
  var COL = { v: "183,164,255", a: "255,198,94", t: "121,220,197" };
  function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function smooth(e0, e1, x) { var t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); }
  function all(s, q) { return Array.prototype.slice.call(s.querySelectorAll(q)); }
  function zoom() { var pg = root.querySelector(".pg"); return pg ? parseFloat(getComputedStyle(pg).zoom) || 1 : 1; }
  function loc(sec, el, z) { var s = sec.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { l: (r.left - s.left) / z, t: (r.top - s.top) / z, r: (r.right - s.left) / z, b: (r.bottom - s.top) / z }; }
  /* the same test as the stylesheet's media query and its loader, so script and CSS never disagree (a scrollbar included) */
  var WIDE = matchMedia("(min-width: 1181px)");
  function narrow() { return !WIDE.matches; }

  /* a polyline with rounded corners, sampled every 1.5 px */
  function sampleLine(pts, rad) {
    var out = [], i;
    function seg(a, b) { var dx = b[0] - a[0], dy = b[1] - a[1], n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 1.5));
      for (var k = 1; k <= n; k++) out.push([a[0] + dx * k / n, a[1] + dy * k / n]); }
    function quad(a, c, b) { var n = 24; for (var k = 1; k <= n; k++) { var t = k / n, u = 1 - t;
      out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]); } }
    out.push(pts[0].slice()); var cur = pts[0];
    for (i = 1; i < pts.length; i++) {
      var p = pts[i];
      if (i < pts.length - 1) {
        var nx = pts[i + 1], l1 = Math.hypot(p[0] - cur[0], p[1] - cur[1]), l2 = Math.hypot(nx[0] - p[0], nx[1] - p[1]);
        var r = Math.min(rad, l1 / 2, l2 / 2);
        var a = [p[0] - (p[0] - cur[0]) / l1 * r, p[1] - (p[1] - cur[1]) / l1 * r], b = [p[0] + (nx[0] - p[0]) / l2 * r, p[1] + (nx[1] - p[1]) / l2 * r];
        seg(cur, a); quad(a, p, b); cur = b;
      } else seg(cur, p);
    }
    return out;
  }
  /* a cubic curve, sampled every ~1.5 px */
  function sampleCubic(p0, p1, p2, p3) {
    var out = [], n = 400;
    for (var k = 0; k <= n; k++) { var t = k / n, u = 1 - t;
      out.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
                u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]); }
    return out;
  }
  /* the lattice dots under a sampled track, in order, each with its distance along the track */
  function track(samples, opt) {
    var dots = [], seen = {}, s = 0, last = "", prev = samples[0];
    for (var i = 0; i < samples.length; i++) {
      var p = samples[i]; s += Math.hypot(p[0] - prev[0], p[1] - prev[1]); prev = p;
      var gx = Math.round(p[0] / PITCH), gy = Math.round(p[1] / PITCH), key = gx + "," + gy;
      if (key === last) continue; last = key;
      if (seen[key]) continue; seen[key] = 1;
      dots.push({ x: gx * PITCH, y: gy * PITCH, s: s, key: key });
    }
    var len = s;
    dots.forEach(function (d) { d.t = d.s / len; });
    return Object.assign({ dots: dots, len: len }, opt || {});
  }

  /* one field: a panel, a canvas, optional marks, and a small clock that runs only while it is seen.
     opt.noPanel: no quiet panel (the hero has its own ground); opt.after: insert the canvas after this child */
  function Field(sec, build, opt) {
    var F = this; opt = opt || {};
    F.sec = sec; F.build = build; F.heads = []; F.lit = []; F.timers = []; F.pulses = []; F.clock = 0; F.started = false;
    F.buildAt = -1; F.seen = false; F.raf = 0; F.nap = 0; F.last = 0; F.dirty = true; F.near = false; F.key = "";
    sec.setAttribute("data-fa", "");
    F.cv = document.createElement("canvas"); F.cv.className = "fa-cv"; F.cv.setAttribute("aria-hidden", "true");
    F.cv.width = 0; F.cv.height = 0; /* no backing store (a new canvas has 300 x 150) until the section comes near */
    if (opt.after) sec.insertBefore(F.cv, opt.after.nextSibling); else sec.insertBefore(F.cv, sec.firstChild);
    if (!opt.noPanel) { F.pan = document.createElement("div"); F.pan.className = "fa-pan"; F.pan.setAttribute("aria-hidden", "true"); sec.insertBefore(F.pan, sec.firstChild); }
    F.ctx = F.cv.getContext("2d");
    F.marks = [];
  }
  Field.prototype.layout = function () {
    var F = this;
    if (narrow()) { F.off = true; F.stop(); return; }
    F.off = false;
    /* nothing is measured or allocated until the section comes near the viewport (see watch) */
    if (!F.near) return;
    var z = zoom(), g = F.build(F, z);
    F.g = g; F.z = z;
    var P = g.panel;
    if (F.pan) {
      Object.assign(F.pan.style, { left: P.l + "px", top: P.t + "px", width: P.w + "px", height: P.h + "px" });
      if (g.panMask) { F.pan.style.webkitMaskImage = g.panMask; F.pan.style.maskImage = g.panMask; }
      if (g.panBox) Object.assign(F.pan.style, { left: g.panBox.l + "px", top: g.panBox.t + "px", width: g.panBox.w + "px", height: g.panBox.h + "px" });
    }
    var C = g.canvas || P;
    F.C = C;
    Object.assign(F.cv.style, { left: C.l + "px", top: C.t + "px", width: C.w + "px", height: C.h + "px" });
    F.size();
    var cw = F.cv.width, ch = F.cv.height;
    /* every dot drawn once, at the weight of its place (the field fades out toward its far edges) */
    var ink = {}, list = [];
    g.tracks.forEach(function (tr) { tr.dots.forEach(function (d) {
      d.w = g.weight(d.x, d.y);
      if (!ink[d.key]) { ink[d.key] = d; list.push(d); }
    }); });
    F.ink = list;
    F.dirty = true;
    /* still: one frame, drawn again only when the layout has changed */
    if (STILL) { var key = [C.l, C.t, C.w, C.h, F.dpr, cw, ch].concat(list.map(function (d) { return d.key + ":" + d.w.toFixed(3); })).join(" ");
      if (key !== F.key) { F.key = key; F.heads = []; F.still(); } }
    else F.draw();
  };
  /* a field that cannot lay itself out (a changed page) turns itself off quietly */
  Field.prototype.lay = function () {
    try { this.layout(); } catch (e) { this.off = true; this.g = null; this.stop(); }
  };
  /* the canvas holds a backing store only while its section is near the screen (F.near); far away it is 0 x 0.
     Setting a size clears the canvas, so only when it changes. */
  Field.prototype.size = function () {
    var F = this, C = F.C; if (!C) return;
    F.dpr = Math.min(2, (window.devicePixelRatio || 1) * (F.z || 1));
    var w = F.near ? Math.round(C.w * F.dpr) : 0, h = F.near ? Math.round(C.h * F.dpr) : 0;
    if (F.cv.width !== w) F.cv.width = w;
    if (F.cv.height !== h) F.cv.height = h;
  };
  Field.prototype.at = function (ms, fn) { this.timers.push({ at: this.clock + ms, fn: fn }); };
  Field.prototype.run = function (tr, col, dir, onArrive, startAt) {
    /* a head travels the track's length plus its tail, so the tail drains out at the end */
    var h = { tr: tr, col: col, dir: dir || 1, t0: startAt == null ? this.clock : startAt, dur: (tr.len + TAIL) / SPEED * 1000, arrived: false, onArrive: onArrive };
    this.heads.push(h); return h;
  };
  /* an arrival: the lattice dots on a small ring round a point light in the head's colour and fade (800 ms) */
  Field.prototype.pulse = function (x, y, col, r0, r1) {
    var dots = [], g = Math.ceil(r1 / PITCH) + 1, cx = Math.round(x / PITCH), cy = Math.round(y / PITCH);
    for (var i = -g; i <= g; i++) for (var j = -g; j <= g; j++) {
      var px = (cx + i) * PITCH, py = (cy + j) * PITCH, d = Math.hypot(px - x, py - y);
      if (d >= r0 && d <= r1) dots.push({ x: px, y: py, w: this.g.weight(px, py) });
    }
    this.pulses.push({ dots: dots, col: col, t0: this.clock });
  };
  /* an arrival on a box (a button): the lattice dots in a band d0..d1 outside its edges light and fade, like pulse() */
  Field.prototype.pulseBox = function (b, col, d0, d1) {
    var dots = [], x0 = Math.floor((b.l - d1) / PITCH), x1 = Math.ceil((b.r + d1) / PITCH), y0 = Math.floor((b.t - d1) / PITCH), y1 = Math.ceil((b.b + d1) / PITCH);
    for (var i = x0; i <= x1; i++) for (var j = y0; j <= y1; j++) {
      var px = i * PITCH, py = j * PITCH, d = Math.hypot(Math.max(b.l - px, 0, px - b.r), Math.max(b.t - py, 0, py - b.b));
      if (d >= d0 && d <= d1) dots.push({ x: px, y: py, w: this.g.weight(px, py) });
    }
    this.pulses.push({ dots: dots, col: col, t0: this.clock });
  };
  Field.prototype.headPos = function (h) {
    var p = ease(clamp((this.clock - h.t0) / h.dur, 0, 1)) * (h.tr.len + TAIL);
    return p;
  };
  Field.prototype.step = function (dt) {
    var F = this; F.clock += dt;
    F.timers.slice().forEach(function (t) { if (F.clock >= t.at) { F.timers.splice(F.timers.indexOf(t), 1); t.fn(); } });
    F.heads = F.heads.filter(function (h) {
      var p = F.headPos(h);
      if (!h.arrived && p >= h.tr.len) { h.arrived = true; if (h.onArrive) h.onArrive(); }
      return F.clock - h.t0 < h.dur;
    });
    F.pulses = F.pulses.filter(function (p) { return F.clock - p.t0 < PULSE; });
    F.lit.forEach(function (l) { if (l.fade) { l.amt = clamp(l.amt + dt / l.fade * l.dir, 0, 1); if (l.amt === 0 || l.amt === 1) l.fade = 0; } });
  };
  Field.prototype.busy = function () {
    /* a head counts once it is moving (or about to: within 120 ms); one set to start later is waited for by a nap */
    var c = this.clock + 120;
    return this.heads.some(function (h) { return h.t0 <= c; }) || this.pulses.length || (this.buildAt >= 0 && this.clock - this.buildAt < BUILD + 50) || this.lit.some(function (l) { return l.fade; });
  };
  Field.prototype.draw = function () {
    var F = this, x = F.ctx, C = F.C; if (!C || !F.cv.width) return;
    x.setTransform(F.dpr, 0, 0, F.dpr, 0, 0); x.clearRect(0, 0, C.w, C.h);
    var TAU = Math.PI * 2, bp = STILL ? 2 : (F.buildAt < 0 ? 0 : (F.clock - F.buildAt) / BUILD);
    bp = ease(clamp(bp, 0, 1)) * 1.3;
    /* the ink: dots fade in along each track's direction during the build-in */
    F.ink.forEach(function (d) {
      var a = INK_A * d.w * clamp((bp - d.t * 1.0) / 0.3, 0, 1);
      if (a < 0.004) return;
      x.fillStyle = "rgba(" + INK + "," + a.toFixed(3) + ")";
      x.beginPath(); x.arc(d.x - C.l, d.y - C.t, R, 0, TAU); x.fill();
    });
    /* a track that stays softly lit */
    F.lit.forEach(function (l) {
      if (!l.amt) return;
      l.tr.dots.forEach(function (d) {
        if (l.upTo != null && d.s > l.upTo()) return;
        var a = 0.42 * l.amt * d.w; if (a < 0.004) return;
        x.fillStyle = "rgba(" + l.col + "," + a.toFixed(3) + ")";
        x.beginPath(); x.arc(d.x - C.l, d.y - C.t, R, 0, TAU); x.fill();
      });
    });
    F.pulses.forEach(function (p) {
      var k = 1 - (F.clock - p.t0) / PULSE, a0 = 0.75 * k * k; if (a0 <= 0) return;
      p.dots.forEach(function (d) { var a = a0 * Math.max(d.w, 0.4);
        x.fillStyle = "rgba(" + p.col + "," + a.toFixed(3) + ")";
        x.beginPath(); x.arc(d.x - C.l, d.y - C.t, R + 0.3 * k, 0, TAU); x.fill(); });
    });
    /* heads with their tails */
    F.heads.forEach(function (h) {
      if (h.frozen == null && F.clock < h.t0) return;
      var p = h.frozen != null ? h.frozen : F.headPos(h), L = h.tr.len;
      h.tr.dots.forEach(function (d) {
        var s = h.dir > 0 ? d.s : L - d.s, k = 1 - (p - s) / TAIL;
        if (s > p || k <= 0) return;
        var a = Math.pow(k, 1.5) * Math.max(d.w, 0.35);
        x.fillStyle = "rgba(" + h.col + "," + a.toFixed(3) + ")";
        x.beginPath(); x.arc(d.x - C.l, d.y - C.t, R + 1.0 * k * k * k, 0, TAU); x.fill();
      });
    });
    F.dirty = false;
  };
  Field.prototype.frame = function (now) {
    var F = this; F.raf = 0;
    if (!F.seen || document.hidden || F.off) { F.last = 0; return; }
    var dt = F.last ? Math.min(50, now - F.last) : 16; F.last = now;
    /* a frame that throws turns the field off cleanly, with no frame left scheduled */
    var busy;
    try { F.step(dt); busy = F.busy(); if (busy || F.dirty) F.draw(); } catch (e) { F.off = true; F.g = null; F.last = 0; return; }
    /* at rest no frames at all: with a timed event ahead, one timeout wakes the clock for it; with none, the field
       sleeps until something outside (its observer, the shelf's beat) calls go(). This holds before a field has started
       too (in view below its start ratio). */
    if (!busy) {
      F.last = 0;
      var ats = F.timers.map(function (t) { return t.at; }).concat(F.heads.map(function (h) { return h.t0; }));
      if (!ats.length) return;
      var next = Math.min.apply(null, ats) - F.clock;
      if (next > 120) { F.napFor = next - 16; F.napAt = performance.now(); F.nap = setTimeout(function () { F.go(); }, F.napFor); return; }
    }
    F.raf = requestAnimationFrame(F.frame.bind(F));
  };
  /* ends a nap: the clock moves on by the time slept (never more than planned), so the next event keeps its moment */
  Field.prototype.wake = function () {
    if (!this.nap) return;
    clearTimeout(this.nap); this.nap = 0;
    this.clock += Math.max(0, Math.min(this.napFor, performance.now() - this.napAt));
  };
  /* the field's time now, napping or not, read without ending the nap */
  Field.prototype.now = function () {
    return this.nap ? this.clock + clamp(performance.now() - this.napAt, 0, this.napFor) : this.clock;
  };
  Field.prototype.go = function () {
    if (STILL || this.off || !this.g || !this.seen || document.hidden) return;
    this.wake();
    if (!this.raf) { this.last = 0; this.raf = requestAnimationFrame(this.frame.bind(this)); }
  };
  Field.prototype.stop = function () { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; this.wake(); };
  Field.prototype.watch = function (target, ratio) {
    var F = this;
    /* the backing store: made (and the field measured) when the section comes within ~600 px of the screen,
       dropped to 0 x 0 when it goes far again; in still mode too */
    new IntersectionObserver(function (es) {
      var n = es[es.length - 1].isIntersecting; if (n === F.near) return;
      F.near = n;
      if (n) { F.lay(); F.start(); F.go(); } else { F.key = ""; F.size(); }
    }, { rootMargin: "600px 0px" }).observe(target || F.sec);
    if (STILL) return;
    new IntersectionObserver(function (es) {
      var e = es[es.length - 1];
      F.seen = e.isIntersecting; F.enough = F.seen && e.intersectionRatio >= ratio;
      F.start();
      if (F.seen) F.go(); else F.stop();
    }, { threshold: [0, ratio, Math.min(1, ratio + 0.1)] }).observe(target || F.sec);
  };
  /* a field starts once it is far enough in view AND laid out: the two observers above may report in either order */
  Field.prototype.start = function () {
    var F = this;
    if (F.started || !F.enough || !F.seen || !F.g || F.off) return;
    F.started = true; F.buildAt = F.clock;
    try { if (F.onStart) F.onStart(); } catch (e) { F.off = true; F.g = null; F.stop(); }
  };
  /* a hidden tab keeps no frame scheduled; the seen fields start again when it is shown */
  document.addEventListener("visibilitychange", function () { fields.forEach(function (F) { if (document.hidden) F.stop(); else F.go(); }); });

  /* time from a head's start until the eased head reaches the end of its track (so arrivals can be set to a moment) */
  function solveArrive(tr) {
    var d = (tr.len + TAIL) / SPEED * 1000, f = tr.len / (tr.len + TAIL), lo = 0, hi = 1;
    for (var i = 0; i < 30; i++) { var m = (lo + hi) / 2; if (ease(m) < f) lo = m; else hi = m; }
    return d * lo;
  }

  function mark(F, src, alt) {
    var m = document.createElement("img"); m.className = "fa-mk"; m.src = src; m.alt = ""; m.width = 28; m.height = 28;
    m.decoding = "async"; m.setAttribute("aria-hidden", "true"); m.title = alt;
    F.sec.insertBefore(m, F.pan.nextSibling.nextSibling); F.marks.push(m); return m;
  }
  function flash(m) { m.classList.add("hot"); setTimeout(function () { m.classList.remove("hot"); }, 480); }
  function edgeWeight(P) {
    return function (x, y) { var d = Math.min(x - P.l, P.l + P.w - x, y - P.t, P.t + P.h - y); return smooth(4, EDGE, d); };
  }
  function panMask(P, l, t, r, b) {
    return "linear-gradient(to right,transparent," + "#000 " + l + "px,#000 calc(100% - " + r + "px),transparent)," +
           "linear-gradient(to bottom,transparent,#000 " + t + "px,#000 calc(100% - " + b + "px),transparent)";
  }

  var fields = [];

  /* ---------------- REPO: clone out, change back ---------------- */
  var repo = root.querySelector('.dev[data-job="repo"]');
  if (repo && repo.querySelector(".cap.wide")) (function () {
    var F = new Field(repo, function (F, z) {
      var P0 = loc(repo, repo.querySelector(".cap.wide"), z), M = 80;
      var P = { l: P0.l - M, t: P0.t - M, w: P0.r - P0.l + 2 * M, h: P0.b - P0.t + 2 * M };
      /* the clone command's row is dialog y 235-305: five lines leave its right end side by side, as a ribbon,
         split up and down round the dialog, and each ends under one agent. Outer lanes peel off first, so no line crosses. */
      var row = P0.t + 270, s0 = P0.r - 4;
      var spots = [
        { x: P0.l + 171, up: 0 }, { x: P0.l + 450, up: 1 }, { x: P0.l + 729, up: 2 },
        { x: P0.l + 252, dn: 0 }, { x: P0.l + 603, dn: 1 }
      ];
      var tracks = spots.map(function (m) {
        var pts;
        if (m.up != null) {
          var y0 = row - 18 + 9 * m.up, lx = P0.r + 18 + 9 * m.up, ly = P0.t - 18 - 9 * m.up;
          m.y = P0.t - 58;
          pts = [[s0, y0], [lx, y0], [lx, ly], [m.x, ly], [m.x, m.y + 15]];
        } else {
          var y1 = row + 18 - 9 * m.dn, dx = P0.r + 18 + 9 * m.dn, dy = P0.b + 18 + 9 * m.dn;
          m.y = P0.b + 58;
          pts = [[s0, y1], [dx, y1], [dx, dy], [m.x, dy], [m.x, m.y - 15]];
        }
        return track(sampleLine(pts, CORNER), { m: m });
      });
      F.marks.forEach(function (el, i) { el.style.left = spots[i].x + "px"; el.style.top = spots[i].y + "px"; });
      return { panel: P, panMask: panMask(P, M, 40, 40, 40), tracks: tracks, weight: edgeWeight(P) };
    });
    [["/assets/spaces/r8/agents/claude-colour.svg", "Claude Code"], ["/assets/spaces/r8/agents/codex-colour.png", "Codex"], ["/assets/spaces/r8/agents/pi-colour.svg", "Pi"],
     ["/assets/spaces/r8/agents/grok-bot.svg", "Grok Bot"], ["/assets/spaces/r8/agents/opencode-dark.svg", "OpenCode"]]
      .forEach(function (a) { mark(F, a[0], a[1]); });
    /* one event at a time, a different track each time: out to an agent (violet), and two events later back (teal).
       The next event comes GIT_REST after this one has finished (its head drained, its ring faded), so between
       events the field rests and asks for no frames. */
    var GIT_REST = 1500, order = [1, 3, 0, 4, 2], k = 0, outQ = [];
    function event() {
      var busyFor;
      if (outQ.length >= 2) { var i = outQ.shift(), m = F.g.tracks[i].m; flash(F.marks[i]); F.pulse(m.x, m.y, COL.t, 19, 27);
        busyFor = Math.max(PULSE, F.run(F.g.tracks[i], COL.t, -1).dur); }
      else { var j = order[k++ % order.length], tj = F.g.tracks[j]; outQ.push(j);
        var h = F.run(tj, COL.v, 1, function () { var m = F.g.tracks[j].m; flash(F.marks[j]); F.pulse(m.x, m.y, COL.v, 19, 27); });
        busyFor = Math.max(h.dur, solveArrive(tj) + PULSE); }
      F.at(busyFor + GIT_REST, event);
    }
    F.onStart = function () { F.at(BUILD + 150, event); };
    F.still = function () { var h = F.run(F.g.tracks[1], COL.v, 1); h.frozen = F.g.tracks[1].len * 0.58; F.draw(); };
    fields.push(F); F.watch(repo, 0.3);
  })();

  /* ---------------- DECIDE: three answers meet at the card, the call goes on to the list ---------------- */
  var decide = root.querySelector('.dev[data-job="decide"]'), scene = decide && decide.querySelector("[data-scene]");
  if (decide && scene) (function () {
    var F = new Field(decide, function (F, z) {
      var P0 = loc(decide, decide.querySelector(".cap.wide"), z), M = 80;
      var P = { l: P0.l - M, t: P0.t - M, w: P0.r - P0.l + 2 * M, h: P0.b - P0.t + 2 * M };
      var note = decide.querySelector(".dsn-note svg"), nl = note ? loc(decide, note, z).l : P0.r - 320;
      /* the answer card: scene left 48, top 336, 416 x 221; its side on the picture's edge is where the three meet */
      var cy = P0.t + 336 + 110, cx = P0.l - 2, l1 = P0.l - 18, l2 = P0.l - 36;
      var t1 = track(sampleLine([[P0.l + 306, P.t], [P0.l + 306, P0.t - 27], [l1, P0.t - 27], [l1, cy - 9], [cx, cy - 9]], CORNER));
      var t2 = track(sampleLine([[P.l, P0.t + 252], [l2, P0.t + 252], [l2, cy], [cx, cy]], CORNER));
      var t3 = track(sampleLine([[P.l, P0.t + 621], [l2, P0.t + 621], [l2, cy + 9], [cx, cy + 9]], CORNER));
      var t4 = track(sampleLine([[cx, cy + 18], [l1, cy + 18], [l1, P0.b + 36], [Math.floor((nl - 27) / PITCH) * PITCH, P0.b + 36]], CORNER));
      return { panel: P, panMask: panMask(P, M, 40, 40, 40), tracks: [t1, t2, t3, t4], weight: edgeWeight(P) };
    });
    var lit = null;
    function converge(arriveIn) {
      var tr = F.g.tracks, cols = [COL.v, COL.a, COL.t], arrive = F.clock + arriveIn;
      [0, 1, 2].forEach(function (i) {
        /* each head starts so that all three reach the card at the same moment (same speed for all) */
        F.run(tr[i], cols[i], 1, i === 0 ? onMeet : null, arrive - solveArrive(tr[i]));
      });
    }
    function onMeet() {
      var t4 = F.g.tracks[3], h = F.run(t4, COL.v, 1), e = t4.dots[0];
      F.pulse(e.x, e.y - 9, COL.v, 16, 34);
      if (!lit) { lit = { tr: t4, col: COL.v, amt: 1, upTo: null }; F.lit.push(lit); }
      lit.upTo = function () { return F.heads.indexOf(h) > -1 ? Math.max(0, F.headPos(h) - TAIL * 0.6) : 1e9; };
    }
    var picked = false;
    function quiet() { F.at(12000, function () { converge(Math.max(...F.g.tracks.slice(0, 3).map(solveArrive)) + 50); quiet(); }); }
    /* the scene's own moment: it picks the answer 1 s after it is 45% in view. The heads set off when it is a quarter in view,
       so on a normal scroll they land about when the answer is picked (opened in place, about 1 s after it) */
    if (!STILL) {
      var io = new IntersectionObserver(function (es) {
        if (!F.g || !es.some(function (e) { return e.intersectionRatio >= 0.25; })) return;
        io.disconnect(); picked = true;
        var need = Math.max(...F.g.tracks.slice(0, 3).map(solveArrive));
        var startEarliest = (F.buildAt >= 0 ? Math.max(0, F.buildAt + 250 - F.clock) : 250);
        converge(Math.max(1000, startEarliest + need));
        quiet(); F.go();
      }, { threshold: 0.25 });
      F.onStart = function () { io.observe(scene); };
    }
    F.still = function () {
      var t4 = F.g.tracks[3], h = F.run(t4, COL.v, 1); h.frozen = t4.len * 0.62;
      F.lit = [{ tr: t4, col: COL.v, amt: 1, upTo: function () { return t4.len * 0.62 - TAIL * 0.6; } }]; F.draw();
    };
    fields.push(F); F.watch(decide, 0.25);
  })();

  /* ---------------- FAN: every artifact feeds the plan in the centre ---------------- */
  var fanf = root.querySelector(".fanf"), fanh = root.querySelector(".fanh");
  if (fanf && fanf.querySelector(".shf-card[data-source]")) (function () {
    var cards = all(fanf, ".shf-fan > .shf-card");
    /* a zero-size probe at the top and bottom middle of each card, so the rotated cards' edges can be read */
    cards.forEach(function (c) {
      ["0%", "100%"].forEach(function (y, i) { var p = document.createElement("i"); p.className = "fa-probe";
        p.setAttribute("aria-hidden", "true"); p.style.cssText = "position:absolute;left:50%;top:" + y + ";width:0;height:0;pointer-events:none";
        c.appendChild(p); c["_fa" + i] = p; });
    });
    var F = new Field(fanf, function (F, z) {
      var W = fanf.offsetWidth, H = fanf.offsetHeight, HH = fanh ? fanh.offsetHeight : 200;
      var pt = function (el) { var r = loc(fanf, el, z); return [r.l, r.t]; };
      var src = fanf.querySelector(".shf-card[data-source]"), Ct = pt(src._fa0);
      var by = function (k) { return fanf.querySelector('.shf-card[data-card="' + k + '"]'); };
      var outer = ["docs", "question", "review", "video"].map(by);
      var top = Math.min.apply(null, cards.map(function (c) { return pt(c._fa0)[1]; }));
      var C = { l: 0, t: 0, w: W, h: H + HH };
      /* arcs: from each outer card's top edge, up through the free band above the cards, down into the plan card's top */
      var lift = [150, 96, 96, 150], land = [-63, -27, 27, 63];
      var tracks = outer.map(function (c, i) {
        var a = pt(c._fa0), b = [Ct[0] + land[i], Ct[1] + 4], hy = top - lift[i];
        return track(sampleCubic(a, [a[0] + (b[0] - a[0]) * 0.08, hy], [b[0] + (a[0] - b[0]) * 0.12, hy + 6], b), { card: c });
      });
      /* two feeders: from the empty sides of the heading band, in and up into the two inner cards' bottom edges */
      [[outer[1], -1], [outer[2], 1]].forEach(function (o) {
        var e = pt(o[0]._fa1), y = H + 108, a = [W / 2 + o[1] * 650, y];
        tracks.push(track(sampleCubic(a, [e[0] - o[1] * 150, y], [e[0], y - 20], [e[0], e[1] - 6]), { feeder: true }));
      });
      /* the field fades out well before the hand note and the heading's words (their inked extent, not their boxes) */
      var avoid = [], s0 = fanf.getBoundingClientRect();
      function inked(el) { var rg = document.createRange(); rg.selectNodeContents(el); var r = rg.getBoundingClientRect();
        return { l: (r.left - s0.left) / z, t: (r.top - s0.top) / z, r: (r.right - s0.left) / z, b: (r.bottom - s0.top) / z }; }
      var gn = fanf.querySelector(".gn"); if (gn) avoid.push(loc(fanf, gn, z));
      if (fanh) all(fanh, ".words > *").forEach(function (el) { avoid.push(inked(el)); });
      var cx = W / 2, cyy = (top + H) / 2;
      function weight(x, y) {
        var w = 1;
        avoid.forEach(function (r) { var dx = Math.max(r.l - x, 0, x - r.r), dy = Math.max(r.t - y, 0, y - r.b); w *= smooth(30, 110, Math.hypot(dx, dy)); });
        var ex = (x - cx) / 760, ey = (y - cyy) / ((H + HH) * 0.62);
        w *= 1 - smooth(0.86, 1.04, Math.hypot(ex, ey));
        w *= smooth(top - 200, top - 140, y);
        return w;
      }
      /* the panel: the same quiet fill, softly faded all round, only behind the cards (never under the heading) */
      var box = { l: cx - 720, t: top - 210, w: 1440, h: H - (top - 210) };
      var mask = "radial-gradient(closest-side at 50% 58%,#000 40%,transparent 100%)";
      return { panel: C, canvas: C, panBox: box, panMask: mask, tracks: tracks, weight: weight };
    });
    var k = 0, feed = 0, cols = [COL.a, COL.v, COL.t, COL.v];
    var order = [0, 1, 3, 2];  /* left outer, left inner, right outer, right inner: inward, one card at a time */
    function beat() {
      var i = order[k % 4], tr = F.g.tracks[i], end = tr.dots[tr.dots.length - 1];
      F.run(tr, cols[i], 1, function () { F.pulse(end.x, end.y, cols[i], 12, 22); });
      if (k % 4 === 3) { var f = F.g.tracks[4 + (feed++ % 2)]; F.run(f, COL.t, 1); }
      k++;
    }
    /* the beat is the shelf's own: each time the document card changes (every 2.5 s), the next card sends.
       A change that comes while the field rests reads its time with now() (the nap is not ended for a change
       that is too early), and a send ends the nap so it is drawn at once. */
    var FAN_EVERY = 3200, lastBeat = -1e9, thumb = fanf.querySelector('.shf-thumb[data-cycle="docs"]');
    if (thumb && !STILL) new MutationObserver(function () {
      if (!F.g || !F.started || !F.seen || document.hidden) return;
      var now = F.now();
      if (now - F.buildAt < BUILD || now - lastBeat < 1500) return;
      F.wake(); lastBeat = F.clock; beat(); F.go();
    }).observe(thumb, { subtree: true, attributes: true, attributeFilter: ["class"] });
    /* without the shelf's beat, a card still sends FAN_EVERY after the last send: one timer, no frames while waiting.
       Its first run, as the build-in ends, sends at once (nothing has been sent yet), and a second card follows 100 ms later. */
    function tick() {
      var wait = FAN_EVERY - (F.clock - lastBeat);
      if (wait <= 0) { lastBeat = F.clock; beat(); F.at(FAN_EVERY, tick); } else F.at(wait, tick);
    }
    F.onStart = function () { F.at(BUILD, tick); F.at(BUILD + 100, function () { lastBeat = F.clock; beat(); }); };
    F.still = function () { var tr = F.g.tracks[1], h = F.run(tr, COL.v, 1); h.frozen = tr.len * 0.55; F.draw(); };
    fields.push(F); F.watch(fanf, 0.3);
  })();

  /* ---------------- HERO: the three highlights are signals arriving ---------------- */
  /* Right of the heading, three lanes come down out of the dark side by side and peel off: violet into the right edge of
     "work.", amber into the right edge of "call.", teal into the top of "right thing.". On load each head is timed to land
     the moment its block's own sweep finishes, and the dots round that point light once. Then the lanes stay as faint ink;
     every 12 s one block (in turn) receives one more head. The canvas sits under the heading, so no dot is ever on a word.
     No panel here: the hero keeps its own ground and its WebGL surface is untouched. */
  var hero = document.querySelector(".sfd-r8 .hero"), hh = hero && hero.querySelector("h1"), hin = hero && hero.querySelector(".hero-in");
  var hm = hh ? ["hv", "ha", "hg"].map(function (c) { return hh.querySelector("mark." + c); }) : [];
  if (hero && hin && hm.every(Boolean)) (function () {
    var cols = [COL.v, COL.a, COL.t], SWEEP_END = [850, 1100, 1350], QUIET = 12000;
    function snap(v) { return Math.round(v / PITCH) * PITCH; }
    var F = new Field(hero, function (F) {
      var b = hm.map(function (m) { return loc(hero, m, 1); }), W = b[0], A = b[1], G = b[2];
      /* one lane: it comes down past the blocks' right ends and branches off into each */
      var x1 = snap(Math.max(W.r, A.r) + 40), top = snap(W.t - 63);
      var yW = snap((W.t + W.b) / 2), yA = snap((A.t + A.b) / 2), yG = snap(G.t - 9), yGm = snap((G.t + G.b) / 2);
      var tracks = [
        track(sampleLine([[x1, top], [x1, yW], [W.r + 9, yW]], CORNER), { at: [W.r, yW] }),
        track(sampleLine([[x1, top], [x1, yA], [A.r + 9, yA]], CORNER), { at: [A.r, yA] }),
        /* "right thing." reaches further right than the lane, so the lane ends on the block's top edge */
        x1 < G.r - 14 ? track(sampleLine([[x1, top], [x1, yG]], CORNER), { at: [x1, G.t] })
                      : track(sampleLine([[x1, top], [x1, yGm], [G.r + 9, yGm]], CORNER), { at: [G.r, yGm] })
      ];
      var l = Math.min(W.r, A.r) - 36, C = { l: l, t: top - 9, w: Math.max(x1, G.r) + 36 - l, h: G.b - top + 9 };
      function weight(x, y) { return smooth(top - 2, top + 81, y); }
      return { panel: C, canvas: C, tracks: tracks, weight: weight };
    }, { noPanel: true, after: hero.querySelector(".surf") });
    function send(i, startAt) {
      F.run(F.g.tracks[i], cols[i], 1, function () { var p = F.g.tracks[i].at; F.pulse(p[0], p[1], cols[i], 9, 22); }, startAt);
    }
    /* ms until this block's sweep (front-r11.css, sfd-sweep on mark::before) ends; null if it is not known */
    function sweepLeft(m, i) {
      try {
        var an = m.getAnimations({ subtree: true }).filter(function (a) { return a.animationName === "sfd-sweep"; })[0];
        if (an) { var t = an.effect.getComputedTiming(); return t.endTime - (an.currentTime || 0); }
      } catch (e) {}
      return SWEEP_END[i] - performance.now();
    }
    var turn = 0;
    function quiet() { F.at(QUIET, function () { var i = turn++ % 3; send(i, F.clock); quiet(); }); }
    F.onStart = function () {
      var left = hm.map(sweepLeft);
      /* on page load the heads land with the sweeps; when the hero is reached later, only the lanes build in */
      if (left[2] > -400) {
        /* the sweeps usually finish about when the page first paints, so the heads land just after, 300 ms apart, in reading order */
        var first = Math.max(left[0], solveArrive(F.g.tracks[0]) + 150);
        left.forEach(function (ms, i) {
          var tr = F.g.tracks[i], arrive = Math.max(ms, first + 300 * i);
          send(i, Math.max(F.clock, F.clock + arrive - solveArrive(tr)));
        });
      }
      quiet();
    };
    F.still = function () { F.draw(); };
    fields.push(F); F.watch(hero, 0.3);
  })();

  /* ---------------- FOOTER: people join a space ---------------- */
  /* From under each of the three tiles a lane runs down to "Join the waitlist": team members (violet) straight down into its
     top, collaborators (teal) and guests (amber) down and in to its right side. Every 9 s the three heads arrive one after
     another, 450 ms apart, each lighting a small ring where it enters; when the last is in, the ring of dots round the
     button lights once (violet). On the usual quiet panel. */
  var join = root.querySelector('.dev[data-job="join"]'), closeSec = root.querySelector(".close"),
      tiles = join ? all(join, ".tls .tx") : [], btn = closeSec && closeSec.querySelector(".act[data-signup]");
  if (join && btn && tiles.length === 3) (function () {
    var cols = [COL.v, COL.t, COL.a], GAP = 450, EVERY = 9000;
    function snap(v) { return Math.round(v / PITCH) * PITCH; }
    var F = new Field(join, function (F, z) {
      var T = tiles.map(function (t) { return loc(join, t, z); }), B = loc(join, btn, z);
      var mid = function (r) { return snap((r.l + r.r) / 2); };
      var yU = snap((B.t + B.b) / 2 - PITCH), yD = yU + 2 * PITCH, x0 = clamp(mid(T[0]), B.l + 18, B.r - 18);
      var tracks = [
        track(sampleLine([[x0, T[0].b + 9], [x0, B.t - 9]], CORNER)),
        track(sampleLine([[mid(T[1]), T[1].b + 9], [mid(T[1]), yU], [B.r + 9, yU]], CORNER)),
        track(sampleLine([[mid(T[2]), T[2].b + 9], [mid(T[2]), yD], [B.r + 9, yD]], CORNER))
      ];
      var P = { l: T[0].l - 50, t: T[0].t - 50, w: 0, h: B.b + 50 - (T[0].t - 50) };
      P.w = Math.ceil((T[2].r + 100 - P.l) / 50) * 50;
      F.B = B;
      return { panel: P, panMask: panMask(P, 40, 40, 40, 40), tracks: tracks, weight: edgeWeight(P) };
    });
    function round() {
      var tr = F.g.tracks, A0 = F.clock + Math.max.apply(null, tr.map(solveArrive)) + 60;
      tr.forEach(function (t, i) {
        var e = t.dots[t.dots.length - 1];
        F.run(t, cols[i], 1, function () {
          F.pulse(e.x, e.y, cols[i], 8, 20);
          /* when the last one is in, the button's own ring lights once */
          if (i === 2) F.at(120, function () { F.pulseBox(F.B, COL.v, 6, 12); });
        }, A0 + GAP * i - solveArrive(t));
      });
      F.at(EVERY, round);
    }
    F.onStart = function () { F.at(BUILD - 300, round); };
    F.still = function () { var t = F.g.tracks[1], h = F.run(t, COL.t, 1); h.frozen = t.len * 0.62; F.draw(); };
    fields.push(F); F.watch(closeSec, 0.6);
  })();

  /* after a relayout a field in view starts again at once (go() checks it is seen, wide, laid out and the tab visible) */
  function relayout() { fields.forEach(function (F) { F.lay(); F.start(); F.go(); }); }
  var pend = 0; function soon() { cancelAnimationFrame(pend); pend = requestAnimationFrame(function () { pend = requestAnimationFrame(relayout); }); }
  relayout();
  window.addEventListener("load", soon);
  window.addEventListener("resize", soon);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(soon);
})();
