"""JobFinder desktop window (PySide6). Starts the local server and shows it."""
import ctypes
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from PySide6.QtCore import QStandardPaths, QUrl
from PySide6.QtGui import QDesktopServices, QIcon
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineSettings
from PySide6.QtWebEngineWidgets import QWebEngineView
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow, QMessageBox

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
PORT = int(os.environ.get("JOBFINDER_PORT", "4747"))
ADDRESS = f"http://127.0.0.1:{PORT}"
BUILD = 5
MAC = sys.platform == "darwin"


def state():
    """The running server's state, or None when nothing answers."""
    try:
        with urllib.request.urlopen(f"{ADDRESS}/api/state", timeout=4) as reply:
            return json.load(reply)
    except (OSError, ValueError):
        return None


class External(QWebEnginePage):
    """Stands in for a new tab: hands the link to the normal browser and loads nothing."""

    def acceptNavigationRequest(self, url, _kind, _main_frame):
        QDesktopServices.openUrl(url)
        self.deleteLater()
        return False


class Page(QWebEnginePage):
    """Keeps JobFinder in the window and opens every other page in the normal browser."""

    def acceptNavigationRequest(self, url, kind, main_frame):
        if not main_frame or url.toString().startswith(ADDRESS):
            return True
        QDesktopServices.openUrl(url)
        return False

    def createWindow(self, _kind):
        return External(self.profile(), self)


class Window(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("JobFinder")
        self.resize(1360, 880)
        profile = QWebEngineProfile("JobFinder", self)
        profile.downloadRequested.connect(self.save)
        self.view = QWebEngineView(self)
        self.view.setPage(Page(profile, self.view))
        for option in ("PluginsEnabled", "PdfViewerEnabled"):
            self.view.settings().setAttribute(getattr(QWebEngineSettings.WebAttribute, option), True)
        self.setCentralWidget(self.view)
        self.view.load(QUrl(ADDRESS))
        self.menuBar().addMenu("&Tools").addAction("AI Setup (Optional)…", lambda: self.view.page().runJavaScript("openAi()"))

    def save(self, download):
        folder = QStandardPaths.writableLocation(QStandardPaths.StandardLocation.DownloadLocation)
        name, _ = QFileDialog.getSaveFileName(self, "Save PDF", str(Path(folder) / download.downloadFileName()))
        if name:
            download.setDownloadDirectory(str(Path(name).parent))
            download.setDownloadFileName(Path(name).name)
            download.accept()


def start_ollama():
    """On a Mac, start the optional AI service if it is installed but not running. Returns it, to stop it again later."""
    places = [Path(base) / "Ollama.app/Contents/Resources/ollama" for base in ("/Applications", Path.home() / "Applications")]
    program = next((str(p) for p in places if p.exists()), None) if MAC else None
    if not program:
        return None
    try:
        urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2).close()
        return None
    except OSError:
        return subprocess.Popen([program, "serve"], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def start_server():
    """Start the server. It stops by itself when this program ends, because it watches the pipe."""
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node.js was not found. Run the JobFinder installer again.")
    logs = Path.home() / "Library/Logs/JobFinder" if MAC else Path(os.environ.get("LOCALAPPDATA", str(HERE))) / "JobFinder"
    logs.mkdir(parents=True, exist_ok=True)
    log = open(logs / "server.log", "w", encoding="utf-8")
    server = subprocess.Popen(
        [node, str(HERE / "server.mjs"), "--port", str(PORT), "--until-stdin-closes"],
        cwd=ROOT, stdin=subprocess.PIPE, stdout=log, stderr=log, creationflags=0 if MAC else subprocess.CREATE_NO_WINDOW,
    )
    for _ in range(120):
        if state():
            return server
        if server.poll() is not None:
            break
        time.sleep(0.25)
    raise RuntimeError(f"JobFinder could not start. Details are in {log.name}")


def main():
    # Own taskbar entry and icon instead of Python's.
    if not MAC:
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("JobFinder")
    app = QApplication(sys.argv)
    app.setApplicationName("JobFinder")
    app.setWindowIcon(QIcon(str(HERE / "jobfinder.ico")))
    server = None
    try:
        running = state()
        if running and running.get("build") != BUILD:
            raise RuntimeError("An older JobFinder is still open. Close its window, then open JobFinder again.")
        if not running:
            server = start_server()
    except RuntimeError as error:
        QMessageBox.critical(None, "JobFinder", str(error))
        return 1
    ollama = start_ollama()
    window = Window()
    window.show()
    code = app.exec()
    if server:
        server.stdin.close()
        try:
            server.wait(10)
        except subprocess.TimeoutExpired:
            server.kill()
    if ollama:
        ollama.terminate()
    return code


if __name__ == "__main__":
    sys.exit(main())
