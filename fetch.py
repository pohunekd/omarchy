#!/usr/bin/env python3
"""One snapshot of every pohunek host the bar widget follows, as one JSON line.

Hosts, in this order, without duplicates:
  1. this machine (`local`);
  2. `--hosts a,b` from the widget settings;
  3. `[[hosts]]` of the desktop companion's `~/.config/pohunek/companion.toml`
     (shared configuration, read only);
  4. with `--discover`, every overlay peer that `pohunek host discover` reports
     as `reachable_daemon` (not stored anywhere, like the Android companion).

Each host is asked concurrently for `session list --json` and
`notifications list --unread --json`. Only the fields the widget renders are
passed on, bounded and stripped of control and bidi-format characters. A host
that fails is reported with its error code and keeps no rows here; the widget
keeps its last rows dimmed.

The same run asks `hofmistr needs --json` for the owner's open questions and
attention items. The hofmistr CLI is the only boundary: it owns the board
address and the owner socket the answer goes through, and its answer is bounded
and sanitized here before any of it reaches QML. A missing hofmistr, or a board
socket this user may not open, is reported as such so the panel hides the
section instead of showing an error.

Reads only; never changes a session. Exit 127 when the pohunek binary is
missing, so the widget can tell "not installed" from "daemon down".
"""
import argparse, concurrent.futures, json, os, re, shutil, subprocess, sys, time
import urllib.parse

try:
    import tomllib
except ImportError:  # pragma: no cover - python < 3.11
    tomllib = None

ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
HOST_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
FORMAT_CHARS = re.compile("[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]+")
MAX_SESSIONS_PER_HOST = 1000
MAX_ENDED_PER_HOST = 150
MAX_NOTIFICATIONS_PER_HOST = 100
MAX_HOSTS = 32
MAX_OUTPUT = 32 * 1024 * 1024

# The Managers section reads one bounded needs collection from hofmistr. The
# board is untrusted input: every shown string is cleaned, every id must match
# its kind's shape, and the board URL must stay loopback.
BOARD_MAX_ITEMS = 200
BOARD_MAX_ROWS_SCANNED = 2000
BOARD_MAX_FIELDS = 16
BOARD_MAX_OPTIONS = 64
# The board takes an option value up to its form_label_max (500 by default) and
# a plain-string option carries the whole sentence, so a value at that length is
# a real option and not a reason to drop it.
BOARD_OPTION_VALUE_MAX = 500
BOARD_ID_PREFIX = {"question": "q", "request": "rq", "run": "x", "backlog": "b"}
BOARD_ID_RE = {kind: re.compile("^" + prefix + r"-[0-9a-f]{1,64}$") for kind, prefix in BOARD_ID_PREFIX.items()}
BOARD_FIELD_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")
BOARD_UNSAFE_FIELD_NAMES = {"__proto__", "constructor", "prototype"}
BOARD_LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}
# hofmistr waits 15 s for the board before it reports its own reason
# (crates/connector/config/owner-cli.json). Cutting it sooner would call a
# busy board unreachable and drop the board's words, so the read gets that
# budget plus a margin; --board-timeout raises it with the CLI's own.
BOARD_READ_TIMEOUT_S = 20.0


