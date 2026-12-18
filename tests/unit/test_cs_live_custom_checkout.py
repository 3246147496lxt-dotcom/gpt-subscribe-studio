"""Regression tests for Stripe cs_live_ custom checkout via PlusProtocol & orders router."""

from __future__ import annotations

import asyncio
import json
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from urllib.parse import parse_qs

import pytest

from gss_contracts.errors import DomainError, ErrorCode
from gss_contracts.models import Mode, Order, OrderStatus, Plan
from gss_core.chatgpt import ChatGPTClient, CheckoutAmountChanged, expected_amount_minor
from gss_core.plus_protocol import PlusProtocol
from gss_core.vault import OrderSecrets, vault


class _FakeResp:
    def __init__(self, status_code: int = 200, payload: dict | None = None):
        self.status_code = status_code
        self._payload = payload or {}
        self.text = json.dumps(self._payload)
        self.content = self.text.encode("utf-8")
        self.headers = {}

    def json(self):
        return self._payload


def _card():
    return {"number": "0" * 16, "cvc": "000", "exp_month": "12", "exp_year": "33"}


def _billing():
    return {
        "name": "Daniel Mercer",
        "email": "billing@example.com",
        "line1": "1425 SW Morrison Street",
        "city": "Portland",
        "state": "OR",
        "postal_code": "97205",
        "country": "US",
    }


def _make_cs_order(monkeypatch, *, amount: str = "96729", currency: str = "CLP", cs_id: str = "cs_live_reg123"):
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    order = Order(
        idempotency_key=f"cs-live-{cs_id}",
        purchase_attempt_id=f"pa_{cs_id}",
        plan=Plan.PRO_LITE,
        billing_country="US",
        mode=Mode(),
        status=OrderStatus.AWAITING_PAYMENT,
        amount=Decimal(amount),
    )
    store.orders[order.id] = order
    view = store.view(order.id)
    view.checkout_url = f"https://chatgpt.com/checkout/openai_llc/{cs_id}"
    view.checkout_session_id = cs_id
    view.checkout_kind = "custom"
    view.publishable_key = "pk_test_fixture"
    view.amount = amount
    view.currency = currency
    view.payment_status = "unpaid"
    view.delivery_status = "pending"
    view.confirm_return_url = (
        f"https://chatgpt.com/checkout/verify?stripe_session_id={cs_id}"
        "&processor_entity=openai_llc&source=chatgpt_web_merged&plan_type=prolite"
    )
    vault.put(order.id, OrderSecrets(
        session=json.dumps({"accessToken": "tok_fixture"}),
        account_id="acct_fixture",
        checkout_session_id=cs_id,
        publishable_key="pk_test_fixture",
        exit_country="CL",
        purchase_attempt_id=f"pa_{cs_id}",
    ))
    monkeypatch.setattr(orders_router, "_verified_order_billing", lambda *a, **kw: None)
    return order, view


def test_expected_amount_minor_supports_line_item_group():
    assert expected_amount_minor({"line_item_group": {"due": 86365, "subtotal": 80000}}) == 86365
    assert expected_amount_minor({"line_item_group": {"total": 96729}}) == 96729


