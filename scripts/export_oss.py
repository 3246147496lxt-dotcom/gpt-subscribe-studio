#!/usr/bin/env python3
"""Export a clean, standalone open-source pure-protocol + Web debug studio bundle.

Usage:
    .venv/bin/python scripts/export_oss.py [--output dist/gpt-subscribe-protocol]

What is INCLUDED (Complete GPT subscription protocol + minimal local Web debug UI):
  - packages/contracts: order/payment state machine, domain models, error taxonomy
  - packages/core: ChatGPT checkout/verify/cancel_auto_renew, Sentinel Node bridge,
    Plus/Go/Pro/Pro Max HAR replay protocol, Team Hosted Checkout protocol,
    Stripe Elements saved-card protocol, proxy SID stickiness/rotation,
    fixed US billing, redaction & in-memory TTL secret vault
  - services/{account,checkout,payment,orchestrator(pipeline)}: stateless protocol adapters
  - services/api (protocol-only): FastAPI + SQLite WAL + payment locks + read-only
    reconciler + SSE progress + quick-pay/step-debug/account/proxy/billing/flags routers
  - apps/web (minimal debug studio): direct `/` React + Mantine protocol debug UI
    (QuickPay, Step Debug, Account Inspector, Locks & Reconcile, Proxy, Fixed Billing,
    Runtime Flags, Diagnostics)
  - scripts: sanitize_har.py, har_extract_stripe_events.py, fingerprint_probe.js,
    setup_fixed_us_billing.py, release_check.py, protocol_cli.py
  - deploy: standalone single-command Dockerfile, docker-compose.yml, local app.py
  - docs & tests: protocol docs + unit/contract/integration tests

What is EXCLUDED (commercial/storefront/card-key/ops/secrets/high-risk assets):
  - C-end public portal (public_portal, portal_auth, portal_config, apps/web/src/portal)
  - B2B Developer Open API & 30-day credential vault (open_api, order_vault, DEVELOPER_API.md)
  - Telegram bot, webhooks, reference pricing board, ops dashboard, batch preflight
  - Production secrets/DBs (config/, data/, runtime/, .env*)
  - Deprecated CAPTCHA solvers & browser route (tools/, attic/, YesCaptcha/LLM solver hooks)
  - Batch card scripts (run_cards.py, run_plus_cards.py), competitor HAR docs, live order logs
  - Unrelated workspace folders (antigravity-armorbreak/) & existing .git history
"""
from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUT = ROOT / "dist" / "gpt-subscribe-protocol"

SKIP_NAMES = {
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    ".mypy_cache",
    "node_modules",
    ".pnpm-store",
    "dist",
    ".DS_Store",
}

SKIP_SUFFIXES = {".pyc", ".pyo", ".tsbuildinfo"}

EXCLUDED_API_REL = {
    "src/gss_api/routers/public_portal.py",
    "src/gss_api/routers/open_api.py",
    "src/gss_api/routers/webhooks.py",
    "src/gss_api/portal_auth.py",
    "src/gss_api/portal_config.py",
    "src/gss_api/order_vault.py",
    "src/gss_api/test_access.py",
    "src/gss_api/services/telegram_bot.py",
    "src/gss_api/services/reference_pricing.py",
    "src/gss_api/services/webhooks.py",
}

EXCLUDED_WEB_REL = {
    "src/portal",
    "src/AdminShell.tsx",
    "src/components/PortalSitePanel.tsx",
    "src/components/DeveloperApiPanel.tsx",
    "src/components/ReferencePricingPanel.tsx",
    "src/components/OpsOverviewPanel.tsx",
    "src/components/WebhookSettings.tsx",
    "src/components/BatchPreflightPanel.tsx",
    "src/components/ServerLedgerPanel.tsx",
    "src/components/OrderManualVerdictModal.tsx",
    "src/api/developer.ts",
    "src/api/webhooks.ts",
    "src/utils/batchSessions.ts",
}

WHITELIST_SCRIPTS = (
    "sanitize_har.py",
    "har_extract_stripe_events.py",
    "fingerprint_probe.js",
    "setup_fixed_us_billing.py",
    "release_check.py",
    "socks_bridge.py",
)

WHITELIST_DOCS = (
    "adr",
    "architecture.md",
    "directory-map.md",
    "compliance.md",
    "checkout-protocol-architecture.md",
    "plus-har-protocol.md",
    "order-session-lifecycle.md",
    "fixed-us-billing.md",
    "checkout-first-error-diagnostics.md",
)

EXCLUDED_TESTS = {
    "integration/test_access_origin.py",
    "unit/test_public_portal.py",
    "unit/test_developer_api_and_vault.py",
    "unit/test_telegram_bot.py",
    "unit/test_reference_pricing.py",
    "unit/test_phase3_sse_webhook.py",
    "unit/test_captcha.py",
}


def _should_skip(path: Path) -> bool:
    if path.name in SKIP_NAMES:
        return True
    if path.suffix in SKIP_SUFFIXES:
        return True
    return False


def _copy_tree(src: Path, dst: Path, *, exclude_rel: set[str] | None = None) -> None:
    exclude_rel = exclude_rel or set()
    for item in sorted(src.rglob("*")):
        rel = item.relative_to(src)
        rel_posix = rel.as_posix()
        if any(_should_skip(part_path) for part_path in [item, *item.parents]):
            # Only test components under src
            if any(p in SKIP_NAMES for p in rel.parts) or item.suffix in SKIP_SUFFIXES:
                continue
        if any(rel_posix == ex or rel_posix.startswith(ex + "/") for ex in exclude_rel):
            continue
        target = dst / rel
        if item.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        elif item.is_file():
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(item, target)


def _replace_exact(path: Path, old: str, new: str, *, label: str = "") -> None:
    text = path.read_text(encoding="utf-8")
    if old not in text:
        raise RuntimeError(f"Patch mismatch in {path.name} ({label or 'exact'}): target block not found")
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def _replace_all(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace(old, new), encoding="utf-8")


def _patch_core(out: Path) -> None:
    # 1. Pure detection-only captcha module (no third-party solver calls)
    (out / "packages/core/src/gss_core/captcha.py").write_text(
        '''"""Read-only detection for Stripe's intent_confirmation_challenge.

Pure-protocol mode never invokes third-party CAPTCHA solving services:
when Stripe requests ``intent_confirmation_challenge``, the attempt ends
cleanly with ``challenge_required``.
"""
from __future__ import annotations

from typing import Any, Dict, Optional

_CHALLENGE_TYPE = "intent_confirmation_challenge"


def challenge_from_intent(intent: Dict[str, Any]) -> Optional[Dict[str, str]]:
    """Extract site_key / rqdata / verification_url from a PaymentIntent next_action."""
    if not isinstance(intent, dict):
        return None
    next_action = intent.get("next_action")
    next_action = next_action if isinstance(next_action, dict) else {}
    sdk = next_action.get("use_stripe_sdk")
    sdk = sdk if isinstance(sdk, dict) else {}
    if str(sdk.get("type") or "") != _CHALLENGE_TYPE:
        return None
    stripe_js = sdk.get("stripe_js")
    stripe_js = stripe_js if isinstance(stripe_js, dict) else {}
    site_key = str(stripe_js.get("site_key") or "")
    if not site_key:
        return None
    return {
        "site_key": site_key,
        "rqdata": str(stripe_js.get("rqdata") or ""),
        "verification_url": str(stripe_js.get("verification_url") or ""),
    }
''',
        encoding="utf-8",
    )

    # 2. Remove YesCaptcha default URL in config.py
    cfg = out / "packages/core/src/gss_core/config.py"
    _replace_all(cfg, '"https://api.yescaptcha.com"', '""')

    # 3. Neutralize external solver calls in plus_har_protocol.py
    plus_har = out / "packages/core/src/gss_core/plus_har_protocol.py"
    har_text = plus_har.read_text(encoding="utf-8")
    radar_pattern = re.compile(
        r"    # ── 4\. radar token \+ confirmation token ────────────────────────\n"
        r"    def _radar_token\(self\) -> str:.*?\n"
        r"    def _solver_proxy\(self\) -> str:.*?\n\n"
        r"(    def _confirmation_token\(self\) -> str:)",
        re.DOTALL,
    )
    if not radar_pattern.search(har_text):
        raise RuntimeError("Patch mismatch in plus_har_protocol.py (_radar_token block)")
    har_text = radar_pattern.sub(
        "    # ── 4. radar token + confirmation token ────────────────────────\n"
        "    def _radar_token(self) -> str:\n"
        "        if self.explicit_hcaptcha:\n"
        "            return self.explicit_hcaptcha\n"
        "        return self._radar_cached or \"\"\n\n"
        r"\1",
        har_text,
        count=1,
    )
    plus_har.write_text(har_text, encoding="utf-8")

    # 4. Neutralize external solver call in plus_protocol.py
    plus_legacy = out / "packages/core/src/gss_core/plus_protocol.py"
    legacy_text = plus_legacy.read_text(encoding="utf-8")
    solver_init_pat = re.compile(
        r"        import os as _os\n"
        r"        self\.solver_url = _os\.environ\.get\(\"GSS_LLM_SOLVER_URL\".*?\"127\.0\.0\.1\"\)\n",
        re.DOTALL,
    )
    if not solver_init_pat.search(legacy_text):
        raise RuntimeError("Patch mismatch in plus_protocol.py (solver_url init)")
    legacy_text = solver_init_pat.sub('        self.solver_url = ""\n', legacy_text, count=1)

    hcap_method_pat = re.compile(
        r"    def _hcaptcha_token\(self\) -> str:.*?\n\n(    def _confirm_with_ctoken)",
        re.DOTALL,
    )
    if not hcap_method_pat.search(legacy_text):
        raise RuntimeError("Patch mismatch in plus_protocol.py (_hcaptcha_token)")
    legacy_text = hcap_method_pat.sub(
        '    def _hcaptcha_token(self) -> str:\n        """纯协议模式不调用外部打码服务。"""\n        return ""\n\n\\1',
        legacy_text,
        count=1,
    )
    plus_legacy.write_text(legacy_text, encoding="utf-8")

    # 5. Neutralize external solver URLs in stripe_protocol.py
    stripe_proto = out / "packages/core/src/gss_core/stripe_protocol.py"
    _replace_all(stripe_proto, 'captcha_url: str = "https://api.yescaptcha.com"', 'captcha_url: str = ""')
    _replace_exact(
        stripe_proto,
        '        # 步骤开关。默认全关 = 与 scripts/run_cards.py 完全一致的精简链路：',
        '        # 步骤开关。默认全关 = 精简纯协议链路：',
        label="stripe_protocol run_cards comment",
    )
    _replace_exact(
        stripe_proto,
        '        # LLM 打码求解服务（tools/llm-solver/server.py）。\n'
        '        # 给定时，命中 intent_confirmation_challenge 就去解，解出 token 继续 verify。\n'
        '        self.challenge_solver_url = os.environ.get("GSS_LLM_SOLVER_URL", "").rstrip("/")',
        '        # 纯协议模式不调用外部挑战求解服务\n'
        '        self.challenge_solver_url = ""',
        label="stripe_protocol challenge_solver_url",
    )

    # 6. PaymentAdapter: never invoke external CAPTCHA solver
    pay_adapter = out / "services/payment/src/gss_payment/adapter.py"
    pay_text = pay_adapter.read_text(encoding="utf-8")
    solve_pat = re.compile(
        r"    def _solve_intent_challenge\(self, client: ChatGPTClient, confirmed: dict,\n"
        r"                                context: dict, req: PaymentRequest\):.*?"
        r"(?=\n    def |\ndef |\nclass |\Z)",
        re.DOTALL,
    )
    if not solve_pat.search(pay_text):
        raise RuntimeError("Patch mismatch in services/payment/src/gss_payment/adapter.py")
    pay_text = solve_pat.sub(
        '    def _solve_intent_challenge(self, client: ChatGPTClient, confirmed: dict,\n'
        '                                context: dict, req: PaymentRequest):\n'
        '        """Pure-protocol mode never solves CAPTCHAs externally; report challenge_required."""\n'
        '        del client, confirmed, context, req\n'
        '        return None\n',
        pay_text,
        count=1,
    )
    pay_adapter.write_text(pay_text, encoding="utf-8")