def clean(value, limit=200):
    if value is None:
        return ""
    text = FORMAT_CHARS.sub(" ", str(value))
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def run(argv, timeout):
    try:
        out = subprocess.run(argv, capture_output=True, timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        return None, "timeout", ""
    except OSError as err:
        return None, "spawn_failed", clean(err, 160)
    if len(out.stdout) > MAX_OUTPUT:
        return None, "too_large", ""
    try:
        doc = json.loads(out.stdout or b"null")
    except ValueError:
        return None, "invalid_json", clean(out.stderr.decode(errors="replace"), 240)
    if not isinstance(doc, dict):
        return None, "invalid_json", ""
    if isinstance(doc.get("err"), dict):
        return None, clean(doc["err"].get("code") or "error", 64), clean(doc["err"].get("msg"), 240)
    if "ok" not in doc:
        return None, "invalid_envelope", ""
    return doc["ok"], "", ""


def companion_config():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    path = os.path.join(base, "pohunek", "companion.toml")
    if tomllib is None or not os.path.isfile(path):
        return [], None
    try:
        with open(path, "rb") as handle:
            doc = tomllib.load(handle)
    except (OSError, ValueError):
        return [], None
    hosts = []
    for entry in doc.get("hosts", []) if isinstance(doc.get("hosts"), list) else []:
        if isinstance(entry, dict) and isinstance(entry.get("target"), str) and HOST_RE.match(entry["target"]):
            hosts.append({"target": entry["target"], "label": clean(entry.get("label") or entry["target"], 40)})
    tray = doc.get("tray") if isinstance(doc.get("tray"), dict) else {}
    idle = tray.get("idle_threshold_secs")
    return hosts, idle if isinstance(idle, int) and idle > 0 else None


def work_facts(meta):
    prefix = "work.link." if any(k.startswith("work.link.") for k in meta) else "link."
    facts = {f: clean(meta.get(prefix + f), 120) for f in ("provider", "kind", "id")}
    url = meta.get("work.link.url") or meta.get("link.url") or ""
    facts["url"] = url if isinstance(url, str) and len(url) <= 2048 and re.match(r"^https?://[^\s]+$", url) else ""
    facts["role"] = clean(meta.get("work.role"), 60)
    return facts


def slim_session(raw, host):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not ID_RE.match(raw["id"]):
        return None
    meta = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}
    runtime = raw.get("runtime") if isinstance(raw.get("runtime"), dict) else {}
    spawned = raw.get("spawned_by")
    parent = None
    if isinstance(spawned, dict) and isinstance(spawned.get("session_id"), str) and ID_RE.match(spawned["session_id"]):
        parent = spawned["session_id"]
    elif isinstance(spawned, str) and ID_RE.match(spawned):
        parent = spawned
    subagents = raw.get("subagents") if isinstance(raw.get("subagents"), list) else []
    background = raw.get("background") if isinstance(raw.get("background"), dict) else {}
    items = background.get("items") if isinstance(background.get("items"), list) else []
    return {
        "id": raw["id"],
        "host": host,
        "name": clean(raw.get("name"), 120),
        "agent": clean(raw.get("agent_base") or raw.get("agent"), 60),
        "profile": clean(raw.get("agent"), 80),
        "state": clean(raw.get("state"), 20),
        "activity": clean(raw.get("activity"), 20),
        "runtimeState": clean(runtime.get("state"), 20),
        "lossCause": clean(runtime.get("loss_cause") or runtime.get("loss_reason"), 200),
        "subagentsRunning": sum(1 for s in subagents[:256] if isinstance(s, dict) and s.get("lifecycle") == "running"),
        "backgroundRunning": sum(1 for b in items[:256] if isinstance(b, dict) and b.get("status") in ("running", "pending")),
        "cwd": clean(raw.get("cwd"), 400),
        "project": clean(raw.get("project_label") or raw.get("project_id"), 80),
        "projectId": clean(raw.get("project_id"), 120),
        "spawnedBy": parent,
        "branch": clean(raw.get("branch"), 120),
        "worktree": clean(raw.get("worktree_path"), 400),
        "group": clean(meta.get("companion.group"), 120) if "companion.group" in meta else None,
        "work": work_facts(meta),
        "onboardMode": clean(meta.get("onboard.mode"), 20),
        "onboardState": clean(meta.get("onboard.state"), 20),
        "resumable": bool(raw.get("native_session_id") or raw.get("active_agent_session_id")),
        "external": bool(raw.get("external")),
        "createdAt": clean(raw.get("created_at"), 40),
        "updatedAt": clean(raw.get("updated_at"), 40),
        "exitCode": raw.get("exit_code") if isinstance(raw.get("exit_code"), int) else None,
    }


def slim_notification(raw, host):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str):
        return None
    sid = raw.get("session_id")
    return {
        "id": clean(raw["id"], 128),
        "host": host,
        "kind": clean(raw.get("kind"), 40),
        "title": clean(raw.get("title"), 160),
        "body": clean(raw.get("body"), 300),
        "sessionId": sid if isinstance(sid, str) and ID_RE.match(sid) else "",
        "createdAt": clean(raw.get("created_at"), 40),
    }


def host_args(target):
    return [] if target == "local" else ["--host", target]


