"""What the double-click files do, on a real copy of the app: uv prepares Python, the site opens, and
whatever goes wrong on the way ends in a working site on the Node backend.

Needs Node, uv and the network, so it is not part of the default `pytest` run:
    pytest tests/launcher
"""

import contextlib
import http.client
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def published_files() -> list[str]:
    """What a release contains, plus anything not committed yet."""
    out = subprocess.run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT, capture_output=True, check=True).stdout
    return [f for f in out.decode("utf-8").split("\0") if f and (ROOT / f).is_file()]


@pytest.fixture(scope="module")
def copy(tmp_path_factory) -> Path:
    """The app as a person has it after unzipping, in a folder with a space and Chinese in its name."""
    home = tmp_path_factory.mktemp("launcher") / "桌面 Case Room"
    for f in published_files():
        (home / f).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / f, home / f)
    return home


class Launched:
    def __init__(self, proc, port, log, host="127.0.0.1"):
        self.proc, self.port, self.log, self.host = proc, port, log, host

    @property
    def said(self) -> str:
        return self.log.read_text(encoding="utf-8", errors="replace")

    def call(self, path: str, method: str = "GET"):
        req = urllib.request.Request(f"http://{self.host}:{self.port}{path}", method=method, data=b"{}" if method == "POST" else None, headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as r:
            body = r.read()
            return json.loads(body) if "json" in r.headers["content-type"] else body.decode("utf-8")

    def wait(self, check, seconds=420):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            with contextlib.suppress(urllib.error.URLError, OSError):
                v = self.call("/api/version")
                if check(v):
                    return v
            assert self.proc.poll() is None, self.said
            time.sleep(0.5)
        raise AssertionError(f"not ready after {seconds} s:\n{self.said}")


@contextlib.contextmanager
def launch(home: Path, *args, **env):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    clean = {k: v for k, v in os.environ.items() if not k.startswith(("ANTHROPIC_", "CASEROOM_", "CLAUDE_MODEL", "UV_", "PYTHON"))}
    log = home.parent / f"launcher-{port}.log"
    with open(log, "wb") as out:
        # No terminal to answer questions on, as when something else starts the launcher.
        proc = subprocess.Popen(["node", "scripts/launcher.mjs", "--no-open", *args], cwd=home, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                env=clean | {"PORT": str(port), "ANTHROPIC_API_KEY": "", "CASEROOM_RELAY_URL": ""} | env, start_new_session=os.name != "nt")
        try:
            yield Launched(proc, port, log, {"::1": "[::1]", "::": "[::1]", None: "127.0.0.1"}.get(env.get("HOST"), env.get("HOST")))
        finally:
            if os.name == "nt":
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(proc.pid)], capture_output=True)
            else:
                proc.terminate()
            proc.wait(20)


def ready(_):
    return True


def test_a_fresh_copy_opens_on_the_python_backend(copy):
    with launch(copy, "--no-update") as app:
        v = app.wait(ready)
        assert v["backend"] == "python", app.said
        assert v["supervised"] is True and "正在準備 Python" in app.said
        assert "<title>" in app.call("/")
        assert len(app.call("/vendor/marked.js")) > 1000  # the page's own packages still come from npm
        assert app.call("/api/status")["apiReady"] is False


def test_the_second_start_prepares_nothing(copy):
    with launch(copy, "--no-update") as app:
        assert app.wait(ready)["backend"] == "python"
        assert "正在準備 Python" not in app.said and "安裝需要的套件" not in app.said


def test_an_update_from_inside_the_app_comes_back_on_python(copy):
    """The server installs the release, stops with code 75, and the launcher starts the new one."""
    package = json.loads((copy / "package.json").read_text(encoding="utf-8"))
    blob = io.BytesIO()
    with tarfile.open(fileobj=blob, mode="w:gz") as tar:
        for f in published_files():
            data = (copy / f).read_bytes()
            if f == "package.json":
                data = json.dumps(package | {"version": "99.0.0"}).encode()
            info = tarfile.TarInfo(f"jessecyc-case-room-abc/{f}")
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))

    class Feed(BaseHTTPRequestHandler):
        def do_GET(self):
            body = blob.getvalue() if self.path == "/tar" else json.dumps({"tag_name": "v99.0.0", "tarball_url": f"http://127.0.0.1:{feed.server_port}/tar"}).encode()
            self.send_response(200)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    feed = ThreadingHTTPServer(("127.0.0.1", 0), Feed)
    threading.Thread(target=feed.serve_forever, daemon=True).start()
    try:
        with launch(copy, "--no-update", CASEROOM_UPDATE_FEED=f"http://127.0.0.1:{feed.server_port}/release") as app:
            app.wait(ready)
            page = http.client.HTTPConnection("127.0.0.1", app.port)  # an open page keeps its connection
            page.request("GET", "/api/version")
            page.getresponse().read()
            assert app.call("/api/update/apply", "POST")["restarting"] is True
            v = app.wait(lambda v: v["version"] == "99.0.0")
            assert v["backend"] == "python", app.said
    finally:
        feed.shutdown()
        (copy / "package.json").write_text(json.dumps(package, indent=2, ensure_ascii=False), encoding="utf-8")