def _patch_api(out: Path) -> None:
    api_dir = out / "services/api/src/gss_api"

    # 1. Replace main.py with clean protocol-only FastAPI app
    (api_dir / "main.py").write_text(
        '''"""FastAPI 协议服务入口（默认只监听 127.0.0.1 回环地址）。"""

from __future__ import annotations

from contextlib import asynccontextmanager
import logging
import os
from urllib.parse import unquote, urlsplit

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from gss_core import install_logging_filter
from gss_core.config import load_settings, missing_upstreams, use_fake_adapters
from gss_core.proxies import GatewayStore, configured_proxy

from .persistence import init_db
from .store import store
from .routers import (
    account,
    events,
    fixed_billing as fixed_billing_router,
    locks,
    orders,
    promo,
    protocol_cards,
    proxies,
    quick_pay,
    runtime_flags as runtime_flags_router,
    saved_cards,
    system as system_router,
)

__version__ = "0.2.0-oss"


def _ensure_info_logging() -> None:
    gss = logging.getLogger("gss")
    gss.setLevel(logging.INFO)
    if not gss.handlers:
        handler = logging.StreamHandler()
        handler.setLevel(logging.INFO)
        handler.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
        gss.addHandler(handler)
    gss.propagate = False


def _env_on(name: str) -> bool:
    return os.environ.get(name, "").strip().lower() in {"1", "true", "yes", "on"}


def _check_pinned_proxy_sid() -> bool:
    """Warn when order traffic is not pinned to one proxy SID."""
    sid = os.environ.get("GSS_PROXY_SID", "").strip()
    if not sid:
        logging.getLogger("gss").warning(
            "GSS_PROXY_SID is not set; checkout_proxy_for may generate a random SID"
        )
        if _env_on("GSS_REQUIRE_PINNED_PROXY"):
            raise RuntimeError("GSS_PROXY_SID is required for pinned order traffic")
        return False
    proxy = configured_proxy("checkout") or ""
    username = unquote(urlsplit(proxy).username or "") if proxy else ""
    if proxy and f"sid-{sid}" not in username:
        logging.getLogger("gss").warning(
            "GSS_PROXY_SID does not match the configured checkout proxy SID"
        )
    return True


def create_app() -> FastAPI:
    install_logging_filter()
    _ensure_info_logging()
    install_logging_filter(logging.getLogger("gss"))
    settings = load_settings()
    proxy_sid_pinned = _check_pinned_proxy_sid()
    db = init_db()
    store.attach_db(db)
    from .locks import recover_incomplete_jobs
    from .services import order_flow, reconciler
    recover_incomplete_jobs()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        order_flow.reset_shutdown()
        reconciler.start()
        try:
            yield
        finally:
            await reconciler.stop()
            await order_flow.drain_quick_pay(keep_draining=False)

    app = FastAPI(
        title="gpt-subscribe-protocol API",
        version=__version__,
        description="开源 ChatGPT 订阅纯协议客户端与本地调试工作台 API。",
        lifespan=lifespan,
    )

    @app.exception_handler(RequestValidationError)
    async def _private_order_input(request: Request, exc: RequestValidationError):
        # Malformed financial inputs may contain card or session details; never echo them back.
        path = request.url.path.rstrip("/")
        private_create = (
            path == "/api/orders"
            or path.startswith("/api/orders/")
            or path in {
                "/api/payments/quick-pay",
                "/api/payments/preflight",
                "/api/payments/preflight/batch",
                "/api/account/subscription-detail",
                "/api/account/stripe-portal",
                "/api/account/cancel-auto-renew",
                "/api/promo/eligibility",
            }
        )
        if request.method == "POST" and private_create:
            return JSONResponse(
                status_code=422,
                content={"detail": {"code": "INVALID_ORDER_INPUT", "message": "订单请求字段无效，未提交。"}},
            )
        return await request_validation_exception_handler(request, exc)

    app.include_router(orders.router)
    app.include_router(quick_pay.router)
    app.include_router(locks.router)
    app.include_router(saved_cards.router)
    app.include_router(protocol_cards.router)
    app.include_router(promo.router)
    app.include_router(events.router)
    app.state.gateway_store = GatewayStore()
    app.include_router(account.router)
    app.include_router(proxies.router)
    app.include_router(fixed_billing_router.router)
    app.include_router(runtime_flags_router.router)
    app.include_router(system_router.router)

    @app.get("/api/health", tags=["health"])
    async def health() -> dict:
        return {
            "status": "ok",
            "version": __version__,
            "promo_enabled": settings.enable_promo_mode,
            "fake_adapters": use_fake_adapters(),
            "missing_upstreams": missing_upstreams(settings),
            "proxy_sid_pinned": proxy_sid_pinned,
            "queue": order_flow.queue_stats(),
            "reconciler": reconciler.status(),
        }

    return app


app = create_app()
''',
        encoding="utf-8",
    )

    # 2. Add POST /api/account/cancel-auto-renew to routers/account.py
    account_py = api_dir / "routers/account.py"
    account_text = account_py.read_text(encoding="utf-8")
    account_addition = '''

from typing import Any, Dict
from pydantic import BaseModel, ConfigDict, Field
from ..auto_renew import cancel_account_auto_renew


class CancelAutoRenewRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    session: str = Field(min_length=1, max_length=32768, repr=False)
    plan: str = Field(default="", max_length=32)
    account_id: str = Field(default="", alias="accountId", max_length=128)


@router.post("/account/cancel-auto-renew")
async def cancel_auto_renew(payload: CancelAutoRenewRequest) -> Dict[str, Any]:
    try:
        return await asyncio.to_thread(
            cancel_account_auto_renew,
            payload.session,
            plan=payload.plan,
            account_id=payload.account_id,
        )
    except DomainError as exc:
        raise _http(exc) from None
'''
    account_py.write_text(account_text + account_addition, encoding="utf-8")

    # 3. Decouple routers/orders.py from order_vault, webhooks, and YesCaptcha URL
    orders_py = api_dir / "routers/orders.py"
    _replace_exact(
        orders_py,
        "from .. import locks, order_vault, purchase_claims\nfrom ..services import webhooks\n",
        "from .. import locks, purchase_claims\n",
        label="orders.py imports",
    )
    orders_text = orders_py.read_text(encoding="utf-8")

    # Make _notify_direct_order a clean no-op
    notify_pat = re.compile(
        r"def _notify_direct_order\(.*?\n    webhooks\.dispatch_event\(event, payload\)\n",
        re.DOTALL,
    )
    if not notify_pat.search(orders_text):
        raise RuntimeError("Patch mismatch in orders.py (_notify_direct_order)")
    orders_text = notify_pat.sub(
        "def _notify_direct_order(\n"
        "    order_id: str,\n"
        "    event: str,\n"
        "    *,\n"
        "    source: str = \"orders_step\",\n"
        "    message: str = \"\",\n"
        "    extra: Optional[Dict[str, Any]] = None,\n"
        "    force: bool = False,\n"
        ") -> None:\n"
        "    del order_id, event, source, message, extra, force\n",
        orders_text,
        count=1,
    )
    orders_py.write_text(orders_text, encoding="utf-8")

    _replace_exact(
        orders_py,
        "    vault_active = (\n"
        "        not row.get(\"vault_purged_at\")\n"
        "        and not order_vault.is_expired_iso(row.get(\"vault_expires_at\"))\n"
        "    )",
        "    vault_active = False",
        label="orders.py vault_active",
    )

    # Remove the 3 /orders/{order_id}/vault* endpoints
    orders_text = orders_py.read_text(encoding="utf-8")
    vault_routes_pat = re.compile(
        r'@router\.get\("/orders/\{order_id\}/vault".*?(?=@router\.post\(\n    "/orders",)',
        re.DOTALL,
    )
    if not vault_routes_pat.search(orders_text):
        raise RuntimeError("Patch mismatch in orders.py (vault endpoints)")
    orders_text = vault_routes_pat.sub("", orders_text, count=1)
    orders_py.write_text(orders_text, encoding="utf-8")

    _replace_exact(
        orders_py,
        "        order_vault.capture_order_credentials(order.id, session=snapshot)\n",
        "",
        label="orders.py capture_order_credentials snapshot",
    )
    _replace_exact(
        orders_py,
        '    """协议链路的可选环节。全部默认关闭 = 与 scripts/run_cards.py 一致的批量模式。"""',
        '    """协议链路的可选环节。全部默认关闭 = 精简纯协议链路。"""',
        label="orders.py run_cards docstring",
    )
    _replace_exact(
        orders_py,
        '    captcha_url = getattr(settings, "captcha_api_url", "https://api.yescaptcha.com")',
        '    captcha_url = ""',
        label="orders.py captcha_url",
    )
    _replace_exact(
        orders_py,
        "    if payload.card is not None:\n"
        "        order_vault.capture_order_credentials(\n"
        "            order_id,\n"
        "            session=session_raw,\n"
        "            card=payload.card,\n"
        "            billing=billing,\n"
        "        )\n",
        "",
        label="orders.py capture_order_credentials card",
    )

    # 4. Decouple routers/protocol_cards.py from order_vault
    pc_py = api_dir / "routers/protocol_cards.py"
    _replace_exact(
        pc_py,
        "from .. import locks, order_vault\n",
        "from .. import locks\n",
        label="protocol_cards.py imports",
    )
    _replace_exact(
        pc_py,
        "        order_vault.capture_order_credentials(\n"
        "            order.id,\n"
        "            session=secrets.session if secrets else None,\n"
        "            card=payload.card,\n"
        "            billing=billing,\n"
        "        )\n",
        "",
        label="protocol_cards.py capture_order_credentials",
    )

    # 5. Decouple services/order_flow.py from order_vault, webhooks, reference_pricing
    of_py = api_dir / "services/order_flow.py"
    _replace_exact(
        of_py,
        "from .. import locks, order_vault\n",
        "from .. import locks\n",
        label="order_flow.py order_vault import",
    )
    _replace_exact(
        of_py,
        "from . import webhooks\n",
        "",
        label="order_flow.py webhooks import",
    )
    of_text = of_py.read_text(encoding="utf-8")
    notify_wh_pat = re.compile(
        r"def _infer_job_source\(.*?\ndef _notify_webhook\(.*?\n    \}\)\n",
        re.DOTALL,
    )
    if not notify_wh_pat.search(of_text):
        raise RuntimeError("Patch mismatch in order_flow.py (_notify_webhook)")
    of_text = notify_wh_pat.sub(
        "def _notify_webhook(job: QuickPayJob, event_name: Optional[str] = None) -> None:\n"
        "    del job, event_name\n",
        of_text,
        count=1,
    )
    of_py.write_text(of_text, encoding="utf-8")

    _replace_exact(
        of_py,
        "        with webhooks.suppress_direct_order_alerts():\n"
        "            return await _execute_quick_pay_body(job, payload, idempotency_key, run_started, stage_started)\n",
        "        return await _execute_quick_pay_body(job, payload, idempotency_key, run_started, stage_started)\n",
        label="order_flow.py suppress_direct_order_alerts",
    )
    of_text = of_py.read_text(encoding="utf-8")
    vault_ref_pat = re.compile(
        r"            # Encrypt & persist complete session \+ virtual card into 30-day after-sales vault\..*?"
        r"(?=            _set_stage\(job, \"checkout_created\")",
        re.DOTALL,
    )
    if not vault_ref_pat.search(of_text):
        raise RuntimeError("Patch mismatch in order_flow.py (vault + reference_pricing block)")
    of_text = vault_ref_pat.sub("", of_text, count=1)

    post_vault_pat = re.compile(
        r"            # Refresh encrypted vault session if checkout upgraded/rotated tokens\.\n"
        r"            try:\n"
        r"                _post_secrets = orders\.vault\.get\(order\.id\)\n"
        r"                if _post_secrets and _post_secrets\.session:\n"
        r"                    order_vault\.capture_order_credentials\(order\.id, session=_post_secrets\.session\)\n"
        r"            except Exception:  # noqa: BLE001\n"
        r"                pass\n",
        re.DOTALL,
    )
    if not post_vault_pat.search(of_text):
        raise RuntimeError("Patch mismatch in order_flow.py (post vault refresh)")
    of_text = post_vault_pat.sub("", of_text, count=1)
    of_py.write_text(of_text, encoding="utf-8")

    # 6. Decouple services/reconciler.py from webhooks & order_vault purge
    rec_py = api_dir / "services/reconciler.py"
    _replace_exact(rec_py, "from . import order_flow, webhooks\n", "from . import order_flow\n", label="reconciler imports")
    rec_text = rec_py.read_text(encoding="utf-8")
    rec_purge_pat = re.compile(
        r"    now_mono = time\.monotonic\(\)\n"
        r"    if now_mono - _last_vault_purge_mono >= 600\.0:.*?"
        r"            logger\.warning\(\"order_vault_purge_error type=%s\", type\(exc\)\.__name__\)\n",
        re.DOTALL,
    )
    if not rec_purge_pat.search(rec_text):
        raise RuntimeError("Patch mismatch in reconciler.py (vault purge)")
    rec_text = rec_purge_pat.sub("", rec_text, count=1)
    rec_py.write_text(rec_text, encoding="utf-8")

    # 7. Decouple services/diagnostics.py from webhooks
    diag_py = api_dir / "services/diagnostics.py"
    _replace_exact(diag_py, "from . import order_flow, reconciler, webhooks\n", "from . import order_flow, reconciler\n", label="diagnostics imports")
    _replace_exact(
        diag_py,
        "    wh_stats = webhooks.manager.health_summary()\n"
        "    active_ch = wh_stats.get(\"active_channels\") or []\n"
        "    if active_ch:\n"
        "        ch_label = \" + \".join(\"Telegram\" if c == \"telegram\" else \"Webhook\" for c in active_ch)\n"
        "        alert_desc = f\"告警通知已启用（{ch_label}）\"\n"
        "    else:\n"
        "        alert_desc = \"告警通知未启用\"\n"
        "    checks.append(SystemCheckOut(\n"
        "        key=\"background_services\",\n"
        "        label=\"后台调度 / 对账 / 告警\",\n"
        "        status=\"warn\" if q_stats[\"draining\"] else \"pass\",\n"
        "        code=\"draining\" if q_stats[\"draining\"] else \"ok\",\n"
        "        message=(\n"
        "            f\"并发 {q_stats['running']}/{q_stats['max_concurrency']}（排队 {q_stats['queued']}）· \"\n"
        "            f\"对账器{'运行中' if rec_stats['running'] else '未运行'} · \"\n"
        "            f\"{alert_desc}。\"\n"
        "        ),\n"
        "    ))",
        "    checks.append(SystemCheckOut(\n"
        "        key=\"background_services\",\n"
        "        label=\"后台调度与对账\",\n"
        "        status=\"warn\" if q_stats[\"draining\"] else \"pass\",\n"
        "        code=\"draining\" if q_stats[\"draining\"] else \"ok\",\n"
        "        message=(\n"
        "            f\"并发 {q_stats['running']}/{q_stats['max_concurrency']}（排队 {q_stats['queued']}）· \"\n"
        "            f\"只读对账器{'运行中' if rec_stats['running'] else '未运行'}。\"\n"
        "        ),\n"
        "    ))",
        label="diagnostics webhooks block",
    )


    # 8. Strip unused Webhook/Telegram schemas in schemas.py
    schemas_py = api_dir / "schemas.py"
    schemas_text = schemas_py.read_text(encoding="utf-8")
    wh_schema_pat = re.compile(
        r"\nclass WebhookConfigIn\(BaseModel\):.*?(?=\nclass BatchPreflightItemIn\(BaseModel\):)",
        re.DOTALL,
    )
    if wh_schema_pat.search(schemas_text):
        schemas_py.write_text(wh_schema_pat.sub("\n", schemas_text, count=1), encoding="utf-8")


