#!/usr/bin/env python3
"""The Managers section's boundaries: fetch.py reads one bounded needs
collection from hofmistr, and tools/hofmistr-answer sends one answer only
after a yes. Every fixture is synthetic; no board, daemon or token is used."""
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FETCH = ROOT / "fetch.py"
DEMO_POHUNEK = ROOT / "tools" / "demo-pohunek"
DEMO_HOFMISTR = ROOT / "tools" / "demo-hofmistr"
ANSWER_TOOL = ROOT / "tools" / "hofmistr-answer"
CONTROL = re.compile("[\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u202a-\u202e\u2060-\u2069\ufeff]")

failures = []


def check(name, condition, detail=""):
    if condition:
        print(f"  ok   {name}")
        return
    failures.append(name)
    print(f"  FAIL {name}{': ' + detail if detail else ''}")


def run_fetch(home, *args, env=None):
    base = dict(os.environ, HOME=str(home), XDG_CONFIG_HOME=str(home / ".config"))
    base.update(env or {})
    result = subprocess.run([sys.executable, "-I", str(FETCH), "--bin", str(DEMO_POHUNEK), *args],
                            capture_output=True, text=True, timeout=60, env=base, check=False)
    check(f"fetch.py exit {result.returncode}", result.returncode == 0, result.stderr[-400:])
    try:
        return json.loads(result.stdout)
    except ValueError:
        check("fetch.py prints one JSON document", False, result.stdout[-400:])
        return {}


def stub(path, body):
    path.write_text("#!/usr/bin/env python3\nimport sys\n" + body + "\n", encoding="utf-8")
    path.chmod(0o755)


def main():
    with tempfile.TemporaryDirectory(prefix="pohunek-board-") as temporary:
        tmp = Path(temporary)
        home = tmp / "home"
        home.mkdir()

        print("needs")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR))
        board = snap.get("board", {})
        check("state is ok", board.get("state") == "ok", repr(board.get("state")))
        check("the URL stays loopback", board.get("url") == "http://127.0.0.1:8791", repr(board.get("url")))
        ids = [item.get("id") for item in board.get("items", [])]
        check("every synthetic row arrives, in order", ids == ["q-1a01", "q-1a02", "q-1a03", "rq-2b01", "x-3c01", "b-4d01"], repr(ids))
        first = board["items"][0]
        kinds = [field.get("type") for field in first["fields"]]
        check("choice, confirm and short text survive", kinds == ["choice", "boolean", "text"], repr(kinds))
        check("the recommended option keeps its value",
              first["fields"][0].get("recommended") == "full", repr(first["fields"][0].get("recommended")))
        check("the text field is one line with its limit",
              (first["fields"][2].get("maxLength"), first["fields"][2].get("multiline")) == (40, False))
        check("a request keeps the manager it asks", board["items"][3].get("detail") == "demo", repr(board["items"][3].get("detail")))
        check("a failed run keeps its title", board["items"][4].get("title") == "Nightly demo report failed", repr(board["items"][4].get("title")))
        check("no control characters anywhere", CONTROL.search(json.dumps(snap)) is None)

        print("not installed")
        snap = run_fetch(home, "--hofmistr", str(tmp / "missing-hofmistr"))
        check("a missing hofmistr is reported, not raised", snap.get("board", {}).get("state") == "missing", repr(snap.get("board", {}).get("state")))

        print("not paired")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "unpaired"})
        check("an unpaired CLI hides the section", snap.get("board", {}).get("state") == "unpaired", repr(snap.get("board", {}).get("state")))
        check("no half list", board.get("items") or [], [])

        print("unreachable")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "unreachable"})
        check("an unreachable board keeps its error", snap.get("board", {}).get("state") == "unreachable", repr(snap.get("board", {}).get("state")))

        print("no URL")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "no-url"})
        check("rows stay without a board URL", snap.get("board", {}).get("url", None) == "", True)

        print("no board")
        snap = run_fetch(home, "--no-board")
        check("--no-board never calls hofmistr", snap.get("board", {}).get("state") == "missing", repr(snap.get("board", {}).get("state")))

        print("hostile board")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "hostile"})
        board = snap.get("board", {})
        check("a non-loopback URL is dropped", board.get("url", None) == "", True)
        hostile = next((item for item in board.get("items", []) if item.get("id") == "q-1a99"), None)
        check("the hostile row still parses", hostile is not None)
        if hostile:
            check("the title is clipped", len(hostile.get("title", "")) <= 240)
            check("the body is clipped", len(hostile.get("body", "")) <= 4000)
            check("a clipped body is marked for the panel", hostile.get("bodyClipped") is True)
            check("a newline option value is dropped",
                  [option.get("value") for option in hostile["fields"][0].get("options", [])] == ["ok"])
        check("no control characters after cleaning", CONTROL.search(json.dumps(snap)) is None)

        print("broken output")
        broken = tmp / "broken-hofmistr"
        stub(broken, 'import sys\nsys.stdout.buffer.write(b\'{\"ok\":{\"items\":[]}}\\xff\')\n')
        snap = run_fetch(home, "--hofmistr", str(broken))
        check("invalid UTF-8 is an error, not a crash", snap.get("board", {}).get("state") == "error", repr(snap.get("board", {}).get("state")))

        huge = tmp / "huge-hofmistr"
        stub(huge, "import json, sys\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:1', 'items': [{'type': 'question', 'id': 'q-1a00', "
                   "'title': 'x' * 1000000, 'schema': {'fields': []}}]}}))\n")
        snap = run_fetch(home, "--hofmistr", str(huge))
        row = snap.get("board", {}).get("items", [{}])[0]
        check("a very long line is clipped", len(row.get("title", "")) <= 240)

        print("answer tool")
        state = tmp / "state"
        log = tmp / "calls.jsonl"
        env = dict(os.environ, DEMO_HOFMISTR_STATE=str(state), DEMO_HOFMISTR_LOG=str(log))
        values = json.dumps({"lane": "full", "confirm": True}, separators=(",", ":"))
        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a01", values.encode().hex()],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("an accepted answer exits 0", result.returncode == 0, result.stderr[-300:])
        check("the tool ran hofmistr", "\"status\":\"answered\"" in result.stdout.replace(" ", ""))
        check("the preview is JSON-escaped", '"lane": "full"' in result.stdout)
        read = subprocess.run([str(DEMO_HOFMISTR), "needs", "--json"], capture_output=True, text=True, env=env, check=False)
        check("the answered row leaves the list", "q-1a01" not in read.stdout)

        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a01", values.encode().hex()],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("a second answer is refused as answered", result.returncode == 1 and '"code":"answered"' in result.stdout,
              result.stdout[-300:] + result.stderr[-300:])
        check("a refusal names the board's message",
              "The board refused the answer: answered:" in result.stderr and "already answered" in result.stderr,
              result.stderr[-300:])

        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a02", json.dumps({"send": False}).encode().hex()],
                                input="n\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("a declined answer exits 0", result.returncode == 0, result.stderr[-300:])
        check("nothing is sent after a no", "answered" not in result.stdout)
        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1A01", "7b7d"],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("a malformed question id is refused", result.returncode == 2, result.stderr[-300:])
        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a01", "zz"],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("a non-hex answer is refused", result.returncode == 2, result.stderr[-300:])

    if failures:
        print(f"\nboard: {len(failures)} FAILED: " + "; ".join(failures))
        return 1
    print("\nboard: all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
