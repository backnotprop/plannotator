"""Builds the three Threads-panel options (asks + workers) as panel fragments, from today's coordinator data.
Output: options.json [{key, label, html, css}] read by the boat spec, which renders them in the real Inbox page."""
import json, html

P = json.load(open('/tmp/step-paths.json'))
PR = open('/tmp/pr-path.txt').read()

def svg(paths):
    return '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" class="pn-space-icon">' + ''.join(f'<path d="{d}" fill="currentColor"/>' for d in paths) + '</svg>'

STEP = {'in-progress': svg(P['inprog']), 'open': svg([P['ring']]), 'complete': svg([P['ring'], P['check']])}
CHEV_R = '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
CHEV_D = '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
e = html.escape

# Held threads today (names and status lines as the panel shows them). group: working | in_review | done.
W = {
    'reply':   dict(name="Coordinator chat: threads' reply box and Tot picker", status='Reply box, floating input, send flash, Tot picker: building', host='claude', group='working', steps='1/5'),
    'panel':   dict(name='Coordinator Threads panel: draggable sidebar, trimmed drop-down', status='Threads panel: 5/7, pictures next', host='claude', group='working', steps='5/7'),
    'monitor': dict(name='Coordinator: monitoring, curation & next steps', status='Recap dialog: no double bullets, stray line, time', host='claude', group='working', steps=''),
    'feed':    dict(name='Coordinator chat feed', status='Ideating: asks and workers as one (3 options)', host='claude', group='working', steps='3/4'),
    'desktop': dict(name='Plannotator Desktop (Electron): Spaces first', status='desktop#8 auto-update merged; app name clash with you', host='claude', group='working', steps='9/11'),
    'audit':   dict(name='Main Inbox visual audit (Astra 6.3)', status='', host='codex', group='working', steps=''),
    'totman':  dict(name='Totman crew v2: polish & expand cast', status='', host='codex', group='working', steps=''),
    'accounts': dict(name='Accounts overview: every account, obvious and reliable', status='#5107 waits on your spare-account test', host='claude', group='in_review', steps='1/2'),
    'usage':   dict(name='Usage and account switching', status='#5091 Add/Remove account; test in your Chrome', host='claude', group='in_review', steps='8/12'),
    'machines': dict(name='Agents across machines: boat & Conductor', status='#5113 Move/Bring back merged; #5105 with you', host='claude', group='in_review', steps='2/6', machine='Studio'),
    'stream':  dict(name='Coordinator live streaming: T3 Code study', status='#5116 slot lines newest at the bottom: merged', host='claude', group='done', steps=''),
}
DONE_COUNT = 11  # done held threads today

# Today's 21 asks in log order: (key, name, state, workers). [] = answered by the coordinator itself.
ASKS = [
    ('reply-box', "Coordinator uses threads' reply box", 'in-progress', ['reply']),
    ('slot-newest', 'Slot lines show newest action', 'complete', ['stream']),
    ('tot-picker', "Choose the coordinator's Tot", 'in-progress', ['reply']),
    ('dropdown', 'Drop-down: checklist and open question', 'in-progress', ['panel']),
    ('drag-sidebar', 'Threads panel draggable', 'in-progress', ['panel']),
    ('asks-gap', 'Asks missing from the panel', 'in-progress', ['monitor']),
    ('tabs-release', 'Artifact tabs in 0.29.32', 'complete', []),
    ('fold-update', 'Threads fold after update', 'complete', ['feed']),
    ('icon-how', 'Changing the coordinator icon', 'complete', []),
    ('code-box', "What Add account's code box does", 'complete', []),
    ('tested', 'How we know Add account works', 'in-progress', ['usage', 'accounts']),
    ('usage-refs', 'Usage reads in reference apps', 'complete', ['usage']),
    ('holistic', 'Status of everything today', 'complete', []),
    ('thread-what', 'What the spaces thread is', 'complete', []),
    ('float-box', 'Coordinator input floats', 'in-progress', ['reply']),
    ('done-group', 'Done as a group, no arrow', 'in-progress', ['panel']),
    ('send-flash', 'Line flashes on Send', 'in-progress', ['reply']),
    ('asks-look', 'Asks rows: one line, no state words', 'in-progress', ['panel']),
    ('older-agents', 'Reuse older agents', 'complete', []),
    ('recap-look', 'Recap: clean bullets, stray line', 'in-progress', ['monitor']),
    ('asks-threads', 'Ideate: asks and workers as one', 'in-progress', ['feed']),
]
GROUP_WORDS = {'working': 'Working', 'in_review': 'In review', 'done': 'Done'}