def _patch_web(out: Path) -> None:
    web = out / "apps/web"

    # 1. Clean index.html (no /admin split)
    (web / "index.html").write_text(
        '''<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#f7f9fc" />
    <meta name="color-scheme" content="light dark" />
    <title>GPT 协议充值调试台</title>
    <script>
      (function () {
        try {
          var pref = localStorage.getItem("mantine-color-scheme-value");
          var isDark =
            pref === "dark" ||
            (pref === "auto" &&
              window.matchMedia &&
              window.matchMedia("(prefers-color-scheme: dark)").matches);
          if (isDark) {
            var root = document.documentElement;
            root.setAttribute("data-mantine-color-scheme", "dark");
            root.style.colorScheme = "dark";
            root.style.backgroundColor = "#141517";
            var meta = document.querySelector('meta[name="theme-color"]');
            if (meta) meta.setAttribute("content", "#141517");
          }
        } catch (_) {}
      })();
    </script>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
''',
        encoding="utf-8",
    )

    # 2. Clean main.tsx (direct protocol studio at /)
    (web / "src/main.tsx").write_text(
        '''import "@mantine/core/styles.css";
import "./styles.css";

import { MantineProvider } from "@mantine/core";
import React from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { theme } from "./theme";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="light">
      <App />
    </MantineProvider>
  </React.StrictMode>,
);
''',
        encoding="utf-8",
    )

    # 3. Clean api/adminOps.ts (only health + direct cancel-auto-renew)
    (web / "src/api/adminOps.ts").write_text(
        '''import { requestJson } from "./http";
import type { ReconcilerStatus } from "./ledger";
import type { QueueStats } from "./quickPay";

export type HealthSnapshot = {
  status: string;
  version: string;
  promo_enabled: boolean;
  fake_adapters: boolean;
  missing_upstreams: string[];
  proxy_sid_pinned: boolean;
  queue: QueueStats;
  reconciler: ReconcilerStatus;
};

export type CancelAutoRenewResult = {
  canceled: boolean;
  already_canceled?: boolean;
  message?: string;
  plan?: string;
};

export async function getHealth(signal?: AbortSignal): Promise<HealthSnapshot> {
  return requestJson<HealthSnapshot>("/api/health", {
    cache: "no-store",
    signal,
    timeoutMs: 12_000,
  });
}

export async function cancelAccountAutoRenew(input: {
  session: string;
  plan?: string;
  accountId?: string;
}): Promise<CancelAutoRenewResult> {
  return requestJson<CancelAutoRenewResult>("/api/account/cancel-auto-renew", {
    method: "POST",
    body: {
      session: input.session,
      plan: input.plan ?? "",
      accountId: input.accountId ?? "",
    },
    timeoutMs: 45_000,
    includeErrorCode: true,
    fallbackError: "关闭自动续费失败",
  });
}
''',
        encoding="utf-8",
    )

    # 4. Clean protocol-only App.tsx (no portal, ops overview, developer API, pricing, webhooks, batch, login)
    (web / "src/App.tsx").write_text(
        '''import {
  ActionIcon,
  AppShell,
  Badge,
  Burger,
  Center,
  Divider,
  Group,
  Loader,
  Modal,
  NavLink,
  ScrollArea,
  Stack,
  Text,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
} from "@mantine/core";
import {
  IconActivity,
  IconAdjustments,
  IconBolt,
  IconCode,
  IconHelpCircle,
  IconLockOpen,
  IconMapPin,
  IconMoon,
  IconNetwork,
  IconSun,
  IconUserCircle,
} from "@tabler/icons-react";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";

import { getHealth, type HealthSnapshot } from "./api/adminOps";
import type { Order } from "./api/client";
import { recordOrder } from "./api/history";
import { getPaymentLocks } from "./api/ledger";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { QuickPay } from "./pages/QuickPay";

const OrderNew = lazy(() =>
  import("./pages/OrderNew").then((m) => ({ default: m.OrderNew })),
);
const AccountInspectorPanel = lazy(() =>
  import("./components/AccountDetailModal").then((m) => ({ default: m.AccountInspectorPanel })),
);
const LocksPanel = lazy(() =>
  import("./components/LocksPanel").then((m) => ({ default: m.LocksPanel })),
);
const ProxySettings = lazy(() =>
  import("./components/ProxySettings").then((m) => ({ default: m.ProxySettings })),
);
const FixedBillingSettings = lazy(() =>
  import("./components/FixedBillingSettings").then((m) => ({ default: m.FixedBillingSettings })),
);
const RuntimeFlagsPanel = lazy(() =>
  import("./components/RuntimeFlagsPanel").then((m) => ({ default: m.RuntimeFlagsPanel })),
);
const SystemDiagnosticsPanel = lazy(() =>
  import("./components/SystemDiagnosticsModal").then((m) => ({ default: m.SystemDiagnosticsPanel })),
);

type NavTab =
  | "quick"
  | "order"
  | "account"
  | "locks"
  | "proxy"
  | "billing"
  | "flags"
  | "diagnostics";

const VALID_TABS = new Set<string>([
  "quick",
  "order",
  "account",
  "locks",
  "proxy",
  "billing",
  "flags",
  "diagnostics",
]);

type NavItemDef = {
  id: NavTab;
  label: string;
  icon: ReactNode;
};

type NavGroupDef = {
  title: string;
  items: NavItemDef[];
};

const NAV_GROUPS: NavGroupDef[] = [
  {
    title: "协议调试",
    items: [
      { id: "quick", label: "一键充值", icon: <IconBolt size={16} stroke={1.8} /> },
      { id: "order", label: "分步调试", icon: <IconCode size={16} stroke={1.8} /> },
      { id: "account", label: "账号查询", icon: <IconUserCircle size={16} stroke={1.8} /> },
      { id: "locks", label: "防重与对账", icon: <IconLockOpen size={16} stroke={1.8} /> },
    ],
  },
  {
    title: "环境配置",
    items: [
      { id: "proxy", label: "代理网关", icon: <IconNetwork size={16} stroke={1.8} /> },
      { id: "billing", label: "固定账单", icon: <IconMapPin size={16} stroke={1.8} /> },
      { id: "flags", label: "策略开关", icon: <IconAdjustments size={16} stroke={1.8} /> },
      { id: "diagnostics", label: "环境自检", icon: <IconActivity size={16} stroke={1.8} /> },
    ],
  },
];

const TAB_LABEL_MAP: Record<NavTab, string> = NAV_GROUPS.reduce(
  (acc, group) => {
    for (const item of group.items) {
      acc[item.id] = item.label;
    }
    return acc;
  },
  {} as Record<NavTab, string>,
);

function readTabFromUrl(): NavTab {
  try {
    const tab = new URLSearchParams(window.location.search).get("tab") || "";
    return VALID_TABS.has(tab) ? (tab as NavTab) : "quick";
  } catch {
    return "quick";
  }
}

function writeTabToUrl(tab: NavTab) {
  try {
    const url = new URL(window.location.href);
    if (tab === "quick") {
      url.searchParams.delete("tab");
    } else {
      url.searchParams.set("tab", tab);
    }
    const nextHref = `${url.pathname}${url.search}${url.hash}`;
    const currHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextHref !== currHref) {
      window.history.pushState({ tab }, "", nextHref);
    }
  } catch {
    // ignore history API failures in restricted environments
  }
}

const helpItems = [
  {
    title: "首次使用需要先配置什么？",
    body: "先在「环境配置 → 固定账单」填写已核验的美国账单地址，并在「代理网关」配置住宅出口；如果要零风险体验界面流程，可使用 GSS_USE_FAKE=true 启动离线模拟模式。",
  },
  {
    title: "一键充值与分步调试有什么区别？",
    body: "「一键充值」自动串联 建单 → 税费重算 → 支付确认 → 订阅核验 → 可选自动关续费；「分步调试」适合逐阶段观察请求与响应，并支持切换 Stripe Elements 输入框模式与 Team 托管结账。",
  },
  {
    title: "遇到 unknown 或活跃防重锁怎么办？",
    body: "一旦提交扣款确认，系统绝不自动重放扣款。请到「防重与对账」触发只读对账，或在核实未扣款后手动解锁。",
  },
];

function PanelFallback() {
  return (
    <Center py="xl">
      <Loader size="sm" />
    </Center>
  );
}

export function App() {
  const [view, setView] = useState<NavTab>(() => readTabFromUrl());
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>(() => {
    const initial = readTabFromUrl();
    return { quick: true, [initial]: true };
  });
  const [navOpened, setNavOpened] = useState(false);
  const [helpOpened, setHelpOpened] = useState(false);
  const [heldLocks, setHeldLocks] = useState(0);
  const [lockRevision, setLockRevision] = useState(0);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);

  const scheme = useComputedColorScheme("light");
  const { toggleColorScheme } = useMantineColorScheme();
  const record = useCallback((order: Order) => {
    recordOrder(order);
  }, []);

  useEffect(() => {
    const label = TAB_LABEL_MAP[view] || "一键充值";
    document.title = `${label} · GPT 协议充值调试台`;
  }, [view]);

  useEffect(() => {
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", scheme === "dark" ? "#101922" : "#f3f8fc");
    }
    const schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) {
      schemeMeta.setAttribute("content", scheme);
    }
    document.documentElement.style.colorScheme = scheme;
  }, [scheme]);

  useEffect(() => {
    const onPopState = () => {
      const next = readTabFromUrl();
      setView(next);
      setVisitedTabs((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const refreshHeaderTelemetry = useCallback(async (signal?: AbortSignal) => {
    try {
      const [locksRes, healthRes] = await Promise.all([
        getPaymentLocks({ state: "held", limit: 1 }, signal),
        getHealth(signal),
      ]);
      if (signal?.aborted) return;
      setHeldLocks(locksRes.counts?.held ?? 0);
      setHealth(healthRes);
    } catch {
      // ignore transient telemetry errors in header
    }
  }, []);

  const notifyLocksChanged = useCallback(() => {
    setLockRevision((rev) => rev + 1);
    void refreshHeaderTelemetry();
  }, [refreshHeaderTelemetry]);

  useEffect(() => {
    let activeController: AbortController | null = null;
    const poll = () => {
      if (document.visibilityState !== "visible") return;
      activeController?.abort();
      activeController = new AbortController();
      void refreshHeaderTelemetry(activeController.signal);
    };
    poll();
    const timer = window.setInterval(poll, 25_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      activeController?.abort();
    };
  }, [refreshHeaderTelemetry]);

  const navigate = useCallback((next: string) => {
    const target: NavTab = VALID_TABS.has(next) ? (next as NavTab) : "quick";
    setView(target);
    setVisitedTabs((prev) => (prev[target] ? prev : { ...prev, [target]: true }));
    setNavOpened(false);
    writeTabToUrl(target);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return (
    <AppShell
      className="studio-app"
      header={{ height: 56 }}
      navbar={{ width: 176, breakpoint: "md", collapsed: { mobile: !navOpened } }}
      padding={0}
    >
      <AppShell.Header className="admin-header">
        <div className="admin-header-inner">
          <Group gap="sm" wrap="nowrap">
            <Burger
              opened={navOpened}
              onClick={() => setNavOpened((o) => !o)}
              hiddenFrom="md"
              size="sm"
              aria-label="切换侧边导航"
            />
            <h1 className="studio-identity">
              <button
                type="button"
                className="studio-brand"
                onClick={() => navigate("quick")}
                aria-label="GPT 协议充值调试台首页"
              >
                <span className="brand-mark"><IconBolt size={20} aria-hidden="true" /></span>
                <span>GPT 协议调试台</span>
              </button>
            </h1>
          </Group>

          <Group gap="xs" wrap="nowrap" className="header-tools">
            {health && (
              <Group gap={6} visibleFrom="sm" wrap="nowrap">
                <Badge
                  size="sm"
                  variant="light"
                  color={health.queue.draining ? "orange" : health.fake_adapters ? "yellow" : "green"}
                  style={{ cursor: "pointer" }}
                  onClick={() => navigate("diagnostics")}
                >
                  {health.queue.draining
                    ? "排空中"
                    : health.fake_adapters
                      ? "离线模拟"
                      : "协议就绪"}
                </Badge>
                <Badge
                  size="sm"
                  variant="light"
                  color="blue"
                  style={{ cursor: "pointer" }}
                  onClick={() => navigate("quick")}
                >
                  队列 {health.queue.running}/{health.queue.max_concurrency}
                  {health.queue.queued > 0 ? ` · 排队 ${health.queue.queued}` : ""}
                </Badge>
              </Group>
            )}

            {heldLocks > 0 && (
              <Badge
                size="sm"
                color="red"
                variant="filled"
                style={{ cursor: "pointer" }}
                onClick={() => navigate("locks")}
              >
                活跃锁 {heldLocks}
              </Badge>
            )}

            <Tooltip label="使用说明">
              <ActionIcon
                variant="default"
                className="theme-toggle"
                onClick={() => setHelpOpened(true)}
                aria-label="打开使用说明"
              >
                <IconHelpCircle size={17} />
              </ActionIcon>
            </Tooltip>

            <Tooltip label={scheme === "dark" ? "浅色模式" : "深色模式"}>
              <ActionIcon
                variant="default"
                className="theme-toggle"
                onClick={toggleColorScheme}
                aria-label="切换主题"
              >
                {scheme === "dark" ? <IconSun size={17} /> : <IconMoon size={17} />}
              </ActionIcon>
            </Tooltip>
          </Group>
        </div>
      </AppShell.Header>

      <AppShell.Navbar className="admin-navbar" p={8}>
        <AppShell.Section grow component={ScrollArea} scrollbarSize={4}>
          <div className="admin-nav-groups">
            {NAV_GROUPS.map((group) => (
              <div key={group.title} className="admin-nav-group">
                <div className="admin-nav-group-label">{group.title}</div>
                <Stack gap={2}>
                  {group.items.map((item) => (
                    <NavLink
                      key={item.id}
                      label={item.label}
                      leftSection={item.icon}
                      rightSection={
                        item.id === "locks" && heldLocks > 0 ? (
                          <Badge size="xs" color="red" variant="filled">{heldLocks}</Badge>
                        ) : undefined
                      }
                      active={view === item.id}
                      onClick={() => navigate(item.id)}
                      className="admin-nav-item"
                    />
                  ))}
                </Stack>
              </div>
            ))}
          </div>
        </AppShell.Section>

        <AppShell.Section pt={8}>
          <Divider mb={8} color="var(--studio-line)" />
          <Group justify="space-between" px={8} pb={2} gap={4} wrap="nowrap">
            <Text fz={11} c="dimmed" truncate>纯协议开源版</Text>
            <Text fz={11} c="dimmed">v{health?.version || "0.2.0"}</Text>
          </Group>
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main className="admin-main">
        <div className="admin-content">
          <ErrorBoundary title="协议调试台发生异常">
            <div style={{ display: view === "quick" ? "block" : "none" }}>
              <ErrorBoundary title="一键充值面板加载失败">
                <QuickPay lockRevision={lockRevision} onLocksChanged={notifyLocksChanged} />
              </ErrorBoundary>
            </div>

            {visitedTabs.order && (
              <div style={{ display: view === "order" ? "block" : "none" }}>
                <ErrorBoundary title="分步调试面板加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <OrderNew onRecord={record} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.account && (
              <div style={{ display: view === "account" ? "block" : "none" }}>
                <ErrorBoundary title="账号订阅查询加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <AccountInspectorPanel />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.locks && (
              <div style={{ display: view === "locks" ? "block" : "none" }}>
                <ErrorBoundary title="防重与对账面板加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <LocksPanel
                      active={view === "locks"}
                      onCountChange={setHeldLocks}
                      onLocksChanged={notifyLocksChanged}
                    />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.proxy && (
              <div style={{ display: view === "proxy" ? "block" : "none" }}>
                <ErrorBoundary title="代理网关加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <ProxySettings />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.billing && (
              <div style={{ display: view === "billing" ? "block" : "none" }}>
                <ErrorBoundary title="固定账单加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <FixedBillingSettings onNavigate={navigate} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.flags && (
              <div style={{ display: view === "flags" ? "block" : "none" }}>
                <ErrorBoundary title="策略开关加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <RuntimeFlagsPanel />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}

            {visitedTabs.diagnostics && (
              <div style={{ display: view === "diagnostics" ? "block" : "none" }}>
                <ErrorBoundary title="环境自检加载失败">
                  <Suspense fallback={<PanelFallback />}>
                    <SystemDiagnosticsPanel active={view === "diagnostics"} onNavigate={navigate} />
                  </Suspense>
                </ErrorBoundary>
              </div>
            )}
          </ErrorBoundary>
        </div>
      </AppShell.Main>

      <Modal
        opened={helpOpened}
        onClose={() => setHelpOpened(false)}
        title="协议调试台使用说明"
        size="md"
        radius="lg"
        padding="lg"
        centered
      >
        <Stack gap="sm">
          {helpItems.map(({ title, body }) => (
            <div key={title} className="admin-help-item">
              <div className="admin-help-item-title">{title}</div>
              <div className="admin-help-item-body">{body}</div>
            </div>
          ))}
        </Stack>
      </Modal>
    </AppShell>
  );
}
''',
        encoding="utf-8",
    )

    # 5. Strip the 30-day encrypted after-sales vault ("复制卡密") section from OrderLedgerDetailModal.tsx
    modal_path = web / "src/components/OrderLedgerDetailModal.tsx"
    modal_text = modal_path.read_text(encoding="utf-8")
    # Remove unused vault imports & hooks cleanly
    modal_text = modal_text.replace(
        "  Code,\n  CopyButton,\n  Group,\n  Modal,\n  SimpleGrid,\n",
        "  Group,\n  Modal,\n  SimpleGrid,\n",
    )
    modal_text = modal_text.replace(
        "  IconCheck,\n  IconClock,\n  IconCopy,\n  IconCreditCard,\n  IconEye,\n  IconEyeOff,\n  IconGavel,\n  IconLock,\n  IconReceipt,\n  IconShieldCheck,\n  IconTrash,\n",
        "  IconClock,\n  IconGavel,\n  IconReceipt,\n  IconShieldCheck,\n",
    )
    modal_text = modal_text.replace('import { useEffect, useState } from "react";\n\n', "")
    modal_text = modal_text.replace('import { isAbortError } from "../api/http";\n', "")
    modal_text = modal_text.replace(
        "import {\n"
        "  getOrderVaultMeta,\n"
        "  purgeOrderVault,\n"
        "  revealOrderVault,\n"
        "  type OrderLedgerItem,\n"
        "  type OrderVaultMeta,\n"
        "  type OrderVaultReveal,\n"
        '} from "../api/ledger";',
        'import type { OrderLedgerItem } from "../api/ledger";',
    )
    vault_state_pat = re.compile(
        r"  const \[vaultMeta, setVaultMeta\].*?  if \(!order\) \{\n"
        r"    return <Modal opened=\{false\} onClose=\{onClose\} title=\"订单详情\" size=\"lg\" centered />;\n"
        r"  \}\n\n"
        r"  async function handleRevealVault\(\).*?"
        r"  async function handlePurgeVault\(\).*?\n  \}\n",
        re.DOTALL,
    )
    if not vault_state_pat.search(modal_text):
        raise RuntimeError("Patch mismatch in OrderLedgerDetailModal.tsx (vault state/handlers)")
    modal_text = vault_state_pat.sub(
        '  if (!order) {\n'
        '    return <Modal opened={false} onClose={onClose} title="订单详情" size="lg" centered />;\n'
        '  }\n',
        modal_text,
        count=1,
    )
    vault_jsx_pat = re.compile(
        r"        \{/\* 5\.5 售后凭证金库.*?</section>\n\n(?=        \{/\* 6\. 审计事件时间线)",
        re.DOTALL,
    )
    if not vault_jsx_pat.search(modal_text):
        raise RuntimeError("Patch mismatch in OrderLedgerDetailModal.tsx (vault JSX)")
    modal_text = vault_jsx_pat.sub("", modal_text, count=1)
    modal_path.write_text(modal_text, encoding="utf-8")

    # 6. Clean portal table labels in SystemDiagnosticsModal.tsx
    diag_modal = web / "src/components/SystemDiagnosticsModal.tsx"
    _replace_exact(
        diag_modal,
        '  portal_users: "门户用户",\n'
        '  portal_tasks: "门户任务",\n'
        '  portal_task_ownership: "门户任务归属",\n',
        "",
        label="SystemDiagnosticsModal portal table labels",
    )

    # 6b. Clean comment in ProtocolPayPanel.tsx
    ppp = web / "src/components/ProtocolPayPanel.tsx"
    _replace_exact(
        ppp,
        "  // 协议链路的可选环节，全部默认关闭 = 与 scripts/run_cards.py 一致的批量模式",
        "  // 协议链路的可选环节，全部默认关闭 = 精简纯协议链路",
        label="ProtocolPayPanel run_cards comment",
    )

    # 7. Rename package.json name cleanly
    pkg_json = web / "package.json"
    _replace_exact(
        pkg_json,
        '"name": "gpt-subscribe-studio"',
        '"name": "gpt-subscribe-protocol-web"',
        label="apps/web/package.json name",
    )


