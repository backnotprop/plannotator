/* Plannotator Spaces front page r10: one ES module, no globals, no network. Load with <script type="module">. */
const WRAP = document.querySelector('.sfd-r8');
if (WRAP && new URLSearchParams(location.search).has('still')) WRAP.classList.add('still');
let SpacesSurface;
/* ---- surface.js ---- */

/* The written surface: three pages of a space (plan.md, decisions.md, review.md) and the artifacts beside them
   (diagrams, a mock-up, a table, a guided review with its diff, a video) drawn once into a
   texture and laid out as a curved, drifting landscape. Marks are analytic rectangles in the fragment shader,
   placed on exact word runs known from the layout; the same maths runs in JS to project the name tags. */
(function () {
  'use strict';
  const Q = new URLSearchParams(location.search);
  const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const STILL = Q.has('still') || REDUCED;
  const FREEZE = Q.has('t') ? parseFloat(Q.get('t')) : null;
  const STILL_T = 20;

  const C = { v: [0.718, 0.643, 1.0], a: [1.0, 0.776, 0.369], g: [0.475, 0.863, 0.773] };
  const CSSCOL = ['#b7a4ff', '#ffc65e', '#79dcc5'];
  const LINES = 60, COLS = 3, TW = 4096, TH = 4096, MAXM = 28;
  const INTRO = 2.3, PER = 18.0, SWEEP = 0.5, HOLD = 9.0, FADE = 0.9;

  /* ---------- the pages (true statements about Spaces, in the page's own words) ---------- */
  const PAGES = [
    [
      '> spaces / plan.md',
      '',
      '# Shape the work',
      '',
      'Agents write plans, mock-ups, videos, diagrams and guided reviews into a space. { People comment on the exact words. }',
      '',
      '## Any file an agent writes',
      'Markdown, MDX, HTML. A page is a real file. Open it locally, however you like.',
      '',
      '## In the same thread',
      'Your team comments on the exact words, and { the agents answer in the same thread. }',
      '',
      '## One place',
      'One place where your team and your agents share the work and { improve it together: }',
      '- plans',
      '- mock-ups',
      '- videos',
      '- guided reviews of what got built',
      '',
      '## Diagrams',
      'The agent\'s Mermaid, drawn where the team reads it.',
    ],
    [
      '> spaces / decisions.md',
      '',
      '# Make the call',
      '',
      'Questions get { decided by the team and recorded. } Who decided, and when.',
      '',
      '## Which decision?',
      '○  Keep both',
      '{ ●  Newest wins }',
      '',
      '## Decide together, as a team',
      'All decisions are recorded, and questions can be shared among team members.',
      '',
      '## Approve',
      'A person approves the version they see. { Approved by Ida Marsh on v2. }',
      '',
      '## Back to the agent',
      'The answer goes back to the agent that asked.',
      '',
      '## Before it builds',
      'Your agent asks the whole team before it builds.',
    ],
    [
      '> spaces / review.md',
      '',
      '# Verify the right thing',
      '',
      'The pull request is { checked against the plan. } Deviations are flagged on the pull request.',
      '',
      '## Guided review',
      'Guided reviews in the space where the plan was made. { Planning and review become one. }',
      '',
      '## Every space is a repo',
      'Every change is a version in Git, so { any agent can clone the space } and read it as real files.',
      '',
      '> git clone <your space>',
      '',
      '## Built on Cloudflare Artifacts',
      'Spaces is built on Cloudflare Artifacts. Plannotator is open source.',
      '',
      '## Step by step',
      '- Follows the plan',
      '- { Departs }',
      '- Not in this change',
    ],
  ];

  /* ---------- typeset the texture: three pages and the artifacts a space holds ---------- */
  function typeset(scale) {
    const cv = document.createElement('canvas');
    cv.width = TW * scale; cv.height = TH * scale;
    const x = cv.getContext('2d');
    x.fillStyle = '#000'; x.fillRect(0, 0, cv.width, cv.height);
    x.scale(scale, scale);
    x.textBaseline = 'alphabetic'; x.lineJoin = 'round'; x.lineCap = 'round';
    /* a small second texture carries hue only: white everywhere, diff colours on the diff rows */
    const tv = document.createElement('canvas'); tv.width = tv.height = 1024 * scale;
    const tx = tv.getContext('2d'); tx.fillStyle = '#fff'; tx.fillRect(0, 0, tv.width, tv.height);
    const tint = (px, py, w, h, css) => { const k = tv.width / TW; tx.fillStyle = css; tx.fillRect(px * k, py * k, w * k, h * k); };

    const colW = TW / COLS, pad = 96, maxW = colW - pad * 2, CL = 30, cellH = TH / 2, pitch = cellH / CL;
    const words = [], marks = [];
    let group = -1;
    const INTER = '"SFD Inter Variable", Inter, sans-serif', MONO = '"SFD Geist Mono Variable", "Geist Mono", ui-monospace, monospace';
    const F = {
      body: ['500 45px ' + INTER, 45, 0.80],
      h1: ['600 60px ' + INTER, 60, 1.0],
      h2: ['600 45px ' + INTER, 45, 1.0],
      mono: ['400 36px ' + MONO, 36, 0.52],
    };
    const mark = (px, py, w, h, col) => { group++; marks.push({ r: [px / TW, py / TH, (px + w) / TW, (py + h) / TH], col, group, seg: 0 }); };

    function page(ci, bi, c, lines) {
      const x0 = ci * colW + pad, y0 = bi * cellH;
      let line = 0, inMark = false, seg = null, segN = 0;
      const base = () => y0 + (line + 0.72) * pitch;
      const closeSeg = () => { if (seg) { marks.push(seg); seg = null; } };
      lines.forEach(raw => {
        if (line >= CL) return;
        if (raw === '') { line++; return; }
        let kind = 'body', text = raw, indent = 0;
        if (raw.startsWith('# ')) { kind = 'h1'; text = raw.slice(2); }
        else if (raw.startsWith('## ')) { kind = 'h2'; text = raw.slice(3); }
        else if (raw.startsWith('> ')) { kind = 'mono'; text = raw.slice(2); }
        else if (raw.startsWith('- ')) { text = raw.slice(2); indent = 44; }
        const [font, fs, alpha] = F[kind];
        x.font = font;
        const sp = x.measureText(' ').width;
        let cx = x0 + indent;
        if (indent) { x.globalAlpha = 0.55; x.fillStyle = '#fff'; x.fillRect(x0 + 6, base() - fs * 0.36, 14, 5); }
        for (const tk of text.split(' ').filter(Boolean)) {
          if (tk === '{') { inMark = true; group++; segN = 0; continue; }
          if (tk === '}') { inMark = false; closeSeg(); continue; }
          const w = x.measureText(tk).width;
          if (cx + w > x0 + maxW && cx > x0 + indent) { closeSeg(); line++; cx = x0 + indent; if (line >= CL) break; }
          const b = base();
          x.globalAlpha = alpha; x.fillStyle = '#fff';
          x.fillText(tk, cx, b);
          words.push([(cx - 5) / TW, (b - fs * 0.86) / TH, (cx + w + 5) / TW, (b + fs * 0.27) / TH]);
          if (inMark) {
            if (!seg) seg = { r: [(cx - 9) / TW, (b - fs * 0.90) / TH, 0, (b + fs * 0.30) / TH], col: c, group, seg: segN++ };
            seg.r[2] = (cx + w + 9) / TW;
          }
          cx += w + sp;
        }
        closeSeg();
        line++;
      });
    }

    /* drawing kit for the artifacts; every label is laid word by word so it can be pointed at like the prose */
    const ink = a => { x.globalAlpha = a; x.fillStyle = '#fff'; x.strokeStyle = '#fff'; };
    function put(str, px, py, font, fs, a, align, hue) {
      x.font = font; ink(a);
      const sp = x.measureText(' ').width, toks = String(str).split(' ').filter(Boolean);
      const total = toks.reduce((s, t) => s + x.measureText(t).width, 0) + sp * (toks.length - 1);
      let cx = align === 'c' ? px - total / 2 : align === 'r' ? px - total : px;
      const start = cx;
      for (const tk of toks) {
        const w = x.measureText(tk).width;
        x.fillText(tk, cx, py);
        words.push([(cx - 5) / TW, (py - fs * 0.86) / TH, (cx + w + 5) / TW, (py + fs * 0.27) / TH]);
        cx += w + sp;
      }
      if (hue) tint(start - 6, py - fs, total + 12, fs * 1.4, hue);
      return total;
    }
    function wrap(str, px, py, w, lh, font, fs, a) {
      x.font = font; const sp = x.measureText(' ').width; let ln = '', n = 0;
      for (const tk of String(str).split(' ')) {
        const t = ln ? ln + ' ' + tk : tk;
        if (x.measureText(t).width > w && ln) { put(ln, px, py + n * lh, font, fs, a); n++; ln = tk; } else ln = t;
      }
      if (ln) { put(ln, px, py + n * lh, font, fs, a); n++; }
      return n;
    }
    function rr(px, py, w, h, r, a, lw, fill) {
      ink(a); x.lineWidth = lw || 4; x.setLineDash([]);
      x.beginPath(); x.roundRect(px, py, w, h, r); if (fill) x.fill(); else x.stroke();
    }
    function seg(x1, y1, x2, y2, a, lw, dash) { ink(a); x.lineWidth = lw || 4; x.setLineDash(dash || []); x.beginPath(); x.moveTo(x1, y1); x.lineTo(x2, y2); x.stroke(); x.setLineDash([]); }
    function arrow(pts, a) {
      ink(a); x.lineWidth = 4; x.setLineDash([]); x.beginPath(); x.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) x.lineTo(pts[i][0], pts[i][1]); x.stroke();
      const [ax, ay] = pts[pts.length - 2], [bx, by] = pts[pts.length - 1], t = Math.atan2(by - ay, bx - ax), s = 20;
      x.beginPath(); x.moveTo(bx, by); x.lineTo(bx - s * Math.cos(t - 0.42), by - s * Math.sin(t - 0.42)); x.lineTo(bx - s * Math.cos(t + 0.42), by - s * Math.sin(t + 0.42)); x.closePath(); x.fill();
    }
    const LB = '600 40px ' + INTER, SM = '500 34px ' + INTER;
    function node(px, py, w, h, label, col) {
      rr(px, py, w, h, 16, 0.85, 4);
      put(label, px + w / 2, py + h / 2 + 14, LB, 40, 0.95, 'c');
      if (col !== undefined) mark(px, py, w, h, col);
    }
    const head = (ci, bi, y, s) => put(s, ci * colW + pad, bi * cellH + y, F.mono[0], 36, 0.52);

    /* band 0: plan.md | diagrams | decisions.md      band 1: mock-up and table | review.md | guided review and video */
    page(0, 0, 0, PAGES[0]); page(2, 0, 1, PAGES[1]); page(1, 1, 2, PAGES[2]);

    { /* how work moves through a space: a flow, the sample space's state diagram, a thread as a sequence */
      const X = colW + pad, W = maxW, bw = 520, bh = 112, gx = W - bw;
      head(1, 0, 49, 'spaces / how-work-moves.mmd');
      let y = 140;
      node(X, y, bw, bh, 'Agent writes'); node(X + gx, y, bw, bh, 'Team comments', 0);
      arrow([[X + bw + 8, y + bh / 2], [X + gx - 12, y + bh / 2]], 0.7);
      arrow([[X + gx + bw / 2, y + bh + 8], [X + gx + bw / 2, y + 208]], 0.7);
      y += 220;
      node(X + gx, y, bw, bh, 'Team decides', 1); node(X, y, bw, bh, 'Agent builds');
      arrow([[X + gx - 8, y + bh / 2], [X + bw + 12, y + bh / 2]], 0.7);
      arrow([[X + bw / 2, y + bh + 8], [X + bw / 2, y + 208]], 0.7);
      y += 220;
      node(X, y, bw, bh, 'Pull request'); node(X + gx, y, bw, bh, 'Checked against the plan', 2);
      arrow([[X + bw + 8, y + bh / 2], [X + gx - 12, y + bh / 2]], 0.7);

      head(1, 0, 860, 'spaces / sync-states.mmd');
      const sw = 248, sh = 100, sg = (W - sw * 4) / 3, sy = 930;
      ['Saved', 'Queued', 'Sending', 'Sent'].forEach((s, i) => {
        node(X + i * (sw + sg), sy, sw, sh, s);
        if (i < 3) arrow([[X + i * (sw + sg) + sw + 6, sy + sh / 2], [X + (i + 1) * (sw + sg) - 10, sy + sh / 2]], 0.7);
      });
      const cxm = X + 2 * (sw + sg) + sw / 2;
      arrow([[cxm, sy + sh + 8], [cxm, sy + 228]], 0.7);
      node(cxm - 230, sy + 240, 460, sh, 'Clash: keep both', 1);

      head(1, 0, 1420, 'spaces / thread.mmd');
      const lx = [X + 150, X + W / 2, X + W - 170], ty = 1470;
      ['Ida Marsh', 'The space', 'Claude Code'].forEach((s, i) => { node(lx[i] - 150, ty, i === 2 ? 320 : 300, 92, s); seg(lx[i], ty + 100, lx[i], 2010, 0.4, 3, [10, 12]); });
      const msg = (i, a, b, s, col) => {
        const my = 1680 + i * 96, d = b > a ? 1 : -1;
        arrow([[lx[a] + 8 * d, my], [lx[b] - 12 * d, my]], 0.75);
        const mx = (lx[a] + lx[b]) / 2, w = put(s, mx, my - 18, SM, 34, 0.9, 'c');
        if (col !== undefined) mark(mx - w / 2 - 10, my - 54, w + 20, 46, col);
      };
      msg(0, 0, 1, 'comments on the exact words');
      msg(1, 1, 2, 'sent to the agent');
      msg(2, 2, 1, 'answers in the same thread', 0);
      msg(3, 1, 0, 'version 2');
    }

    { /* the sample space's mock-up, and the pull request table */
      const X = pad, Y = cellH, W = maxW, pw = 540, ph = 880;
      head(0, 1, 49, 'spaces / note-screen.html');
      const phone = (px, draw) => { rr(px, Y + 120, pw, ph, 66, 0.85, 5); rr(px + pw / 2 - 70, Y + 146, 140, 16, 8, 0.4, 0, true); draw(px + 44, Y + 250, pw - 88); };
      phone(X, (px, py, w) => {
        put('9:41', px, py, '600 34px ' + INTER, 34, 0.9);
        const nw = put('No signal', px + w - 16, py, '500 30px ' + INTER, 30, 0.8, 'r'); rr(px + w - nw - 34, py - 38, nw + 36, 54, 27, 0.5, 3);
        put('Visits', px, py + 90, SM, 34, 0.55);
        put('Site visit', px, py + 170, '600 60px ' + INTER, 60, 1);
        put('Pump house 2, east plant room', px, py + 224, '500 29px ' + INTER, 29, 0.55);
        put('Meter readings', px, py + 310, '500 30px ' + INTER, 30, 0.55);
        ['A', 'B'].forEach((m, i) => {
          const ry = py + 340 + i * 144;
          rr(px, ry, w, 122, 20, 0.6, 3);
          put('Meter ' + m, px + 28, ry + 74, SM, 34, 0.8);
          put(i ? '4410' : '4407', px + w - 28, ry + 80, '600 50px ' + MONO, 50, 1, 'r');
          if (!i) mark(px, ry, w, 122, 0);
        });
        put('Saved on this phone', px, py + 690, '500 30px ' + INTER, 30, 0.55);
      });
      phone(X + W - pw, (px, py, w) => {
        put('9:41', px, py, '600 34px ' + INTER, 34, 0.9);
        const nw = put('Queued', px + w - 16, py, '500 30px ' + INTER, 30, 0.8, 'r'); rr(px + w - nw - 34, py - 38, nw + 36, 54, 27, 0.5, 3);
        put('Site visit', px, py + 90, SM, 34, 0.55);
        put('Edit note', px, py + 170, '600 60px ' + INTER, 60, 1);
        [1, 0.92, 0.97, 0.6].forEach((k, i) => rr(px, py + 230 + i * 58, w * k, 22, 11, 0.32, 0, true));
        [0.95, 0.5].forEach((k, i) => rr(px, py + 500 + i * 58, w * k, 22, 11, 0.32, 0, true));
        rr(px, py + 624, w, 100, 22, 0.9, 0, true);
        x.globalCompositeOperation = 'destination-out'; x.globalAlpha = 1; x.font = '600 38px ' + INTER; x.textAlign = 'center'; x.fillText('Last sent 9:41', px + w / 2, py + 688); x.textAlign = 'left'; x.globalCompositeOperation = 'source-over';
      });

      head(0, 1, 1109, 'pull request / deviations from the plan');
      const ty = Y + 1160, cx = [X, X + 170, X + 650], rh = [92, 170, 170], BF = '500 38px ' + INTER;
      let yy = ty;
      rr(X, ty, W, rh[0] + rh[1] + rh[2], 16, 0.6, 3);
      [['Step', 'The plan says', 'The code does'], ['3', 'Keep both edits on a clash.', 'resolveClash() drops the older edit.'], ['4', 'Show the last sent time.', 'Not in this pull request.']].forEach((row, ri) => {
        if (ri) seg(X, yy, X + W, yy, 0.4, 3);
        row.forEach((cell, k) => wrap(cell, cx[k] + 28, yy + (ri ? 66 : 60), (k === 2 ? X + W : cx[k + 1]) - cx[k] - 50, 50, ri ? BF : '600 38px ' + INTER, 38, ri ? 0.85 : 1));
        if (ri === 1) mark(cx[2], yy, X + W - cx[2], rh[1], 1);
        yy += rh[ri];
      });
      seg(cx[1], ty, cx[1], yy, 0.4, 3); seg(cx[2], ty, cx[2], yy, 0.4, 3);
      put('Steps 1 and 2 match the plan.', X, yy + 84, F.body[0], 45, 0.8);
    }

    { /* a guided review with its diff, and a video */
      const X = 2 * colW + pad, Y = cellH, W = maxW, BF = '500 40px ' + INTER, MF = '500 33px ' + MONO;
      head(2, 1, 49, 'spaces / guided-review');
      put('Send queued edits on reconnect', X, Y + 150, F.h1[0].replace('60px', '52px'), 52, 1);
      const chip = (s, y, col) => { x.font = '600 30px ' + INTER; const w = x.measureText(s).width; rr(X + W - w - 44, y - 42, w + 44, 60, 14, 0.7, 3); put(s, X + W - 22, y, '600 30px ' + INTER, 30, 0.95, 'r'); if (col !== undefined) mark(X + W - w - 44, y - 42, w + 44, 60, col); };
      const step = (n, s, y) => { put(n + '.', X, y, BF, 40, 0.55); return wrap(s, X + 70, y, 640, 54, BF, 40, 0.85); };
      step(2, 'Send the queue in order when the signal returns.', Y + 260); chip('Follows the plan', Y + 260, 2);
      step(3, 'Keep both edits on a clash and show “Earlier edit”.', Y + 420); chip('Departs', Y + 420, 1);
      const RED = '#ff9a8f', GRN = '#8fe6b0';
      [['-', 'const [newest, older] = byTime(a, b);', RED], ['-', 'return { shown: newest, earlier: [older] };', RED], ['+', 'const [newest] = byTime(a, b);', GRN]].forEach((d, i) => {
        const ry = Y + 550 + i * 76;
        tint(X - 8, ry - 4, W + 16, 84, d[2]);
        ink(0.2); x.fillRect(X, ry, W, 72);
        put(d[0], X + 24, ry + 48, MF, 33, 0.95); put(d[1], X + 76, ry + 48, MF, 33, 0.95);
      });
      step(4, 'Show the last sent time on the note.', Y + 880); chip('Not in this change', Y + 880);

      head(2, 1, 1109, 'spaces / walkthrough.mp4');
      const vy = Y + 1160, vh = 500;
      rr(X, vy, W, vh, 22, 0.85, 4);
      ink(0.95); x.beginPath(); x.moveTo(X + W / 2 - 34, vy + vh / 2 - 48); x.lineTo(X + W / 2 + 50, vy + vh / 2); x.lineTo(X + W / 2 - 34, vy + vh / 2 + 48); x.closePath(); x.fill();
      x.lineWidth = 4; x.beginPath(); x.arc(X + W / 2, vy + vh / 2, 104, 0, 6.2832); x.stroke();
      rr(X, vy + vh + 44, W, 12, 6, 0.3, 0, true); rr(X, vy + vh + 44, W * 0.38, 12, 6, 0.95, 0, true);
      ink(1); x.beginPath(); x.arc(X + W * 0.38, vy + vh + 50, 17, 0, 6.2832); x.fill();
      put('0:42', X, vy + vh + 124, MF, 33, 0.6); put('1:50', X + W, vy + vh + 124, MF, 33, 0.6, 'r');
    }
    return { cv, tv, words, marks };
  }

  /* ---------- small matrix kit (column-major) ---------- */
  function persp(fovy, asp, n, f, sx, sy) {
    const t = 1 / Math.tan(fovy / 2);
    return [t / asp, 0, 0, 0, 0, t, 0, 0, -sx, -sy, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0];
  }
  function look(e, f, up) {
    const nz = norm([-f[0], -f[1], -f[2]]), nx = norm(cross(up, nz)), ny = cross(nz, nx);
    return [nx[0], ny[0], nz[0], 0, nx[1], ny[1], nz[1], 0, nx[2], ny[2], nz[2], 0, -dot(nx, e), -dot(ny, e), -dot(nz, e), 1];
  }
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  function mul(a, b) { const o = new Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]; return o; }
  const fract = v => v - Math.floor(v);

  const VS = `#version 300 es
  precision highp float;
  in vec2 aP;
  uniform mat4 uVP; uniform float uTime; uniform vec4 uGeo; uniform float uK;
  out vec3 vW; out float vR;
  float wave(vec2 p, float t){
    return 0.050*sin(p.x*1.25+t*0.31)*cos(p.y*0.85-t*0.23) + 0.026*sin(p.y*2.3+p.x*0.8+t*0.43);
  }
  void main(){
    float r = uGeo.x + (uGeo.y-uGeo.x)*pow(aP.y, 1.35);
    float a = (aP.x-0.5)*2.0*uGeo.z;
    float x = r*sin(a), z = r*cos(a);
    float amp = smoothstep(0.2, 1.6, r);
    float y = amp*wave(vec2(x,z), uTime) - uK*r*r;
    vW = vec3(x,y,z); vR = r/uGeo.y;
    gl_Position = uVP*vec4(x,y,-z,1.0);
  }`;

  const FS = `#version 300 es
  precision highp float;
  in vec3 vW; in float vR;
  uniform sampler2D uText, uTint;
  uniform float uTime, uT, uIntro, uTm, uDpr, uGlobal;
  uniform vec2 uScroll, uRot, uRes, uFocus;
  uniform vec4 uMk[${MAXM}]; uniform vec4 uMkP[${MAXM}]; uniform int uMkN;
  uniform vec3 uInk, uFar, uDark; uniform vec3 uC[3];
  uniform vec2 uHovTile; uniform vec4 uHov; uniform float uHovA;
  uniform vec3 uPtr;
  uniform vec4 uM1, uM2; uniform vec2 uFadeY, uLeft;
  out vec4 o;
  const float LINES = ${LINES}.0;
  float hash(vec3 p){ p = fract(p*vec3(0.1031,0.1030,0.0973)); p += dot(p, p.yxz+33.33); return fract((p.x+p.y)*p.z); }
  float wave(vec2 p, float t){
    return 0.050*sin(p.x*1.25+t*0.31)*cos(p.y*0.85-t*0.23) + 0.026*sin(p.y*2.3+p.x*0.8+t*0.43);
  }
  float box(vec2 q, vec4 r, float ax, float ay){
    float c = clamp((q.x-r.x)/ax+0.5,0.0,1.0)*clamp((r.z-q.x)/ax+0.5,0.0,1.0)
            * clamp((q.y-r.y)/ay+0.5,0.0,1.0)*clamp((r.w-q.y)/ay+0.5,0.0,1.0);
    return c*min(1.0,(r.z-r.x)/ax+0.35)*min(1.0,(r.w-r.y)/ay+0.35);
  }
  void main(){
    vec2 w = vec2(uRot.x*vW.x - uRot.y*vW.z, uRot.y*vW.x + uRot.x*vW.z);
    vec2 p0 = vec2(w.x/uT, -w.y/uT) + uScroll;
    vec2 gx = dFdx(p0), gy = dFdy(p0);
    float row = floor(p0.y);
    vec2 p = vec2(p0.x + row/3.0, p0.y);
    vec2 tile = floor(p), q = p - tile;
    float ax = max(length(vec2(gx.x,gy.x)), 1e-6), ay = max(length(vec2(gx.y,gy.y)), 1e-6);
    float c = textureGrad(uText, q, gx, gy).r;
    vec3 hue = textureGrad(uTint, q, gx, gy).rgb;
    float foot = max(ax*${TW}.0, ay*${TH}.0);
    c = clamp(c*(1.0 + 2.4*smoothstep(1.2, 7.0, foot)), 0.0, 1.0);

    /* each line types itself in, spreading out from a focus point */
    float li = floor(q.y*LINES), col = floor(q.x*3.0), cx = fract(q.x*3.0);
    float h = hash(vec3(tile*7.0 + col*3.0, li));
    float d = length(vW.xz - uFocus);
    float pr = (uIntro - (0.10 + d*0.17 + h*0.42))/0.55;
    float rev = clamp((pr - cx)/max(ax*3.0, 1e-4) + 0.5, 0.0, 1.0);
    float caret = step(0.0,pr)*step(pr,1.0)*smoothstep(0.022,0.0,abs(cx-pr+0.008))
                * smoothstep(0.08,0.2,fract(q.y*LINES))*smoothstep(0.98,0.8,fract(q.y*LINES))*step(0.07,cx)*step(cx,0.93);

    /* marks on exact word runs */
    float ma = 0.0; vec3 mc = vec3(0.0);
    float th = tile.x*0.37 + tile.y*0.61;
    for(int i=0;i<${MAXM};i++){
      if(i>=uMkN) break;
      vec4 r = uMk[i]; vec4 P = uMkP[i];
      if(q.x < r.x-ax || q.x > r.z+ax || q.y < r.y-ay || q.y > r.w+ay) continue;
      float tau = mod(uTm + fract(P.y + th)*${PER.toFixed(1)}, ${PER.toFixed(1)});
      float tau0 = tau - uTm;
      float on = tau0 <= 0.0 ? 1.0 : step(tau0, ${(HOLD - 3).toFixed(1)});
      float loc = (tau0 <= 0.0 ? tau : uTm - fract(tau0*0.713)*2.4) - P.z;
      float sw = clamp(loc/${SWEEP.toFixed(2)}, 0.0, 1.0); sw = 1.0 - pow(1.0-sw, 3.0);
      float fd = 1.0 - smoothstep(${HOLD.toFixed(1)}, ${(HOLD + FADE).toFixed(1)}, tau);
      vec4 rr = vec4(r.x, r.y, mix(r.x, r.z, sw), r.w);
      float a = box(q, rr, ax, ay)*fd*on*step(0.0, loc);
      if(a > ma){ ma = a; mc = uC[int(P.x)]; }
    }
    float ha = 0.0;
    if(uHovA > 0.001 && tile == uHovTile) ha = box(q, uHov, ax, ay)*uHovA;

    /* light: a slow sheen across the waves, the pointer as a reading light, blue towards the horizon */
    float e = 0.05;
    float hx = wave(vW.xz+vec2(e,0.0),uTime)-wave(vW.xz-vec2(e,0.0),uTime);
    float hz = wave(vW.xz+vec2(0.0,e),uTime)-wave(vW.xz-vec2(0.0,e),uTime);
    float sheen = clamp(0.5 + (hz*0.9 - hx*0.5)/(2.0*e)*3.2, 0.0, 1.0);
    float pl = uPtr.z*exp(-dot(vW.xz-uPtr.xy, vW.xz-uPtr.xy)/0.20);
    float bright = 0.50 + 0.36*sheen + 0.60*pl;
    float far = smoothstep(0.30, 0.92, vR);
    vec3 ink = mix(uInk, uFar, far)*hue;
    bright *= mix(1.0, 1.5, far);

    float aInk = clamp(c*rev*bright, 0.0, 1.0);
    vec3 rgb = vec3(0.0); float al = 0.0;
    float am = ma*0.94;
    rgb = mc*am; al = am;
    float ah = ha*0.55*(1.0-am);
    rgb += vec3(0.38,0.45,1.0)*ah; al += ah;
    vec3 ic = mix(ink, uDark, ma);
    float ai = mix(aInk, clamp(c*rev*1.2,0.0,1.0), ma);
    rgb = rgb*(1.0-ai) + ic*ai; al = al*(1.0-ai) + ai;
    float ca = caret*0.9*(1.0-ma);
    vec3 cc = uC[int(col)];
    rgb = rgb*(1.0-ca) + cc*ca; al = al*(1.0-ca) + ca;

    /* horizon rim */
    float body = (0.035 + 0.30*pow(vR, 7.0))*smoothstep(0.0, 1.4, uIntro - 0.2);
    rgb += uFar*body*(1.0-al); al += body*(1.0-al);
    float rim = smoothstep(0.955, 0.998, vR)*0.85*smoothstep(0.0, 1.2, uIntro - 0.3);
    rgb = rgb*(1.0-rim) + uFar*rim; al = al*(1.0-rim) + rim;

    /* screen-space fades: around the copy, at the lower edge, at the nearest strip of the mesh */
    vec2 s = gl_FragCoord.xy/uRes; s.y = 1.0 - s.y;
    float m = 1.0;
    vec2 d1 = (s-uM1.xy)/uM1.zw; m *= 1.0 - 0.93*exp(-dot(d1,d1)*dot(d1,d1));
    vec2 d2 = (s-uM2.xy)/uM2.zw; m *= 1.0 - 0.93*exp(-dot(d2,d2)*dot(d2,d2));
    m *= mix(mix(0.05, 1.0, smoothstep(uLeft.x, uLeft.y, s.x)), 1.0, 0.5*smoothstep(0.78, 0.97, vR));
    m *= 1.0 - smoothstep(uFadeY.x, uFadeY.y, s.y);
    m *= smoothstep(0.0, 0.05, vR);
    o = vec4(rgb, al)*m*uGlobal;
  }`;

  function Surface(host, opt) {
    const cv = host.querySelector('canvas');
    const pinLayer = host.querySelector('.pins');
    let gl = null;
    try { gl = cv.getContext('webgl2', { failIfMajorPerformanceCaveat: true, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' }); } catch (e) { gl = null; }
    if (!gl) { host.classList.add('no-gl'); return null; }
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const small = maxTex < 4096 || Math.min(screen.width, screen.height) < 500;
    const { cv: tcv, tv, words, marks } = typeset(small ? 0.5 : (opt.texScale || 1));

    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const pg = gl.createProgram();
    gl.attachShader(pg, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pg, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pg);
    /* compile off the main thread where the browser can, so nothing on the page hitches while it links */
    const par = gl.getExtension('KHR_parallel_shader_compile');
    const wait = () => { if (par && !gl.getProgramParameter(pg, par.COMPLETION_STATUS_KHR)) { requestAnimationFrame(wait); return; } boot(); };
    const boot = () => {
    if (!gl.getProgramParameter(pg, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(pg)); host.classList.add('no-gl'); return; }
    gl.useProgram(pg);
    const U = {}; const n = gl.getProgramParameter(pg, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const nm = gl.getActiveUniform(pg, i).name.replace('[0]', ''); U[nm] = gl.getUniformLocation(pg, nm); }

    const NS = 150, NT = 230, vs = new Float32Array((NS + 1) * (NT + 1) * 2);
    let k = 0; for (let j = 0; j <= NT; j++) for (let i = 0; i <= NS; i++) { vs[k++] = i / NS; vs[k++] = j / NT; }
    const idx = new Uint32Array(NS * NT * 6); k = 0;
    for (let j = NT - 1; j >= 0; j--) for (let i = 0; i < NS; i++) { const a = j * (NS + 1) + i, b = a + 1, c = a + NS + 1, d = c + 1; idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c; }
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, vs, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(pg, 'aP'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);

    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, tcv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    const an = gl.getExtension('EXT_texture_filter_anisotropic');
    if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    tcv.width = tcv.height = 0;
    gl.activeTexture(gl.TEXTURE1);
    const tex2 = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex2);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.activeTexture(gl.TEXTURE0);

    if (marks.length > MAXM) console.warn('marks over the limit', marks.length);
    const mk = marks.slice(0, MAXM);
    const mkA = new Float32Array(MAXM * 4), mkP = new Float32Array(MAXM * 4);
    const ng = Math.max(1, mk.reduce((m, s) => Math.max(m, s.group), 0) + 1);
    mk.forEach((s, i) => { mkA.set(s.r, i * 4); s.off = fract(s.group * 0.618034 + 0.11); s.delay = s.seg * 0.42; mkP.set([s.col, s.off, s.delay, 0], i * 4); });
    gl.uniform4fv(U.uMk, mkA); gl.uniform4fv(U.uMkP, mkP); gl.uniform1i(U.uMkN, mk.length);
    gl.uniform3fv(U.uC, new Float32Array([...C.v, ...C.a, ...C.g]));
    gl.uniform3f(U.uInk, 0.93, 0.94, 1.0); gl.uniform3f(U.uFar, 0.45, 0.52, 1.0); gl.uniform3f(U.uDark, 0.07, 0.08, 0.17);
    gl.uniform1i(U.uText, 0); gl.uniform1i(U.uTint, 1);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);

    const S = { W: 0, H: 0, dpr: 1, VP: null, cam: null, T: 2.2, t: 0, ptr: [0, 0, 0], ptrT: 0, hov: null, hovA: 0, mouse: null, visible: true, ready: false };
    const K = opt.K, RT = Math.sqrt(opt.H / K) * 0.985, RN = 0.22;
    const rot = [Math.cos(opt.yaw), Math.sin(opt.yaw)];
    const wave = (x, z, t) => 0.050 * Math.sin(x * 1.25 + t * 0.31) * Math.cos(z * 0.85 - t * 0.23) + 0.026 * Math.sin(z * 2.3 + x * 0.8 + t * 0.43);
    const height = (x, z, t) => { const r = Math.hypot(x, z); const a = Math.min(1, Math.max(0, (r - 0.2) / 1.4)); return a * a * (3 - 2 * a) * wave(x, z, t) - K * r * r; };

    function resize() {
      const r = host.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      S.W = Math.max(1, Math.round(r.width)); S.H = Math.max(1, Math.round(r.height)); S.dpr = dpr;
      cv.width = Math.round(S.W * dpr); cv.height = Math.round(S.H * dpr);
      gl.viewport(0, 0, cv.width, cv.height);
      const o = opt.frame(S.W, S.H);
      S.o = o; S.T = o.T;
      const f = [0, -Math.sin(o.pitch), -Math.cos(o.pitch)];
      const up0 = [0, Math.cos(o.pitch), -Math.sin(o.pitch)], rt = cross(f, up0);
      const up = [up0[0] * Math.cos(o.roll) + rt[0] * Math.sin(o.roll), up0[1] * Math.cos(o.roll) + rt[1] * Math.sin(o.roll), up0[2] * Math.cos(o.roll) + rt[2] * Math.sin(o.roll)];
      const eye = [0, opt.H, 0];
      const P = persp(o.fov, S.W / S.H, 0.05, 40, o.sx, o.sy), V = look(eye, f, up);
      S.VP = mul(P, V);
      const nz = norm([-f[0], -f[1], -f[2]]), nx = norm(cross(up, nz)), ny = cross(nz, nx);
      S.cam = { eye, nx, ny, nz, tx: Math.tan(o.fov / 2) * S.W / S.H, ty: Math.tan(o.fov / 2), sx: o.sx, sy: o.sy };
      gl.uniformMatrix4fv(U.uVP, false, new Float32Array(S.VP));
      gl.uniform4f(U.uGeo, RN, RT, 1.45, 0); gl.uniform1f(U.uK, K);
      gl.uniform2f(U.uRes, cv.width, cv.height); gl.uniform1f(U.uT, S.T);
      gl.uniform2f(U.uRot, rot[0], rot[1]); gl.uniform2f(U.uFocus, o.focus[0], o.focus[1]);
      gl.uniform4fv(U.uM1, o.m1); gl.uniform4fv(U.uM2, o.m2); gl.uniform2f(U.uFadeY, o.fadeY[0], o.fadeY[1]); gl.uniform2f(U.uLeft, o.left[0], o.left[1]);
    }
    function project(x, y, z) {
      const m = S.VP, cx = m[0] * x + m[4] * y - m[8] * z + m[12], cy = m[1] * x + m[5] * y - m[9] * z + m[13], cw = m[3] * x + m[7] * y - m[11] * z + m[15];
      return [(cx / cw * 0.5 + 0.5) * S.W, (0.5 - cy / cw * 0.5) * S.H, cw];
    }
    function pick(mx, my, t) {
      const c = S.cam, ndx = mx / S.W * 2 - 1, ndy = 1 - my / S.H * 2;
      const a = (ndx - c.sx) * c.tx, b = (ndy - c.sy) * c.ty;
      const dir = norm([c.nx[0] * a + c.ny[0] * b - c.nz[0], c.nx[1] * a + c.ny[1] * b - c.nz[1], c.nx[2] * a + c.ny[2] * b - c.nz[2]]);
      if (dir[1] >= -1e-3) return null;
      let y = 0, x = 0, z = 0;
      for (let i = 0; i < 6; i++) { const s = (y - c.eye[1]) / dir[1]; x = dir[0] * s; z = -dir[2] * s; if (Math.hypot(x, z) > RT) return null; y = height(x, z, t); }
      return [x, z];
    }
    const scrollAt = t => [opt.driftX * t, opt.drift * t / S.T];
    function toTile(x, z, t) {
      const sc = scrollAt(t), wx = rot[0] * x - rot[1] * z, wy = rot[1] * x + rot[0] * z;
      const p0x = wx / S.T + sc[0], p0y = -wy / S.T + sc[1], row = Math.floor(p0y), px = p0x + row / 3;
      const tx = Math.floor(px); return { tx, ty: row, qx: px - tx, qy: p0y - row };
    }
    function fromTile(tx, ty, qx, qy, t) {
      const sc = scrollAt(t), p0y = ty + qy, p0x = tx + qx - ty / 3;
      const wx = (p0x - sc[0]) * S.T, wy = -(p0y - sc[1]) * S.T;
      return [rot[0] * wx + rot[1] * wy, -rot[1] * wx + rot[0] * wy];
    }

    /* name tags: the same schedule as the shader, evaluated for the copies of each mark that are near the camera */
    const pins = new Map();
    const WHO = opt.who || [];
    const firstSeg = []; mk.forEach(s => { if (s.seg === 0) firstSeg.push(s); });
    function updatePins(t) {
      if (!pinLayer || !WHO.length) return;
      const tm = t - INTRO, seen = new Set(), cand = [];
      if (tm > 0) {
        const c0 = toTile(0, 2.0, t);
        for (const s of firstSeg) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
          const tx = c0.tx + dx, ty = c0.ty + dy;
          const tau = (tm + fract(s.off + tx * 0.37 + ty * 0.61) * PER) % PER;
          const tau0 = tau - tm;
          if (tau0 > HOLD - 3 || tau > HOLD + 0.2) continue;
          const locT = (tau0 <= 0 ? tau : tm - fract(tau0 * 0.713) * 2.4) - s.delay;
          if (locT < SWEEP * 0.7) continue;
          const [x, z] = fromTile(tx, ty, s.r[0], s.r[1], t), r = Math.hypot(x, z);
          if (r < 0.9 || r > opt.pinFar) continue;
          const p = project(x, height(x, z, t), z);
          if (p[0] < S.o.pinBox[0] * S.W || p[0] > S.o.pinBox[2] * S.W || p[1] < S.o.pinBox[1] * S.H || p[1] > S.o.pinBox[3] * S.H) continue;
          { const av = host.__avoid; if (av && av.some(r => p[0] > r[0] - 190 && p[0] < r[2] + 10 && p[1] > r[1] - 10 && p[1] < r[3] + 44)) continue; }
          cand.push({ key: s.group + ':' + tx + ':' + ty, s, p, r, tx, ty });
        }
      }
      cand.sort((a, b) => a.r - b.r);
      const chosen = [];
      for (const c of cand) { if (chosen.length >= opt.maxPins) break; if (chosen.every(o => Math.abs(o.p[0] - c.p[0]) > 150 || Math.abs(o.p[1] - c.p[1]) > 46)) chosen.push(c); }
      for (const c of chosen) {
        seen.add(c.key);
        let el = pins.get(c.key);
        if (!el) {
          const who = WHO[(((c.s.group * 2 + c.tx * 4 + c.ty * 7) % WHO.length) + WHO.length) % WHO.length];
          el = document.createElement('div'); el.className = 'pin';
          el.style.setProperty('--c', CSSCOL[c.s.col]);
          el.innerHTML = '<span>' + who.html + '<b>' + who.name + '</b></span>';
          pinLayer.appendChild(el); pins.set(c.key, el);
          if (STILL) el.classList.add('on'); else requestAnimationFrame(() => el.classList.add('on'));
        }
        const sc = Math.max(0.62, Math.min(1, 2.1 / c.p[2]));
        el.style.transform = 'translate3d(' + c.p[0].toFixed(2) + 'px,' + c.p[1].toFixed(2) + 'px,0) scale(' + sc.toFixed(3) + ')';
        el.style.zIndex = String(1000 - Math.round(c.r * 100));
      }
      for (const [key, el] of pins) if (!seen.has(key)) { pins.delete(key); el.classList.remove('on'); setTimeout(() => el.remove(), 260); }
    }

    let last = 0;
    function draw(t, dt) {
      /* pointer: ease the light towards the hit point; pick the word under it */
      let hov = null;
      if (opt.pointer && Q.has('mx')) S.mouse = [parseFloat(Q.get('mx')) * S.W, parseFloat(Q.get('my')) * S.H];
      const snap = FREEZE !== null;
      if (S.mouse && !STILL) {
        const hit = pick(S.mouse[0], S.mouse[1], t);
        if (hit) {
          const kf = snap ? 1 : 1 - Math.exp(-dt * 9);
          S.ptr[0] += (hit[0] - S.ptr[0]) * kf; S.ptr[1] += (hit[1] - S.ptr[1]) * kf;
          const tl = toTile(hit[0], hit[1], t);
          for (const r of words) if (tl.qx >= r[0] && tl.qx <= r[2] && tl.qy >= r[1] && tl.qy <= r[3]) { hov = { tx: tl.tx, ty: tl.ty, r }; break; }
        }
        S.ptrT = hit ? 1 : 0;
      } else S.ptrT = 0;
      S.ptr[2] += (S.ptrT - S.ptr[2]) * (snap ? 1 : 1 - Math.exp(-dt * 5));
      const same = h => h && S.hov && S.hov.r === h.r && S.hov.tx === h.tx && S.hov.ty === h.ty;
      if (hov && !same(hov) && S.hovA < 0.06) S.hov = hov;
      S.hovT = same(hov) ? 1 : 0;
      S.hovA += (S.hovT - S.hovA) * (snap ? 1 : 1 - Math.exp(-dt * 16));

      const sc = scrollAt(t);
      gl.uniform1f(U.uTime, t); gl.uniform1f(U.uIntro, opt.intro ? t : 99); gl.uniform1f(U.uTm, t - INTRO);
      gl.uniform2f(U.uScroll, sc[0], sc[1]);
      gl.uniform3f(U.uPtr, S.ptr[0], S.ptr[1], S.ptr[2]);
      gl.uniform1f(U.uGlobal, opt.gain || 1);
      if (S.hov) { gl.uniform2f(U.uHovTile, S.hov.tx, S.hov.ty); gl.uniform4fv(U.uHov, S.hov.r); }
      gl.uniform1f(U.uHovA, S.hov ? S.hovA : 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      updatePins(t);
    }

    let t0 = null, raf = 0;
    function frame(now) {
      raf = 0;
      if (t0 === null) t0 = now;
      const t = FREEZE !== null ? FREEZE : (now - t0) / 1000 + (opt.t0 || 0);
      const dt = Math.min(0.05, Math.max(0, t - last)); last = t; S.t = t;
      draw(t, dt);
      if (!S.ready) { S.ready = true; host.classList.add('gl-on'); }
      if (S.visible && FREEZE === null && !document.hidden) raf = requestAnimationFrame(frame);
    }
    const kick = () => { if (STILL) { draw(STILL_T, 0); host.classList.add('gl-on'); } else if (!raf) raf = requestAnimationFrame(frame); };
    resize();
    new ResizeObserver(() => { resize(); if (STILL || FREEZE !== null) { STILL ? draw(STILL_T, 0) : draw(FREEZE, 0); } }).observe(host);
    new IntersectionObserver(es => { S.visible = es[0].isIntersecting; if (S.visible) kick(); }, { rootMargin: '80px' }).observe(host);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
    if (opt.pointer && !STILL) {
      window.addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; const r = host.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top; S.mouse = (x >= 0 && y >= 0 && x <= r.width && y <= r.height) ? [x, y] : null; }, { passive: true });
      document.addEventListener('pointerleave', () => { S.mouse = null; });
    }
    cv.addEventListener('webglcontextlost', e => { e.preventDefault(); host.classList.remove('gl-on'); host.classList.add('no-gl'); });
    kick();
    };
    wait();
    return true;
  }

  SpacesSurface = { create: Surface, STILL };
})();


