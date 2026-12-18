"""自有服务器入口：同源提供公私隔离 API 与双入口 SPA 前端（/ 用户端、/admin 管理工作台）。"""

import logging
import os
from pathlib import Path
from urllib.parse import urlsplit

from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from gss_api.main import create_app
from gss_api.test_access import TestAccessMiddleware

_LOOPBACK_HOSTS = frozenset({"127.0.0.1", "::1", "[::1]", "localhost"})


class _QuietHealthAccessFilter(logging.Filter):
    """Drop routine health-probe access logs while keeping errors and real traffic."""

    def filter(self, record: logging.LogRecord) -> bool:
        args = record.args
        if not isinstance(args, tuple) or len(args) != 5:
            return True
        client_addr, method, full_path, _http_version, status_code = args
        if str(method).upper() not in {"GET", "HEAD"}:
            return True
        try:
            status = int(status_code)
        except (TypeError, ValueError):
            return True
        if status >= 500:
            return True
        path = urlsplit(str(full_path)).path
        if path == "/api/v1/ping" and status < 400:
            return False
        if path == "/api/health" and status in {200, 401}:
            return False
        if path == "/" and status < 400:
            client = str(client_addr or "").strip()
            host = client if client in _LOOPBACK_HOSTS else (
                client.rsplit(":", 1)[0] if ":" in client and not client.endswith("]") else client
            )
            if host in _LOOPBACK_HOSTS:
                return False
        return True


def _install_quiet_access_filter() -> None:
    access_logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(flt, _QuietHealthAccessFilter) for flt in access_logger.filters):
        access_logger.addFilter(_QuietHealthAccessFilter())


_install_quiet_access_filter()
app = create_app()
app.add_middleware(
    TestAccessMiddleware,
    credentials_file=os.environ["GSS_AUTH_FILE"],
    login_file=os.environ.get("GSS_LOGIN_FILE", "/app/login.html"),
    origin=os.environ.get("GSS_PUBLIC_ORIGIN", ""),
)

_web_dir = Path(os.environ.get("GSS_WEB_DIR", "/app/web"))
_index_html = _web_dir / "index.html"


@app.get("/admin", include_in_schema=False)
@app.get("/admin/{subpath:path}", include_in_schema=False)
async def serve_admin_spa(subpath: str = ""):
    del subpath
    return FileResponse(_index_html, headers={"Cache-Control": "no-store"})


app.mount("/", StaticFiles(directory=str(_web_dir), html=True), name="web")