def fetch_host(binary, host, timeout):
    started = time.monotonic()
    target = host["target"]
    sessions, code, message = run([binary, "session", "list", "--json", *host_args(target)], timeout)
    result = dict(host, reachable=sessions is not None, error=code, message=message, sessions=[], notifications=[])
    if isinstance(sessions, list):
        live, ended = [], []
        for raw in sessions[:MAX_SESSIONS_PER_HOST]:
            slim = slim_session(raw, target)
            if slim:
                is_ended = slim["state"] in ("stopped", "done", "failed") or slim["runtimeState"] == "lost"
                (ended if is_ended else live).append(slim)
        # Ended sessions only show with the Ended chip on: keep the newest.
        ended.sort(key=lambda s: s["updatedAt"], reverse=True)
        result["sessions"] = live + ended[:MAX_ENDED_PER_HOST]
        result["endedOmitted"] = max(0, len(ended) - MAX_ENDED_PER_HOST)
        notes, _, _ = run([binary, "notifications", "list", "--unread", "--json", *host_args(target)], timeout)
        if isinstance(notes, dict) and isinstance(notes.get("notifications"), list):
            for raw in notes["notifications"][:MAX_NOTIFICATIONS_PER_HOST]:
                slim = slim_notification(raw, target)
                if slim:
                    result["notifications"].append(slim)
    elif sessions is not None:
        result.update(reachable=False, error="invalid_envelope")
    result["latencyMs"] = int((time.monotonic() - started) * 1000)
    return result


def form_data(binary, host, timeout):
    """Agents and projects a new session on `host` can use."""
    inspect, code, message = run([binary, "host", "inspect", "local" if host == "local" else host, "--json"], timeout)
    agents = []
    if isinstance(inspect, dict):
        available = {r.get("agent") for r in inspect.get("runtimes", []) if isinstance(r, dict) and r.get("available")}
        for agent in inspect.get("supported_agents", [])[:200]:
            if isinstance(agent, str) and ID_RE.match(agent) and (not available or agent in available):
                agents.append(agent)
    projects, _, _ = run([binary, "project", "list", "--json", *host_args(host)], timeout)
    out = []
    for p in projects[:500] if isinstance(projects, list) else []:
        if isinstance(p, dict) and isinstance(p.get("id"), str) and ID_RE.match(p["id"]):
            out.append({"id": p["id"], "label": clean(p.get("label") or p["id"], 80),
                        "lastUsedAt": clean(p.get("last_used_at"), 40)})
    out.sort(key=lambda p: p["lastUsedAt"], reverse=True)
    return {"host": host, "agents": agents, "projects": out, "error": code if inspect is None else "", "message": message}


def herdr_machines(timeout):
    """Machines in the herdr registry (Omarchy's multi-machine list)."""
    herdr = shutil.which("herdr")
    if not herdr:
        return None
    try:
        out = subprocess.run([herdr, "machine", "list"], capture_output=True, timeout=timeout, check=False, text=True)
    except (OSError, subprocess.TimeoutExpired):
        return None
    machines = []
    for line in out.stdout.splitlines()[:64]:
        cols = line.split("\t")
        if len(cols) < 5:
            continue
        target = cols[2].strip()
        if not re.match(r"^[A-Za-z0-9._@:-]{1,128}$", target) or target.startswith("-"):
            continue
        machines.append({"id": clean(cols[0], 64), "label": clean(cols[1], 40) or target,
                         "target": target, "enabled": cols[4].strip() == "enabled"})
    return machines


def overlay_provider():
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.path.expanduser("~"), ".config")
    path = os.path.join(base, "pohunek", "overlays.toml")
    if tomllib is None or not os.path.isfile(path):
        return "netbird"
    try:
        with open(path, "rb") as handle:
            providers = tomllib.load(handle).get("providers")
    except (OSError, ValueError):
        return "unknown"
    return providers[0] if isinstance(providers, list) and providers and providers[0] in ("netbird", "tailscale") else "unknown"


def board_url(value):
    """The board base URL, only when it is a plain loopback http(s) address."""
    if not isinstance(value, str) or len(value) > 2048:
        return ""
    try:
        parts = urllib.parse.urlsplit(value)
        port = parts.port
    except ValueError:
        return ""
    host = (parts.hostname or "").lower()
    if parts.scheme not in ("http", "https") or host not in BOARD_LOOPBACK_HOSTS:
        return ""
    if port is None or parts.username or parts.password or parts.query or parts.fragment:
        return ""
    if parts.path not in ("", "/"):
        return ""
    shown = "[" + host + "]" if ":" in host else host
    return f"{parts.scheme}://{shown}:{port}"


def board_value(value, limit=BOARD_OPTION_VALUE_MAX):
    """An exact board value: no control or bidi characters, bounded length."""
    return isinstance(value, str) and 0 < len(value) <= limit and FORMAT_CHARS.search(value) is None


