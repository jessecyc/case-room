"""Case Room local web server (FastAPI). Serves the frontend and the JSON/SSE API. Mirrors server/index.js.

Run with:  python -m caseroom
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import subprocess
import time
from contextlib import asynccontextmanager, suppress
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response, StreamingResponse

from . import engine
from .claude import check_credentials, reset_credential_cache, validate_key, validate_referral
from .config import (
    EFFORT_LEVELS,
    HOST,
    MODEL_OPTIONS,
    PORT,
    ROOT,
    get_settings,
    has_env_credentials,
    read_package,
    referral,
    relay_url,
    save_api_key,
    save_referral_code,
    save_settings,
)
from .engine import InterviewError
from .library import all_cases, case_summary, delete_generated_case, drill_bank, firms, get_case, playbook_article, playbook_index
from .store import delete_session, get_session, list_sessions, log_drill, read_drill_log
from .tools import chart_drills, generate_case, grade_drill

SUPERVISED = os.environ.get("CASEROOM_SUPERVISED") == "1"  # started by the launcher, which restarts us after an update
PUBLIC = ROOT / "public"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    cred = await check_credentials(True)
    url = f"http://localhost:{PORT}" if HOST in ("127.0.0.1", "0.0.0.0", "localhost") else f"http://{HOST}:{PORT}"
    if not SUPERVISED:
        print(f"\n  Case Room 個案面試練習室 v{read_package()['version']}（Python 後端）已啟動： {url}\n", flush=True)
    if cred["status"] == "ok":
        print(f"  Claude API：已連線（模型 {get_settings()['model']}）", flush=True)
    else:
        print("  Claude API：還沒設定金鑰，目前是示範模式。打開網頁後會引導你設定。", flush=True)
    if not SUPERVISED:
        print(f"  案例數：{len(all_cases())}\n", flush=True)
    if HOST not in ("127.0.0.1", "localhost", "::1"):
        print("  ⚠ HOST 不是本機：同一網路上能連到這台電腦的人都能使用你的 API 額度與看到你的面試紀錄。", flush=True)
        print("    只在信任的網路這樣做；金鑰與設定仍只能從這台電腦修改。\n", flush=True)
    yield


app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


# ---------------------------------------------------------------- local-only safety guards
# Case Room is a single-user app that runs on your own machine with your own API key.
# 1. Host check: blocks DNS-rebinding pages that point a foreign hostname at 127.0.0.1.
# 2. Same-origin + JSON-only writes: a web page on another site cannot make your browser spend
#    your API credits or change your key (cross-site JSON requests need CORS, never granted here).
# 3. Key and settings changes are accepted only from this computer, even if HOST is opened up.
LOOPBACK_HOSTS = {"localhost", "127.0.0.1", "[::1]"}
EXTRA_HOSTS = {h.strip().lower() for h in os.environ.get("ALLOWED_HOSTS", "").split(",") if h.strip()}


def _host_of(header: str | None) -> str:
    return re.sub(r":\d+$", "", (header or "").lower())


class Guards:
    """Plain ASGI middleware (not BaseHTTPMiddleware), so server-sent event streams pass straight through."""

    def __init__(self, inner):
        self.inner = inner

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.inner(scope, receive, send)
        headers = {k.decode("latin-1"): v.decode("latin-1") for k, v in scope["headers"]}
        host_header = headers.get("host", "")
        host = _host_of(host_header)
        refusal = None
        if host not in LOOPBACK_HOSTS and host not in EXTRA_HOSTS:
            refusal = PlainTextResponse("Host not allowed. Add it to ALLOWED_HOSTS in .env if you really want to open Case Room on your network.", 403)
        elif scope["method"] not in ("GET", "HEAD"):
            origin = headers.get("origin")
            if origin == "null" or (origin and urlsplit(origin).netloc != host_header):
                refusal = JSONResponse({"error": "Cross-site request blocked."}, 403)
            elif not headers.get("content-type", "").startswith("application/json"):
                refusal = JSONResponse({"error": "Requests must use Content-Type: application/json."}, 415)
        if refusal:
            return await refusal(scope, receive, send)
        return await self.inner(scope, receive, send)


app.add_middleware(Guards)


def _from_this_computer(request: Request) -> bool:
    return (request.client.host if request.client else "") in ("127.0.0.1", "::1", "::ffff:127.0.0.1")


def _only_here(request: Request) -> JSONResponse | None:
    return None if _from_this_computer(request) else JSONResponse({"error": "金鑰與設定只能在執行 Case Room 的這台電腦上修改。"}, 403)


async def _body(request: Request) -> dict:
    try:
        raw = await request.body()
        data = json.loads(raw) if raw else {}
        return data if isinstance(data, dict) else {}
    except ValueError:
        return {}


def _bad(e: Exception, status: int = 400) -> JSONResponse:
    return JSONResponse({"error": str(e)}, status)


def sse(worker) -> StreamingResponse:
    """Run worker(emit) and stream every emitted event as `data: {...}`. If the browser goes away,
    the worker is cancelled, which undoes a turn in progress."""
    queue: asyncio.Queue = asyncio.Queue()

    async def run() -> None:
        try:
            await worker(queue.put_nowait)
        except Exception as e:  # noqa: BLE001 - reported to the browser as an event
            queue.put_nowait({"type": "error", "message": str(e)})
        finally:
            queue.put_nowait(None)

    async def stream():
        task = asyncio.create_task(run())
        try:
            while (event := await queue.get()) is not None:
                yield f"data: {json.dumps(event, ensure_ascii=False)}\n\n"
        finally:
            if not task.done():
                task.cancel()
                with suppress(asyncio.CancelledError, Exception):
                    await task

    return StreamingResponse(
        stream(),
        media_type="text/event-stream; charset=utf-8",
        headers={"Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no"},
    )


def _key_preview() -> str | None:
    k = os.environ.get("ANTHROPIC_API_KEY") or ""
    return f"{k[:7]}…{k[-4:]}" if k else None


def _referral_preview() -> str | None:
    code = (referral() or {}).get("code")
    return f"{code[:2]}…{code[-2:]}" if code else None


def _status_body(cred: dict) -> dict:
    return {
        "apiReady": cred["status"] == "ok",
        "credStatus": cred["status"],
        "message": cred["message"],
        "model": get_settings()["model"],
        "hasEnvKey": has_env_credentials(),
        "keyPreview": _key_preview(),
        "credMode": "referral" if referral() else "key" if os.environ.get("ANTHROPIC_API_KEY") else "other",
        "referralPreview": _referral_preview(),
        "referralAvailable": bool(relay_url()),
    }


# ---------------------------------------------------------------- status & settings
@app.get("/api/status")
async def status():
    return _status_body(await check_credentials(False))


@app.get("/api/settings")
async def settings_get():
    return {"settings": get_settings(), "models": MODEL_OPTIONS, "efforts": EFFORT_LEVELS, "keyPreview": _key_preview()}


@app.put("/api/settings")
async def settings_put(request: Request):
    if refused := _only_here(request):
        return refused
    prev = get_settings()["model"]
    saved = save_settings(await _body(request))
    if saved["model"] != prev:
        await check_credentials(True)
    return {"settings": saved}


@app.post("/api/settings/key")
async def settings_key(request: Request):
    if refused := _only_here(request):
        return refused
    key = str((await _body(request)).get("key") or "").strip()
    if key and not re.fullmatch(r"sk-ant-[A-Za-z0-9_\-]{20,}", key):
        return JSONResponse({"error": "金鑰格式看起來不對。Claude API 金鑰以 sk-ant- 開頭，請確認有完整複製。"}, 400)
    if key:
        v = await validate_key(key)
        if not v["ok"]:
            return JSONResponse({"error": v["message"]}, 400)  # never replace a working key with a bad one
    save_api_key(key)
    reset_credential_cache()
    return _status_body(await check_credentials(True))


@app.post("/api/settings/referral")
async def settings_referral(request: Request):
    """A referral code lets someone use the author's key through the relay (relay/README.md)."""
    if refused := _only_here(request):
        return refused
    code = str((await _body(request)).get("code") or "").strip()
    if code:
        url = relay_url()
        if not url:
            return JSONResponse({"error": "目前還沒有開放推薦碼。"}, 400)
        if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", code):
            return JSONResponse({"error": "推薦碼格式不對：只會有英文字母、數字、- 和 _。"}, 400)
        v = await validate_referral(code, url)
        if not v["ok"]:
            return JSONResponse({"error": v["message"]}, 400)
    save_referral_code(code)
    reset_credential_cache()
    return _status_body(await check_credentials(True))