def _patch_tests(out: Path) -> None:
    # 1. Remove verify_challenge solver test from test_protocol_user_agent.py (keep all protocol UA tests)
    ua_test = out / "tests/unit/test_protocol_user_agent.py"
    if ua_test.is_file():
        text = ua_test.read_text(encoding="utf-8")
        text = text.replace("from gss_core.captcha import verify_challenge\n", "")
        text = re.sub(
            r"def test_verify_challenge_uses_session_user_agent\(\):.*?(?=\n\ndef test_plus_har_uses_browser_sentinel_profile)",
            "",
            text,
            count=1,
            flags=re.DOTALL,
        )
        ua_test.write_text(text, encoding="utf-8")

    # 2. Drop admin login middleware test from test_fixed_us_billing.py (OSS local studio has no login wall)
    fb_test = out / "tests/unit/test_fixed_us_billing.py"
    if fb_test.is_file():
        text = fb_test.read_text(encoding="utf-8")
        text = re.sub(
            r"\n\ndef test_fixed_billing_settings_require_admin_auth\(.*\Z",
            "\n",
            text,
            count=1,
            flags=re.DOTALL,
        )
        fb_test.write_text(text, encoding="utf-8")

    # 3. Drop internal script-guard test from test_verified_payer.py (those scripts are excluded from OSS)
    vp_test = out / "tests/unit/test_verified_payer.py"
    if vp_test.is_file():
        text = vp_test.read_text(encoding="utf-8")
        text = re.sub(
            r"\n\n@pytest\.mark\.parametrize\(\"name\", \[\"plus_run\", \"plus_har_run\", \"plus_probe\"\]\).*\Z",
            "\n",
            text,
            count=1,
            flags=re.DOTALL,
        )
        vp_test.write_text(text, encoding="utf-8")