def mark(w):
    if w['group'] == 'working':
        return '<span class="ib-co-mark" data-co-mark="working"><span class="ib-co-ring"></span></span>'
    if w['group'] == 'in_review':
        return f'<span class="ib-co-mark" data-co-mark="review"><svg class="ib-refmark" data-ref-kind="pr" data-ref-state="open" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="{PR}"/></svg></span>'
    return '<span class="ib-co-mark" data-co-mark="done">' + svg([P['ring'], P['check']]) + '</span>'

def host(w):
    return '{HOST:' + w['host'] + '}'

def worker_row(key, extra='', attrs='', status=True):
    w = W[key]
    st = f'<span class="ib-co-status" dir="auto">{e(w["status"])}</span>' if status and w['status'] else ''
    tip = ' title="' + e(' · '.join(x for x in [w.get('machine'), w['status']] if x)) + '"'
    return (f'<li class="ib-co-li"{attrs}><button type="button" class="ib-co-row" data-co-group="{w["group"]}"{tip}>'
            f'<span class="ib-co-l1">{mark(w)}<span class="ib-co-name" dir="auto">{e(w["name"])}</span>{st}{extra}'
            f'<span class="ib-co-agent">{host(w)}</span><span class="ib-co-steps">{w["steps"]}</span></span></button></li>')

def heading(label, n, fold=None):
    if fold is None:
        return f'<h3 class="ib-co-gh">{label} <span class="ib-co-n">{n}</span></h3>'
    return (f'<h3 class="ib-co-gh"><button type="button" class="ib-co-fold" aria-expanded="{str(fold).lower()}">{label} <span class="ib-co-n">{n}</span>'
            f'<span class="ib-co-fold-ic" aria-hidden="true">{CHEV_D if fold else CHEV_R}</span></button></h3>')

def group(key, label, rows, n=None, fold=None, extra_attr=''):
    body = f'<ul>{"".join(rows)}</ul>' if rows and fold is not False else ''
    fa = ' data-co-fold=""' if fold is not None else ''
    return f'<section class="ib-co-group" aria-label="{label}" data-co-group-of="{key}"{fa}{extra_attr}>{heading(label, n if n is not None else len(rows), fold)}{body}</section>'

def ask_row(a, right='', attrs='', cls='ib-co-askrow'):
    key, name, state, _ = a
    return (f'<button type="button" class="{cls}" data-state="{state}" title="{e(name)}"{attrs}>{STEP[state]}'
            f'<span class="ib-co-ask-name" dir="auto">{e(name)}</span>{right}</button>')

def with_workers(a):
    return [k for k in a[3]]

# ---------- A: asks on top, each with the worker(s) on it ----------
def option_a():
    def chip(a):
        ws = a[3]
        if not ws:
            return '<span class="opt-on opt-here">Answered here</span>'
        w = W[ws[0]]
        more = f'<span class="opt-more">+{len(ws) - 1}</span>' if len(ws) > 1 else ''
        tip = ' · '.join(W[k]['name'] + (f' ({W[k]["machine"]})' if W[k].get('machine') else '') for k in ws)
        return f'<span class="opt-on" title="{e(tip)}">{mark(w)}<span class="opt-wname">{e(w["name"])}</span>{more}<span class="opt-host">{host(w)}</span></span>'
    groups = []
    for state, label in (('in-progress', 'In progress'), ('open', 'Open')):
        rows = [ask_row(a, chip(a)) for a in ASKS if a[2] == state]
        if rows:
            groups.append(f'<section class="ib-co-group opt-askgroup" aria-label="{label}">{heading(label, len(rows))}<div>{"".join(rows)}</div></section>')
    done = [a for a in ASKS if a[2] == 'complete']
    groups.append(group('done', 'Done', [], n=len(done), fold=False))
    loose = [k for k, w in W.items() if w['group'] != 'done' and not any(k in a[3] for a in ASKS)]
    groups.append(group('loose', 'Other threads', [worker_row(k) for k in loose]))
    groups.append(group('done', 'Threads done', [], n=DONE_COUNT, fold=False))
    css = """
.opt-askgroup .ib-co-gh { padding: 8px 8px 4px; }
.ib-co-askrow .ib-co-ask-name { flex: 1 1 auto; }
.opt-on { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 38%; flex: 0 1 auto;
  color: var(--muted-foreground); font-size: var(--ib-fs-12-5, 12.5px); font-weight: 400; }
.opt-on .ib-co-mark { width: 14px; height: 14px; }
.opt-wname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.opt-more { flex: none; font-variant-numeric: tabular-nums; }
.opt-host { flex: none; display: inline-flex; width: 16px; justify-content: center; }
.opt-host .ib-mk { transform: scale(0.82); }
.opt-here { font-style: normal; }
"""
    return ''.join(groups), css