def test_choosing_node_is_respected(copy):
    with launch(copy, "--no-update", CASEROOM_BACKEND="node") as app:
        assert app.wait(ready)["backend"] == "node"


STUCK = """
import signal, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
while True:
    time.sleep(1)
"""


@pytest.mark.parametrize("program", ["raise SystemExit('broken on purpose')", "raise SystemExit(0)", STUCK], ids=["fails", "just ends", "is stuck"])
def test_a_python_backend_that_cannot_start_falls_back(copy, program):
    main = copy / "backend" / "caseroom" / "__main__.py"
    good = main.read_bytes()
    main.write_text(program, encoding="utf-8")
    try:
        with launch(copy, "--no-update", CASEROOM_START_SECONDS="4") as app:
            assert app.wait(ready)["backend"] == "node" and "新版沒有啟動成功" in app.said
    finally:
        main.write_bytes(good)


def test_it_also_opens_on_an_ipv6_address(copy):
    with launch(copy, "--no-update", HOST="::1") as app:
        assert app.wait(ready)["backend"] == "python", app.said
        until = time.monotonic() + 20
        while "網站已啟動" not in app.said:  # the launcher noticed too, or it would give up on Python later
            assert time.monotonic() < until, app.said
            time.sleep(0.3)


def test_a_port_in_use_is_explained_once(copy):
    """Node could not use the port either, so there is nothing to fall back to."""
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        with launch(copy, "--no-update", PORT=str(other.getsockname()[1])) as app:
            assert app.proc.wait(60) == 1
            assert app.said.count("已經被其他程式使用") == 1 and "這次先用原本的版本" not in app.said
            assert "網站已啟動" not in app.said  # or the browser would open the other program


@pytest.mark.skipif(sys.platform == "darwin", reason="macOS has no 127.0.0.2")
def test_on_another_address_it_opens_that_address(copy):
    with launch(copy, "--no-update", HOST="127.0.0.2", ALLOWED_HOSTS="127.0.0.2") as app:
        assert app.wait(ready)["backend"] == "python", app.said
        until = time.monotonic() + 20
        while f"網站已啟動：http://127.0.0.2:{app.port}" not in app.said:
            assert time.monotonic() < until, app.said
            time.sleep(0.3)


@pytest.mark.skipif(os.name == "nt", reason="listening on every address makes the Windows firewall ask")
def test_an_ipv4_program_does_not_block_ipv6(copy):
    with socket.socket() as other:
        other.bind(("0.0.0.0", 0))
        other.listen()
        with launch(copy, "--no-update", HOST="::", PORT=str(other.getsockname()[1])) as app:
            app.port = other.getsockname()[1]
            assert app.wait(ready)["backend"] == "python", app.said


def test_a_failed_package_install_falls_back(copy):
    lock = copy / "uv.lock"
    good = lock.read_bytes()
    lock.write_text("not a lock file", encoding="utf-8")
    try:
        with launch(copy, "--no-update") as app:
            assert app.wait(ready)["backend"] == "node" and "Python 套件沒有安裝成功" in app.said
    finally:
        lock.write_bytes(good)


def test_without_uv_it_still_opens(copy):
    shutil.rmtree(copy / ".python-env")
    with launch(copy, "--no-update", CASEROOM_UV=str(copy / "no-such-uv")) as app:
        assert app.wait(ready)["backend"] == "node" and "這次先用原本的版本" in app.said