def _patch_docs(out: Path) -> None:
    # Remove Section 5 (external solver instructions) from docs/plus-har-protocol.md
    har_doc = out / "docs/plus-har-protocol.md"
    if har_doc.is_file():
        text = har_doc.read_text(encoding="utf-8")
        text = text.replace(
            "| `tools/hcaptcha-solver/server.js` | 求解器：`platform`/`meta`/`locale` 透传，产物目录 `GSS_ARTIFACT_DIR` | `POST /solve` |\n",
            "",
        )
        sec5_pat = re.compile(
            r"## 5\. hCaptcha / Radar token（求解器接入）.*?(?=## 6\. 验证)",
            re.DOTALL,
        )
        if sec5_pat.search(text):
            text = sec5_pat.sub(
                "## 5. hCaptcha / Radar 挑战处理\n\n"
                "纯协议模式**不调用**第三方打码或求解服务：`elements/sessions` 下发的 passive captcha 字段默认省略；"
                "若 `confirm` 返回 `intent_confirmation_challenge`，本单直接标记为 `challenge_required` 并终止，不做外部绕过。\n\n",
                text,
                count=1,
            )
        text = text.replace("scripts/plus_har_run.py", "scripts/protocol_cli.py")
        har_doc.write_text(text, encoding="utf-8")


