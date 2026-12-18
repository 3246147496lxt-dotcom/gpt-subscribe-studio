"""自有服务器测试入口：单密码表单与签名会话 cookie。"""

from __future__ import annotations

from collections import OrderedDict, deque
import hashlib
import hmac
import ipaddress
import json
import secrets
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import HTMLResponse, JSONResponse, RedirectResponse

COOKIE = "__Host-gss_session"
SESSION_SECONDS = 12 * 60 * 60
_SCRYPT_PREFIX = "scrypt$"
_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32


def hash_access_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"{_SCRYPT_PREFIX}{salt.hex()}${derived.hex()}"


def _verify_scrypt_hash(password: str, stored: str) -> bool:
    parts = stored.split("$")
    if len(parts) != 3 or parts[0] != "scrypt":
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
    except ValueError:
        return False
    if len(salt) < 8 or len(expected) != _SCRYPT_DKLEN:
        return False
    derived = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return hmac.compare_digest(derived, expected)


class _BoundedSlidingWindowLimiter:
    def __init__(self, *, max_keys: int = 8192) -> None:
        self._max_keys = max_keys
        self._buckets: OrderedDict[str, deque[float]] = OrderedDict()
        self._lock = threading.Lock()

    def is_limited(self, key: str, limit: int, window_seconds: float) -> bool:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                return False
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if not bucket:
                self._buckets.pop(key, None)
                return False
            return len(bucket) >= limit

    def allow(self, key: str, limit: int, window_seconds: float) -> bool:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                while len(self._buckets) >= self._max_keys:
                    self._buckets.popitem(last=False)
                bucket = deque()
                self._buckets[key] = bucket
            else:
                self._buckets.move_to_end(key)
                while bucket and bucket[0] <= cutoff:
                    bucket.popleft()
            if len(bucket) >= limit:
                return False
            bucket.append(now)
            return True

    def record(self, key: str, window_seconds: float) -> None:
        now = time.monotonic()
        cutoff = now - window_seconds
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None:
                while len(self._buckets) >= self._max_keys:
                    self._buckets.popitem(last=False)
                bucket = deque()
                self._buckets[key] = bucket
            else:
                self._buckets.move_to_end(key)
                while bucket and bucket[0] <= cutoff:
                    bucket.popleft()
            bucket.append(now)


def _is_trusted_proxy_peer(host: str) -> bool:
    if not host:
        return False
    try:
        addr = ipaddress.ip_address(host)
        return addr.is_loopback or addr.is_private
    except ValueError:
        return False


def _client_ip(request) -> tuple[str, bool]:
    peer = request.client.host if request.client and request.client.host else ""
    if _is_trusted_proxy_peer(peer):
        forwarded = (request.headers.get("x-real-ip") or "").strip()
        if forwarded:
            return forwarded[:64], True
    return (peer or "unknown")[:64], False


