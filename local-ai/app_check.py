"""Opens the installed JobFinder window, makes a resume and a letter, and closes it.

Used by the Mac workflow:  python local-ai/app_check.py screenshot.png
Run it only on a test copy: it adds a job.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "gui"))
import desktop  # noqa: E402
from PySide6.QtCore import QTimer  # noqa: E402

POSTING = ("Position number: T-100. Optical engineering intern. You will align lasers, test optics and write Python code "
           "for data analysis in our metrology laboratory. ") * 3
LETTER = "Dear team,\n\nI would welcome a conversation about this position.\n\nSincerely,\n\nYour Name"
passed = []


def post(action, body):
    request = urllib.request.Request(f"{desktop.ADDRESS}/api/{action}", json.dumps(body).encode(),
                                     {"content-type": "application/json", "origin": desktop.ADDRESS})
    try:
        with urllib.request.urlopen(request, timeout=30) as reply:
            return json.load(reply)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{action}: {error.read().decode()}")


def show(window):
    normal_show(window)
    job = post("add", {"company": "Test Company", "title": "Optical Intern", "description": POSTING, "url": ""})["id"]
    post("tailor", {"id": job, "model": ""})
    post("letterpdf", {"id": job, "text": LETTER})
    model = os.environ.get("JOBFINDER_TEST_MODEL")
    if model:
        for _ in range(60):  # the window starts Ollama by itself
            if desktop.state()["ai"]["local"] is not None:
                break
            time.sleep(1)
        post("pull", {"model": model})
    started = time.time()

    def wait():
        state = desktop.state()
        found = next(j for j in state["jobs"] if j["id"] == job)
        result, letter = found.get("result") or {}, found.get("letter") or {}
        if state["error"] or time.time() - started > 600:
            print("FAILED", state["error"], "resume", bool(result), "letter", letter.get("pages"))
            return window.close()
        if not (result and letter.get("pages")) or (model and model not in (state["ai"]["local"] or [])):
            return QTimer.singleShot(1000, wait)
        print("resume", result["pages"], "pages", result["checks"])
        print("letter", letter["pages"], "page;", found["files"], "models", state["ai"]["local"])
        window.view.page().runJavaScript("document.querySelectorAll('.job').length", lambda n: finish(n, result))

    def finish(rows, result):
        window.grab().save(sys.argv[1])
        print("jobs shown", rows)
        if rows and all(c["ok"] for c in result["checks"]):
            passed.append(True)
        window.close()

    QTimer.singleShot(4000, wait)


normal_show, desktop.Window.show = desktop.Window.show, show
code = desktop.main()
sys.exit(code or (0 if passed else 1))