@app.post("/api/settings/test")
async def settings_test():
    cred = await check_credentials(True)
    return {"apiReady": cred["status"] == "ok", "credStatus": cred["status"], "message": cred["message"]}


# ---------------------------------------------------------------- version & updates
def _install_type() -> str:
    return "git" if (ROOT / ".git").exists() else "download"


async def _updater(command: str, timeout: float) -> dict:
    """The updater stays in Node (scripts/updater.mjs), which the launcher already needs."""

    def call() -> dict:
        r = subprocess.run(["node", str(ROOT / "scripts" / "updater.mjs"), command], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=timeout)
        return json.loads(r.stdout.strip().splitlines()[-1])

    try:
        return await asyncio.to_thread(call)
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired) as e:
        return {"ok": False, "reason": "network", "message": str(e), "error": "更新程式沒有回應，請稍後再試。"}


@app.get("/api/version")
async def version():
    pkg = read_package()
    return {"name": pkg["name"], "version": pkg["version"], "author": pkg.get("author"), "homepage": pkg.get("homepage"), "installType": _install_type(), "supervised": SUPERVISED, "backend": "python"}


_update_cache: dict = {"at": 0.0, "info": None}


@app.get("/api/update")
async def update_check(force: str | None = None):
    if time.time() - _update_cache["at"] >= 30 * 60 or force == "1" or _update_cache["info"] is None:
        _update_cache.update(at=time.time(), info=await _updater("check", 15))
    return {**_update_cache["info"], "supervised": SUPERVISED, "autoUpdate": get_settings().get("autoUpdate")}