class TestAccessMiddleware(BaseHTTPMiddleware):
    __test__ = False

    def __init__(self, app, *, credentials_file: str, login_file: str, origin: str = ""):
        super().__init__(app)
        data = json.loads(Path(credentials_file).read_text())
        stored_hash = data.get("password_hash")
        password = data.get("password")
        if isinstance(stored_hash, str) and stored_hash.startswith(_SCRYPT_PREFIX):
            self._scrypt_hash: str | None = stored_hash
            self.password_hash = hashlib.sha256(stored_hash.encode("ascii")).digest()
        elif isinstance(password, str) and password:
            self._scrypt_hash = None
            self.password_hash = hashlib.sha256(password.encode()).digest()
        else:
            raise ValueError("测试入口必须配置非空密码")
        self.signing_key = hmac.digest(self.password_hash, b"dcp-test-session-v1", "sha256")
        self.login_html = Path(login_file).read_text()
        # 为空时按「Origin 与请求 Host 同源」校验，部署到任何域名都不用改代码。
        self.origin = origin.strip().rstrip("/")
        self._login_failures = _BoundedSlidingWindowLimiter(max_keys=4096)
        self._rate_limiter = _BoundedSlidingWindowLimiter(max_keys=8192)

    def _verify_password(self, candidate: str) -> bool:
        if self._scrypt_hash is not None:
            return _verify_scrypt_hash(candidate, self._scrypt_hash)
        return hmac.compare_digest(hashlib.sha256(candidate.encode()).digest(), self.password_hash)

    def _same_origin(self, origin: str, request) -> bool:
        if self.origin:
            return origin == self.origin
        return urlsplit(origin).netloc == request.headers.get("host", "")

    def _public_rate_limit(self, path: str, method: str, proxied: bool) -> tuple[str, int, float] | None:
        if path == "/api/public/auth/register" and method == "POST":
            return ("pub_reg", 5 if proxied else 100, 600.0)
        if path == "/api/public/auth/login" and method == "POST":
            return ("pub_login", 15 if proxied else 200, 300.0)
        if path == "/api/public/quick-pay" and method == "POST":
            return ("pub_pay", 6 if proxied else 100, 60.0)
        if method == "POST" and (
            path.startswith("/api/public/account/")
            or (path.startswith("/api/public/tasks/") and path.endswith("/cancel-auto-renew"))
        ):
            return ("pub_acct", 15 if proxied else 200, 60.0)
        if path.startswith("/api/public/"):
            return ("pub_read", 120 if proxied else 1000, 60.0)
        return None

    def issue_session(self) -> str:
        payload = f"{int(time.time()) + SESSION_SECONDS}.{secrets.token_urlsafe(18)}"
        signature = hmac.new(self.signing_key, payload.encode(), "sha256").hexdigest()
        return payload + "." + signature

    def valid_session(self, token: str) -> bool:
        if len(token) > 256:
            return False
        try:
            expiry, nonce, signature = token.split(".")
            expected = hmac.new(self.signing_key, f"{expiry}.{nonce}".encode(), "sha256").hexdigest()
            return int(expiry) > time.time() and hmac.compare_digest(signature.encode(), expected.encode())
        except (ValueError, UnicodeError):
            return False

    def login_page(self, error: bool = False):
        html = self.login_html.replace("{{ERROR_HIDDEN}}", "" if error else "hidden")
        html = html.replace("{{INVALID}}", "true" if error else "false")
        return HTMLResponse(
            html,
            status_code=401 if error else 200,
            headers={"Cache-Control": "no-store"},
        )

    @staticmethod
    def _is_public_path(path: str, method: str) -> bool:
        if path.startswith("/api/public/") or path.startswith("/api/v1/"):
            return True
        if method in {"GET", "HEAD"}:
            if path in {"/", "/index.html", "/favicon.ico", "/robots.txt"}:
                return True
            if path.startswith("/assets/"):
                return True
        return False

    async def dispatch(self, request, call_next):
        path = request.url.path
        ip, proxied = _client_ip(request)
        if request.method not in {"GET", "HEAD", "OPTIONS"} and not path.startswith("/api/v1/"):
            origin = request.headers.get("origin")
            referer = request.headers.get("referer")
            if origin:
                if not self._same_origin(origin, request):
                    return JSONResponse({"detail": "请求来源不匹配"}, status_code=403)
            elif referer:
                parsed_ref = urlsplit(referer)
                ref_origin = f"{parsed_ref.scheme}://{parsed_ref.netloc}" if parsed_ref.scheme and parsed_ref.netloc else ""
                if not ref_origin or not self._same_origin(ref_origin, request):
                    return JSONResponse({"detail": "请求来源不匹配"}, status_code=403)
            elif request.cookies.get(COOKIE) and request.headers.get("sec-fetch-site") != "same-origin":
                return JSONResponse({"detail": "缺少同源请求头"}, status_code=403)
        if self._is_public_path(path, request.method):
            rule = self._public_rate_limit(path, request.method, proxied)
            if rule is not None:
                bucket, limit, window_s = rule
                if not self._rate_limiter.allow(f"{bucket}:{ip}", limit, window_s):
                    return JSONResponse(
                        {"detail": "请求过于频繁，请稍后再试。"},
                        status_code=429,
                        headers={"Retry-After": "60", "Cache-Control": "no-store"},
                    )
            response = await call_next(request)
            if path.startswith("/api/"):
                response.headers["Cache-Control"] = "no-store"
            return response
        authenticated = self.valid_session(request.cookies.get(COOKIE, ""))
        if path == "/login":
            if request.method == "GET":
                return RedirectResponse("/admin", 303) if authenticated else self.login_page()
            if request.method == "POST":
                fail_limit = 10 if proxied else 120
                attempt_limit = 20 if proxied else 240
                if (
                    self._login_failures.is_limited(f"fail:{ip}", fail_limit, 300.0)
                    or not self._rate_limiter.allow(f"login:{ip}", attempt_limit, 60.0)
                ):
                    return JSONResponse(
                        {"detail": "登录尝试过于频繁，请稍后再试。"},
                        status_code=429,
                        headers={"Retry-After": "60", "Cache-Control": "no-store"},
                    )
                if request.headers.get("content-type", "").split(";")[0] != "application/x-www-form-urlencoded":
                    return JSONResponse({"detail": "登录表单格式不正确"}, status_code=415)
                body = bytearray()
                async for chunk in request.stream():
                    body.extend(chunk)
                    if len(body) > 4096:
                        return JSONResponse({"detail": "登录内容过长"}, status_code=413)
                try:
                    password = parse_qs(body.decode("utf-8")).get("password", [""])[0]
                except UnicodeError:
                    return self.login_page(error=True)
                if not self._verify_password(password):
                    self._login_failures.record(f"fail:{ip}", 300.0)
                    return self.login_page(error=True)
                response = RedirectResponse("/admin", 303, headers={"Cache-Control": "no-store"})
                response.set_cookie(
                    COOKIE,
                    self.issue_session(),
                    max_age=SESSION_SECONDS,
                    secure=True,
                    httponly=True,
                    samesite="strict",
                    path="/",
                )
                return response
            return JSONResponse({"detail": "不支持该方法"}, status_code=405)
        if path == "/logout" and request.method == "POST":
            response = RedirectResponse("/login", 303)
            response.delete_cookie(COOKIE, secure=True, httponly=True, samesite="strict", path="/")
            return response
        if not authenticated:
            if path.startswith("/api/") or request.method not in {"GET", "HEAD"}:
                return JSONResponse(
                    {"detail": "请先输入访问密码"},
                    status_code=401,
                    headers={"Cache-Control": "no-store"},
                )
            return RedirectResponse("/login", 303, headers={"Cache-Control": "no-store"})
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response