/* ---- page.js ---- */

(function () {
  'use strict';
  const nav = document.getElementById('nav');
  const onScroll = () => nav.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true }); onScroll();

  const img = (src, cls) => '<i class="mk"><img src="' + src + '" width="14" height="14" alt=""' + (cls ? ' class="' + cls + '"' : '') + '></i>';
  const av = (ini, bg) => '<i class="av" style="background:' + bg + '">' + ini + '</i>';
  const WHO = [
    { name: 'Claude Code', html: img('/assets/spaces/r8/agents/claude-colour.svg') },
    { name: 'Charlie Dunn', html: av('CD', '#49c2d8') },
    { name: 'Codex', html: img('/assets/spaces/r8/agents/codex-colour.png') },
    { name: 'Ida Marsh', html: av('IM', '#e58ac4') },
    { name: 'Grok Bot', html: img('/assets/spaces/r8/agents/grok-bot-on-light.svg') },
    { name: 'Tom Okafor', html: av('TO', '#9a8cff') },
    { name: 'OpenCode', html: img('/assets/spaces/r8/agents/opencode-dark.svg') },
    { name: 'Jake Miller', html: av('JM', '#f0b35a') },
    { name: 'Pi', html: img('/assets/spaces/r8/agents/pi-colour.svg') },
  ];
  const OFF = [-9, -9, 1, 1];

  function start() {
    const SS = SpacesSurface;
    SS.create(document.getElementById('surf'), {
      H: 1, K: 0.05, yaw: 0.06, drift: 0.022, driftX: 0.0016, intro: false, t0: 20, pointer: true, who: WHO, pinFar: 3.0, maxPins: 4,
      frame: (W, H) => W >= 900
        ? { pitch: 0.70, roll: 0.15, fov: 0.87, sx: 0.22, sy: -0.25, T: 2.4, focus: [0.5, 2.0], m1: OFF, m2: OFF, left: [0.28, 0.56], fadeY: [0.82, 0.94], pinBox: [0.57, 0.34, 0.89, 0.80] }
        : { pitch: 0.70, roll: -0.05, fov: 0.87, sx: 0.0, sy: -0.72, T: 1.7, focus: [0.2, 1.6], m1: OFF, m2: OFF, left: [-2, -1], fadeY: [0.86, 0.97], pinBox: [0.05, 0.60, 0.8, 0.74] },
    });
    const s2 = document.getElementById('surf2');
    if (!s2) return;
    let made = false;
    new IntersectionObserver((es, io) => {
      if (!es[0].isIntersecting || made) return; made = true; io.disconnect();
      SS.create(s2, {
        H: 1, K: 0.05, yaw: -0.12, drift: 0.022, driftX: -0.001, intro: false, pointer: true, t0: 30, gain: 0.85, texScale: 0.5, pinFar: 0, maxPins: 0,
        frame: (W, H) => ({ pitch: 0.62, roll: 0.0, fov: 0.80, sx: 0.0, sy: W >= 900 ? -0.38 : -0.6, T: W >= 900 ? 2.4 : 1.7, focus: [0, 2], m1: OFF, m2: OFF, left: [-2, -1], fadeY: [0.9, 1.0], pinBox: [0, 0, 0, 0] }),
      });
    }, { rootMargin: '400px' }).observe(s2);
  }
  const fonts = document.fonts ? Promise.all([
    document.fonts.load('500 45px "SFD Inter Variable"'), document.fonts.load('600 60px "SFD Inter Variable"'), document.fonts.load('400 36px "SFD Geist Mono Variable"'),
  ]) : Promise.resolve();
  /* r9: the still is already painted. The live surface starts only when motion is allowed, after load and when the
     browser is idle; create() asks for WebGL2 without a software fallback and leaves the still alone if it gets none.
     ?still=1 and reduced motion never start it. */
  const Qp = new URLSearchParams(location.search);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const go = () => fonts.then(start, start);
  if (!Qp.has('still') && !reduced) {
    const idle = () => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 1500 }) : setTimeout(go, 200));
    if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true });
  }
})();


