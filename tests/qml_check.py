#!/usr/bin/env python3
"""Loads the real widget in an offscreen Quickshell and runs tests/qml/shell.qml.
Needs quickshell and Omarchy's shell modules (OMARCHY_SHELL, default
/usr/share/omarchy/shell). Fails on any QML warning from the plugin's files and
on any handler the scenario drives without it reaching the outside world.
Quickshell's file watcher is off: the config is loaded once and driven, so a
reload is not part of the check, and a host whose inotify budget is exhausted
would otherwise fail the run with watcher warnings instead of a QML problem."""
import json, os, re, shlex, shutil, subprocess, sys, tempfile, threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SHELL = Path(os.environ.get("OMARCHY_SHELL", "/usr/share/omarchy/shell"))
if shutil.which("quickshell") is None:
    raise SystemExit("quickshell is not installed")
env = dict(os.environ, QT_QPA_PLATFORM="offscreen", HOME=os.environ.get("HOME", "/tmp"),
           QS_DISABLE_FILE_WATCHER="1")
for k in ("WAYLAND_DISPLAY", "DISPLAY", "QT_QPA_PLATFORMTHEME"):
    env.pop(k, None)

h = Path(tempfile.mkdtemp(prefix="pohunek-qml-"))
try:
    shutil.copy(ROOT / "tests/qml/shell.qml", h / "shell.qml")
    for name in ("Service.qml", "Model.js", "fetch.py"):
        shutil.copy(ROOT / name, h / name)
    shutil.copytree(ROOT / "i18n", h / "i18n")
    shutil.copytree(ROOT / "assets", h / "assets")
    shutil.copy(ROOT / "Panel.qml", h / "BarPanel.qml")
    (h / "Commons").symlink_to(SHELL / "Commons")
    shutil.copytree(SHELL / "Ui", h / "Ui", symlinks=True)
    shutil.copy(ROOT / "tests/qml/KeyboardPanel.qml", h / "Ui/KeyboardPanel.qml")
    runtime = h / "runtime"; runtime.mkdir(mode=0o700)
    env["XDG_RUNTIME_DIR"] = str(runtime)
    # The panel opens external programs (the board in a browser, the answer tool
    # in Omarchy's terminal). Both are recorded here instead of run, so the gate
    # proves each handler fired without a browser or a terminal. The launcher
    # records its one argument, which also pins that it never sees a shell.
    bin_dir = h / "bin"; bin_dir.mkdir()
    call_log = h / "calls.log"
    for name in ("xdg-open", "omarchy-launch-floating-terminal-with-presentation"):
        tool = bin_dir / name
        tool.write_text("#!/bin/sh\n"
                        f"printf '%s' \"${{0##*/}}\" >> {shlex.quote(str(call_log))}\n"
                        f"for arg in \"$@\"; do printf '\\t%s' \"$arg\" >> {shlex.quote(str(call_log))}; done\n"
                        f"printf '\\n' >> {shlex.quote(str(call_log))}\n", encoding="utf-8")
        tool.chmod(0o755)
    env["PATH"] = str(bin_dir) + os.pathsep + env.get("PATH", "")
    # Layout writes go to a private state dir.
    env["HOME"] = str(h / "home"); (h / "home/.local/state/omarchy").mkdir(parents=True)
    proc = subprocess.Popen(["quickshell", "-p", str(h)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env)
    timer = threading.Timer(40, proc.kill); timer.start()
    lines = []
    for line in proc.stdout:
        lines.append(line)
        if re.search(r"qml:\s+(ALL OK|\d+ FAILED)", re.sub(r"\x1b\[[0-9;]*m", "", line)):
            break
    timer.cancel(); proc.kill(); proc.wait()

    plain = re.sub(r"\x1b\[[0-9;]*m", "", "".join(lines))
    problems = [l for l in plain.splitlines()
                if re.search(r"(BarPanel|Service|Model)\.(qml|js)|shell\.qml", l) and re.search(r"WARN|ERROR|Error|error|TypeError|ReferenceError", l)]
    checks = re.findall(r"qml:\s+(ok|FAIL)\s+(.*?)\s*$", plain, re.MULTILINE)
    failed = [n for s, n in checks if s == "FAIL"]
    if problems or failed or "ALL OK" not in plain:
        print(plain[-6000:])
        print("\nPROBLEMS:\n" + "\n".join(problems) + ("\nFAILED: " + "; ".join(failed) if failed else ""))
        sys.exit(1)

    # What the panel's handlers asked for: the Answer button must reach the tool
    # as one argv element holding the exact answer, and every board link must
    # point at the board the snapshot named.
    recorded = [line.split("\t") for line in call_log.read_text(encoding="utf-8").splitlines()] if call_log.exists() else []
    launches = [call for call in recorded if call[0] == "omarchy-launch-floating-terminal-with-presentation"]
    opened = [call[1] for call in recorded if call[0] == "xdg-open" and len(call) == 2]
    answer = json.dumps({"lane": "a", "ok": True, "name": "demo-sample"}, separators=(",", ":")).encode().hex()
    called = [call for call in launches if len(call) == 2 and
              re.search(r"^'[^']+/tools/hofmistr-answer' 'hofmistr' 'q-1a01' '" + answer + r"'$", call[1])]
    links = ["http://127.0.0.1:8791/", "http://127.0.0.1:8791/#question=q-1a01", "http://127.0.0.1:8791/#question=q-1a02"]
    call_problems = []
    if not called:
        call_problems.append("the Answer button never reached tools/hofmistr-answer with the form's values")
    if [call for call in launches if len(call) != 2]:
        call_problems.append("the terminal launcher got more than one argument")
    call_problems += [f"no handler opened {url}" for url in links if url not in opened]
    if call_problems:
        print(plain[-3000:])
        print("\nCALL PROBLEMS:\n" + "\n".join(call_problems))
        print("recorded:\n" + "\n".join("\t".join(call) for call in recorded))
        sys.exit(1)
    print(f"qml: {len(checks)} checks ok, no plugin warnings")
    print(f"qml calls: {len(launches)} terminal launches, {len(opened)} board links, every handler fired")
finally:
    shutil.rmtree(h, ignore_errors=True)