def slim_board_field(raw):
    if not isinstance(raw, dict):
        return None
    name = raw.get("name")
    if not isinstance(name, str) or not BOARD_FIELD_NAME_RE.match(name) or name in BOARD_UNSAFE_FIELD_NAMES:
        return None
    field = {"name": name, "label": clean(raw.get("label"), 80), "required": raw.get("required") is not False,
             "type": "unsupported"}
    kind = raw.get("type")
    if kind == "boolean":
        field["type"] = "boolean"
    elif kind == "text":
        field["type"] = "text"
        field["multiline"] = raw.get("multiline") is True
        limit = raw.get("maxLength")
        field["maxLength"] = limit if isinstance(limit, int) and not isinstance(limit, bool) and 0 < limit <= 100000 else 0
    elif kind == "choice":
        options = []
        listed = raw.get("options") if isinstance(raw.get("options"), list) else []
        unreadable = len(listed) > BOARD_MAX_OPTIONS
        for option in listed[:BOARD_MAX_OPTIONS]:
            if not isinstance(option, dict) or not board_value(option.get("value")):
                unreadable = True
                continue
            options.append({"value": option["value"], "label": clean(option.get("label"), 80),
                            "note": clean(option.get("note"), 200)})
        # A partial option list would offer the owner a choice the board never
        # asked, so a field with any unreadable or left-out option stays off the
        # answer page and is answered on the board itself.
        if options and not unreadable:
            field["type"] = "choice"
            field["multiple"] = raw.get("multiple") is True
            field["options"] = options
            # A recommendation must match an option value exactly, so it is not
            # cleaned (the board's own token rules apply instead).
            recommended = raw.get("recommended")
            field["recommended"] = recommended if board_value(recommended) else ""
            field["why"] = clean(raw.get("why"), 300)
    return field


def slim_board_item(raw, order):
    if not isinstance(raw, dict):
        return None
    kind = raw.get("type")
    # A JSON object or array is not a board kind: looking it up in the map
    # raises TypeError and would take the whole read down with it.
    if not isinstance(kind, str):
        return None
    pattern = BOARD_ID_RE.get(kind)
    ident = raw.get("id")
    if not pattern or not isinstance(ident, str) or not pattern.match(ident):
        return None
    question = raw.get("question") if isinstance(raw.get("question"), dict) else {}
    request = raw.get("request") if isinstance(raw.get("request"), dict) else {}
    run = raw.get("run") if isinstance(raw.get("run"), dict) else {}
    item = raw.get("item") if isinstance(raw.get("item"), dict) else {}
    # The words below come from the nested row while the answer goes to the
    # outer id: a board whose nested id disagrees could show one question and
    # answer another, so the row is dropped instead.
    for nested in (question, request, run, item):
        if "id" in nested and nested["id"] != ident:
            return None
    title = body = detail = grant = ""
    body_clipped = False
    fields_complete = True
    fields = []
    if kind == "question":
        title = question.get("title")
        body = question.get("body")
        body_clipped = isinstance(body, str) and len(clean(body, 100000)) > 4000
        detail = question.get("manager") or raw.get("manager")
        grant = question.get("grant_scope")
        schema = raw.get("schema") if isinstance(raw.get("schema"), dict) else {}
        listed = schema.get("fields") if isinstance(schema.get("fields"), list) else []
        seen = set()
        for entry in listed[:BOARD_MAX_FIELDS]:
            field = slim_board_field(entry)
            if field and field["name"] not in seen:
                seen.add(field["name"])
                fields.append(field)
            else:
                fields_complete = False
        if len(listed) > BOARD_MAX_FIELDS:
            fields_complete = False
    elif kind == "request":
        title = request.get("title")
        detail = request.get("to_manager")
    elif kind == "run":
        title = raw.get("title") or run.get("error")
    elif kind == "backlog":
        title = item.get("title")
        detail = item.get("manager")
    return {"type": kind, "id": ident, "order": order, "title": clean(title, 240),
            "detail": clean(detail, 80), "body": clean(body, 4000) if kind == "question" else "",
            "bodyClipped": body_clipped,
            "grantScope": clean(grant, 80) if kind == "question" else "", "fields": fields,
            "fieldsComplete": fields_complete}