def _write_deploy_and_root(out: Path) -> None:
    # Standalone deploy/server/app.py (local-first, no login wall required)
    (out / "deploy/server").mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT / "deploy/server/requirements.txt", out / "deploy/server/requirements.txt")
    (out / "deploy/server/app.py").write_text(
        '''"""纯协议 + 本地 Web 调试台统一入口（默认监听 127.0.0.1:18120）。"""
from __future__ import annotations

import os
from pathlib import Path

from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from gss_api.main import create_app

app = create_app()

_web_dir = Path(os.environ.get("GSS_WEB_DIR", Path(__file__).resolve().parents[2] / "apps" / "web" / "dist"))
if _web_dir.is_dir() and (_web_dir / "index.html").is_file():
    app.mount("/", StaticFiles(directory=str(_web_dir), html=True), name="web")
else:
    @app.get("/", include_in_schema=False)
    async def root_hint():
        return {
            "service": "gpt-subscribe-protocol",
            "docs": "/docs",
            "health": "/api/health",
            "hint": "Web 前端尚未构建，请运行: cd apps/web && npm install && npm run build",
        }
''',
        encoding="utf-8",
    )

    # Standalone multi-stage Dockerfile + docker-compose.yml
    (out / "deploy/docker").mkdir(parents=True, exist_ok=True)
    (out / "deploy/docker/Dockerfile").write_text(
        '''# 多阶段构建：前端构建 + Node(undici 供 Sentinel 桥) + Python 3.12 协议服务端

FROM node:20-bookworm-slim AS webbuild
WORKDIR /web
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY apps/web/ ./
RUN npm run build

FROM node:20-bookworm-slim AS nodeenv
RUN mkdir -p /opt/nodedeps \\
 && cd /opt/nodedeps \\
 && npm init -y >/dev/null 2>&1 \\
 && npm install --omit=dev --no-audit --no-fund undici@6 >/dev/null 2>&1

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \\
    PYTHONUNBUFFERED=1 \\
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

RUN apt-get update \\
 && apt-get install -y --no-install-recommends ca-certificates curl libatomic1 \\
 && rm -rf /var/lib/apt/lists/*

COPY --from=nodeenv /usr/local/bin/node /usr/local/bin/node
COPY --from=nodeenv /opt/nodedeps/node_modules /app/node_modules
ENV NODE_PATH=/app/node_modules

COPY deploy/server/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY packages/ /app/packages/
COPY services/ /app/services/
COPY deploy/server/app.py /app/app.py
COPY --from=webbuild /web/dist /app/web

ENV PYTHONPATH=/app/packages/contracts/src:/app/packages/core/src:/app/services/account/src:/app/services/checkout/src:/app/services/payment/src:/app/services/api/src:/app/services/orchestrator/src \\
    GSS_WEB_DIR=/app/web \\
    GSS_DATA_DIR=/data \\
    GSS_CONFIG_DIR=/config \\
    GSS_BIND_HOST=0.0.0.0 \\
    GSS_BIND_PORT=18120

EXPOSE 18120

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \\
  CMD curl -fsS "http://127.0.0.1:${GSS_BIND_PORT}/api/health" >/dev/null || exit 1

CMD ["sh", "-c", "exec python -m uvicorn app:app --host ${GSS_BIND_HOST} --port ${GSS_BIND_PORT}"]
''',
        encoding="utf-8",
    )

    (out / "deploy/docker/docker-compose.yml").write_text(
        '''name: gpt-subscribe-protocol

services:
  studio:
    build:
      context: ../..
      dockerfile: deploy/docker/Dockerfile
    image: gpt-subscribe-protocol:latest
    container_name: gpt-subscribe-protocol
    restart: unless-stopped
    environment:
      GSS_USE_FAKE: ${GSS_USE_FAKE:-false}
      GSS_PLUS_ENGINE: ${GSS_PLUS_ENGINE:-har}
      GSS_HAR_TELEMETRY: ${GSS_HAR_TELEMETRY:-full}
      GSS_DATA_DIR: /data
      GSS_CONFIG_DIR: /config
    volumes:
      - ../../data:/data
      - ../../config:/config
    ports:
      # 默认仅绑定本机回环地址，防止调试台误暴露到公网
      - "127.0.0.1:18120:18120"
''',
        encoding="utf-8",
    )

    # Clean single-order CLI bonus script
    (out / "scripts/protocol_cli.py").write_text(
        '''#!/usr/bin/env python3
"""Single-order CLI wrapper for inspecting the pure ChatGPT subscription protocol.

Examples:
    # 1) Query current subscription status
    python scripts/protocol_cli.py status --session-file ./session.txt --proxy http://user:pass@host:port

    # 2) Cancel auto-renew via first-class backend endpoint
    python scripts/protocol_cli.py cancel-renew --session-file ./session.txt --proxy http://user:pass@host:port

    # 3) Run Plus/Pro HAR checkout protocol against an existing checkout URL
    GSS_CARD='{"number":"...","exp_month":"12","exp_year":"2030","cvc":"123"}' \\
    GSS_BILLING='{"name":"John Doe","email":"you@example.com","line1":"123 Main St","city":"Portland","state":"OR","postal_code":"97211","country":"US"}' \\
    python scripts/protocol_cli.py pay-har \\
      --session-file ./session.txt \\
      --checkout-url https://chatgpt.com/checkout/openai_llc/oaics_... \\
      --currency USD --proxy http://user:pass@host:port
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for rel in ("packages/contracts/src", "packages/core/src"):
    sys.path.insert(0, str(ROOT / rel))

from gss_core.chatgpt import ChatGPTClient  # noqa: E402
from gss_core.plus_har_protocol import PlusHarProtocol  # noqa: E402


def _load_session(args: argparse.Namespace) -> str:
    if args.session:
        return args.session.strip()
    if args.session_file:
        return Path(args.session_file).expanduser().read_text(encoding="utf-8").strip()
    env = os.environ.get("GSS_SESSION", "").strip()
    if env:
        return env
    raise SystemExit("请通过 --session、--session-file 或环境变量 GSS_SESSION 提供 Session")


def _cmd_status(args: argparse.Namespace) -> int:
    client = ChatGPTClient.from_raw_session(_load_session(args), proxy=args.proxy or None)
    try:
        payload = client.subscription_payload()
    finally:
        client.close()
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def _cmd_cancel_renew(args: argparse.Namespace) -> int:
    client = ChatGPTClient.from_raw_session(_load_session(args), proxy=args.proxy or None)
    try:
        res = client.cancel_auto_renew(plan_type=args.plan or "")
    finally:
        client.close()
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


def _cmd_pay_har(args: argparse.Namespace) -> int:
    card = json.loads(os.environ.get("GSS_CARD", "{}") or "{}")
    billing = json.loads(os.environ.get("GSS_BILLING", "{}") or "{}")
    if not card.get("number"):
        raise SystemExit("请通过环境变量 GSS_CARD 提供卡片 JSON")
    if not billing.get("country"):
        raise SystemExit("请通过环境变量 GSS_BILLING 提供账单 JSON")

    engine = PlusHarProtocol(
        session=_load_session(args),
        checkout_url=args.checkout_url,
        publishable_key=args.publishable_key or "",
        card=card,
        billing=billing,
        proxy=args.proxy or None,
        currency=args.currency,
        country=billing.get("country", "US"),
        email=billing.get("email", ""),
        timeout=args.timeout,
    )
    try:
        outcome = engine.pay_from_url()
    finally:
        engine.close()
    print(
        json.dumps(
            {
                "state": outcome.state,
                "intent_status": outcome.intent_status,
                "code": outcome.code,
                "decline_code": outcome.decline_code,
                "message": outcome.message,
                "payment_method_id": outcome.payment_method_id,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="ChatGPT 订阅纯协议 CLI")
    sub = parser.add_subparsers(dest="cmd", required=True)

    for name, fn in (("status", _cmd_status), ("cancel-renew", _cmd_cancel_renew), ("pay-har", _cmd_pay_har)):
        p = sub.add_parser(name)
        p.add_argument("--session", default="", help="原始 Session JSON / Cookie / accessToken")
        p.add_argument("--session-file", default="", help="包含 Session 的本地文件路径")
        p.add_argument("--proxy", default=os.environ.get("GSS_PROXY", ""), help="出口代理 URL")
        if name == "cancel-renew":
            p.add_argument("--plan", default="", help="可选套餐名（如 plus / pro）")
        if name == "pay-har":
            p.add_argument("--checkout-url", required=True, help="https://chatgpt.com/checkout/...")
            p.add_argument("--publishable-key", default="", help="可选 Stripe pk_live_...")
            p.add_argument("--currency", default="USD", help="结算币种，默认 USD")
            p.add_argument("--timeout", type=float, default=120.0)
        p.set_defaults(func=fn)

    args = parser.parse_args()
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
''',
        encoding="utf-8",
    )

    # Clean pyproject.toml
    (out / "pyproject.toml").write_text(
        '''[project]
name = "gpt-subscribe-protocol"
version = "0.2.0"
description = "ChatGPT 订阅纯协议客户端与极简本地 Web 调试台（Plus / Go / Pro / Team）"
readme = "README.md"
requires-python = ">=3.10"
dependencies = [
    "fastapi>=0.109.0",
    "uvicorn[standard]>=0.27.0",
    "sqlalchemy>=2.0.0",
    "pydantic>=2.0.0",
    "python-multipart>=0.0.6",
    "httpx>=0.26.0",
    "socksio>=1.0.0",
    "curl_cffi>=0.13.0",
]

[project.optional-dependencies]
browser = ["playwright>=1.50"]
dev = ["pytest>=8.0", "pytest-asyncio>=0.24"]

[tool.pytest.ini_options]
pythonpath = [
    "packages/contracts/src",
    "packages/core/src",
    "services/account/src",
    "services/checkout/src",
    "services/payment/src",
    "services/api/src",
    "services/orchestrator/src",
]
testpaths = ["tests"]
addopts = "-q --strict-markers"
asyncio_default_fixture_loop_scope = "function"
''',
        encoding="utf-8",
    )

    # Clean .env.example
    (out / ".env.example").write_text(
        '''# ── 运行模式 ─────────────────────────────────────────────
# 设为 true 可在无代理/无真实扣款的情况下离线体验整套 UI 与协议流程
GSS_USE_FAKE=false

# ── 本地数据与配置目录（已在 .gitignore 中忽略）─────────────
GSS_DATA_DIR=./data
GSS_CONFIG_DIR=./config
GSS_BIND_HOST=127.0.0.1
GSS_BIND_PORT=18120

# ── Plus / Pro 协议引擎开关 ───────────────────────────────
# har（默认，按浏览器 HAR 逐请求复刻）| legacy
GSS_PLUS_ENGINE=har
# full（默认，发送 m.stripe.com/6 + r.stripe.com/b 遥测）| off
GSS_HAR_TELEMETRY=full
GSS_HAR_TELEMETRY_BUDGET=120

# ── 固定账单文件路径（可选，也可在 Web 调试台直接填写）──────
# 文件权限须为 0600 或 0400，绝对路径且非符号链接
# GSS_FIXED_BILLING_FILE=/absolute/path/to/fixed-billing.json
''',
        encoding="utf-8",
    )

    # Clean .gitignore & .dockerignore
    (out / ".gitignore").write_text(
        '''# Python
__pycache__/
*.py[cod]
.venv/
venv/
*.egg-info/
.pytest_cache/
.ruff_cache/

# Node / Frontend
node_modules/
apps/web/dist/
*.tsbuildinfo

# Local data, secrets, configs (NEVER commit)
data/
config/
runtime/
.env
.env.*
!.env.example
*.har
*.key
*.pem
*.db
*.sqlite
*.sqlite3
*.session.json

# OS
.DS_Store
Thumbs.db
''',
        encoding="utf-8",
    )

    (out / ".dockerignore").write_text(
        '''.git/
.venv/
venv/
data/
config/
runtime/
tests/
apps/web/node_modules/
apps/web/dist/
__pycache__/
*.pyc
.env
.env.*
''',
        encoding="utf-8",
    )

    # Clean MIT LICENSE
    (out / "LICENSE").write_text(
        '''MIT License

Copyright (c) 2026 gpt-subscribe-protocol contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
''',
        encoding="utf-8",
    )

    # Clean GitHub Actions CI
    (out / ".github/workflows").mkdir(parents=True, exist_ok=True)
    (out / ".github/workflows/ci.yml").write_text(
        '''name: CI

on:
  push:
    branches: [main]
  pull_request:

jobs:
  backend:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: pip install -e ".[dev]"
      - run: python scripts/release_check.py
      - run: pytest

  frontend:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: apps/web
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - run: npm ci
      - run: npx tsc --noEmit -p tsconfig.json
      - run: npm run build
''',
        encoding="utf-8",
    )

    # Clean, high-impact open-source README.md tailored for blog traffic
    (out / "README.md").write_text(
        '''# gpt-subscribe-protocol

> **纯 HTTP 协议实现的 ChatGPT 订阅客户端 + 极简本地 Web 调试台**
>
> 不启动服务端浏览器、不接入第三方打码服务，纯协议跑通 **建单 → 税费重算 → Stripe 支付确认 → 订阅到账核验 → 自动关闭续费** 完整闭环，覆盖 **Plus / Go / Pro Lite / Pro / Pro Max / Team** 全档位。

✈️ **AI 圈省钱 / 薅羊毛 / 协议更新 Telegram 频道**：https://t.me/+g4eFhwpWMukyNGVl

---

## 核心特性

- **完整纯协议闭环**：
  - **Plus / Go / Pro 家族（Custom Checkout）**：基于浏览器 HAR 时序逐请求复刻（Sentinel 签发 → 结账会话 → `elements/sessions` → 设备画像与遥测 → 税费重算 → `confirmation_tokens` → ChatGPT confirm → `payment_intents/{id}/confirm` → 订阅生效核验）。
  - **Team（Hosted Checkout）**：直连 `payment_pages/{cs}/init → payment_methods → confirm → poll`。
  - **双提交模式**：支持纯协议提交，也支持浏览器端 Stripe Elements 输入框模式（卡号直达 Stripe iframe，不经过本地后端）。
  - **一等接口自动关续费**：开通核验后可直接调用 `POST /backend-api/subscriptions/cancel` 关闭下期自动续费。
- **工程级资金安全护栏**：
  - **显式订单状态机**：绝不用布尔值表达支付结果，显式区分 `unknown` / `requires_action` / `paid_pending_delivery` / `delivered`。
  - **防重放资金锁 + 只读对账**：已提交扣款确认的订单绝不自动重放扣款；不确定终态仅执行只读核验。
  - **零凭证落盘**：Session、卡号、CVC 仅在单次请求内存中使用（30 分钟自动销毁），不写日志、不入库。
- **开箱即用的本地 Web 调试台（仅监听 `127.0.0.1`）**：
  - 内置 8 个纯协议调试面板：**一键充值 / 分步调试 / 账号查询 / 防重与对账 / 代理网关 / 固定账单 / 策略开关 / 环境自检**。
  - 内置 **离线模拟模式（`GSS_USE_FAKE=true`）**，零代理、零真实扣款即可完整体验前端 SSE 实时进度与状态机流转。
- **纯协议开源，零业务杂质**：不包含发卡对接、多租户门户或商业运营后台，专注协议本身与工程实现。

---

## 协议链路一览

### 1. Plus / Go / Pro 家族（Custom Checkout）

```text
① Sentinel 令牌签发（Node 桥）      openai-sentinel-token + /sentinel/ping
② GET  /backend-api/payments/checkout/{processor}/{oaics_...}
③ GET  /v1/elements/sessions        Elements 会话初始化（税前）
④ m.stripe.com/6 + r.stripe.com/b   设备画像与 SDK 遥测
⑤ POST /backend-api/payments/checkout/taxes + update_tax_id   税费重算
⑥ GET  /v1/elements/sessions        Elements 会话刷新（税后）
⑦ POST /v1/confirmation_tokens      生成 ctoken_
⑧ POST /backend-api/payments/checkout/confirm
⑨ POST /v1/payment_intents/{id}/confirm
⑩ GET  /backend-api/subscriptions   核验订阅生效
⑪ POST /backend-api/subscriptions/cancel  （可选）自动关闭续费
```

### 2. Team（Hosted Checkout）

```text
① POST ChatGPT 建单                 取 pay.openai.com/c/pay/cs_live_...
② GET  payment_pages/{cs}/init      拉取金额与商户上下文
③ POST /v1/payment_methods          生成 pm_（或由浏览器 Stripe.js 生成）
④ POST payment_pages/{cs}/confirm   提交确认（命中风控挑战直接放弃，不打码）
⑤ GET  payment_pages/{cs}           轮询最终支付状态
```

---

## 快速开始

### 方式一：本地开发运行（推荐先用离线模拟模式体验）

前置依赖：**Python 3.10+**、**Node.js 20+**（用于构建前端以及运行 Sentinel Node 桥）。

```bash
# 1. 安装后端依赖
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"

# 2. 为 Sentinel Node 桥安装 undici（真实建单时需要）
npm install --prefix packages/core/src/gss_core/sentinel_assets undici@6

# 3. 构建本地 Web 调试台
cd apps/web && npm install && npm run build && cd ../..

# 4. 启动服务（先用 GSS_USE_FAKE=true 离线模拟体验，真实调用改为 false）
export PYTHONPATH="$PWD/packages/contracts/src:$PWD/packages/core/src:$PWD/services/account/src:$PWD/services/checkout/src:$PWD/services/payment/src:$PWD/services/api/src:$PWD/services/orchestrator/src"
GSS_USE_FAKE=true .venv/bin/python -m uvicorn deploy.server.app:app --host 127.0.0.1 --port 18120
```

浏览器访问 **http://127.0.0.1:18120** 即可打开协议调试台（API 文档位于 `http://127.0.0.1:18120/docs`）。

### 方式二：Docker Compose 一键启动

```bash
# 离线模拟模式预览
GSS_USE_FAKE=true docker compose -f deploy/docker/docker-compose.yml up --build

# 真实协议模式
docker compose -f deploy/docker/docker-compose.yml up -d --build
```

默认仅绑定 `127.0.0.1:18120`，避免本地调试台误暴露到公网。

### 方式三：命令行单次调用（不启动 Web）

```bash
# 查询账号当前订阅状态
.venv/bin/python scripts/protocol_cli.py status --session-file ./session.txt --proxy http://user:pass@host:port

# 一等接口关闭自动续费
.venv/bin/python scripts/protocol_cli.py cancel-renew --session-file ./session.txt --proxy http://user:pass@host:port
```

---

## 目录结构

```text
gpt-subscribe-protocol/
├── packages/
│   ├── contracts/          # 显式状态机、模型、错误码、Adapter 契约
│   └── core/               # 核心纯协议实现（ChatGPT / Sentinel 桥 / Plus HAR / Team Hosted / 代理 / 脱敏）
├── services/
│   ├── checkout/           # 结账会话适配器
│   ├── payment/            # 支付适配器
│   ├── account/            # 订阅核验适配器
│   ├── orchestrator/       # 编排流水线
│   └── api/                # 轻量 FastAPI 协议服务（SQLite WAL + 资金锁 + SSE + 只读对账）
├── apps/web/               # React + Vite + Mantine 本地 Web 调试台
├── deploy/                 # 本地服务入口与 Docker Compose
├── scripts/                # 单次 CLI、HAR 脱敏工具、事件提取、发布前泄露扫描
├── docs/                   # 协议架构、HAR 复刻笔记、生命周期与 ADR
└── tests/                  # 单元测试、契约测试与集成测试
```

更多技术细节见：
- [协议架构说明](docs/checkout-protocol-architecture.md)
- [Plus HAR 协议逐请求拆解](docs/plus-har-protocol.md)
- [订单与会话生命周期](docs/order-session-lifecycle.md)
- [固定账单与出口解耦](docs/fixed-us-billing.md)
- [合规与使用边界](docs/compliance.md)

---

## 验证与自检

```bash
# 后端全量测试
.venv/bin/python -m pytest

# 发布前敏感信息扫描（卡号 Luhn / API Key / JWT / 代理口令）
.venv/bin/python scripts/release_check.py

# 前端类型检查与构建
cd apps/web && npx tsc --noEmit -p tsconfig.json && npm run build
```

---

## AI 玩家与羊毛情报圈 ✈️

欢迎加入 **Telegram 频道（AI 圈省钱 / 薅羊毛 / 订阅情报社交圈）**：https://t.me/+g4eFhwpWMukyNGVl

- **一手羊毛 & 低价订阅情报**：ChatGPT / Claude / Cursor / Gemini 低价区汇率、限时活动与省钱玩法第一时间同步
- **一线实战避坑**：外币虚拟卡、住宅代理、固定免税账单与防风控经验交流
- **协议持续更新**：本项目后续协议适配补丁与新开源小工具都会优先在频道发布

---

## 免责声明

1. **仅供学习与协议技术研究**：本项目是对公开网页结账行为的协议层工程研究，与 OpenAI、ChatGPT、Stripe 无任何隶属或授权关系。
2. **风险自担**：调用非公开接口可能违反上游服务条款，存在账号风控、限流或封禁风险；真实模式下会发起实际扣款，请仅对自有合法授权的账号与卡片进行测试。
3. **禁止滥用**：严禁将本项目用于盗刷、未经授权的卡片或账号、欺诈或任何违法用途。使用者自行承担全部合规与法律责任。
''',
        encoding="utf-8",
    )