_updating = asyncio.Lock()


@app.post("/api/update/apply")
async def update_apply(request: Request):
    if refused := _only_here(request):
        return refused
    if _updating.locked():
        return JSONResponse({"error": "正在更新中，請稍候。"}, 409)
    async with _updating:
        r = await _updater("apply", 300)
        if r.get("error"):
            return JSONResponse({"error": r["error"]}, 400)
        if not r.get("updated"):
            return {"updated": False, "message": r.get("message") or "已經是最新版本。"}
        _update_cache.update(at=0.0, info=None)
        if SUPERVISED:
            # The launcher restarts the server (and refreshes packages) when it exits with code 75.
            asyncio.get_running_loop().call_later(0.4, os._exit, 75)
        return {"updated": True, "version": r["version"], "restarting": SUPERVISED}


# ---------------------------------------------------------------- library
@app.get("/api/firms")
async def firms_list():
    return firms()


@app.get("/api/cases")
async def cases_list():
    return [case_summary(c) for c in all_cases()]


@app.get("/api/cases/{cid}/guide")
async def case_guide(cid: str):
    """Full interviewer guide: only for the library's answer view or after an interview."""
    c = get_case(cid)
    return c if c else JSONResponse({"error": "找不到案例"}, 404)


@app.delete("/api/cases/{cid}")
async def case_delete(cid: str):
    c = get_case(cid)
    if not c:
        return JSONResponse({"error": "找不到案例"}, 404)
    if c.get("_source") != "generated":
        return JSONResponse({"error": "內建案例不能刪除，只能刪除 AI 產生的案例。"}, 400)
    delete_generated_case(c["id"])
    return {"ok": True}


@app.post("/api/cases/generate")
async def case_generate(request: Request):
    req = await _body(request)

    async def work(emit):
        c = await generate_case(req, lambda p: emit({"type": "progress", **p}))
        emit({"type": "done", "case": case_summary(c)})

    return sse(work)


# ---------------------------------------------------------------- sessions
@app.get("/api/sessions")
async def sessions_list():
    return list_sessions()


@app.post("/api/sessions")
async def session_create(request: Request):
    try:
        return engine.public_session(engine.create_session(await _body(request)))
    except InterviewError as e:
        return _bad(e)


@app.get("/api/sessions/{sid}")
async def session_get(sid: str):
    s = get_session(sid)
    return engine.public_session(s) if s else JSONResponse({"error": "找不到這場面試"}, 404)


@app.delete("/api/sessions/{sid}")
async def session_delete(sid: str):
    delete_session(sid)
    return {"ok": True}


@app.post("/api/sessions/{sid}/turn")
async def session_turn(sid: str, request: Request):
    inp = await _body(request)
    return sse(lambda emit: engine.run_turn(sid, inp, emit))


@app.post("/api/sessions/{sid}/restart")
async def session_restart(sid: str):
    """Unfinished interviews are treated as never started: the room calls this when it is opened again."""
    try:
        return engine.restart_session(sid)
    except InterviewError as e:
        return _bad(e)