def board_snapshot(command, timeout):
    """The owner's needs, as the hofmistr CLI reports them."""
    binary = shutil.which(os.path.expanduser(command)) if command else None
    if not binary:
        return {"state": "missing", "dropped": 0}
    ok, code, message = run([binary, "needs", "--json"], timeout)
    if ok is None:
        # The board's socket refuses this user: the board is another user's.
        if code == "unauthorized":
            state = "unauthorized"
        elif code in ("timeout", "transport", "unreachable", "spawn_failed", "too_large"):
            state = "unreachable"
        else:
            state = "error"
        return {"state": state, "error": code, "message": message, "dropped": 0}
    if not isinstance(ok, dict) or not isinstance(ok.get("items"), list):
        return {"state": "error", "error": "invalid_envelope", "message": "", "dropped": 0}
    scanned = ok["items"][:BOARD_MAX_ROWS_SCANNED]
    found = []
    for order, raw in enumerate(scanned):
        entry = slim_board_item(raw, order)
        if entry:
            found.append(entry)
    # A row that fails the id, shape or nested-id checks is dropped here. The
    # count travels with the read so a board whose whole list failed validation
    # cannot look like a board with nothing to ask.
    return {"state": "ok", "url": board_url(ok.get("url")), "items": found[:BOARD_MAX_ITEMS],
            "more": max(0, len(found) - BOARD_MAX_ITEMS), "dropped": len(scanned) - len(found),
            "error": "", "message": ""}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--bin", default="pohunek")
    parser.add_argument("--hofmistr", default="hofmistr", help="hofmistr CLI for the Managers section")
    parser.add_argument("--no-board", action="store_true", help="skip the hofmistr needs read")
    parser.add_argument("--board-only", action="store_true",
                        help="print only the hofmistr needs read, so a slow board cannot hold back the hosts")
    parser.add_argument("--hosts", default="", help="comma separated extra host targets")
    parser.add_argument("--discover", action="store_true", help="add reachable pohunek peers of the overlay")
    parser.add_argument("--refresh-discovery", action="store_true", help="re-probe the overlay instead of the cache")
    parser.add_argument("--timeout", type=float, default=8.0)
    parser.add_argument("--board-timeout", type=float, default=0.0,
                        help="budget in seconds for the board read (default: the CLI's own budget and a margin)")
    parser.add_argument("--machines", action="store_true", help="include herdr machines and the overlay")
    parser.add_argument("--form", default="", help="print agents and projects of one host instead")
    args = parser.parse_args()
    board_timeout = args.board_timeout or max(args.timeout, BOARD_READ_TIMEOUT_S)

    if args.board_only:
        board = {"state": "missing", "dropped": 0} if args.no_board else board_snapshot(args.hofmistr, board_timeout)
        print(json.dumps({"board": board}, separators=(",", ":")))
        return 0

    binary = shutil.which(os.path.expanduser(args.bin))
    if not binary:
        print(json.dumps({"installed": False}))
        return 127

    if args.form:
        if args.form != "local" and not HOST_RE.match(args.form):
            return 2
        print(json.dumps(form_data(binary, args.form, args.timeout), separators=(",", ":")))
        return 0

    hosts = [{"target": "local", "label": "", "local": True, "source": "local"}]
    seen = {"local"}

    def add(target, label, source):
        if target in seen or not HOST_RE.match(target) or len(hosts) >= MAX_HOSTS:
            return
        seen.add(target)
        hosts.append({"target": target, "label": label or target, "local": False, "source": source})

    for target in filter(None, (t.strip() for t in args.hosts.split(","))):
        add(target, target, "settings")
    configured, idle_threshold = companion_config()
    for entry in configured:
        add(entry["target"], entry["label"], "companion")

    if args.discover:
        argv = [binary, "host", "discover", "--json"] + (["--refresh"] if args.refresh_discovery else [])
        peers, _, _ = run(argv, 60 if args.refresh_discovery else 10)
        for peer in peers if isinstance(peers, list) else []:
            if not isinstance(peer, dict) or not isinstance(peer.get("name"), str):
                continue
            if peer.get("local"):
                hosts[0]["label"] = clean(peer["name"], 40)
                seen.add(peer["name"])
            elif peer.get("classification") == "reachable_daemon":
                add(peer["name"], clean(peer["name"], 40), "discovered")
    if not hosts[0]["label"]:
        hosts[0]["label"] = clean(os.uname().nodename.split(".")[0], 40) or "local"

    with concurrent.futures.ThreadPoolExecutor(max_workers=min(8, len(hosts) + 1)) as pool:
        board_future = None if args.no_board else pool.submit(board_snapshot, args.hofmistr, board_timeout)
        results = list(pool.map(lambda h: fetch_host(binary, h, args.timeout), hosts))
        board = board_future.result() if board_future else None

    extra = {}
    if args.machines:
        extra = {"machines": herdr_machines(5), "overlay": overlay_provider()}

    snapshot = {
        **extra,
        "installed": True,
        "generatedAt": int(time.time() * 1000),
        "idleThresholdSecs": idle_threshold,
        "hosts": results,
    }
    # --no-board omits the block instead of reporting the board missing: the
    # caller (Service.qml) keeps the last read and asks for the board in its
    # own process.
    if board is not None:
        snapshot["board"] = board
    print(json.dumps(snapshot, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    sys.exit(main())
