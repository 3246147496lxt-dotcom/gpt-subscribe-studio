"""Plus / Go / Pro 家族的纯协议支付（custom checkout，会话 id 为 oaics_）。

与 Team 的 hosted 链路（``StripeProtocol``）区别：

    Team (hosted, cs_)          Plus (custom, oaics_)
    ─────────────────────       ──────────────────────────────
    payment_pages/{cs}/confirm  ChatGPT /backend-api/payments/checkout/confirm
    直接拿 PaymentIntent         先 confirm 再 finalize 出 PaymentIntent
    不需要 ctoken_               需要 confirmation_token（由 pm_ 换取）

整条链都在服务端完成，不需要浏览器：

    ① mint_sentinel           挂 openai-sentinel-token / -so-token
    ② POST /v1/payment_methods      卡号 → pm_
    ③ POST /v1/confirmation_tokens  pm_  → ctoken_
    ④ POST /backend-api/payments/checkout/confirm
    ⑤ finalize_stripe_custom_checkout → PaymentIntent
    ⑥ confirm_stripe_intent           → 终态

卡号只在内存里用一次，不落库、不打日志。
"""

from __future__ import annotations

import os
import re
import time
import uuid
from typing import Any, Dict, Optional
from urllib.parse import urlencode

import httpx

from gss_contracts.errors import DomainError, ErrorCode
from gss_core.failure_trace import build_redacted_http_trace
from gss_core.proxies import rotate_proxy_sid
from gss_core.chatgpt import (
    STRIPE_API_VERSION,
    STRIPE_BASE,
    ChatGPTClient,
    decline_message,
    checkout_confirm_blocked,
    checkout_confirm_message,
    payment_intent_from_confirm,
    public_checkout_id,
    redact_sensitive,
    stripe_verify_url,
    _intent_object,
    _processor_from_checkout_url,
    _stripe_device_id,
    submission_state,
    profile_from_session_ua,
)
from gss_core.verified_payer import ObservedBillingConflict, check_observed_billing
from gss_core.stripe_protocol import (
    RUNTIME_HASH,
    STRIPE_API,
    STRIPE_HEADERS,
    V_HOSTED,
    PaymentOutcome,
    StripeProtocol,
    _log_http_failure,
    log,
)

_SESSION = re.compile(r"(oaics_[A-Za-z0-9]+|cs_(?:live|test)_[A-Za-z0-9]+)")