def test_only_a_change_of_packages_reinstalls_them():
    """Every release changes Case Room's own version in uv.lock; that alone must not cost people a minute."""
    script = """
      import fs from "node:fs";
      import { dependencyHash as h } from "./scripts/python-env.mjs";
      const lock = fs.readFileSync("uv.lock", "utf8").replace(/\\r\\n/g, "\\n");
      const release = lock.replace(/(name = "case-room"\\nversion = ")[^"]*/, "$19.9.9");
      const packages = lock.replace(/(name = "fastapi"\\nversion = ")[^"]*/, "$19.9.9");
      console.log(JSON.stringify([release !== lock, h(release) === h(lock), packages !== lock, h(packages) === h(lock), h(lock.replace(/\\n/g, "\\r\\n")) === h(lock)]));
    """
    out = subprocess.run(["node", "--input-type=module", "-e", script], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == [True, True, True, False, True]


# ------------------------------------------------------------------ the question about installing uv
# Asked only when someone is there to answer, so these need a terminal. Windows asks in the same code
# but installs with winget, which a test should not do.


@contextlib.contextmanager
def in_a_terminal(copy: Path, home: Path):
    """The launcher on a pseudo-terminal, on a computer without uv whose installer puts uv in `home`."""
    import pty

    real_uv = shutil.which("uv")
    tools = home / "tools"
    tools.mkdir(parents=True)
    install = f'#!/bin/sh\nmkdir -p "{home}/.local/bin" && cp "{real_uv}" "{home}/.local/bin/uv"\n'
    (tools / "brew").write_text(install)  # macOS
    (tools / "curl").write_text(f"#!/bin/sh\ncat <<'EOF'\n{install}EOF\n")  # Linux: curl … | sh
    for f in tools.iterdir():
        f.chmod(0o755)
    path = [str(tools)] + [d for d in os.environ["PATH"].split(os.pathsep) if not (Path(d) / "uv").exists()]
    (tools / "node").symlink_to(shutil.which("node"))
    (tools / "npm").symlink_to(shutil.which("npm"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = {"PATH": os.pathsep.join(path), "HOME": str(home), "LANG": "C.UTF-8", "PORT": str(port), "ANTHROPIC_API_KEY": "", "CASEROOM_RELAY_URL": ""}
    controller, terminal = pty.openpty()
    log = home / "terminal.log"
    proc = subprocess.Popen(["node", "scripts/launcher.mjs", "--no-open", "--no-update"], cwd=copy, env=env, stdin=terminal, stdout=terminal, stderr=terminal, start_new_session=True)
    os.close(terminal)

    def record():
        with open(log, "ab", buffering=0) as out, contextlib.suppress(OSError):
            while data := os.read(controller, 4096):
                out.write(data)

    log.touch()
    threading.Thread(target=record, daemon=True).start()
    app = Launched(proc, port, log)
    until = time.monotonic() + 120
    while "要現在安裝嗎" not in app.said:
        assert proc.poll() is None and time.monotonic() < until, app.said
        time.sleep(0.2)
    app.type = lambda keys: os.write(controller, keys)
    try:
        yield app
    finally:
        proc.terminate()
        proc.wait(20)


def without_python(copy: Path):
    shutil.rmtree(copy / ".python-env", ignore_errors=True)
    (copy / ".caseroom-backend.json").unlink(missing_ok=True)


@pytest.mark.skipif(os.name == "nt", reason="needs a Unix pseudo-terminal")
def test_saying_no_to_uv_is_remembered(copy, tmp_path):
    without_python(copy)
    with in_a_terminal(copy, tmp_path / "home") as app:
        app.type(b"n\r")
        assert app.wait(ready)["backend"] == "node"
    with launch(copy, "--no-update") as app:  # uv is there now, but the answer was no
        assert app.wait(ready)["backend"] == "node"
    without_python(copy)


@pytest.mark.skipif(os.name == "nt", reason="needs a Unix pseudo-terminal")
def test_pressing_enter_installs_uv_and_opens_on_python(copy, tmp_path):
    without_python(copy)
    with in_a_terminal(copy, tmp_path / "home") as app:
        app.type(b"\r")
        assert app.wait(ready)["backend"] == "python", app.said


@pytest.mark.skipif(os.name == "nt", reason="needs a Unix pseudo-terminal")
def test_leaving_at_the_question_is_not_an_answer(copy, tmp_path):
    without_python(copy)
    with in_a_terminal(copy, tmp_path / "home") as app:
        app.type(b"\x03")  # Ctrl+C
        app.proc.wait(20)
    assert not (copy / ".caseroom-backend.json").exists()