# ---------- B: workers stay; each lists the asks it carries; answered here at the end ----------
def option_b():
    out = []
    for g in ('working', 'in_review'):
        rows = []
        keys = [k for k, w in W.items() if w['group'] == g]
        for k in keys:
            carried = [a for a in ASKS if k in a[3]]
            subs = ''.join(ask_row(a, cls='ib-co-askrow opt-sub') for a in carried)
            rows.append(worker_row(k, status=not carried).replace('</li>', f'{subs}</li>'))
        out.append(group(g, GROUP_WORDS[g], rows))
    out.append(group('done', 'Done', [], n=DONE_COUNT, fold=False))
    here = [a for a in ASKS if not a[3]]
    out.append(group('here', 'Answered here', [], n=len(here), fold=False))
    css = """
.opt-sub { min-height: 26px; padding-left: 54px; font-size: var(--ib-fs-13, 13px); color: var(--muted-foreground); }
.opt-sub .ib-co-ask-name { font-weight: 400; }
.opt-sub > .pn-space-icon { width: 13px; height: 13px; }
.ib-co-li + .ib-co-li { margin-top: 2px; }
"""
    return ''.join(out), css

# ---------- C: both lists, linked: a count on each worker, the worker on each ask; hover lights the other side ----------
def option_c():
    hot = 'reply'
    out = []
    for g in ('working', 'in_review'):
        rows = []
        for k in [k for k, w in W.items() if w['group'] == g]:
            n = sum(1 for a in ASKS if k in a[3])
            chip = f'<span class="opt-count" title="{n} of your asks">{n}</span>' if n else ''
            attrs = ' data-opt-hot=""' if k == hot else ''
            rows.append(worker_row(k, extra=chip, attrs=attrs))
        out.append(group(g, GROUP_WORDS[g], rows))
    out.append(group('done', 'Done', [], n=DONE_COUNT, fold=False))
    rows = []
    for state in ('in-progress', 'open', 'complete'):
        for a in [a for a in ASKS if a[2] == state]:
            right = ''.join(f'<span class="opt-host" title="{e(W[k]["name"])}">{host(W[k])}</span>' for k in a[3][:1]) or '<span class="opt-host opt-here" title="Answered in this chat">·</span>'
            attrs = ' data-opt-lit=""' if hot in a[3] else ' data-opt-dim=""'
            rows.append(ask_row(a, right, attrs))
    out.append(f'<section class="ib-co-asks" aria-label="Asks">{heading("Asks", len(ASKS), True)}{"".join(rows)}</section>')
    css = """
.opt-count { flex: none; min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; display: inline-flex; align-items: center; justify-content: center;
  font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--muted-foreground); background: var(--co-step, var(--muted)); }
.ib-co-li[data-opt-hot] > .ib-co-row { background: var(--co-step); }
.ib-co-li[data-opt-hot] .opt-count { color: var(--primary-foreground); background: var(--primary); }
.opt-host { margin-left: auto; flex: none; display: inline-flex; width: 16px; justify-content: center; color: var(--muted-foreground); }
.opt-host .ib-mk { transform: scale(0.82); }
.ib-co-askrow[data-opt-lit] { background: color-mix(in oklch, var(--primary) 9%, transparent); }
.ib-co-askrow[data-opt-dim] { opacity: 0.45; }
"""
    return ''.join(out), css

OPTIONS = [
    ('a', 'A · Asks first, the worker on each', option_a),
    ('b', 'B · Workers carry their asks', option_b),
    ('c', 'C · Two lists, linked', option_c),
]
out = []
for key, label, fn in OPTIONS:
    body, css = fn()
    out.append({'key': key, 'label': label, 'html': body, 'css': css})
json.dump(out, open('/private/tmp/coord-asks-design/options.json', 'w'))
print('ok', [len(o['html']) for o in out])