/* ---- lower.js ---- */

/* The lower page: a plain-script port of the deployed page's layout.ts, proof strip and DecideScene behaviour
   (lifted from the baseline rebuild), without the old hero's parts. */
(function () {
  var Q = new URLSearchParams(location.search);
  var root = document.querySelector(".sfd");
  var REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var STILL = Q.has("still") || REDUCED;
  var viewport = document.documentElement;
  function all(s, sel) { return Array.prototype.slice.call(s.querySelectorAll(sel)); }
  function one(s, sel) { return s.querySelector(sel); }
  function zoomFor(w) { return w > 1180 && w < 1440 ? w / 1440 : 1; }

  /* the marquee's second half is a copy of the first, made here so each logo is in the file once */
  var track = one(root, ".pf-track");
  if (track) all(track, ".pf-item").forEach(function (it) {
    var c = it.cloneNode(true); c.setAttribute("aria-hidden", "true"); c.classList.remove("pf-s");
    all(c, "a").forEach(function (a) { a.setAttribute("tabindex", "-1"); a.setAttribute("aria-hidden", "true"); });
    track.appendChild(c);
  });
  /* the phone-width plan picture reuses the wide one */
  all(root, "img[data-same]").forEach(function (im) { var s = one(root, im.getAttribute("data-same")); if (s) im.src = s.src; });

  function lay() {
    var w = viewport.clientWidth, narrow = w <= 1180, z = zoomFor(w);
    all(root, ".pg,.ft").forEach(function (e) { e.style.zoom = z === 1 ? "" : String(z); });
    all(root, ".pg .rw").forEach(function (e) {
      e.style.minHeight = "";
      if (narrow) e.style.minHeight = Math.ceil((e.getBoundingClientRect().height - 0.5) / 50) * 50 + "px";
    });
    var field = one(root, ".fanf"), box = one(root, ".fanbox");
    if (field && box) {
      var cards = all(box, ".shf-card");
      box.style.removeProperty("--fh"); field.style.height = ""; box.style.top = "";
      if (!narrow) {
        var tall = 0;
        cards.forEach(function (c) { var f = c.firstElementChild; c.style.height = f.style.height = "auto"; tall = Math.max(tall, f.offsetHeight); c.style.height = f.style.height = ""; });
        box.style.setProperty("--fh", tall + "px");
        var f0 = field.getBoundingClientRect(), lo = 1e9, hi = -1e9;
        cards.forEach(function (c) { var r = c.getBoundingClientRect(); lo = Math.min(lo, (r.top - f0.top) / z); hi = Math.max(hi, (r.bottom - f0.top) / z); });
        var h = Math.ceil((hi - lo + 100) / 50) * 50;
        field.style.height = h + 200 + "px";
        box.style.top = 430 + (h - (hi - lo)) / 2 - lo + "px";
      }
    }
    all(root, ".dev").forEach(function (sec) {
      var tile = one(sec, ".tl"), poly = one(sec, ".wg polygon"), capture = one(sec, ".cap.wide");
      if (!tile || !poly || !capture) return;
      tile.style.top = ""; poly.setAttribute("points", ""); var wb0 = one(sec, ".wb"); if (wb0) wb0.style.top = "";
      if (narrow || getComputedStyle(tile).display === "none") return;
      function loc(e) { var s = sec.getBoundingClientRect(), r = e.getBoundingClientRect(); return { l: (r.left - s.left) / z, t: (r.top - s.top) / z, r: (r.right - s.left) / z, b: (r.bottom - s.top) / z }; }
      var cap = loc(capture);
      var b = (tile.dataset.t || "").split(",").map(Number);
      var x0 = cap.l + b[0], y0 = cap.t + b[1], x1 = cap.l + b[2], y1 = cap.t + b[3], pts;
      if (tile.dataset.edge === "t") { var tr = loc(tile); pts = [tr.l, tr.b, tr.r, tr.b, x1, cap.t, x0, cap.t]; }
      else {
        var top = Math.round(((y0 + y1) / 2 - 25) / 50) * 50, words = one(sec, ".words"), wb = words ? loc(words).b : 0;
        top = Math.max(top, Math.ceil((wb + 25) / 50) * 50);
        tile.style.top = top + "px";
        var wbs = one(sec, ".wb"); if (wbs) wbs.style.top = top + 76 + "px";
        var r = loc(tile).r, th = tile.getBoundingClientRect().height / z;
        pts = [r, top, cap.l, y0, cap.l, y1, r, top + th];
      }
      poly.setAttribute("points", pts.map(function (v) { return Math.round(v * 10) / 10; }).join(" "));
    });
  }
  lay();
  window.addEventListener("resize", lay);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(lay);
  window.addEventListener("load", lay);
  /* ?at=<id> opens the page at a part (used for recordings) */
  if (Q.get("y")) window.addEventListener("load", function () { window.scrollTo({ top: +Q.get("y"), behavior: "instant" }); });
  /* ?hover=<card> holds a shelf card in its raised state (for stills); ?dbg=1 prints its boxes */
  if (Q.get("hover")) window.addEventListener("load", function () {
    function walk(list, sheet) { for (var i = list.length - 1; i >= 0; i--) { var r = list[i];
      if (r.cssRules && !r.selectorText) { walk(r.cssRules, r); continue; }
      if (r.selectorText && r.selectorText.indexOf(":hover") > -1 && r.selectorText.indexOf("shf-card") > -1) { try { sheet.insertRule(r.cssText.replace(/:hover/g, ".is-hov"), i + 1); } catch (e) {} } } }
    for (var s = 0; s < document.styleSheets.length; s++) walk(document.styleSheets[s].cssRules, document.styleSheets[s]);
    var c = document.querySelector('.shf-fan .shf-card[data-card="' + Q.get("hover") + '"]'); if (c) c.classList.add("is-hov");
  });
  if (Q.get("dbg")) window.addEventListener("load", function () { setTimeout(function () {
    function R(q) { var e = document.querySelector(q); if (!e) return q + " none"; var r = e.getBoundingClientRect(), cs = getComputedStyle(e); return q.slice(-34) + " x" + r.left.toFixed(1) + " y" + r.top.toFixed(1) + " w" + r.width.toFixed(1) + " h" + r.height.toFixed(1) + " ow" + e.offsetWidth + " oh" + e.offsetHeight + " ar:" + cs.aspectRatio + " h:" + cs.height + " d:" + cs.display + " pos:" + cs.position; }
    var d = document.createElement("pre"); d.style.cssText = "position:fixed;left:0;top:70px;z-index:999;background:#000;color:#fff;font:11px/1.4 monospace;padding:6px;margin:0";
    d.textContent = [innerWidth, R('.shf-fan [data-card="video"]'), R('.shf-fan [data-card="video"] .shf-face'), R('.shf-fan [data-card="video"] .shf-thumb'), R('.shf-fan [data-card="video"] .vb'), R('.shf-fan [data-card="review"] .shf-face'), R('.shf-fan [data-card="review"] .shf-thumb')].join("\n"); document.body.appendChild(d); }, 400); });
  if (Q.get("at")) window.addEventListener("load", function () { var e = document.getElementById(Q.get("at")); if (e) { lay(); e.scrollIntoView({ block: "center", behavior: "instant" }); } });

  /* proof strip, as deployed: a logo row that opens into the quote rail after the first scroll.
     Here the logo row is the hero's own, so the rail starts closed under it and the logos travel from that row. */
  var proof = one(root, ".proof");
  if (proof) {
    var c = proof.classList;
    var open = function () { c.remove("pf0"); c.add("pfo"); c.add("pfr"); };
    if (STILL || Q.get("proof") === "open") { open(); }
    else {
      var on = function () {
        if ((window.scrollY || 0) <= 60) return;
        window.removeEventListener("scroll", on);
        var from = all(document, ".hproof li .lg, .hproof li .lgi").map(function (l) { return l.getBoundingClientRect(); });
        var logos = all(proof, ".pf-s .pf-logo");
        var z = parseFloat(getComputedStyle(one(root, ".pg")).zoom) || 1;
        open();
        logos.forEach(function (l, i) {
          /* row: Microsoft, DeepMind, Vercel, Cloudflare, Anthropic, Brex (r9: any [data-signup] click also raises "spaces:join-waitlist" on window, see end of file); cards: ..., Dillon Mulroy (Anthropic), Adam Miskiewicz (Airbnb, not in the row), Brex */
          var f = [from[0], from[1], from[2], from[4], null, from[5]][i]; if (!f) return;
          var b = l.getBoundingClientRect();
          l.animate([{ transform: "translate(" + (f.left - b.left) / z + "px," + (f.top - b.top) / z + "px)" }, { transform: "none" }], { duration: 500, easing: "cubic-bezier(.23,1,.32,1)" });
        });
      };
      window.addEventListener("scroll", on, { passive: true }); on();
    }
  }

  /* section reveals (same thresholds as layout.ts) */
  if ("IntersectionObserver" in window && !STILL) {
    var reveal = function (selector, thresholds, ready) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          var s = e.target, cl = s.classList, vh = e.rootBounds ? e.rootBounds.height : window.innerHeight;
          if (!s.dataset.met) { s.dataset.met = "1"; if (!e.isIntersecting && e.boundingClientRect.top >= vh) { cl.add("wait"); return; } io.unobserve(s); return; }
          if (cl.contains("wait") && e.isIntersecting && ready(e, vh)) { cl.remove("wait"); cl.add("go"); io.unobserve(s); }
        });
      }, { threshold: thresholds });
      all(root, selector).forEach(function (s) { io.observe(s); });
    };
    reveal(".pg .dev", [0, 0.1, 0.2, 0.3, 0.35, 0.5], function (e, vh) { return e.intersectionRatio >= 0.35 || e.intersectionRect.height >= 0.6 * vh; });
    reveal(".pg .gm", [0, 0.5, 0.85, 1], function (e) { return e.intersectionRatio >= 0.85; });
    root.addEventListener("animationend", function (e) {
      if (e.animationName === "sfd-wg-reveal" || e.animationName === "sfd-wg-reveal-d") { var d = e.target.closest(".dev"); if (d) d.classList.add("done"); }
      if (e.animationName === "sfd-wg-reveal-u") { var g = e.target.closest(".gm"); if (g) g.classList.add("done"); }
    });
  }

  /* DecideScene: the answer is picked one second after the scene is 45% in view */
  all(root, "[data-scene]").forEach(function (el) {
    function pick() { all(el, ".dsn-pick,.dsn-done,.dsn-by").forEach(function (n) { n.setAttribute("data-on", ""); }); el.setAttribute("data-picked", ""); }
    if (STILL || !("IntersectionObserver" in window)) return pick();
    var io = new IntersectionObserver(function (entries) {
      if (!entries.some(function (en) { return en.intersectionRatio >= 0.45; })) return;
      io.disconnect(); setTimeout(pick, 1000);
    }, { threshold: 0.45 });
    io.observe(el);
  });
  /* r6: the two shelf cycles (document kinds, the plan's names) and the whiteboard sketch */
  (function () {
    var fan = one(root, ".shf");
    function step(el) {
      var kids = Array.prototype.slice.call(el.children), i = kids.findIndex(function (k) { return k.classList.contains("on"); }), n = (i + 1) % kids.length;
      kids[i].classList.remove("on");
      if (el.classList.contains("rollw")) { var o = kids[i]; o.classList.add("out"); setTimeout(function () { o.classList.remove("out"); }, 520); }
      kids[n].classList.add("on");
    }
    if (fan && !STILL && "IntersectionObserver" in window) {
      var docs = all(fan, "[data-cycle=docs]"), timer = 0;
      var run = function () { docs.forEach(step); };
      new IntersectionObserver(function (es) {
        var vis = es[0].isIntersecting;
        if (vis && !timer) timer = setInterval(run, 2500);
        if (!vis && timer) { clearInterval(timer); timer = 0; }
      }, { threshold: 0.1 }).observe(fan);
    }
    /* r8: one index for every "the plan" slot of the shelf; one timer sets it, every slot reads it */
    (function () {
      var slots = all(root, ".pw"); if (!slots.length) return;
      var N = slots[0].children.length, idx = Math.max(0, Math.min(N - 1, +Q.get("word") || 0)), clock = 0;
      var calm = STILL || (window.matchMedia && matchMedia("(prefers-reduced-motion:reduce)").matches);
      /* the step between words and the hold of the leaving word come from the motion block in r8-front.css (--pw-step, --pw-hold) */
      var pwcs = getComputedStyle(slots[0]), PW_STEP = parseFloat(pwcs.getPropertyValue("--pw-step")) || 2200, PW_HOLD = parseFloat(pwcs.getPropertyValue("--pw-hold")) || 380;
      function measure() { slots.forEach(function (s) { if (!s.classList.contains("fit")) return;
        s._w = Array.prototype.map.call(s.children, function (k) { return Math.ceil(k.getBoundingClientRect().width * 100) / 100; });
        /* the block around the slot keeps the height of its tallest word, so nothing below it moves */
        var blk = s.parentNode; blk.style.minHeight = ""; s.style.transition = "none"; var hi = 0;
        s._w.forEach(function (w) { s.style.width = w + "px"; hi = Math.max(hi, blk.getBoundingClientRect().height); });
        blk.style.minHeight = Math.ceil(hi) + "px";
        s.style.width = s._w[idx] + "px"; void s.offsetWidth; s.style.transition = ""; }); }
      function show(n) { var p = idx; idx = n; slots.forEach(function (s) { var k = s.children;
        if (p !== n) { var o = k[p]; o.classList.remove("on"); o.classList.add("out"); setTimeout(function () { o.classList.remove("out"); }, PW_HOLD); }
        /* the width's timing comes from the stylesheet (r8-front.css): data-w="grow" when the next word is wider */
        k[n].classList.add("on"); if (s._w) { s.dataset.w = s._w[n] > s._w[p] ? "grow" : "shrink"; s.style.width = s._w[n] + "px"; } }); }
      if (idx) { slots.forEach(function (s) { s.children[0].classList.remove("on"); s.children[idx].classList.add("on"); }); }
      measure(); window.addEventListener("resize", measure);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(measure);
      if (calm || !("IntersectionObserver" in window)) return;
      var seen = {}, io2 = new IntersectionObserver(function (es) {
        es.forEach(function (e) { seen[e.target.className] = e.isIntersecting; });
        var vis = Object.keys(seen).some(function (k) { return seen[k]; });
        if (vis && !clock) clock = setInterval(function () { show((idx + 1) % N); }, PW_STEP);
        if (!vis && clock) { clearInterval(clock); clock = 0; }
      }, { threshold: 0.05 });
      all(root, ".fanf,.fanh").forEach(function (el) { io2.observe(el); });
    })();
    var wb = one(root, ".wb");
    if (wb && !STILL && "IntersectionObserver" in window && wb.getBoundingClientRect().top >= window.innerHeight) {
      wb.classList.add("wb-wait");
      var io = new IntersectionObserver(function (es) {
        if (!es[0].isIntersecting) return;
        io.disconnect(); wb.classList.remove("wb-wait"); wb.classList.add("wb-go");
      }, { threshold: 0.45 });
      io.observe(wb);
    }
  })();
})();


