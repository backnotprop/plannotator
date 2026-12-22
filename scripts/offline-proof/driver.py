import json, os, subprocess, sys, time, urllib.request, tempfile, threading, shutil
BIN = sys.argv[1]; OUT = sys.argv[2]; STAND = sys.argv[3] if len(sys.argv) > 3 else ""
env0 = dict(os.environ)
res = {}
def http(method, url, body=None, timeout=10):
    req = urllib.request.Request(url, method=method, data=(json.dumps(body).encode() if body is not None else None), headers={"content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r: return r.status, r.read().decode()
    except Exception as e:
        return 0, str(e)
def wait_http(url, secs=30):
    t = time.time()
    while time.time() - t < secs:
        s, b = http("GET", url, timeout=3)
        if s == 200: return b
        time.sleep(0.4)
    return None
def env(**kw):
    e = dict(env0); e.update({k: str(v) for k, v in kw.items()}); return e
work = tempfile.mkdtemp(prefix="work", dir=OUT)
def flow(name, fn):
    try: res[name] = fn()
    except Exception as e: res[name] = f"EXC {e!r}"
    print(name, "->", str(res[name])[:200], flush=True)

def plan():
    p = subprocess.Popen([BIN, "--browser", "none"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env(PLANNOTATOR_PORT=19501), cwd=work)
    p.stdin.write(json.dumps({"hook_event_name": "PermissionRequest", "tool_name": "ExitPlanMode", "tool_input": {"plan": "# Plan\n\n1. step one\n2. step two\n"}, "session_id": "s1", "cwd": work})); p.stdin.close()
    body = wait_http("http://127.0.0.1:19501/api/plan")
    if body is None:
        p.kill(); return "server never came up: " + p.stdout.read()[:300]
    sess = json.loads(body)
    st, _ = http("POST", "http://127.0.0.1:19501/api/approve", {"serverSession": sess.get("serverSession")})
    out = p.stdout.read()
    return {"approve": st, "stdout": out[:120], "updateAvailable": sess.get("updateAvailable") is not None, "keys": sorted(k for k in sess if "share" in k.lower() or "paste" in k.lower() or "update" in k.lower())}
def review():
    r = os.path.join(work, "repo"); os.makedirs(r, exist_ok=True)
    g = lambda *a: subprocess.run(["git", *a], cwd=r, check=True, capture_output=True, env=env(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@t", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@t"))
    g("init", "-q"); open(r + "/a.txt", "w").write("one\n"); g("add", "."); g("commit", "-qm", "init"); open(r + "/a.txt", "w").write("one\ntwo\n")
    p = subprocess.Popen([BIN, "review", "--browser", "none"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env(PLANNOTATOR_PORT=19502), cwd=r)
    body = wait_http("http://127.0.0.1:19502/api/diff")
    if body is None: p.kill(); return "never up: " + p.stderr.read()[:300]
    sess = json.loads(body)
    st, _ = http("POST", "http://127.0.0.1:19502/api/feedback", {"feedback": "looks fine", "annotations": [], "approved": True, "serverSession": sess.get("serverSession")})
    out = p.communicate(timeout=20)[0]
    return {"feedback": st, "stdout": out[:100]}
def annotate():
    f = os.path.join(work, "n.md"); open(f, "w").write("# Notes\n\nhello\n")
    p = subprocess.Popen([BIN, "annotate", f, "--browser", "none"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env(PLANNOTATOR_PORT=19503), cwd=work)
    body = wait_http("http://127.0.0.1:19503/api/plan")
    if body is None: p.kill(); return "never up: " + p.stderr.read()[:300]
    sess = json.loads(body)
    st, _ = http("POST", "http://127.0.0.1:19503/api/feedback", {"feedback": "# ok", "annotations": [], "serverSession": sess.get("serverSession")})
    out = p.communicate(timeout=20)[0]
    return {"feedback": st, "cfg": {k: sess.get("serverConfig", {}).get(k) for k in ("managedOffline", "updateCheck", "updateCheckEnv")}, "shareBaseUrl": sess.get("shareBaseUrl"), "pasteApiUrl": sess.get("pasteApiUrl"), "sharingEnabled": sess.get("sharingEnabled")}
def share():
    inp = os.path.join(work, "in.json"); open(inp, "w").write(json.dumps({"hook_event_name": "PermissionRequest", "tool_name": "ExitPlanMode", "tool_input": {"plan": "# Plan\n\nshare me\n"}, "session_id": "s2", "cwd": work}))
    p = subprocess.Popen([BIN, "--browser", "none"], stdin=open(inp), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env(PLANNOTATOR_REMOTE=1, PLANNOTATOR_PORT=19505, PLANNOTATOR_SHARE_URL="", NO_COLOR=1), cwd=work)
    time.sleep(4)
    http("POST", "http://127.0.0.1:19505/api/approve", {})
    try: out, err = p.communicate(timeout=15)
    except Exception: p.kill(); out, err = p.communicate()
    return {"urls": [l.strip()[:90] for l in (err or "").splitlines() if "http" in l]}
def inbox():
    e = env(PLANNOTATOR_INBOX_CONNECT=0)
    s = subprocess.run([BIN, "inbox", "--open", "--no-connect"], capture_output=True, text=True, timeout=60, env=e, cwd=work)
    time.sleep(3)
    m = subprocess.run([BIN, "inbox", "call", "send_message", json.dumps({"body": "hello from an agent", "subject": "proof", "project_path": work})], capture_output=True, text=True, timeout=60, env=e, cwd=work)
    st = subprocess.run([BIN, "inbox", "status", "--json"], capture_output=True, text=True, timeout=30, env=e, cwd=work)
    fb = subprocess.run([BIN, "feedback", "--stdin"], input="proof feedback", capture_output=True, text=True, timeout=30, env=e, cwd=work)
    subprocess.run([BIN, "inbox", "stop"], capture_output=True, timeout=30, env=e, cwd=work)
    return {"start": s.returncode, "start_out": (s.stdout + s.stderr)[:300], "send": m.returncode, "send_out": (m.stdout + m.stderr)[:160], "status": st.returncode, "feedback_rc": fb.returncode, "feedback": (fb.stdout + fb.stderr)[:100]}
def update():
    p = subprocess.run([BIN, "update", "--check"], capture_output=True, text=True, timeout=30, env=env(), cwd=work)
    return {"rc": p.returncode, "out": (p.stdout + p.stderr)[:200]}
for n, f in [("plan", plan), ("share", share), ("review", review), ("annotate", annotate), ("inbox", inbox), ("update", update)]:
    flow(n, f)
json.dump(res, open(OUT + "/flows.json", "w"), indent=1)
