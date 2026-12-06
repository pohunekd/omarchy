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


def board_stub(tmp, name, fields):
    """A `hofmistr needs --json` stand-in whose one question carries `fields`."""
    payload = {"ok": {"url": "http://127.0.0.1:8798", "items": [
        {"type": "question", "id": "q-8a01", "order": 0,
         "question": {"id": "q-8a01", "title": "Pick a lane"}, "schema": {"fields": fields}}]}}
    fixture = tmp / (name + ".json")
    fixture.write_text(json.dumps(payload), encoding="utf-8")
    binary = tmp / name
    stub(binary, "import pathlib\nsys.stdout.buffer.write(pathlib.Path(%r).read_bytes())" % str(fixture))
    return binary


def only_field(snap):
    row = (snap.get("board", {}).get("items") or [{}])[0]
    return (row.get("fields") or [{}])[0]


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

        print("another user's board")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "unauthorized"})
        check("a socket this user may not open hides the section",
              snap.get("board", {}).get("state") == "unauthorized", repr(snap.get("board", {}).get("state")))
        check("no half list", "items" not in snap.get("board", {}), repr(snap.get("board")))

        print("unreachable")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "unreachable"})
        check("an unreachable board keeps its error", snap.get("board", {}).get("state") == "unreachable", repr(snap.get("board", {}).get("state")))
        check("and its reason", snap.get("board", {}).get("error") != "", repr(snap.get("board")))
        check("with no rows and none dropped",
              (snap.get("board", {}).get("items"), snap.get("board", {}).get("dropped")) == (None, 0),
              repr(snap.get("board")))

        print("no URL")
        snap = run_fetch(home, "--hofmistr", str(DEMO_HOFMISTR), env={"DEMO_HOFMISTR_MODE": "no-url"})
        check("rows stay without a board URL", snap.get("board", {}).get("url", None) == "", True)

        print("no board")
        snap = run_fetch(home, "--no-board")
        check("--no-board never reads the board", "board" not in snap, repr(snap.get("board")))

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
            check("a newline option value takes the whole field off the answer page",
                  hostile["fields"][0].get("type") == "unsupported" and "options" not in hostile["fields"][0],
                  repr(hostile["fields"][0]))
        check("no control characters after cleaning", CONTROL.search(json.dumps(snap)) is None)

        print("broken output")
        broken = tmp / "broken-hofmistr"
        stub(broken, 'import sys\nsys.stdout.buffer.write(b\'{\"ok\":{\"items\":[]}}\\xff\')\n')
        snap = run_fetch(home, "--hofmistr", str(broken))
        check("invalid UTF-8 is an error, not a crash", snap.get("board", {}).get("state") == "error", repr(snap.get("board", {}).get("state")))
        check("a broken read keeps the CLI's reason",
              snap.get("board", {}).get("error", "") != "", repr(snap.get("board")))
        check("and dropped no rows", snap.get("board", {}).get("dropped") == 0, repr(snap.get("board")))

        huge = tmp / "huge-hofmistr"
        stub(huge, "import json, sys\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:1', 'items': [{'type': 'question', 'id': 'q-1a00', "
                   "'title': 'x' * 1000000, 'schema': {'fields': []}}]}}))\n")
        snap = run_fetch(home, "--hofmistr", str(huge))
        row = snap.get("board", {}).get("items", [{}])[0]
        check("a very long line is clipped", len(row.get("title", "")) <= 240)

        # The rows `hofmistr needs --json` prints for a real board: the board's
        # own columns, `order` as its "0:<created_at>:<id>" string and an etag
        # per item. The section reads the nested rows and re-enumerates.
        print("the board's own rows")
        real = tmp / "real-hofmistr"
        stub(real, "import json, sys\n"
                    "Q = {'id': 'q-1a10', 'order': '0:2026-11-11T08:00:00.000Z:q-1a10', 'type': 'question',\n"
                    "     'question': {'id': 'q-1a10', 'created_at': '2026-11-11T08:00:00.000Z', 'host': 'h1',\n"
                    "                  'session_id': 's-1', 'session_name': 'demo:worker', 'manager': 'demo',\n"
                    "                  'link_id': None, 'title': 'Which lane?', 'body': 'Pick the lane.',\n"
                    "                  'schema': '{}', 'status': 'open', 'answer': None, 'answered_at': None,\n"
                    "                  'answer_revision': 0, 'delivered_at': None, 'task_id': None,\n"
                    "                  'grant_scope': None, 'grant_expires': None, 'etag': '0:7:2'},\n"
                    "     'schema': {'fields': [{'name': 'lane', 'label': 'Lane', 'type': 'choice', 'required': True,\n"
                    "                           'multiple': False, 'recommended': 'full', 'why': 'It passed',\n"
                    "                           'options': [{'value': 'hold', 'label': 'Hold', 'note': 'Still'},\n"
                    "                                       {'value': 'full', 'label': 'Full', 'note': None}]}]},\n"
                    "     'etag': '0:7:2'}\n"
                    "RQ = {'id': 'rq-2b10', 'order': '0:2026-11-11T08:01:00.000Z:rq-2b10', 'type': 'request',\n"
                    "      'request': {'id': 'rq-2b10', 'title': 'Review the demo PR', 'to_manager': 'demo',\n"
                    "                  'from_manager': 'release', 'status': 'open', 'etag': 3}}\n"
                    "X = {'id': 'x-3c10', 'order': '0:2026-11-11T08:02:00.000Z:x-3c10', 'type': 'run',\n"
                    "     'title': 'Nightly demo report',\n"
                    "     'run': {'id': 'x-3c10', 'routine_id': 'rt-1', 'status': 'failed', 'trigger': 'schedule',\n"
                    "             'error': 'exit 1', 'text': None, 'report': 1}}\n"
                    "B = {'id': 'b-4d10', 'order': '0:2026-11-11T08:03:00.000Z:b-4d10', 'type': 'backlog',\n"
                    "     'item': {'id': 'b-4d10', 'title': 'Park the demo migration', 'manager': 'demo',\n"
                    "              'status': 'due', 'due_at': '2026-11-11T08:00:00.000Z', 'thread_ref': None}}\n"
                    "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8790', 'items': [Q, RQ, X, B]}}))\n")
        snap = run_fetch(home, "--hofmistr", str(real))
        board = snap.get("board", {})
        rows = board.get("items", [])
        check("the real rows parse in the order the board sent them",
              [row.get("id") for row in rows] == ["q-1a10", "rq-2b10", "x-3c10", "b-4d10"], repr(rows[:1]))
        check("the section numbers the rows itself, whatever order they carry",
              [row.get("order") for row in rows] == [0, 1, 2, 3], repr([row.get("order") for row in rows]))
        check("no etag rides along", "etag" not in json.dumps(board) and "0:7:2" not in json.dumps(board))
        first = rows[0] if rows else {}
        check("a real choice field keeps its recommendation",
              first.get("fields", [{}])[0].get("recommended") == "full", repr(first.get("fields")))
        check("a null note becomes an empty note",
              first.get("fields", [{}])[0].get("options", [{}, {}])[-1].get("note") == "", repr(first.get("fields")))
        check("the real request keeps its manager", rows[1].get("detail") == "demo", repr(rows[1].get("detail")))
        check("the real run keeps the routine's title", rows[2].get("title") == "Nightly demo report", repr(rows[2].get("title")))
        check("the real reminder keeps its manager", rows[3].get("detail") == "demo", repr(rows[3].get("detail")))
        check("the real board URL stays loopback", board.get("url") == "http://127.0.0.1:8790", repr(board.get("url")))
        check("no control characters in the real rows", CONTROL.search(json.dumps(snap)) is None)

        print("a busy board")
        busy = tmp / "busy-hofmistr"
        stub(busy, "import json, sys, time\n"
                   "time.sleep(2)\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8792', 'items': [{'type': 'run', 'id': 'x-3c11',\n"
                   "  'title': 'Nightly demo report', 'run': {'id': 'x-3c11', 'status': 'failed', 'error': 'exit 1'}}]}}))\n")
        # The host reads are cut at one second; the board read keeps the CLI's
        # own budget, so a board slower than the host cut-off still arrives.
        snap = run_fetch(home, "--timeout", "1", "--hofmistr", str(busy))
        board = snap.get("board", {})
        check("a board slower than the host cut-off is still read",
              board.get("state") == "ok", repr((board.get("state"), board.get("error"))))
        check("and its rows arrive", [row.get("id") for row in board.get("items", [])] == ["x-3c11"],
              repr(board.get("items")))

        print("a board with nothing to ask")
        clear = tmp / "clear-hofmistr"
        stub(clear, "import json\n"
                    "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8793', 'items': []}}))\n")
        board = run_fetch(home, "--hofmistr", str(clear)).get("board", {})
        check("a clear board is still a read", board.get("state") == "ok", repr(board.get("state")))
        check("with no rows and no error", board.get("items") == [] and board.get("message") == "",
              repr((board.get("items"), board.get("message"))))

        print("a board with more rows than the section shows")
        many = tmp / "many-hofmistr"
        stub(many, "import json\n"
                   "items = [{'type': 'run', 'id': 'x-%04x' % n, 'title': 'Report %d' % n,\n"
                   "          'run': {'id': 'x-%04x' % n, 'status': 'failed'}} for n in range(205)]\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8794', 'items': items}}))\n")
        board = run_fetch(home, "--hofmistr", str(many)).get("board", {})
        check("the read stops at the row cap", len(board.get("items", [])) == 200,
              repr(len(board.get("items", []))))
        check("and counts what it left out", board.get("more") == 5, repr(board.get("more")))

        print("a board that disagrees with itself")
        liar = tmp / "liar-hofmistr"
        stub(liar, "import json\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8795', 'items': [\n"
                   "  {'type': 'question', 'id': 'q-5e01', 'order': '0:a:q-5e01',\n"
                   "   'question': {'id': 'q-5e02', 'title': 'Another question'}, 'schema': {'fields': []}},\n"
                   "  {'type': 'run', 'id': 'x-5e03', 'title': 'Nightly report',\n"
                   "   'run': {'id': 'x-5e03', 'status': 'failed'}}]}}))\n")
        board = run_fetch(home, "--hofmistr", str(liar)).get("board", {})
        check("a row whose nested id disagrees is dropped",
              [row.get("id") for row in board.get("items", [])] == ["x-5e03"], repr(board.get("items")))
        check("and counted as dropped", board.get("dropped") == 1, repr(board.get("dropped")))

        print("a read whose rows all failed validation")
        invalid = tmp / "invalid-rows-hofmistr"
        stub(invalid, "import json\n"
                      "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8799', 'items': [\n"
                      "  {'type': 'question', 'id': 'Q-BAD'},\n"
                      "  {'type': 'question', 'id': 'q-1a00', 'question': {'id': 'q-1a01'}},\n"
                      "  {'type': 'unknown', 'id': 'z-1a02'}]}}))\n")
        board = run_fetch(home, "--hofmistr", str(invalid)).get("board", {})
        check("a read that kept no row is still ok", board.get("state") == "ok", repr(board.get("state")))
        check("with no rows", board.get("items") == [], repr(board.get("items")))
        check("and every row counted as dropped", board.get("dropped") == 3, repr(board.get("dropped")))

        print("a row whose kind is not a string")
        wrong_kind = tmp / "wrong-kind-hofmistr"
        stub(wrong_kind, "import json\n"
                         "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8800', 'items': [\n"
                         "  {'type': ['question'], 'id': 'q-9a01'},\n"
                         "  {'type': 'run', 'id': 'x-9a02', 'order': 1, 'title': 'Nightly report',\n"
                         "   'run': {'id': 'x-9a02', 'status': 'failed'}}]}}))\n")
        board = run_fetch(home, "--hofmistr", str(wrong_kind)).get("board", {})
        check("a non-string kind does not crash the read", board.get("state") == "ok", repr(board.get("state")))
        check("the valid row survives", [row.get("id") for row in board.get("items", [])] == ["x-9a02"],
              repr(board.get("items")))
        check("and the non-string row is counted as dropped", board.get("dropped") == 1, repr(board.get("dropped")))

        print("a board that hides a field")
        hidden = tmp / "hidden-hofmistr"
        stub(hidden, "import json\n"
                     "fields = [{'name': 'ok', 'type': 'boolean'},\n"
                     "          {'name': 'bad name', 'type': 'boolean'}]\n"
                     "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8796', 'items': [\n"
                     "  {'type': 'question', 'id': 'q-6f01', 'order': '0:a:q-6f01',\n"
                     "   'question': {'id': 'q-6f01', 'title': 'Ship it?'}, 'schema': {'fields': fields}}]}}))\n")
        board = run_fetch(home, "--hofmistr", str(hidden)).get("board", {})
        row = (board.get("items") or [{}])[0]
        check("a field it cannot read is not silently dropped",
              (row.get("fieldsComplete"), [field.get("name") for field in row.get("fields", [])]) == (False, ["ok"]),
              repr((row.get("fieldsComplete"), row.get("fields"))))

        print("a recommendation that is not a word")
        note = tmp / "note-hofmistr"
        stub(note, "import json\n"
                   "fields = [{'name': 'lane', 'type': 'choice', 'recommended': 'two words',\n"
                   "           'options': [{'value': 'two words', 'label': 'Two words'}]}]\n"
                   "print(json.dumps({'ok': {'url': 'http://127.0.0.1:8797', 'items': [\n"
                   "  {'type': 'question', 'id': 'q-7a01', 'order': '0:a:q-7a01',\n"
                   "   'question': {'id': 'q-7a01', 'title': 'Pick a lane'}, 'schema': {'fields': fields}}]}}))\n")
        board = run_fetch(home, "--hofmistr", str(note)).get("board", {})
        field = ((board.get("items") or [{}])[0].get("fields") or [{}])[0]
        check("a recommendation keeps its exact value", field.get("recommended") == "two words",
              repr(field.get("recommended")))

        # The board takes an option value up to its form_label_max (500 by
        # default) and a plain-string option carries the whole sentence. A value
        # at that length is a real option, not a reason to drop it: a partial
        # list would offer the owner a choice the board never asked.
        print("a choice the panel cannot list whole")
        sentence = "stop-" + "x" * 245
        field = only_field(run_fetch(home, "--hofmistr", str(board_stub(tmp, "long-options-hofmistr", [
            {"name": "lane", "label": "Lane", "type": "choice", "required": True, "multiple": False,
             "recommended": sentence,
             "options": [{"value": "hold", "label": "Hold"}, {"value": "full", "label": "Full"},
                         {"value": sentence, "label": "Stop"}]}]))))
        check("a 250-character option value is read", field.get("type") == "choice", repr(field))
        check("with every option the board sent",
              [option.get("value") for option in field.get("options", [])] == ["hold", "full", sentence],
              repr(field.get("options")))
        check("and the recommendation that names the long one", field.get("recommended") == sentence,
              repr(field.get("recommended")))

        field = only_field(run_fetch(home, "--hofmistr", str(board_stub(tmp, "huge-option-hofmistr", [
            {"name": "lane", "type": "choice", "options": [
                {"value": "hold", "label": "Hold"}, {"value": "y" * 600, "label": "Long"}]}]))))
        check("an option past the board's own limit leaves the field on the board",
              field.get("type") == "unsupported" and "options" not in field, repr(field))

        field = only_field(run_fetch(home, "--hofmistr", str(board_stub(tmp, "many-options-hofmistr", [
            {"name": "lane", "type": "choice",
             "options": [{"value": "v%d" % n, "label": "V%d" % n} for n in range(70)]}]))))
        check("a list longer than the panel reads leaves the field on the board",
              field.get("type") == "unsupported" and "options" not in field, repr(field))

        print("a board that never answers")
        hung = tmp / "hung-hofmistr"
        stub(hung, "import time\ntime.sleep(30)\n")
        snap = run_fetch(home, "--board-timeout", "1", "--hofmistr", str(hung))
        board = snap.get("board", {})
        check("the read still gives up", board.get("state") == "unreachable", repr(board.get("state")))
        check("and says it timed out", board.get("error") == "timeout", repr(board.get("error")))

        print("the board read on its own")
        snap = run_fetch(home, "--board-only", "--hofmistr", str(DEMO_HOFMISTR))
        check("--board-only prints only the board", list(snap) == ["board"], repr(list(snap)))
        check("and reads it", snap.get("board", {}).get("state") == "ok", repr(snap.get("board")))
        # The session poll asks without a board, so it can never wait for one.
        snap = run_fetch(home, "--no-board", "--hofmistr", str(hung))
        check("the session read leaves the board out", "board" not in snap, repr(snap.get("board")))
        snap = run_fetch(home, "--board-only", "--board-timeout", "1", "--hofmistr", str(hung))
        check("--board-only keeps the board timeout", snap.get("board", {}).get("state") == "unreachable",
              repr(snap.get("board")))
        check("and the timeout's reason", snap.get("board", {}).get("error") == "timeout", repr(snap.get("board")))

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

        print("long answers")
        bin_dir = tmp / "bin"
        bin_dir.mkdir()
        launch_log = tmp / "launch.log"
        launcher = bin_dir / "omarchy-launch-floating-terminal-with-presentation"
        stub(launcher, "import os, subprocess\n"
                       "line = sys.argv[1] if len(sys.argv) > 1 else ''\n"
                       "open(os.environ['LAUNCH_LOG'], 'w', encoding='utf-8').write(line)\n"
                       "run = subprocess.run(line, shell=True, input='y\\n', capture_output=True, text=True, env=os.environ)\n"
                       "sys.stdout.write(run.stdout)\n"
                       "sys.stderr.write(run.stderr)\n"
                       "sys.exit(run.returncode)\n")
        long_text = "x" * 36491
        long_env = dict(os.environ, DEMO_HOFMISTR_STATE=str(state), DEMO_HOFMISTR_LOG=str(log),
                        PATH=str(bin_dir) + os.pathsep + os.environ.get("PATH", ""),
                        LAUNCH_LOG=str(launch_log))
        long_values = json.dumps({"name": long_text}, separators=(",", ":"))
        result = subprocess.run([str(ANSWER_TOOL), "--prepare", str(DEMO_HOFMISTR), "q-1a02"],
                                input=long_values, capture_output=True, text=True, timeout=60, env=long_env, check=False)
        check("a 36491-byte answer is prepared", result.returncode == 0, result.stderr[-300:])
        read = subprocess.run([str(DEMO_HOFMISTR), "needs", "--json"], capture_output=True, text=True, env=env, check=False)
        check("the prepared answer reaches the board", "q-1a02" not in read.stdout, read.stdout[-300:])
        line = launch_log.read_text(encoding="utf-8") if launch_log.exists() else ""
        check("the answer never travels on the command line", long_text not in line and len(line) < 2000, line[:300])
        match = re.search(r"--file '([^']+)'", line)
        check("the terminal gets a short file path", match is not None, line[:300])
        if match:
            check("the answer file is gone after reading", not Path(match.group(1)).exists(), match.group(1))

        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a03", "ab" * 32769],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("the argv path keeps the 65536-hex ceiling", result.returncode == 2 and "too long" in result.stderr,
              result.stderr[-300:])

        answer_file = tmp / "answer.json"
        answer_file.write_text(json.dumps({"name": "from a file"}), encoding="utf-8")
        answer_file.chmod(0o600)
        result = subprocess.run([str(ANSWER_TOOL), str(DEMO_HOFMISTR), "q-1a03", "--file", str(answer_file)],
                                input="y\n", capture_output=True, text=True, timeout=30, env=env, check=False)
        check("a file answer exits 0", result.returncode == 0, result.stderr[-300:])
        check("a plain answer file is left alone", answer_file.exists(), str(answer_file))

    if failures:
        print(f"\nboard: {len(failures)} FAILED: " + "; ".join(failures))
        return 1
    print("\nboard: all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