class PlusProtocol:
    """custom checkout 的协议支付。"""

    # Safe defaults for partial subclasses and object.__new__ test harnesses.
    confirmation_started: bool = False
    stage: str = "checkout"
    intent_id: str = ""
    confirmed: Optional[Dict[str, Any]] = None
    last_http_trace: Optional[Dict[str, Any]] = None
    receipt_evidence: Any = None
    receipt_expected_minor: Optional[int] = None
    quote_reduced_from_minor: Optional[int] = None
    allow_lower_quote: bool = False
    confirm_return_url: str = ""
    purchase_attempt_id: str = ""
    exit_country: str = ""
    external_pm: str = ""
    is_stripe_custom: bool = False
    verified_quote_billing: Any = None
    solver_url: str = ""
    stripe_js_id: str = ""
    guid: str = ""
    muid: str = ""
    sid: str = ""

    def __init__(
        self,
        *,
        session: str,
        checkout_url: str,
        publishable_key: str,
        card: Optional[Dict[str, str]] = None,
        billing: Optional[Dict[str, str]] = None,
        proxy: Optional[str] = None,
        currency: str = "USD",
        timeout: float = 120.0,
        profile: Optional[Dict[str, Any]] = None,
        user_agent: str = "",
        pin_proxy: bool = False,
        customer_session_client_secret: str = "",
        confirm_return_url: str = "",
        device_id: str = "",
        exit_country: str = "",
        browser_context: Any = None,
        purchase_attempt_id: str = "",
    ) -> None:
        self.session = session or ""
        self.checkout_url = checkout_url or ""
        self.publishable_key = publishable_key or ""
        self.card = card or {}
        self.billing = billing or {}
        self.proxy = proxy or None
        self.verified_quote_billing = None  # Authenticated by the non-Team order boundary only.
        self.pin_proxy = pin_proxy
        self.credentials_current = lambda: True
        # 指纹必须与建单、求解器完全一致
        self.profile = dict(profile or {})
        derived = profile_from_session_ua(user_agent) if user_agent else None
        if user_agent:
            self.ua = user_agent
            self.platform = (derived or self.profile).get("platform", "Linux x86_64")
            self.screen = tuple((derived or self.profile).get("screen", (1920, 1080, 1053)))
        elif self.profile:
            self.ua = self.profile["ua"].format(build=self.profile["build"])
            self.platform = self.profile.get("platform", "Linux x86_64")
            self.screen = tuple(self.profile.get("screen", (1920, 1080, 1053)))
        else:
            self.ua = STRIPE_HEADERS.get("User-Agent", "")
            self.platform = "Linux x86_64"
            self.screen = (1920, 1080, 1053)
        self.headers = {**STRIPE_HEADERS, "User-Agent": self.ua}
        import os as _os
        self.solver_url = _os.environ.get("GSS_LLM_SOLVER_URL", "").rstrip("/")
        if ("host.docker.internal" in self.solver_url
                and not _os.path.exists("/.dockerenv")):
            # 仅宿主机脚本需要换（容器内 host.docker.internal 才是对的；
            # 换了会指向容器自己，导致 Connection refused）
            self.solver_url = self.solver_url.replace(
                "host.docker.internal", "127.0.0.1")
        self._hcap_sitekey = "24ed0064-62cf-4d42-9960-5dd1a41d4e29"
        self._hcap_token = ""
        # 真实 site_key / rqdata 由 elements/sessions 的 passive_captcha 下发
        self._hcap_rqdata = ""
        self._t0 = 0.0
        self.cuss_secret = customer_session_client_secret or ""
        self._elements_session_id = ""
        import os as _os3
        self.three_ds = _os3.environ.get("GSS_REQUEST_3DS", "any")
        self.currency = (currency or "USD").upper()
        self.timeout = timeout
        self.payment_method_id = ""
        # 浏览器 Stripe 输入框已换好的 pm_：给定时跳过服务端提交卡号。
        # 卡数据经过 Stripe iframe，与真实用户路径一致。
        self.external_pm = ""

        m = _SESSION.search(self.checkout_url)
        self.checkout_id = public_checkout_id(m.group(1) if m else "")
        # custom checkout 有两种会话 id：
        #   oaics_   ChatGPT 内部结账会话
        #   cs_live_ Stripe Custom Checkout 会话
        self.is_stripe_custom = self.checkout_id.startswith("cs_")

        self.confirmation_started = False
        self.stage = "checkout"
        self.intent_id = ""
        self.confirmed = None
        self.last_http_trace = None
        self.receipt_evidence = None
        self.receipt_expected_minor = None
        self.quote_reduced_from_minor = None
        self.allow_lower_quote = False
        self.confirm_return_url = confirm_return_url or ""
        self.device_id = device_id or ""
        self.exit_country = (exit_country or self.billing.get("country") or "US").upper()
        self.browser_context = browser_context
        self.purchase_attempt_id = purchase_attempt_id or ""
        self.stripe_js_id = str(uuid.uuid4())
        self.guid = _stripe_device_id()
        self.muid = _stripe_device_id()
        self.sid = _stripe_device_id()

        self.client = ChatGPTClient.from_raw_session(self.session, proxy=self.proxy)
        self.client.timeout = timeout
        if self.ua and not getattr(self.client, "user_agent", ""):
            self.client.user_agent = self.ua
        if self.device_id and not getattr(self.client, "device_id", ""):
            self.client.device_id = self.device_id
        if isinstance(self.profile, dict):
            if self.profile.get("locale"):
                self.client.language = str(self.profile["locale"])
            if self.profile.get("timezone"):
                self.client.timezone = str(self.profile["timezone"])
        if self.browser_context is not None and hasattr(self.client, "apply_browser_context"):
            self.client.apply_browser_context(self.browser_context)
        self._http: Optional[httpx.Client] = None

    # ── 资源 ──────────────────────────────────────────────
    def close(self) -> None:
        try:
            self.client.close()
        except Exception:
            pass
        if self._http is not None:
            try:
                self._http.close()
            except Exception:
                pass
            self._http = None

    def _require_current(self) -> None:
        if not self.credentials_current():
            raise DomainError(ErrorCode.SESSION_EXPIRED, "订单凭证已过期")

    def _stripe(self) -> httpx.Client:
        self._require_current()
        if self._http is None:
            self._http = httpx.Client(
                proxy=self.proxy,
                timeout=self.timeout,
                verify=True,
                headers={
                    **self.headers,
                    "Origin": "https://js.stripe.com",
                    "Referer": "https://js.stripe.com/",
                },
            )
        return self._http

    def rotate_proxy_sid(self) -> None:
        """换出口 SID（地区不变）。代理抽到坏出口时用。"""
        if not self.proxy:
            return
        try:
            self.proxy = rotate_proxy_sid(self.proxy)
        except Exception:
            return
        log(f"   轮换出口 SID → {self.proxy.split('@')[-1]}")
        self.close()
        self.client = ChatGPTClient.from_raw_session(self.session, proxy=self.proxy)
        self.client.timeout = self.timeout

    # ── ② pm_ ────────────────────────────────────────────
    def create_payment_method(self) -> str:
        log("② payment_methods（服务端提交卡号）")
        card = self.card
        b = self.billing
        body: Dict[str, str] = {
            "billing_details[name]": b.get("name", ""),
            "billing_details[email]": (b.get("email") or "").strip(),
            "billing_details[address][country]": (b.get("country") or "US").upper(),
            "billing_details[address][line1]": b.get("line1", ""),
            "billing_details[address][city]": b.get("city", ""),
            "billing_details[address][postal_code]": (b.get("postal_code") or b.get("zip") or ""),
            "billing_details[address][state]": b.get("state", ""),
            "type": "card",
            # 订阅需要保存卡片复用；不声明时上游会拒绝复用
            "allow_redisplay": "always",
            "card[number]": card.get("number", ""),
            "card[cvc]": card.get("cvc", ""),
            "card[exp_year]": card.get("exp_year", ""),
            "card[exp_month]": card.get("exp_month", ""),
            # custom checkout 走 Elements，attribution 按 elements 填
            "payment_user_agent": (
                f"stripe.js/{RUNTIME_HASH}; stripe-js-v3/{RUNTIME_HASH}; payment-element"
            ),
            "client_attribution_metadata[client_session_id]": str(uuid.uuid4()),
            "client_attribution_metadata[merchant_integration_source]": "elements",
            "client_attribution_metadata[merchant_integration_version]": "2021",
            "client_attribution_metadata[payment_method_selection_flow]": "automatic",
            "guid": str(uuid.uuid4()),
            "muid": str(uuid.uuid4()),
            "sid": str(uuid.uuid4()),
            "key": self.publishable_key,
            "_stripe_version": V_HOSTED,
        }
        r = self._stripe().post(f"{STRIPE_API}/v1/payment_methods", content=urlencode(body))
        _log_http_failure(f"{STRIPE_API}/v1/payment_methods", r)
        payload: Dict[str, Any] = {}
        try:
            payload = r.json() or {}
        except Exception:
            payload = {}
        if r.status_code != 200:
            err = payload.get("error") or {}
            raise DomainError(
                ErrorCode.CHECKOUT_UPSTREAM_ERROR,
                f"payment_methods {r.status_code}: "
                f"{err.get('code') or err.get('message') or r.text[:160]}",
            )
        pm = str(payload.get("id") or "")
        if not pm.startswith("pm_"):
            raise DomainError(ErrorCode.CHECKOUT_UPSTREAM_ERROR, "payment_methods 没返回 pm_")
        c = payload.get("card") or {}
        log(f"   {pm[:14]}… ({c.get('display_brand')} ****{c.get('last4')})")
        self.payment_method_id = pm
        return pm

    # ── ⑤ Stripe 侧确认（保留原始响应，拒卡原因不丢）──────
    def confirm_intent_raw(
        self, *, intent_id: str, client_secret: str, ctoken: str, return_url: str,
        request_three_d_secure: str = "",
    ) -> tuple[int, Dict[str, Any]]:
        kind = "payment_intents" if intent_id.startswith("pi_") else "setup_intents"
        body: Dict[str, str] = {
            "key": self.publishable_key,
            "client_secret": client_secret,
            "_stripe_version": STRIPE_API_VERSION,
            "client_attribution_metadata[merchant_integration_source]": "l1",
        }
        if ctoken:
            body["confirmation_token"] = ctoken
        if return_url:
            body["return_url"] = return_url
        r = self._stripe().post(
            f"{STRIPE_BASE}/v1/{kind}/{intent_id}/confirm", content=urlencode(body)
        )
        _log_http_failure(f"{STRIPE_BASE}/v1/{kind}/{intent_id}/confirm", r)
        try:
            payload: Dict[str, Any] = r.json() or {}
        except Exception:
            payload = {}
        return r.status_code, payload

    def _mark_confirmation_started(self) -> None:
        self.stage = "payment"
        self.confirmation_started = True

    def _sync_confirmed_amount(self) -> None:
        confirmed_minor = getattr(getattr(self, "client", None), "_last_stripe_confirm_amount_minor", None)
        expected = getattr(self, "receipt_expected_minor", None)
        if (
            isinstance(confirmed_minor, int)
            and not isinstance(confirmed_minor, bool)
            and confirmed_minor > 0
            and isinstance(expected, int)
            and bool(getattr(self, "allow_lower_quote", False))
            and confirmed_minor < expected
        ):
            if getattr(self, "quote_reduced_from_minor", None) is None:
                self.quote_reduced_from_minor = expected
            self.receipt_expected_minor = confirmed_minor

    def _record_receipt_from_intent(
        self,
        intent: Any,
        envelope: Optional[Dict[str, Any]] = None,
        *,
        check_envelope_paid: bool = True,
    ) -> None:
        if getattr(self, "receipt_evidence", None) is not None:
            return
        checkout_id = str(getattr(self, "checkout_id", "") or "")
        expected_minor = getattr(self, "receipt_expected_minor", None)
        if not checkout_id or expected_minor is None:
            return
        env = envelope if isinstance(envelope, dict) else {}
        pi = intent if isinstance(intent, dict) else _intent_object(env)
        if not isinstance(pi, dict) or pi.get("status") != "succeeded":
            return
        if pi.get("object") not in {None, "", "payment_intent"}:
            return
        if check_envelope_paid and env.get("payment_status") not in (None, "paid"):
            return
        for source in (env, pi):
            for key in ("session_id", "checkout_session_id", "checkout_id"):
                if source.get(key) and source[key] != checkout_id:
                    return
        env_id = str(env.get("id") or "")
        if env_id.startswith(("cs_", "oaics_")) and env_id != checkout_id:
            return
        pi_id = str(pi.get("id") or "")
        if not pi_id.startswith("pi_") or "_secret_" in pi_id:
            return
        received = pi.get("amount_received") if pi.get("amount_received") is not None else pi.get("amount")
        pi_currency = str(pi.get("currency") or env.get("currency") or "").upper()
        expected_currency = str(getattr(self, "currency", "") or "").upper()
        if not pi_currency or (expected_currency and pi_currency != expected_currency):
            return
        from gss_core.plus_har_protocol import cash_receipt

        evidence = cash_receipt(checkout_id, pi_id, received, pi_currency, expected_minor)
        if evidence is not None:
            self.receipt_evidence = evidence

    def _confirm(self, ctoken: str, save_choice: Optional[bool]) -> Dict[str, Any]:
        self._require_current()
        self.stage = "payment"
        try:
            return self.client.confirm_checkout(
                checkout_session_id=self.checkout_id,
                confirm_token=ctoken,
                checkout_url=self.checkout_url,
                billing=self.billing,
                currency=self.currency,
                publishable_key=self.publishable_key,
                save_choice=save_choice,
                return_url=getattr(self, "confirm_return_url", "") or "",
                guid=getattr(self, "guid", "") or "",
                muid=getattr(self, "muid", "") or "",
                sid=getattr(self, "sid", "") or "",
                stripe_js_id=getattr(self, "stripe_js_id", "") or "",
                expected_amount_minor=getattr(self, "receipt_expected_minor", None),
                allow_lower_quote=bool(getattr(self, "allow_lower_quote", False)),
                on_confirmation_start=self._mark_confirmation_started,
            )
        finally:
            self._sync_confirmed_amount()

    # ── 暖场（对齐真实浏览器的会话行为，降低 Radar 风险分）──────
    def _warm_elements_session(self) -> str:
        """GET /v1/elements/sessions —— Elements 会话初始化。"""
        if not self.cuss_secret:
            return ""
        try:
            params = {
                "client_betas[0]": "elements_link_signup_beta_1",
                "customer_session_client_secret": self.cuss_secret,
                "deferred_intent[mode]": "subscription",
                "deferred_intent[currency]": (self.currency or "USD").lower(),
                "deferred_intent[setup_future_usage]": "off_session",
                "deferred_intent[payment_method_types][0]": "card",
                "deferred_intent[payment_method_types][1]": "link",
                "currency": (self.currency or "USD").lower(),
                "key": self.publishable_key,
                "_stripe_version": "2025-03-31.basil",
                "elements_init_source": "stripe.elements",
                "referrer_host": "chatgpt.com",
                "stripe_js_id": str(uuid.uuid4()),
                "locale": (self.profile or {}).get("locale", "en-US"),
                "browser_timezone": (self.profile or {}).get("timezone", "America/New_York"),
                "type": "deferred_intent",
            }
            from .chatgpt import _without_session_headers
            with _without_session_headers(self.client.stripe_http, {"content-type"}):
                r = self.client.stripe_http.get(
                    "https://api.stripe.com/v1/elements/sessions", params=params,
                    timeout=self.timeout)
            j = r.json() if r.content else {}
            sid = str(j.get("session_id") or "")
            self._elements_session_id = sid
            # passive_captcha 是 Stripe 下发的 hCaptcha 配置（前端同源使用）
            cap = j.get("passive_captcha") or {}
            sk = str(cap.get("site_key") or "")
            rq = str(cap.get("rqdata") or "")
            if sk:
                self._hcap_sitekey = sk
                self._hcap_rqdata = rq
                log(f"   暖场 passive_captcha site_key={sk[:8]}… rqdata="
                    f"{(rq[:12] + '…') if rq else '(空)'}")
            log(f"   暖场 elements/sessions → {sid[:28] or '(空)'}")
            return sid
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 elements 失败: {str(exc)[:70]}")
            return ""

    def _warm_consumers_lookup(self) -> None:
        """POST /v1/consumers/sessions/lookup —— 消费者会话查找。"""
        try:
            body = {
                "request_surface": "web_payment_element",
                "email_address": str((self.billing or {}).get("email") or ""),
                "email_source": "default_value",
                "session_id": self._elements_session_id or str(uuid.uuid4()),
                "key": self.publishable_key,
            }
            self.client.stripe_http.post(
                "https://api.stripe.com/v1/consumers/sessions/lookup",
                data=urlencode(body), timeout=self.timeout)
            log("   暖场 consumers/sessions/lookup")
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 consumers 失败: {str(exc)[:70]}")

    def _warm_card_metadata(self) -> None:
        """GET /edge-internal/card-metadata —— 卡 BIN 识别。"""
        num = str((self.card or {}).get("number") or "").replace(" ", "")
        if len(num) < 6:
            return
        try:
            from .chatgpt import _without_session_headers
            with _without_session_headers(self.client.stripe_http, {"content-type"}):
                self.client.stripe_http.get(
                    "https://api.stripe.com/edge-internal/card-metadata",
                    params={"bin_prefix": num[:6], "key": self.publishable_key,
                            "_stripe_version": "2025-03-31.basil"},
                    timeout=self.timeout)
            log(f"   暖场 card-metadata bin={num[:6]}")
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 card-metadata 失败: {str(exc)[:70]}")

    def _warm_taxes(self) -> None:
        """POST /backend-api/payments/checkout/taxes —— 算税。"""
        b = self.billing or {}
        try:
            payload = {
                "checkout_session_id": self.checkout_id,
                "processor_entity": "openai_llc",
                "billing_country": str(b.get("country") or "US").upper(),
                "billing_name": str(b.get("name") or ""),
                "billing_address": {
                    "line1": str(b.get("line1") or ""),
                    "line2": "",
                    "city": str(b.get("city") or ""),
                    "country": str(b.get("country") or "US").upper(),
                    "postal_code": str(b.get("postal_code") or b.get("zip") or ""),
                    "state": str(b.get("state") or ""),
                },
                "currency": (self.currency or "USD").lower(),
                "checkout_email": str(b.get("email") or ""),
            }
            response = self.client.http.post(
                "https://chatgpt.com/backend-api/payments/checkout/taxes",
                json=payload,
                headers=self.client._route_headers(
                    "/backend-api/payments/checkout/taxes",
                    page_url=self.checkout_url),
                timeout=self.timeout)
            if self.verified_quote_billing is not None and 200 <= response.status_code < 300:
                check_observed_billing(response.json(), self.verified_quote_billing)
            log("   暖场 checkout/taxes")
        except ObservedBillingConflict:
            raise
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 taxes 失败: {str(exc)[:70]}")

    def _warm_tax_id(self) -> None:
        """POST /backend-api/payments/checkout/update_tax_id。"""
        try:
            self.client.http.post(
                "https://chatgpt.com/backend-api/payments/checkout/update_tax_id",
                json={"checkout_session_id": self.checkout_id, "tax_id_info": None},
                headers=self.client._route_headers(
                    "/backend-api/payments/checkout/update_tax_id",
                    page_url=self.checkout_url),
                timeout=self.timeout)
            log("   暖场 update_tax_id")
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 tax_id 失败: {str(exc)[:70]}")

    def _warm_telemetry(self) -> None:
        """Register with m.stripe.com to adopt server-issued guid/muid/sid when available."""
        if getattr(self, "external_pm", ""):
            return
        if os.environ.get("GSS_HAR_TELEMETRY", "").strip().lower() == "off":
            return
        if not getattr(self, "publishable_key", ""):
            return
        m_sess = None
        try:
            from curl_cffi.requests import Session as CurlSession
            from gss_core.har_device import DeviceProfile, apply_user_agent
            from gss_core.har_telemetry import StripeTelemetry, TelemetryContext

            device = DeviceProfile.random(
                country=getattr(self, "exit_country", "US") or "US",
                seed=getattr(self, "device_id", "") or None,
            )
            ua = str(getattr(self, "ua", "") or "").strip()
            if ua:
                device = apply_user_agent(device, ua)
            m_sess = CurlSession(impersonate=device.impersonate, timeout=min(float(getattr(self, "timeout", 25.0) or 25.0), 15.0), default_headers=False)
            if hasattr(m_sess, "trust_env"):
                m_sess.trust_env = False
            if getattr(self, "proxy", None):
                m_sess.proxies = {"http": self.proxy, "https": self.proxy}
            m_sess.headers.clear()
            hdrs = dict(device.fingerprint_headers())
            hdrs.setdefault("accept-encoding", "gzip, deflate, br, zstd")
            m_sess.headers.update(hdrs)
            billing = getattr(self, "billing", None) or {}
            client = getattr(self, "client", None)
            telemetry = StripeTelemetry(m_sess, TelemetryContext(
                device=device,
                key=self.publishable_key,
                currency=getattr(self, "currency", "USD"),
                amount=int(getattr(self, "receipt_expected_minor", 0) or 0),
                account_id=str(getattr(client, "account_id", "") or ""),
                device_id=str(getattr(client, "device_id", "") or device.guid),
                email=str(billing.get("email") or ""),
                country=str(billing.get("country") or "US").upper(),
                exit_country=str(getattr(self, "exit_country", "") or ""),
                page_url="https://chatgpt.com/",
                started_at=getattr(self, "_t0", 0.0) or time.time(),
            ))
            budget = float(os.environ.get("GSS_HAR_TELEMETRY_BUDGET", "15") or 0)
            if budget > 0 and hasattr(telemetry, "deadline"):
                telemetry.deadline = time.time() + budget
            telemetry.register()
            if device.guid:
                self.guid = device.guid
            if device.muid:
                self.muid = device.muid
            if device.sid:
                self.sid = device.sid
            if device.stripe_js_id:
                self.stripe_js_id = device.stripe_js_id
            log(f"   暖场 m.stripe.com adopted={bool(getattr(telemetry, 'server_ids_adopted', False))}")
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场 telemetry 失败: {str(exc)[:70]}")
        finally:
            if m_sess is not None:
                try:
                    m_sess.close()
                except Exception:  # noqa: BLE001
                    pass

    def _warmup(self) -> None:
        """按 HAR 顺序跑完暖场，任何一步失败都不阻断。"""
        log("①b 暖场（对齐真实浏览器会话行为）")
        self._warm_elements_session()
        self._warm_telemetry()
        self._warm_consumers_lookup()
        self._warm_card_metadata()
        self._warm_taxes()
        self._warm_tax_id()

    def _hcaptcha_token(self) -> str:
        """向求解器要一个 passive hCaptcha token（对齐 HAR 的 radar_options）。"""
        if not self.solver_url:
            return ""
        payload = {
            "sitekey": self._hcap_sitekey,
            "rqdata": self._hcap_rqdata,
            "host": "b.stripecdn.com",
            "proxy": self.proxy or "",
            "ua": self.ua,
            "platform": self.platform,
            "platform_label": (self.profile or {}).get("label", "Linux"),
            "screen_w": self.screen[0],
            "screen_h": self.screen[1],
            "avail_h": self.screen[2],
            "cores": 8,
            "locale": (self.profile or {}).get("locale", "en-US"),
            "timezone": (self.profile or {}).get("timezone", "America/New_York"),
        }
        try:
            r = httpx.post(f"{self.solver_url}/solve", json=payload,
                           timeout=httpx.Timeout(180.0, connect=15.0))
            j = r.json() if r.content else {}
            tok = str(j.get("token") or "")
            if tok:
                log(f"   hcaptcha token 已获取 len={len(tok)} sitekey={self._hcap_sitekey[:8]}")
                return tok
            log(f"   求解器未出 token: {str(j)[:120]}")
        except Exception as exc:  # noqa: BLE001
            log(f"   求解器异常: {str(exc)[:100]}")
        return ""

    def _confirm_with_ctoken(self, pm: str) -> tuple[Dict[str, Any], str]:
        """Confirm once; response text must never authorize another submission."""
        token = self._hcaptcha_token() if not pm else ""
        if not pm and getattr(self, "solver_url", "") and not token:
            # 仅在显式配置了 solver 但求解失败时中止；未配置 solver 时与
            # PlusHarProtocol 对齐，省略 radar_options[hcaptcha_token] 继续提交。
            raise DomainError(
                ErrorCode.CHECKOUT_UPSTREAM_ERROR,
                "未能获取 hCaptcha 令牌，已终止（未提交任何支付请求）。"
                "请检查求解器服务是否可用。",
                detail={"code": "hcaptcha_solver_unavailable", "stage": "setup"},
            )
        self._require_current()
        self.stage = "setup"
        ctoken_kwargs: Dict[str, Any] = {
            "publishable_key": self.publishable_key,
            "payment_method": pm,
            "setup_future_usage": "off_session",
            "card": (None if pm else getattr(self, "card", None)),
            "billing": (None if pm else getattr(self, "billing", None)),
            "radar_token": token,
            "time_on_page_ms": int((time.time() - (self._t0 or 0)) * 1000),
            "currency": self.currency,
        }
        if not pm:
            for attr, key in (
                ("stripe_js_id", "client_session_id"),
                ("guid", "guid"),
                ("muid", "muid"),
                ("sid", "sid"),
                ("_elements_session_id", "elements_session_id"),
            ):
                val = getattr(self, attr, "")
                if val:
                    ctoken_kwargs[key] = val
        ctoken = self.client.create_confirmation_token(**ctoken_kwargs)
        self.stage = "payment"
        return self._confirm(ctoken, True), ctoken

    # ── 主流程 ────────────────────────────────────────────
    def pay(self) -> PaymentOutcome:
        if not self.checkout_id.startswith(("oaics_", "cs_live_", "cs_test_")):
            raise DomainError(ErrorCode.PAYMENT_DECLINED, f"不是 custom checkout 会话：{self.checkout_url[:80]}")
        if not self.publishable_key.startswith(("pk_live_", "pk_test_")):
            raise DomainError(ErrorCode.CHECKOUT_UPSTREAM_ERROR, "缺少可用的 publishable_key")

        out = PaymentOutcome()

        # ① Sentinel（失败不阻断，先跑通链路）
        try:
            log("① 铸造 Sentinel 令牌")
            self._require_current()
            self.client.mint_sentinel(flow="chatgpt_checkout", page_url=self.checkout_url)
            log("   已挂 openai-sentinel-token")
        except Exception as exc:  # noqa: BLE001
            log(f"   Sentinel 未拿到，继续：{str(exc)[:100]}")

        import time as _time
        self._t0 = _time.time()

        # ①b 暖场：让 Radar 看到真实会话该有的请求序列
        try:
            self._warmup()
        except ObservedBillingConflict:
            raise
        except Exception as exc:  # noqa: BLE001
            log(f"   暖场整体失败，继续：{str(exc)[:70]}")

        # ② 对齐 HAR：卡号直接交给 confirmation_tokens，不先造 pm_
        pm = ""
        if self.external_pm:
            pm = self.external_pm
            self.payment_method_id = pm
            log(f"② 复用浏览器产出的 {pm[:14]}…")
        else:
            log("② 跳过 payment_methods，卡号直传 confirmation_tokens（对齐 HAR）")

        # ③ ctoken_ + ④ confirm
        log("③ confirmation_tokens + ④ checkout/confirm")
        confirmed, ctoken = self._confirm_with_ctoken(pm)
        if isinstance(confirmed, dict):
            self.confirmed = confirmed

        # classify 期望 HTTP 包装 {status, body}；这里只借它抽错误字段，
        # 状态由本方法自己判（hosted 流程的状态机不适用于 custom）。
        if self.is_stripe_custom and self.credentials_current():
            self.client.credentials_current = self.credentials_current
            log("④b finalize custom checkout → PaymentIntent")
            confirmed = self.client.finalize_stripe_custom_checkout(
                checkout_session_id=self.checkout_id,
                publishable_key=self.publishable_key,
                checkout_url=self.checkout_url,
                processor_entity=_processor_from_checkout_url(self.checkout_url),
                confirmed=confirmed,
            )
            if isinstance(confirmed, dict):
                self.confirmed = confirmed

        _pi = _intent_object(confirmed)
        log(f"   confirm: status={confirmed.get('status')} type={confirmed.get('type')} "
            f"pi={str(_pi.get('id') or '')[:12]} pi_status={_pi.get('status')}")

        scanned = StripeProtocol.classify(
            {"status": 200, "body": confirmed},
            _pi if (_pi and not isinstance(confirmed.get("payment_intent"), dict)) else None,
        )
        out.code = scanned.code
        out.decline_code = scanned.decline_code
        out.message = scanned.message
        out.intent_status = scanned.intent_status
        out.charge_id = scanned.charge_id
        out.payment_method_id = scanned.payment_method_id or pm
        out.raw = {"confirm": confirmed}

        # 被风控/资格拦截
        if checkout_confirm_blocked(confirmed):
            out.state = "card_declined" if scanned.declined else "unknown"
            out.message = checkout_confirm_message(confirmed) or "未取得扣款确认"
            return out

        state = submission_state(confirmed)
        if state in {"failed", "declined", "canceled", "cancelled"}:
            out.state = "card_declined" if scanned.declined else "unknown"
            out.message = out.message or f"ChatGPT 未完成确认: {state}"
            log(f"   确认失败：{state}")
            return out

        intent_id, intent_secret, return_url = payment_intent_from_confirm(confirmed)
        out.intent_id = intent_id or None
        if intent_id.startswith("pi_"):
            self.intent_id = intent_id
        pi_status = scanned.intent_status
        nested = _intent_object(confirmed)

        if scanned.state in {"paid", "card_declined", "pending"}:
            if scanned.state == "paid":
                self._record_receipt_from_intent(nested, confirmed)
                if (
                    getattr(self, "receipt_evidence", None) is None
                    and intent_id.startswith("pi_")
                    and intent_secret
                    and hasattr(getattr(self, "client", None), "retrieve_stripe_intent")
                ):
                    live_pi = self.client.retrieve_stripe_intent(
                        intent_id=intent_id,
                        client_secret=intent_secret,
                        publishable_key=self.publishable_key,
                    )
                    self._record_receipt_from_intent(live_pi, confirmed)
            out.state = scanned.state
            return out

        # 3DS：纯协议无法完成
        if pi_status == "requires_action":
            if intent_id and intent_secret:
                try:
                    self._require_current()
                    live = self.client.retrieve_stripe_intent(
                        intent_id=intent_id,
                        client_secret=intent_secret,
                        publishable_key=self.publishable_key,
                    )
                    live_status = str(live.get("status") or "")
                    out.intent_status = live_status or pi_status
                    if intent_id.startswith("pi_") and live_status == "succeeded":
                        self._record_receipt_from_intent(live, confirmed, check_envelope_paid=False)
                        out.state = "paid"
                        return out
                    if live_status == "requires_payment_method":
                        out.state = StripeProtocol.classify({"body": live}, None).state
                        return out
                except Exception as exc:  # noqa: BLE001
                    log(f"   读取 intent 失败：{str(exc)[:80]}")
            out.state = "challenge_required"
            na = nested.get("next_action") or {}
            sdk = (na.get("use_stripe_sdk") or {}) if isinstance(na, dict) else {}
            kind = str(sdk.get("type") or na.get("type") or "")
            out.raw["next_action"] = na
            if kind == "intent_confirmation_challenge":
                out.message = "被 hCaptcha 人机验证拦截（intent_confirmation_challenge）"
                log("   命中 hCaptcha 挑战，纯协议放弃本单")
            else:
                out.message = f"需要 3DS 验证（{kind or 'requires_action'}），纯协议无法完成"
                log(f"   需要 3DS（{kind or '未知类型'}），纯协议放弃本单")
            return out

        # 还差一次 Stripe 侧确认
        if intent_id.startswith("pi_") and intent_secret and pi_status == "requires_confirmation":
            if not return_url:
                return_url = stripe_verify_url(self.checkout_id)
            log("⑤ Stripe payment_intents/confirm")
            # Stripe 侧要求 ctoken 带 setup_future_usage（订阅要保存卡片），
            # 而 ChatGPT 侧的 confirm 用的是另一个 token，两者可以不同。
            intent_ctoken = ctoken
            # 只有走 pm_ 路径时才需要另建 ctoken；卡号直传路径下 ctoken 已经
            # 带好卡数据与 radar token，直接用，不必也不能再建（无 pm_ 会 400）。
            if pm:
                try:
                    self._require_current()
                    intent_ctoken = self.client.create_confirmation_token(
                        publishable_key=self.publishable_key,
                        payment_method=pm,
                        setup_future_usage="off_session",
                    )
                    log(f"   intent ctoken {intent_ctoken[:14]}… (off_session)")
                except Exception as exc:  # noqa: BLE001
                    log(f"   intent ctoken 创建失败，复用原 token：{str(exc)[:70]}")
            self._require_current()
            http_status, final = self.confirm_intent_raw(
                intent_id=intent_id,
                client_secret=intent_secret,
                ctoken=intent_ctoken,
                return_url=return_url,
            )
            if http_status >= 400:
                err = final.get("error") if isinstance(final.get("error"), dict) else {}
                code = str(err.get("code") or "")
                decline = str(err.get("decline_code") or "")
                msg = str(err.get("message") or f"Stripe HTTP {http_status}")
                out.code = code or out.code
                out.decline_code = decline or out.decline_code
                # 402 的错误体里没有 PaymentIntent 状态；
                # 不能沿用第 ④ 步 ChatGPT 的 submission status（那是 "success"，
                # 只表示「确认请求被接受」，不是扣款结果）。
                out.intent_status = str(final.get("status") or "") or None
                out.raw["final"] = final
                kind = "payment_intents" if intent_id.startswith("pi_") else "setup_intents"
                self.last_http_trace = build_redacted_http_trace(
                    title="Stripe PaymentIntent 确认",
                    method="POST",
                    url=f"{STRIPE_BASE}/v1/{kind}/{intent_id}/confirm",
                    http_status=http_status,
                    stage="payment_confirm",
                    request_form={"confirmation_token": intent_ctoken, "return_url": return_url},
                    response_json=final,
                )
                if code == "card_declined" or decline:
                    out.state = "card_declined"
                    out.message = decline_message(redact_sensitive(decline or code or msg))
                    log(f"   拒卡 {code}/{decline}：{msg[:90]}")
                else:
                    out.state = "unknown"
                    out.message = redact_sensitive(msg)[:200]
                    log(f"   Stripe {http_status}：{msg[:90]}")
                return out

            import json as _json
            log(f"   ⑤ 原始响应 HTTP {http_status}: {_json.dumps(final, ensure_ascii=False)[:600]}")
            final_scanned = StripeProtocol.classify({"status": http_status, "body": final}, None)
            out.code = final_scanned.code or out.code
            out.decline_code = final_scanned.decline_code or out.decline_code
            out.message = final_scanned.message or out.message
            out.intent_status = final_scanned.intent_status or out.intent_status
            out.charge_id = final_scanned.charge_id or out.charge_id
            out.raw["final"] = final

            final_status = str(final.get("status") or "")
            if final_status == "succeeded":
                self._record_receipt_from_intent(final, confirmed, check_envelope_paid=False)
                out.state = "paid"
            elif final_status in {"requires_payment_method", "canceled", "cancelled"}:
                out.state = "card_declined" if final_scanned.declined else "unknown"
            elif final_status == "requires_action":
                out.state = "challenge_required"
                out.message = out.message or "需要 3DS 验证，纯协议无法完成"
            elif final_status in {"processing", "requires_capture"}:
                out.state = "pending"
            else:
                out.state = "unknown"
            return out

        out.state = "unknown"
        out.message = out.message or f"未预期的确认结果：{state or pi_status or '空'}"
        return out

    # ── 便捷入口 ──────────────────────────────────────────
    def pay_from_url(self, retries: int = 3) -> PaymentOutcome:
        """A transport error can occur after submission; never replay the payment."""
        try:
            return self.pay()
        finally:
            proxy = getattr(self, "proxy", None)
            attempt_id = getattr(self, "purchase_attempt_id", "")
            if proxy and attempt_id:
                from gss_core.proxies import release_sid_lease

                release_sid_lease(attempt_id, role="checkout")