def test_cs_live_proceeds_without_solver_and_syncs_telemetry_and_receipt(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    stripe_posts = []
    app_posts = []

    class FakeStripeHttp:
        headers = {}

        def post(self, url, data=None, timeout=None, **kw):
            fields = {k: v[-1] for k, v in parse_qs(str(data or "")).items()}
            stripe_posts.append((url, fields))
            if url.endswith("/v1/confirmation_tokens"):
                return _FakeResp(200, {"id": "ctoken_fixture"})
            if url.endswith("/init"):
                return _FakeResp(200, {"id": "cs_live_ok1", "currency": "clp", "total_summary": {"due": 96729}, "init_checksum": "chk_1"})
            if url.endswith("/v1/payment_pages/cs_live_ok1"):
                # Simulate empty server-updated response -> must fall back to /init
                return _FakeResp(200, {})
            if url.endswith("/confirm"):
                return _FakeResp(200, {"id": "cs_live_ok1", "submission_attempt": {"state": "requires_approval"}})
            if url.endswith("/poll"):
                # Publishable-key nested PI without amount_received
                return _FakeResp(200, {
                    "id": "cs_live_ok1",
                    "status": "complete",
                    "payment_status": "paid",
                    "currency": "clp",
                    "submission_attempt": {
                        "state": "succeeded",
                        "payment_intent": {
                            "id": "pi_3CsLiveOk1",
                            "object": "payment_intent",
                            "status": "succeeded",
                            "amount": 96729,
                            "currency": "clp",
                        },
                    },
                })
            return _FakeResp(200, {})

        def get(self, url, params=None, timeout=None, **kw):
            return _FakeResp(200, {"session_id": "els_1", "config_id": "cfg_1"})

    class FakeAppHttp:
        headers = {}

        def post(self, url, json=None, headers=None, timeout=None, **kw):
            app_posts.append((url, json or {}))
            if url.endswith("/checkout/taxes"):
                return _FakeResp(200, {"checkout_session": {"amount_total": 96729}})
            if url.endswith("/checkout/approve"):
                return _FakeResp(200, {"result": "approved", "status": "approved"})
            return _FakeResp(200, {})

    def _fake_from_raw(raw, proxy=None, **kw):
        c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
        c._http = FakeAppHttp()
        c._stripe_http = FakeStripeHttp()
        c.mint_sentinel = lambda **k: None
        return c

    monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(orders_router, "_verify_after_payment", AsyncMock(return_value=True))
    order, view = _make_cs_order(monkeypatch, amount="96729", currency="CLP", cs_id="cs_live_ok1")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "paid", out
        assert out.payment_status == "succeeded"
        assert view.observed_payment_id == "pi_3CsLiveOk1"
        ctoken_fields = next(f for u, f in stripe_posts if u.endswith("/v1/confirmation_tokens"))
        confirm_fields = next(f for u, f in stripe_posts if u.endswith("/confirm"))
        assert "payment_method_data[radar_options][hcaptcha_token]" not in ctoken_fields
        assert ctoken_fields["payment_method_data[guid]"] == confirm_fields["guid"]
        assert ctoken_fields["payment_method_data[muid]"] == confirm_fields["muid"]
        assert ctoken_fields["payment_method_data[sid]"] == confirm_fields["sid"]
        assert ctoken_fields["client_attribution_metadata[client_session_id]"] == confirm_fields["elements_session_client[stripe_js_id]"]
        assert "source=chatgpt_web_merged" in confirm_fields["return_url"]
        assert confirm_fields["expected_amount"] == "96729"
        assert not any(u.endswith("/payments/checkout/confirm") for u, _ in app_posts)
    finally:
        vault.drop(order.id)
        store.clear()


def test_cs_live_pre_confirm_solver_failure_fails_without_unknown_lock(monkeypatch):
    monkeypatch.setenv("GSS_LLM_SOLVER_URL", "http://127.0.0.1:9")
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(PlusProtocol, "_hcaptcha_token", lambda self: "")
    order, view = _make_cs_order(monkeypatch, cs_id="cs_live_solver_down")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "failed"
        assert out.code == "hcaptcha_solver_unavailable"
        assert order.status is OrderStatus.FAILED
        assert view.payment_status == "failed"
        assert "hCaptcha" in (view.last_error or "")
    finally:
        vault.drop(order.id)
        store.clear()


def test_cs_live_tax_drop_accepted_and_tax_increase_fails_pre_confirm(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    def _run_with_tax(cs_id: str, stripe_tax_due: int):
        confirm_called = []

        class FakeStripeHttp:
            headers = {}

            def post(self, url, data=None, timeout=None, **kw):
                if url.endswith("/v1/confirmation_tokens"):
                    return _FakeResp(200, {"id": "ctoken_fixture"})
                if url.endswith("/init"):
                    return _FakeResp(200, {"id": cs_id, "currency": "clp", "total_summary": {"due": 96729}})
                if url.endswith(f"/v1/payment_pages/{cs_id}"):
                    return _FakeResp(200, {"id": cs_id, "currency": "clp", "total_summary": {"due": stripe_tax_due}})
                if url.endswith("/confirm"):
                    confirm_called.append(parse_qs(str(data or ""))["expected_amount"][0])
                    return _FakeResp(200, {
                        "id": cs_id,
                        "status": "complete",
                        "payment_status": "paid",
                        "currency": "clp",
                        "payment_intent": {
                            "id": f"pi_{cs_id}",
                            "object": "payment_intent",
                            "status": "succeeded",
                            "amount": stripe_tax_due,
                            "currency": "clp",
                        },
                    })
                return _FakeResp(200, {})

            def get(self, url, **kw):
                return _FakeResp(200, {})

        class FakeAppHttp:
            headers = {}

            def post(self, url, **kw):
                if url.endswith("/checkout/taxes"):
                    return _FakeResp(200, {"checkout_session": {"amount_total": 96729}})
                return _FakeResp(200, {})

        def _fake_from_raw(raw, proxy=None, **kw):
            c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
            c._http = FakeAppHttp()
            c._stripe_http = FakeStripeHttp()
            c.mint_sentinel = lambda **k: None
            return c

        monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
        monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
        monkeypatch.setattr(orders_router, "_verify_after_payment", AsyncMock(return_value=True))
        order, view = _make_cs_order(monkeypatch, amount="96729", currency="CLP", cs_id=cs_id)
        try:
            out = asyncio.run(orders_router.pay_order_protocol(
                order.id,
                orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
            ))
            return out, order.status, view.amount, view.tax_delta, confirm_called
        finally:
            vault.drop(order.id)
            store.clear()

    out_drop, st_drop, amt_drop, delta_drop, calls_drop = _run_with_tax("cs_live_drop", 86365)
    assert out_drop.state == "paid"
    assert amt_drop == "86365"
    assert delta_drop == "10364"
    assert calls_drop == ["86365"]

    out_inc, st_inc, amt_inc, _, calls_inc = _run_with_tax("cs_live_inc", 115000)
    assert out_inc.state == "failed"
    assert out_inc.code == "quote_changed"
    assert st_inc is OrderStatus.FAILED
    assert amt_inc == "96729"
    assert calls_inc == []


def test_cs_live_pre_vs_post_confirm_exceptions(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    def _run_fail(cs_id: str, fail_at: str):
        class FakeStripeHttp:
            headers = {}

            def post(self, url, data=None, timeout=None, **kw):
                if url.endswith("/v1/confirmation_tokens"):
                    if fail_at == "ctoken":
                        return _FakeResp(500, {"error": {"code": "api_error", "message": "boom"}})
                    return _FakeResp(200, {"id": "ctoken_fixture"})
                if url.endswith("/init"):
                    if fail_at == "init_net":
                        raise OSError("TLS reset")
                    return _FakeResp(200, {"id": cs_id, "currency": "clp", "total_summary": {"due": 96729}})
                if url.endswith("/confirm"):
                    if fail_at == "confirm_500":
                        return _FakeResp(500, {"error": {"code": "api_error", "message": "after submit"}})
                    if fail_at == "confirm_net":
                        raise OSError("socket hangup after confirm")
                return _FakeResp(200, {})

            def get(self, url, **kw):
                return _FakeResp(200, {})

        class FakeAppHttp:
            headers = {}

            def post(self, url, **kw):
                return _FakeResp(200, {})

        def _fake_from_raw(raw, proxy=None, **kw):
            c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
            c._http = FakeAppHttp()
            c._stripe_http = FakeStripeHttp()
            c.mint_sentinel = lambda **k: None
            return c

        monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
        monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
        order, view = _make_cs_order(monkeypatch, cs_id=cs_id)
        try:
            out = asyncio.run(orders_router.pay_order_protocol(
                order.id,
                orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
            ))
            return out, order.status, view.failure_trace
        finally:
            vault.drop(order.id)
            store.clear()

    out, st, trace = _run_fail("cs_live_f1", "ctoken")
    assert out.state == "failed" and st is OrderStatus.FAILED and isinstance(trace, dict)

    out, st, _ = _run_fail("cs_live_f2", "init_net")
    assert out.state == "failed" and out.code == "pre_confirm_transport_error" and st is OrderStatus.FAILED

    out, st, trace = _run_fail("cs_live_f3", "confirm_500")
    assert out.state == "unknown" and st is OrderStatus.UNKNOWN and isinstance(trace, dict)

    out, st, _ = _run_fail("cs_live_f4", "confirm_net")
    assert out.state == "unknown" and st is OrderStatus.UNKNOWN


def test_cs_live_step5_intent_confirm_records_receipt_without_amount_received(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    class FakeStripeHttp:
        headers = {}

        def post(self, url, data=None, timeout=None, **kw):
            if url.endswith("/v1/confirmation_tokens"):
                return _FakeResp(200, {"id": "ctoken_fixture"})
            if url.endswith("/init"):
                return _FakeResp(200, {"id": "cs_live_s5", "currency": "clp", "total_summary": {"due": 96729}})
            if url.endswith("/confirm"):
                return _FakeResp(200, {
                    "id": "cs_live_s5",
                    "payment_intent": {
                        "id": "pi_3Step5",
                        "client_secret": "pi_3Step5_secret_abc",
                        "status": "requires_confirmation",
                    },
                })
            return _FakeResp(200, {})

        def get(self, url, **kw):
            return _FakeResp(200, {})

    class FakeAppHttp:
        headers = {}

        def post(self, url, **kw):
            return _FakeResp(200, {})

    def _fake_from_raw(raw, proxy=None, **kw):
        c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
        c._http = FakeAppHttp()
        c._stripe_http = FakeStripeHttp()
        c.mint_sentinel = lambda **k: None
        return c

    monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(
        PlusProtocol,
        "confirm_intent_raw",
        lambda self, **kw: (200, {"id": "pi_3Step5", "object": "payment_intent", "status": "succeeded", "amount": 96729, "currency": "clp"}),
    )
    monkeypatch.setattr(orders_router, "_verify_after_payment", AsyncMock(return_value=True))
    order, view = _make_cs_order(monkeypatch, amount="96729", currency="CLP", cs_id="cs_live_s5")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "paid", out
        assert view.observed_payment_id == "pi_3Step5"
    finally:
        vault.drop(order.id)
        store.clear()


def test_cs_live_step5_and_requires_action_accept_stale_unpaid_envelope_and_null_received(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    def _run_case(cs_id: str, initial_pi_status: str, final_pi: dict):
        class FakeStripeHttp:
            headers = {}

            def post(self, url, data=None, timeout=None, **kw):
                if url.endswith("/v1/confirmation_tokens"):
                    return _FakeResp(200, {"id": "ctoken_fixture"})
                if url.endswith("/init"):
                    return _FakeResp(200, {"id": cs_id, "currency": "clp", "total_summary": {"due": 96729}})
                if url.endswith("/confirm"):
                    return _FakeResp(200, {
                        "id": cs_id,
                        "status": "open",
                        "payment_status": "unpaid",
                        "currency": "clp",
                        "payment_intent": {
                            "id": f"pi_{cs_id}",
                            "client_secret": f"pi_{cs_id}_secret_abc",
                            "status": initial_pi_status,
                        },
                    })
                return _FakeResp(200, {})

            def get(self, url, **kw):
                return _FakeResp(200, {})

        class FakeAppHttp:
            headers = {}

            def post(self, url, **kw):
                return _FakeResp(200, {})

        def _fake_from_raw(raw, proxy=None, **kw):
            c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
            c._http = FakeAppHttp()
            c._stripe_http = FakeStripeHttp()
            c.mint_sentinel = lambda **k: None
            c.retrieve_stripe_intent = lambda **k: dict(final_pi)
            return c

        monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
        monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
        monkeypatch.setattr(PlusProtocol, "confirm_intent_raw", lambda self, **kw: (200, dict(final_pi)))
        monkeypatch.setattr(orders_router, "_verify_after_payment", AsyncMock(return_value=True))
        order, view = _make_cs_order(monkeypatch, amount="96729", currency="CLP", cs_id=cs_id)
        try:
            out = asyncio.run(orders_router.pay_order_protocol(
                order.id,
                orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
            ))
            return out, view.observed_payment_id
        finally:
            vault.drop(order.id)
            store.clear()

    out_s5, pid_s5 = _run_case(
        "cs_live_s5unpaid",
        "requires_confirmation",
        {"id": "pi_cs_live_s5unpaid", "object": "payment_intent", "status": "succeeded", "amount_received": None, "amount": 96729, "currency": "clp"},
    )
    assert out_s5.state == "paid" and pid_s5 == "pi_cs_live_s5unpaid"

    out_ra, pid_ra = _run_case(
        "cs_live_raunpaid",
        "requires_action",
        {"id": "pi_cs_live_raunpaid", "object": "payment_intent", "status": "succeeded", "amount": 96729, "currency": "clp"},
    )
    assert out_ra.state == "paid" and pid_ra == "pi_cs_live_raunpaid"

    # Explicit amount_received=0 must NOT fall back to amount.
    out_zero, pid_zero = _run_case(
        "cs_live_zero",
        "requires_confirmation",
        {"id": "pi_cs_live_zero", "object": "payment_intent", "status": "succeeded", "amount_received": 0, "amount": 96729, "currency": "clp"},
    )
    assert out_zero.state == "unknown" and pid_zero is None


def test_cs_live_step5_error_records_redacted_failure_trace(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    class FakeStripeHttp:
        headers = {}

        def post(self, url, data=None, timeout=None, **kw):
            if url.endswith("/v1/confirmation_tokens"):
                return _FakeResp(200, {"id": "ctoken_secret_val"})
            if url.endswith("/init"):
                return _FakeResp(200, {"id": "cs_live_s5err", "currency": "clp", "total_summary": {"due": 96729}})
            if url.endswith("/confirm"):
                return _FakeResp(200, {
                    "id": "cs_live_s5err",
                    "payment_status": "unpaid",
                    "payment_intent": {"id": "pi_3Err5", "client_secret": "pi_3Err5_secret_DO_NOT_LEAK", "status": "requires_confirmation"},
                })
            return _FakeResp(200, {})

        def get(self, url, **kw):
            return _FakeResp(200, {})

    def _fake_from_raw(raw, proxy=None, **kw):
        c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
        c._http = SimpleNamespace(headers={}, post=lambda *a, **k: _FakeResp(200, {}))
        c._stripe_http = FakeStripeHttp()
        c.mint_sentinel = lambda **k: None
        return c

    monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(
        PlusProtocol,
        "confirm_intent_raw",
        lambda self, **kw: (402, {"error": {"code": "card_declined", "decline_code": "insufficient_funds", "message": "Your card has insufficient funds."}}),
    )
    order, view = _make_cs_order(monkeypatch, cs_id="cs_live_s5err")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "card_declined"
        assert isinstance(view.failure_trace, dict)
        assert view.failure_trace["http_status"] == 402
        dumped = json.dumps(view.failure_trace)
        assert "DO_NOT_LEAK" not in dumped
        assert "ctoken_secret_val" not in dumped
    finally:
        vault.drop(order.id)
        store.clear()


def test_oaics_pm_lower_quote_syncs_receipt_expected_minor(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store

    class FakeStripeHttp:
        headers = {}

        def post(self, url, data=None, timeout=None, **kw):
            if url.endswith("/v1/confirmation_tokens"):
                return _FakeResp(200, {"id": "ctoken_pm"})
            return _FakeResp(200, {})

    class FakeAppHttp:
        headers = {}

        def post(self, url, **kw):
            if url.endswith("/checkout/taxes"):
                return _FakeResp(200, {"checkout_session": {"amount_total": 86365}})
            if url.endswith("/checkout/confirm"):
                return _FakeResp(200, {
                    "checkout_session_id": "oaics_drop1",
                    "status": "complete",
                    "payment_status": "paid",
                    "currency": "clp",
                    "payment_intent": {
                        "id": "pi_oaics_drop1",
                        "object": "payment_intent",
                        "status": "succeeded",
                        "amount_received": 86365,
                        "currency": "clp",
                    },
                })
            return _FakeResp(200, {})

    def _fake_from_raw(raw, proxy=None, **kw):
        c = ChatGPTClient(access_token="tok_fixture", proxy=proxy)
        c._http = FakeAppHttp()
        c._stripe_http = FakeStripeHttp()
        c.mint_sentinel = lambda **k: None
        return c

    monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(_fake_from_raw))
    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(orders_router, "_verify_after_payment", AsyncMock(return_value=True))
    monkeypatch.setattr(orders_router, "resolve_protocol_payment_method", lambda payload: "pm_fixture123")
    order, view = _make_cs_order(monkeypatch, amount="96729", currency="CLP", cs_id="oaics_drop1")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(billing=_billing()),
        ))
        assert out.state == "paid", out
        assert view.amount == "86365"
        assert view.tax_delta == "10364"
        assert view.observed_payment_id == "pi_oaics_drop1"
    finally:
        vault.drop(order.id)
        store.clear()


def test_post_stripe_form_does_not_strip_non_unknown_or_protected_confirm_params():
    from gss_core.chatgpt_parsers import _stripe_unknown_param

    assert _stripe_unknown_param({"error": {"code": "invalid_request_error", "param": "expected_amount", "message": "Amount mismatch"}}) == ""
    assert _stripe_unknown_param({"error": {"code": "parameter_unknown", "param": "extra_flag", "message": "Received unknown parameter: extra_flag"}}) == "extra_flag"
    assert _stripe_unknown_param({"error": {"message": "Received unrecognized parameter: foo[bar]"}}) == "foo[bar]"

    calls = []

    class FakeHttp:
        def post(self, url, data=None, timeout=None):
            fields = {k: v[-1] for k, v in parse_qs(str(data or "")).items()}
            calls.append(fields)
            if len(calls) == 1 and "extra_flag" in fields:
                return _FakeResp(400, {"error": {"code": "parameter_unknown", "param": "extra_flag", "message": "Received unknown parameter: extra_flag"}})
            if "bad_amount" in fields:
                return _FakeResp(400, {"error": {"code": "invalid_request_error", "param": "expected_amount", "message": "expected_amount does not match"}})
            if "prot_unknown" in fields:
                return _FakeResp(400, {"error": {"code": "parameter_unknown", "param": "expected_amount", "message": "Received unknown parameter: expected_amount"}})
            return _FakeResp(200, {"ok": True})

    client = ChatGPTClient(access_token="tok_fixture")
    client._stripe_http = FakeHttp()

    # Unknown optional param is stripped and retried once.
    res = client._post_stripe_form("https://api.stripe.com/v1/payment_pages/cs_1/confirm", {"expected_amount": "100", "extra_flag": "1"})
    assert res == {"ok": True} and len(calls) == 2 and "extra_flag" not in calls[1]

    # Non-unknown error.param must NOT retry or strip.
    calls.clear()
    with pytest.raises(DomainError):
        client._post_stripe_form("https://api.stripe.com/v1/payment_pages/cs_1/confirm", {"expected_amount": "100", "bad_amount": "1"})
    assert len(calls) == 1

    # Protected param on /confirm must NOT be stripped even if flagged parameter_unknown.
    calls.clear()
    with pytest.raises(DomainError):
        client._post_stripe_form("https://api.stripe.com/v1/payment_pages/cs_1/confirm", {"expected_amount": "100", "prot_unknown": "1"})
    assert len(calls) == 1


def test_pre_confirm_internal_error_ctor_error_and_stripe_protocol_guard(monkeypatch):
    monkeypatch.delenv("GSS_LLM_SOLVER_URL", raising=False)
    monkeypatch.setenv("GSS_HAR_TELEMETRY", "off")
    from gss_api.routers import orders as orders_router
    from gss_api.store import store
    from gss_core.stripe_protocol import StripeProtocol

    # 1. Non-transport exception before confirm -> pre_confirm_internal_error (not transport).
    def _boom_ctoken(self, pm):
        raise KeyError("missing_field")

    monkeypatch.setattr(ChatGPTClient, "mint_sentinel", lambda self, **k: None)
    monkeypatch.setattr(PlusProtocol, "_warmup", lambda self: None)
    monkeypatch.setattr(PlusProtocol, "_confirm_with_ctoken", _boom_ctoken)
    order, view = _make_cs_order(monkeypatch, cs_id="cs_live_int_err")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "failed" and out.code == "pre_confirm_internal_error" and order.status is OrderStatus.FAILED
    finally:
        vault.drop(order.id)
        store.clear()

    # 2. PlusProtocol constructor raising before append -> failed, not unknown.
    monkeypatch.setattr("gss_core.plus_protocol.ChatGPTClient.from_raw_session", staticmethod(lambda *a, **k: (_ for _ in ()).throw(ValueError("bad session"))))
    order, view = _make_cs_order(monkeypatch, cs_id="cs_live_ctor_err")
    try:
        out = asyncio.run(orders_router.pay_order_protocol(
            order.id,
            orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
        ))
        assert out.state == "failed" and out.code == "pre_confirm_internal_error" and order.status is OrderStatus.FAILED
    finally:
        vault.drop(order.id)
        store.clear()

    # 3. StripeProtocol pre-confirm vs post-confirm guard.
    for post_confirm, cs_id, expected_state in [
        (False, "cs_live_sp_pre", "failed"),
        (True, "cs_live_sp_post", "unknown"),
    ]:
        def _fake_pay_from_url(self, url, retries=0, _post=post_confirm):
            if _post:
                self.confirmation_started = True
            raise OSError("socket reset")

        monkeypatch.setattr(StripeProtocol, "pay_from_url", _fake_pay_from_url)
        order, view = _make_cs_order(monkeypatch, cs_id=cs_id)
        view.checkout_kind = "hosted"
        order.plan = Plan.PRO_LITE
        try:
            out = asyncio.run(orders_router.pay_order_protocol(
                order.id,
                orders_router.ProtocolPayRequest(card=_card(), billing=_billing()),
            ))
            assert out.state == expected_state, (cs_id, out)
        finally:
            vault.drop(order.id)
            store.clear()


def test_plus_protocol_stripe_client_enables_tls_verification(monkeypatch):
    seen = {}

    class FakeClient:
        def __init__(self, **kwargs):
            seen.update(kwargs)

    monkeypatch.setattr("gss_core.plus_protocol.httpx.Client", FakeClient)
    pp = object.__new__(PlusProtocol)
    pp.credentials_current = lambda: True
    pp._http = None
    pp.proxy = None
    pp.timeout = 10.0
    pp.headers = {}
    pp._stripe()
    assert seen.get("verify") is True


def test_stripe_protocol_confirm_sets_fence_before_post(monkeypatch):
    from gss_core.stripe_protocol import CheckoutContext, Fingerprint, StripeProtocol

    sp = StripeProtocol(publishable_key="pk_test_1")
    assert sp.confirmation_started is False
    seen = {}

    def fake_post(url, data, headers):
        seen["started_at_post"] = sp.confirmation_started
        seen["stage_at_post"] = sp.stage
        raise OSError("network dropped mid-confirm")

    monkeypatch.setattr(sp, "_post", fake_post)
    fp = Fingerprint(guid="g", muid="m", sid="s", client_session_id="c")
    ctx = CheckoutContext(config_id="cfg_123456789012", amount="2000", currency="usd", stripe_js_id="sjs_1")
    with pytest.raises(OSError):
        sp.confirm("cs_test_1", "pm_test_1", fp, ctx, None)
    assert seen == {"started_at_post": True, "stage_at_post": "payment"}
    assert sp.confirmation_started is True