def export_oss(out: Path) -> None:
    out = out.resolve()
    if out == ROOT or out in ROOT.parents:
        raise ValueError(f"Refusing to overwrite repository root or ancestor: {out}")

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)

    # 1. Core packages
    _copy_tree(ROOT / "packages/contracts", out / "packages/contracts")
    _copy_tree(ROOT / "packages/core", out / "packages/core")

    # 2. Stateless adapters & pipeline (skip legacy worker.py)
    _copy_tree(ROOT / "services/account", out / "services/account")
    _copy_tree(ROOT / "services/checkout", out / "services/checkout")
    _copy_tree(ROOT / "services/payment", out / "services/payment")
    _copy_tree(
        ROOT / "services/orchestrator",
        out / "services/orchestrator",
        exclude_rel={"src/gss_orchestrator/worker.py"},
    )

    # 3. Protocol-only FastAPI backend
    _copy_tree(ROOT / "services/api", out / "services/api", exclude_rel=EXCLUDED_API_REL)

    # 4. Minimal Web debug studio
    _copy_tree(ROOT / "apps/web", out / "apps/web", exclude_rel=EXCLUDED_WEB_REL)

    # 5. Whitelisted scripts
    (out / "scripts").mkdir(parents=True, exist_ok=True)
    for name in WHITELIST_SCRIPTS:
        src = ROOT / "scripts" / name
        if src.is_file():
            shutil.copy2(src, out / "scripts" / name)

    # 6. Whitelisted docs
    (out / "docs").mkdir(parents=True, exist_ok=True)
    for entry in WHITELIST_DOCS:
        src = ROOT / "docs" / entry
        dst = out / "docs" / entry
        if src.is_dir():
            _copy_tree(src, dst)
        elif src.is_file():
            shutil.copy2(src, dst)

    # 7. Filtered tests
    _copy_tree(ROOT / "tests", out / "tests", exclude_rel=EXCLUDED_TESTS)

    # 6. Whitelisted scripts polish
    fp = out / "scripts/fingerprint_probe.js"
    if fp.is_file():
        _replace_all(
            fp,
            "PUPPETEER_PATH=/opt/gss/tools/hcaptcha-solver/node_modules/puppeteer-core",
            "PUPPETEER_PATH=/path/to/puppeteer-core",
        )
    conftest = out / "tests/conftest.py"
    if conftest.is_file():
        _replace_all(conftest, '    os.environ.setdefault("GSS_TELEGRAM_BOT_POLLING", "0")\n', "")

    # 8. Apply clean decoupling patches & write standalone deploy/root files
    _patch_core(out)
    _patch_api(out)
    _patch_web(out)
    _patch_docs(out)
    _patch_tests(out)
    _write_deploy_and_root(out)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="导出纯协议 + 极简本地 Web 调试台开源包")
    parser.add_argument(
        "--output",
        default=str(DEFAULT_OUT),
        help=f"导出目录（默认: {DEFAULT_OUT}）",
    )
    args = parser.parse_args(argv)
    out = Path(args.output)
    export_oss(out)
    print(f"export_oss: OK -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