/* ---- sketch.js (r10) ---- */

  /* r10: the sketch under the hero buttons. Fits itself to the room between the buttons and the logo row, tells the surface
     where it is (feathered mask under it; no name tag on it). */
  (function () {
    const k = document.querySelector('.hsk'), f = document.getElementById('surf'), c = document.querySelector('.hero .cta'), lr = document.querySelector('.hero .hproof');
    if (!k || !f || !c || !lr) return;
    const hero = document.getElementById('hero'), hi = k.parentNode, lede = hi.querySelector('.lede'), nav = document.getElementById('nav');
    function place() {
      hero.style.height = ''; hi.style.paddingTop = ''; c.style.marginTop = ''; if (lede) lede.style.marginTop = '';
      k.className = 'hsk'; k.style.setProperty('--sks', 1);
      if (innerWidth < 900) {
        /* phones: no name tag on the logo row block or on the two hand-written lines (tags only) */
        const s = f.getBoundingClientRect(), m = hi.querySelector('.hnm');
        f.__avoid = [lr, m].filter(Boolean).map(e => { const r = e.getBoundingClientRect(); return [r.left - s.left, r.top - s.top, r.right - s.left, r.bottom - s.top]; });
        f.classList.remove('sk-on'); return;
      }
      /* short windows: the full sketch always shows. Room comes first from the space above the headline, then from a tighter sketch,
         then from the gaps around the buttons, then from the hand size (never under 85%); after that the hero grows. */
      const pad0 = parseFloat(getComputedStyle(hi).paddingTop), navB = nav ? nav.getBoundingClientRect().height : 64;
      let gap = 32, h = 93, sc = 1, need = gap + h + 24 - (lr.getBoundingClientRect().top - c.getBoundingClientRect().bottom);
      if (need > 0) { const cut = Math.min(need, Math.max(0, pad0 - (navB + 40))); hi.style.paddingTop = (pad0 - cut) + 'px'; need -= cut; }
      if (need > 0) { k.classList.add('tight'); need -= (gap + h) - (18 + 82); gap = 18; h = 82; }
      if (need > 0) { const g = Math.min(10, Math.ceil(need / 2)); c.style.marginTop = (30 - g) + 'px'; if (lede) lede.style.marginTop = (30 - g) + 'px'; need -= 2 * g; }
      if (need > 0) { sc = Math.max(0.85, 1 - need / h); need -= (1 - sc) * h; }
      if (need > 0) hero.style.height = Math.ceil(hero.getBoundingClientRect().height + need) + 'px';
      const host = hi.getBoundingClientRect(), b = c.getBoundingClientRect();
      k.style.setProperty('--sks', sc.toFixed(3)); k.style.top = (b.bottom - host.top + gap) + 'px';
      const a = k.getBoundingClientRect(), s = f.getBoundingClientRect();
      const box = r => [r.left - s.left, r.top - s.top, r.right - s.left, r.bottom - s.top];
      const bl = c.firstElementChild.getBoundingClientRect(), br = c.lastElementChild.getBoundingClientRect(), bb = [bl.left - s.left, bl.top - s.top, br.right - s.left, br.bottom - s.top];
      f.__avoid = [box(a), bb]; let u = bb;
      /* the fade uses the lede at most 440px wide, so a wider lede column does not grow it; name tags still avoid the real box */
      if (lede) { const l = box(lede.getBoundingClientRect()); f.__avoid.push(l); u = [Math.min(u[0], l[0]), Math.min(u[1], l[1]), Math.max(u[2], Math.min(l[2], l[0] + 440)), Math.max(u[3], l[3])]; }
      /* r10.1: no name tag on the headline either (tags only; the surface stays behind it) */
      hi.querySelectorAll('h1 .l').forEach(e => { const r = document.createRange(); r.selectNodeContents(e); f.__avoid.push(box(r.getBoundingClientRect())); });
      /* r10.1: the surface is also dimmed behind the lede and the buttons, more as the window narrows */
      const hw = (u[2] - u[0]) / 2, hh = (u[3] - u[1]) / 2, n = Math.max(0, Math.min(1, (innerWidth - 1100) / 340));
      f.style.setProperty('--lx', (u[0] + hw) + 'px'); f.style.setProperty('--ly', (u[1] + hh) + 'px');
      f.style.setProperty('--lrx', Math.round(hw * 1.42 / 0.6) + 'px'); f.style.setProperty('--lry', Math.round((hh * 1.42 + 14) / 0.6) + 'px'); f.style.setProperty('--la', (0.06 + 0.2 * n).toFixed(3));
      f.style.setProperty('--mx', (a.left + a.width / 2 - s.left) + 'px'); f.style.setProperty('--my', (a.top + a.height / 2 - s.top) + 'px'); f.classList.add('sk-on');
    }
    place(); addEventListener('resize', place); if (document.fonts && document.fonts.ready) document.fonts.ready.then(place);
  })();