@app.post("/api/sessions/{sid}/hint")
async def session_hint(sid: str):
    try:
        return await engine.get_hint(sid)
    except InterviewError as e:
        return _bad(e)


@app.put("/api/sessions/{sid}/pad")
async def session_pad(sid: str, request: Request):
    try:
        return engine.save_notes(sid, await _body(request))
    except InterviewError as e:
        return _bad(e)


@app.post("/api/sessions/{sid}/end")
async def session_end(sid: str, request: Request):
    try:
        return engine.end_session(sid, (await _body(request)).get("notes"))
    except InterviewError as e:
        return _bad(e)


@app.post("/api/sessions/{sid}/async")
async def session_async(sid: str, request: Request):
    try:
        return engine.submit_async_answers(sid, (await _body(request)).get("answers") or [])
    except InterviewError as e:
        return _bad(e)


@app.post("/api/sessions/{sid}/evaluate")
async def session_evaluate(sid: str):
    async def work(emit):
        s = await engine.evaluate_session(sid, lambda p: emit({"type": "progress", **p}))
        emit({"type": "done", "session": s})

    return sse(work)


# ---------------------------------------------------------------- drills
DRILL_BANKS = ("market_sizing", "frameworks", "synthesis", "fit_questions")


@app.get("/api/drills/charts")
async def drills_charts():
    return chart_drills()


@app.get("/api/drills/log")
async def drills_log_get():
    return read_drill_log(300)


@app.post("/api/drills/log")
async def drills_log_post(request: Request):
    b = await _body(request)
    score = b.get("score") if isinstance(b.get("score"), (int, float)) and not isinstance(b.get("score"), bool) else None
    log_drill({"kind": str(b.get("kind") or "unknown")[:40], "score": score, "detail": b.get("detail")})
    return {"ok": True}


@app.post("/api/drills/grade")
async def drills_grade(request: Request):
    b = await _body(request)
    try:
        r = await grade_drill(b)
    except InterviewError as e:
        return _bad(e)
    if not r["demo"]:
        log_drill({"kind": b.get("kind"), "itemId": b.get("itemId"), "score": r["grade"]["score"]})
    return r


@app.get("/api/drills/{bank}")
async def drills_bank(bank: str):
    if bank not in DRILL_BANKS:
        return JSONResponse({"error": "unknown drill bank"}, 404)
    return drill_bank(bank)


# ---------------------------------------------------------------- playbook
@app.get("/api/playbook")
async def playbook_list():
    return playbook_index()


@app.get("/api/playbook/{slug}")
async def playbook_get(slug: str):
    md = playbook_article(slug)
    if md is None:
        return JSONResponse({"error": "找不到文章"}, 404)
    return Response(md, media_type="text/markdown; charset=utf-8")


# ---------------------------------------------------------------- unknown API routes, static files, SPA
@app.api_route("/api/{rest:path}", methods=["GET", "POST", "PUT", "DELETE", "PATCH"])
async def api_not_found(rest: str):
    return JSONResponse({"error": "not found"}, 404)


MIME = {
    ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
    ".ico": "image/x-icon", ".webp": "image/webp", ".woff2": "font/woff2", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
}
VENDOR = {
    "marked.js": ROOT / "node_modules" / "marked" / "lib" / "marked.esm.js",
    "purify.js": ROOT / "node_modules" / "dompurify" / "dist" / "purify.es.mjs",
}


def _file(path) -> FileResponse:
    # Explicit types: on Windows, Python's guess for .js can come from the registry and be wrong,
    # and browsers refuse to run a module script served as text/plain.
    return FileResponse(path, media_type=MIME.get(path.suffix.lower(), "application/octet-stream"))


@app.get("/vendor/{name}")
async def vendor(name: str):
    f = VENDOR.get(name)
    return _file(f) if f and f.exists() else PlainTextResponse("Not found", 404)


@app.get("/{full_path:path}")
async def static_or_app(full_path: str):
    target = (PUBLIC / full_path).resolve()
    if full_path and target.is_relative_to(PUBLIC.resolve()):
        if target.is_file():
            return _file(target)
        html = target.with_name(target.name + ".html")
        if html.is_file():
            return _file(html)
    return _file(PUBLIC / "index.html")


@app.exception_handler(Exception)
async def server_error(_request: Request, exc: Exception):
    print(f"[server] {exc!r}", flush=True)
    return JSONResponse({"error": str(exc) or "server error"}, 500)