/* ---- phone.js (r11) ---- */

  /* r11: the phone page (under 900 px). Resting positions of the two rows that swipe, and one entrance for the lower page:
     a short rise and fade, once, staggered inside a group. Nothing here runs at 900 px and up. */
  (function () {
    const root = WRAP && WRAP.querySelector('.sfd'); if (!root) return;
    const mq = matchMedia('(max-width:899px)');
    const calm = WRAP.classList.contains('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const fan = root.querySelector('.fanbox .shf-fan'), pic = root.querySelector('.dev.full .cap.pn'), hint = root.querySelector('.pan');
    let set = false, home = 0;
    function rest() {
      if (!mq.matches || set) return; set = true;
      const src = fan && fan.querySelector('[data-source]');
      if (src) fan.scrollLeft = src.offsetLeft - (fan.clientWidth - src.offsetWidth) / 2;
      const im = pic && pic.querySelector('img'), wide = root.querySelector('#planpic');
      /* the picture is shown up to 760 px wide here, so it may take the 2x file (the wide picture's own srcset) */
      if (im && wide && wide.getAttribute('srcset')) { im.sizes = '(max-width:899px) 760px, 390px'; im.srcset = wide.getAttribute('srcset'); }
      if (im) { home = Math.round(im.offsetWidth * 0.2648); pic.scrollLeft = home; home = pic.scrollLeft; }
    }
    rest(); if (mq.addEventListener) mq.addEventListener('change', rest);
    if (pic && hint) pic.addEventListener('scroll', function seen() {
      if (!set || Math.abs(pic.scrollLeft - home) < 40) return;
      hint.classList.add('used'); pic.removeEventListener('scroll', seen);
    }, { passive: true });

    if (calm || !mq.matches || !('IntersectionObserver' in window)) return;
    const vh = innerHeight;
    let els = Array.prototype.slice.call(root.querySelectorAll('.words .h2s,.words .say,.ags.tab .ag1,.unit>.tl,.unit>.tx,.unit>.frm,.unit>.pan,.gm .tk,.gm .gc,.gm .ic,.gm .gs,.fanf>.gn,.fanbox .shf-fan,.dsn-note,.cf,.g5k>.cap.pn,.g5k>.ask,.g5k>.tx,.tls>.tx,.fin .h2s,.fin .act'));
    els = els.filter(e => !e.querySelector('.g5k') && e.getClientRects().length && e.getBoundingClientRect().top >= vh);
    if (!els.length) return;
    WRAP.classList.add('m11');
    const left = new Set(els);
    const show = (e, d) => {
      left.delete(e); io.unobserve(e);
      if (d < 0) { e.classList.remove('rv'); return; }
      e.style.setProperty('--rd', d + 'ms'); e.classList.add('in');
      setTimeout(() => { e.classList.remove('rv', 'in'); e.style.removeProperty('--rd'); }, d + 640);
    };
    const io = new IntersectionObserver(es => {
      let i = 0;
      es.forEach(en => { if (en.isIntersecting && left.has(en.target)) show(en.target, Math.min(i++, 6) * (en.target.matches('.ag1,.ic') ? 55 : 75)); });
      /* anything the reader has already passed (a jump down the page) is simply there */
      left.forEach(e => { if (e.getBoundingClientRect().bottom < 0) show(e, -1); });
    }, { rootMargin: '0px 0px -' + Math.round(Math.min(vh * 0.12, 90)) + 'px 0px' });
    els.forEach(e => { e.classList.add('rv'); io.observe(e); });
  })();
