import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  SegmentedControl,
  Skeleton,
  Stack,
  Table,
  Text,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconArrowRight,
  IconBolt,
  IconCheck,
  IconClock,
  IconLockOpen,
  IconRefresh,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getHealth,
  refreshReferencePrices,
  type HealthSnapshot,
} from "../api/adminOps";
import { formatAmount } from "../api/client";
import { getFixedBillingSettings, type FixedBillingSettings } from "../api/fixedBilling";
import { getRuntimeFlags, type RuntimeFlagsSnapshot } from "../api/flags";
import { isAbortError } from "../api/http";
import {
  getOrderEvents,
  getOrderFailureDetail,
  getOrderLedger,
  reconcileOrder,
  type OrderFailureDetail,
  type OrderLedgerItem,
  type OrderLedgerPage,
} from "../api/ledger";
import {
  getQuickPay,
  getQuickPayQueue,
  type QueueStatus,
  type QuickPayEvent,
  type QuickPayJob,
} from "../api/quickPay";
import { getSystemDiagnostics, type SystemDiagnostics } from "../api/system";
import { planLabel } from "../plans";
import {
  autoRenewColor,
  autoRenewLabel,
  formatDurationClock,
  formatDurationMs,
  formatMonthDayTime,
  hasFailureReason,
  planPillTone,
  simpleOrderStatus,
} from "../utils/orderLedgerFormat";
import { AdminPageHeader } from "./AdminPageHeader";
import { CopyIdBadge } from "./CopyIdBadge";
import { JsonCodeBlock } from "./JsonCodeBlock";
import { OrderFailureDetailModal } from "./OrderFailureDetailModal";
import { OrderLedgerDetailModal } from "./OrderLedgerDetailModal";
import { OrderManualVerdictModal } from "./OrderManualVerdictModal";
import { FAILURE_LABEL, STAGE_LABEL, TIMING_LABEL } from "./quick-pay/constants";

type FeedTab = "orders" | "queue";
type OrderQuickFilter = "all" | "delivered" | "attention" | "failed";

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDiskSpace(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "-";
  if (mb >= 1024 * 1024) return `${(mb / (1024 * 1024)).toFixed(2)} TB`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${Math.round(mb)} MB`;
}

function formatClockHms(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function OpsOverviewPanel({
  active = true,
  onNavigate,
  onHealthUpdate,
  onLocksChanged,
}: {
  active?: boolean;
  onNavigate: (tab: string) => void;
  onHealthUpdate?: (health: HealthSnapshot) => void;
  onLocksChanged?: () => void;
}) {
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null);
  const [ledger, setLedger] = useState<OrderLedgerPage | null>(null);
  const [queue, setQueue] = useState<QueueStatus | null>(null);
  const [flags, setFlags] = useState<RuntimeFlagsSnapshot | null>(null);
  const [billing, setBilling] = useState<FixedBillingSettings | null>(null);

  const [loading, setLoading] = useState(false);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [fxBusy, setFxBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [feedTab, setFeedTab] = useState<FeedTab>("orders");
  const [orderFilter, setOrderFilter] = useState<OrderQuickFilter>("all");

  // Order detail & failure detail modals (interactive directly from overview)
  const [detailOrder, setDetailOrder] = useState<OrderLedgerItem | null>(null);
  const [detailEvents, setDetailEvents] = useState<QuickPayEvent[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);

  const [failureModalOrder, setFailureModalOrder] = useState<OrderLedgerItem | null>(null);
  const [failureDetail, setFailureDetail] = useState<OrderFailureDetail | null>(null);
  const [failureLoading, setFailureLoading] = useState(false);
  const [failureFetchError, setFailureFetchError] = useState<string | null>(null);
  const [verdictOrder, setVerdictOrder] = useState<OrderLedgerItem | null>(null);

  // Queue job detail modal
  const [selectedJob, setSelectedJob] = useState<QuickPayJob | null>(null);
  const [jobModalOpen, setJobModalOpen] = useState(false);
  const [jobLoading, setJobLoading] = useState(false);

  const loadAll = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [h, d, l, q, fRes, bRes] = await Promise.all([
        getHealth(signal),
        getSystemDiagnostics(signal),
        getOrderLedger({ limit: 10, offset: 0 }, signal),
        getQuickPayQueue(12, signal),
        getRuntimeFlags(signal).catch(() => null),
        getFixedBillingSettings(signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      setHealth(h);
      setDiagnostics(d);
      setLedger(l);
      setQueue(q);
      if (fRes) setFlags(fRes);
      if (bRes) setBilling(bRes);
      setLastUpdatedAt(Date.now());
      setInitialLoaded(true);
      onHealthUpdate?.(h);
    } catch (exc) {
      if (isAbortError(exc)) return;
      setError(exc instanceof Error ? exc.message : "加载运维总览数据失败");
    } finally {
      if (!signal?.aborted && !silent) {
        setLoading(false);
      }
    }
  }, [onHealthUpdate]);

  const wasActiveRef = useRef(active);

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, [loadAll]);

  useEffect(() => {
    const prev = wasActiveRef.current;
    wasActiveRef.current = active;
    if (!prev && active) {
      const controller = new AbortController();
      void loadAll(controller.signal);
      return () => controller.abort();
    }
    return undefined;
  }, [active, loadAll]);

  // Lightweight 15s auto-refresh while overview tab is active and page is visible
  useEffect(() => {
    if (!active || !autoRefresh) return undefined;
    let currentCtrl: AbortController | null = null;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      currentCtrl?.abort();
      currentCtrl = new AbortController();
      void loadAll(currentCtrl.signal, true);
    };
    const timer = window.setInterval(tick, 15_000);
    return () => {
      window.clearInterval(timer);
      currentCtrl?.abort();
    };
  }, [active, autoRefresh, loadAll]);

  async function handleRefreshFx() {
    setFxBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await refreshReferencePrices();
      setNotice(
        `实时汇率已同步（${res.status.fx_source || "-"} · 1 USD ≈ ¥${res.status.usd_cny_rate ?? "-"}）。`,
      );
      await loadAll();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "刷新实时汇率失败");
    } finally {
      setFxBusy(false);
    }
  }

  async function openOrderDetail(item: OrderLedgerItem) {
    setFailureModalOrder(null);
    setFailureDetail(null);
    setDetailOrder(item);
    setDetailEvents([]);
    setDetailLoading(true);
    try {
      const evs = await getOrderEvents(item.id);
      setDetailEvents(evs);
    } catch {
      setDetailEvents([]);
    } finally {
      setDetailLoading(false);
    }
  }

  async function openFailureDetail(item: OrderLedgerItem) {
    setDetailOrder(null);
    setFailureModalOrder(item);
    setFailureDetail(null);
    setFailureFetchError(null);
    setFailureLoading(true);
    try {
      const detail = await getOrderFailureDetail(item.id);
      setFailureDetail(detail);
    } catch (exc) {
      setFailureFetchError(exc instanceof Error ? exc.message : "读取失败诊断详情出错");
    } finally {
      setFailureLoading(false);
    }
  }

  async function handleReconcileOrder(orderId: string) {
    setReconcilingId(orderId);
    setNotice(null);
    setError(null);
    try {
      const res = await reconcileOrder(orderId);
      setNotice(`只读对账完成（${orderId.slice(0, 8)}）：${res.message}`);
      onLocksChanged?.();
      await loadAll();
      setDetailOrder((prev) => (prev && prev.id === orderId ? null : prev));
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "触发只读对账失败");
    } finally {
      setReconcilingId(null);
    }
  }

  async function inspectJob(jobId: string) {
    setJobModalOpen(true);
    setJobLoading(true);
    setSelectedJob(null);
    try {
      const detail = await getQuickPay(jobId);
      setSelectedJob(detail);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "读取任务详情失败");
      setJobModalOpen(false);
    } finally {
      setJobLoading(false);
    }
  }

  const flagMap = useMemo(() => {
    const out: Record<string, unknown> = {};
    for (const item of flags?.items ?? []) {
      out[item.key] = item.value;
    }
    return out;
  }, [flags]);

  const stats = ledger?.stats;
  const activeLocks = stats?.active_locks ?? 0;
  const failedChecks = diagnostics?.checks.filter((c) => c.status === "fail") ?? [];
  const warnChecks = diagnostics?.checks.filter((c) => c.status === "warn") ?? [];
  const passChecks = diagnostics?.checks.filter((c) => c.status === "pass") ?? [];

  const totalOrders = stats?.total ?? 0;
  const deliveredCount = stats?.delivered ?? 0;
  const pendingDelivCount = stats?.paid_pending_delivery ?? 0;
  const unknownCount = stats?.unknown ?? 0;
  const failedCount = stats?.failed ?? 0;
  const paidCount = deliveredCount + pendingDelivCount;
  const deliveryRateNum = totalOrders > 0 ? Math.round((deliveredCount / totalOrders) * 100) : null;

  const avgDurationMs = useMemo(() => {
    const valid = (ledger?.items ?? [])
      .map((i) => i.total_ms)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    if (valid.length === 0) return null;
    return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length);
  }, [ledger]);

  const filteredOrders = useMemo(() => {
    const list = ledger?.items ?? [];
    if (orderFilter === "all") return list;
    if (orderFilter === "delivered") {
      return list.filter((i) => i.status === "delivered" || i.status === "succeeded");
    }
    if (orderFilter === "attention") {
      return list.filter(
        (i) =>
          i.status === "unknown"
          || i.status === "verifying"
          || i.status === "paid_pending_delivery"
          || i.status === "awaiting_payment"
          || i.status === "requires_action",
      );
    }
    return list.filter((i) => i.status === "failed" || i.status === "rejected" || i.status === "declined");
  }, [ledger, orderFilter]);

  const queueRunning = health?.queue.running ?? 0;
  const queueMax = Math.max(1, health?.queue.max_concurrency ?? 1);
  const queueQueued = health?.queue.queued ?? 0;
  const queuePct = Math.min(100, Math.round((queueRunning / queueMax) * 100));

  const heroStatusTone = !health
    ? "ok"
    : health.status !== "ok" || failedChecks.length > 0
      ? "error"
      : health.queue.draining || health.fake_adapters
        ? "warn"
        : "ok";

  const heroStatusText = !health
    ? "连接中…"
    : health.queue.draining
      ? "排空中"
      : health.fake_adapters
        ? "模拟模式"
        : failedChecks.length > 0
          ? `${failedChecks.length} 项异常`
          : "运行正常";

  const directSessionOn = Boolean(flagMap.direct_session_checkout);
  const checkoutRotateOn = Boolean(flagMap.checkout_rotate);
  const plusEngineVal = String(flagMap.plus_engine || "har");
  const webhookActive = Boolean(health?.webhooks.enabled && health?.webhooks.configured);
  const webhookChannels = health?.webhooks.active_channels?.length
    ? health.webhooks.active_channels.map((c) => (c === "telegram" ? "Telegram" : "Webhook")).join(" · ")
    : "已启用";

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="总览"
        badge={
          <span className={`ops-live-pill ops-live-pill--${heroStatusTone}`}>
            <span className="ops-pulse-dot" aria-hidden="true" />
            {heroStatusText}
          </span>
        }
        subtitle={lastUpdatedAt ? `更新于 ${formatClockHms(lastUpdatedAt)}` : undefined}
        actions={
          <>
            <Tooltip label={autoRefresh ? "每 15 秒自动刷新，切后台暂停" : "点击开启自动刷新"}>
              <button
                type="button"
                className={`ops-auto-btn ${autoRefresh ? "ops-auto-btn--on" : ""}`}
                onClick={() => setAutoRefresh((v) => !v)}
              >
                <span className="ops-auto-dot" aria-hidden="true" />
                {autoRefresh ? "自动 15s" : "手动"}
              </button>
            </Tooltip>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              onClick={() => void loadAll()}
            >
              刷新
            </Button>
            <Button
              size="xs"
              leftSection={<IconBolt size={14} />}
              onClick={() => onNavigate("quick")}
            >
              内部代充
            </Button>
          </>
        }
      />

      {notice && (
        <Alert color="teal" icon={<IconCheck size={16} />} withCloseButton onClose={() => setNotice(null)}>
          {notice}
        </Alert>
      )}
      {error && (
        <Alert color="red" icon={<IconAlertCircle size={16} />} withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {activeLocks > 0 && (
        <div className="ops-alert-strip ops-alert-strip--danger" role="alert">
          <div className="ops-alert-strip-left">
            <span className="ops-alert-icon"><IconLockOpen size={16} /></span>
            <Text size="sm" fw={550}>
              有 {activeLocks} 笔订单待核对，对应账号已暂时锁定以防重复扣款。
            </Text>
          </div>
          <Button size="xs" color="red" onClick={() => onNavigate("locks")}>
            去处理
          </Button>
        </div>
      )}

      {failedChecks.length > 0 && (
        <div className="ops-alert-strip ops-alert-strip--danger" role="alert">
          <div className="ops-alert-strip-left">
            <span className="ops-alert-icon"><IconAlertCircle size={16} /></span>
            <Text size="sm" fw={550} lineClamp={1}>
              {failedChecks.length} 项自检异常：{failedChecks.map((c) => c.label).join("、")}
            </Text>
          </div>
          <Button size="xs" color="red" variant="light" onClick={() => onNavigate("diagnostics")}>
            查看自检
          </Button>
        </div>
      )}

      {(warnChecks.length > 0 || health?.reference_pricing.stale) && (
        <div className="ops-alert-strip ops-alert-strip--warn">
          <div className="ops-alert-strip-left">
            <span className="ops-alert-icon"><IconAlertTriangle size={16} /></span>
            <Text size="xs" fw={550}>
              {[
                warnChecks.length > 0 ? `自检提醒：${warnChecks[0].label}${warnChecks.length > 1 ? ` 等 ${warnChecks.length} 项` : ""}` : null,
                health?.reference_pricing.stale ? "参考汇率已过期" : null,
              ].filter(Boolean).join(" · ")}
            </Text>
          </div>
          <Group gap={6}>
            {health?.reference_pricing.stale && (
              <Button size="xs" color="orange" variant="light" loading={fxBusy} onClick={() => void handleRefreshFx()}>
                刷新汇率
              </Button>
            )}
            {warnChecks.length > 0 && (
              <Button size="xs" color="orange" variant="subtle" onClick={() => onNavigate("diagnostics")}>
                查看
              </Button>
            )}
          </Group>
        </div>
      )}

      {/* 核心指标条 */}
      <div className="ops-metric-strip">
        <button type="button" className="ops-metric-cell" onClick={() => onNavigate("history")}>
          <div className="ops-metric-head">
            <span className="ops-metric-label">订单</span>
            {deliveryRateNum != null && (
              <span className="ops-metric-tag ops-metric-tag--ok">交付 {deliveryRateNum}%</span>
            )}
          </div>
          {!initialLoaded ? (
            <Skeleton height={26} width="50%" radius="sm" />
          ) : (
            <div className="ops-metric-main">
              <span className="ops-metric-value">{totalOrders}</span>
              <span className="ops-metric-unit">已付 {paidCount}</span>
            </div>
          )}
          <div>
            <div className="ops-kpi-bar" aria-label="订单状态分布">
              {totalOrders > 0 && (
                <>
                  {deliveredCount > 0 && (
                    <div className="ops-kpi-bar-seg" style={{ width: `${(deliveredCount / totalOrders) * 100}%`, background: "#22c55e" }} />
                  )}
                  {pendingDelivCount > 0 && (
                    <div className="ops-kpi-bar-seg" style={{ width: `${(pendingDelivCount / totalOrders) * 100}%`, background: "#f59e0b" }} />
                  )}
                  {unknownCount > 0 && (
                    <div className="ops-kpi-bar-seg" style={{ width: `${(unknownCount / totalOrders) * 100}%`, background: "#3b82f6" }} />
                  )}
                  {failedCount > 0 && (
                    <div className="ops-kpi-bar-seg" style={{ width: `${(failedCount / totalOrders) * 100}%`, background: "#ef4444" }} />
                  )}
                </>
              )}
            </div>
            <div className="ops-metric-foot">
              <span className="ops-metric-foot-text">
                成功 {deliveredCount} · 失败 {failedCount}
                {pendingDelivCount + unknownCount > 0 ? ` · 待处理 ${pendingDelivCount + unknownCount}` : ""}
              </span>
              <IconArrowRight size={13} className="ops-kpi-arrow" />
            </div>
          </div>
        </button>

        <button type="button" className="ops-metric-cell" onClick={() => onNavigate("quick")}>
          <div className="ops-metric-head">
            <span className="ops-metric-label">并发队列</span>
            <span className={`ops-metric-tag ${health?.queue.draining ? "ops-metric-tag--warn" : queueRunning > 0 ? "ops-metric-tag--brand" : ""}`}>
              {health?.queue.draining ? "排空中" : queueRunning > 0 ? "执行中" : "空闲"}
            </span>
          </div>
          {!initialLoaded ? (
            <Skeleton height={26} width="45%" radius="sm" />
          ) : (
            <div className="ops-metric-main">
              <span className="ops-metric-value">{queueRunning}/{queueMax}</span>
              <span className="ops-metric-unit">排队 {queueQueued}</span>
            </div>
          )}
          <div>
            <div className="ops-kpi-bar" aria-label="并发占用">
              {queuePct > 0 && (
                <div
                  className="ops-kpi-bar-seg"
                  style={{ width: `${queuePct}%`, background: queuePct >= 90 ? "#f59e0b" : "#2563eb" }}
                />
              )}
            </div>
            <div className="ops-metric-foot">
              <span className="ops-metric-foot-text">
                {avgDurationMs != null ? `均耗 ${formatDurationMs(avgDurationMs)}` : "暂无耗时"}
              </span>
              <IconArrowRight size={13} className="ops-kpi-arrow" />
            </div>
          </div>
        </button>

        <button
          type="button"
          className={`ops-metric-cell ${activeLocks > 0 ? "ops-metric-cell--danger" : ""}`}
          onClick={() => onNavigate("locks")}
        >
          <div className="ops-metric-head">
            <span className="ops-metric-label">资金锁</span>
            <span className={`ops-metric-tag ${health?.reconciler.running ? "ops-metric-tag--ok" : ""}`}>
              {health?.reconciler.running ? `每 ${health.reconciler.interval_s}s 对账` : "已停用"}
            </span>
          </div>
          {!initialLoaded ? (
            <Skeleton height={26} width="35%" radius="sm" />
          ) : (
            <div className="ops-metric-main">
              <span className={`ops-metric-value ${activeLocks > 0 ? "ops-metric-value--danger" : ""}`}>
                {activeLocks}
              </span>
              <span className="ops-metric-unit">{activeLocks > 0 ? "锁定中" : "无锁定"}</span>
            </div>
          )}
          <div className="ops-metric-foot">
            <span className="ops-metric-foot-text">
              {health
                ? `待核对 ${health.reconciler.pending_candidates} · 已解决 ${health.reconciler.resolved_count}`
                : "读取中…"}
            </span>
            <IconArrowRight size={13} className="ops-kpi-arrow" />
          </div>
        </button>

        <button type="button" className="ops-metric-cell" onClick={() => onNavigate("pricing")}>
          <div className="ops-metric-head">
            <span className="ops-metric-label">参考汇率</span>
            <span className={`ops-metric-tag ${health?.reference_pricing.stale ? "ops-metric-tag--warn" : "ops-metric-tag--ok"}`}>
              {health?.reference_pricing.stale ? "待刷新" : "已同步"}
            </span>
          </div>
          {!initialLoaded ? (
            <Skeleton height={26} width="55%" radius="sm" />
          ) : (
            <div className="ops-metric-main">
              <span className="ops-metric-value">
                {health?.reference_pricing.usd_cny_rate ? `¥${health.reference_pricing.usd_cny_rate}` : "-"}
              </span>
              <span className="ops-metric-unit">/ USD</span>
            </div>
          )}
          <div className="ops-metric-foot">
            <span className="ops-metric-foot-text">
              {health?.reference_pricing.updated_label || "未记录"}
            </span>
            <IconArrowRight size={13} className="ops-kpi-arrow" />
          </div>
        </button>
      </div>

      {/* 中部双栏：当前配置 + 系统健康 */}
      <div className="ops-bento-grid">
        <section className="ops-panel">
          <div className="ops-panel-head">
            <div className="ops-panel-title-wrap">
              <h3 className="ops-panel-title">当前配置</h3>
              {flags && flags.override_count > 0 && (
                <span className="ops-panel-sub">{flags.override_count} 项已修改</span>
              )}
            </div>
            <Button size="compact-xs" variant="subtle" onClick={() => onNavigate("flags")}>
              调整
            </Button>
          </div>

          <div className="ops-config-list">
            <button type="button" className="ops-config-row" onClick={() => onNavigate("flags")}>
              <span className="ops-config-label">建单会话</span>
              <span className="ops-config-right">
                <span className="ops-config-val">{directSessionOn ? "直连原会话" : "出口重新签发"}</span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
            <button type="button" className="ops-config-row" onClick={() => onNavigate("flags")}>
              <span className="ops-config-label">代理容错</span>
              <span className="ops-config-right">
                <span className="ops-config-val">{checkoutRotateOn ? "失败自动换节点" : "固定单节点"}</span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
            <button type="button" className="ops-config-row" onClick={() => onNavigate("flags")}>
              <span className="ops-config-label">结账引擎</span>
              <span className="ops-config-right">
                <span className="ops-config-val">{plusEngineVal === "har" ? "标准协议" : "旧版协议"}</span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
            <button type="button" className="ops-config-row" onClick={() => onNavigate("billing")}>
              <span className="ops-config-label">固定账单</span>
              <span className="ops-config-right">
                <span className={`ops-config-val ${billing && !(billing.configured && billing.valid) ? "ops-config-val--danger" : ""}`}>
                  {billing?.address ? `${billing.address.country} · ${billing.address.state}` : "未配置"}
                </span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
            <button type="button" className="ops-config-row" onClick={() => onNavigate("proxy")}>
              <span className="ops-config-label">出口分配</span>
              <span className="ops-config-right">
                <span className="ops-config-val">{health?.proxy_sid_pinned ? "全局固定" : "按单分配"}</span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
            <button type="button" className="ops-config-row" onClick={() => onNavigate("webhooks")}>
              <span className="ops-config-label">告警通知</span>
              <span className="ops-config-right">
                <span className={`ops-config-val ${!webhookActive ? "ops-config-val--muted" : ""}`}>
                  {webhookActive ? webhookChannels : "未启用"}
                </span>
                <IconArrowRight size={13} className="ops-kpi-arrow" />
              </span>
            </button>
          </div>
        </section>

        <section className="ops-panel">
          <div className="ops-panel-head">
            <div className="ops-panel-title-wrap">
              <h3 className="ops-panel-title">系统健康</h3>
              {diagnostics && (
                <span className={`ops-metric-tag ${diagnostics.ok ? "ops-metric-tag--ok" : "ops-metric-tag--danger"}`}>
                  {passChecks.length}/{diagnostics.checks.length} 通过
                </span>
              )}
            </div>
            <Button size="compact-xs" variant="subtle" onClick={() => onNavigate("diagnostics")}>
              详情
            </Button>
          </div>

          <div className="ops-storage-row">
            <div className="ops-storage-item">
              <div className="ops-storage-k">数据库</div>
              <div className="ops-storage-v">{diagnostics ? formatBytes(diagnostics.db_bytes) : "-"}</div>
            </div>
            <div className="ops-storage-item">
              <div className="ops-storage-k">日志缓存</div>
              <div className="ops-storage-v">{diagnostics ? formatBytes(diagnostics.wal_bytes) : "-"}</div>
            </div>
            <div className="ops-storage-item">
              <div className="ops-storage-k">可用磁盘</div>
              <div className="ops-storage-v">{diagnostics ? formatDiskSpace(diagnostics.disk_free_mb) : "-"}</div>
            </div>
          </div>

          <div className="ops-checks-list">
            {!diagnostics ? (
              <Stack gap="xs" pt="xs">
                <Skeleton height={24} radius="sm" />
                <Skeleton height={24} radius="sm" />
                <Skeleton height={24} radius="sm" />
              </Stack>
            ) : (
              diagnostics.checks.map((chk) => {
                const dotClass = chk.status === "pass"
                  ? "ledger-dot--success"
                  : chk.status === "warn"
                    ? "ledger-dot--warning"
                    : "ledger-dot--failed";
                return (
                  <div key={chk.key} className="ops-check-row" title={chk.message}>
                    <span className="ops-check-left">
                      <span className={`ledger-dot ${dotClass}`} />
                      <span>{chk.label}</span>
                    </span>
                    <span className="ops-check-msg">{chk.message}</span>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* 底部动态：近期订单 / 队列 */}
      <section className="ops-panel ops-panel--flush">
        <div className="ops-panel-head">
          <Group gap="sm" align="center" wrap="wrap">
            <SegmentedControl
              size="xs"
              value={feedTab}
              onChange={(v) => setFeedTab(v as FeedTab)}
              data={[
                { value: "orders", label: `近期订单 (${ledger?.items.length ?? 0})` },
                {
                  value: "queue",
                  label: queueRunning > 0
                    ? `队列 (${queueRunning} 运行中)`
                    : `队列 (${queue?.jobs.length ?? 0})`,
                },
              ]}
            />

            {feedTab === "orders" && (
              <div className="ops-filter-pills" role="group" aria-label="订单筛选">
                {(
                  [
                    ["all", "全部"],
                    ["delivered", "成功"],
                    ["attention", "待处理"],
                    ["failed", "失败"],
                  ] as Array<[OrderQuickFilter, string]>
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`ops-filter-pill ${orderFilter === key ? "ops-filter-pill--active" : ""}`}
                    onClick={() => setOrderFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </Group>

          <Button
            size="compact-xs"
            variant="subtle"
            rightSection={<IconArrowRight size={13} />}
            onClick={() => onNavigate(feedTab === "orders" ? "history" : "quick")}
          >
            {feedTab === "orders" ? "全部订单" : "内部代充"}
          </Button>
        </div>

        {feedTab === "orders" ? (
          !ledger || filteredOrders.length === 0 ? (
            <Text size="sm" c="dimmed" py="xl" ta="center">
              {loading ? "加载中…" : "暂无订单"}
            </Text>
          ) : (
            <Table.ScrollContainer minWidth={820}>
              <Table className="ledger-clean-table" highlightOnHover={false}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>订单号</Table.Th>
                    <Table.Th>账号</Table.Th>
                    <Table.Th>套餐</Table.Th>
                    <Table.Th>地区</Table.Th>
                    <Table.Th>状态</Table.Th>
                    <Table.Th>续费</Table.Th>
                    <Table.Th>金额</Table.Th>
                    <Table.Th>耗时</Table.Th>
                    <Table.Th>时间</Table.Th>
                    <Table.Th style={{ textAlign: "right" }}>操作</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {filteredOrders.map((item) => {
                    const emailText = item.account_email || item.masked_email || null;
                    const amountText = formatAmount(item.amount, item.currency);
                    const statusInfo = simpleOrderStatus(item.status);
                    const durationClock = formatDurationClock(item.total_ms);
                    const planTone = planPillTone(item.plan);
                    const failPresent = hasFailureReason(item);
                    const exitCode = (item.exit_country || "").toUpperCase();
                    const billCode = (item.billing_country || "").toUpperCase();
                    const routeText = exitCode && billCode && exitCode !== billCode
                      ? `${exitCode} → ${billCode}`
                      : exitCode || billCode || "-";

                    return (
                      <Table.Tr
                        key={item.id}
                        className="ops-clickable-row"
                        onClick={() => void openOrderDetail(item)}
                      >
                        <Table.Td onClick={(e) => e.stopPropagation()}>
                          <CopyIdBadge value={item.id} prefixLength={8} />
                        </Table.Td>
                        <Table.Td>
                          {emailText ? (
                            <div className="ledger-email" title={emailText}>{emailText}</div>
                          ) : (
                            <span className="ledger-muted">{item.account_tag ? `#${item.account_tag}` : "-"}</span>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <span className={`ledger-pill ledger-pill--plan ledger-pill--plan-${planTone}`}>
                            {planLabel(item.plan)}
                          </span>
                        </Table.Td>
                        <Table.Td>
                          <span className="ops-route-tag">{routeText}</span>
                        </Table.Td>
                        <Table.Td>
                          <div>
                            <span className={`ledger-pill ledger-pill--status-${statusInfo.tone}`}>
                              <span className={`ledger-dot ledger-dot--${statusInfo.tone}`} />
                              {statusInfo.label}
                            </span>
                            {item.failure_code && (
                              <div className="ops-fail-code-sub" title={FAILURE_LABEL[item.failure_code] || item.failure_code}>
                                {item.failure_code}
                              </div>
                            )}
                          </div>
                        </Table.Td>
                        <Table.Td style={{ whiteSpace: "nowrap" }}>
                          {item.auto_renew_status && item.auto_renew_status !== "disabled" ? (
                            <Badge
                              size="xs"
                              variant="light"
                              color={autoRenewColor(item.auto_renew_status)}
                              styles={{ label: { overflow: "visible" } }}
                            >
                              {autoRenewLabel(item.auto_renew_status)}
                            </Badge>
                          ) : (
                            <span className="ledger-muted">-</span>
                          )}
                        </Table.Td>
                        <Table.Td>
                          {amountText ? <span className="ledger-amount">{amountText}</span> : <span className="ledger-muted">-</span>}
                        </Table.Td>
                        <Table.Td>
                          {durationClock ? (
                            <span className="ledger-duration">
                              <IconClock size={12} stroke={1.8} />
                              {durationClock}
                            </span>
                          ) : (
                            <span className="ledger-muted">-</span>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <span className="ledger-time">{formatMonthDayTime(item.created_at)}</span>
                        </Table.Td>
                        <Table.Td style={{ textAlign: "right" }} onClick={(e) => e.stopPropagation()}>
                          <Group gap={4} justify="flex-end" wrap="nowrap">
                            {failPresent && (
                              <Button
                                size="compact-xs"
                                variant="subtle"
                                color="red"
                                onClick={() => void openFailureDetail(item)}
                              >
                                原因
                              </Button>
                            )}
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              color="gray"
                              onClick={() => void openOrderDetail(item)}
                            >
                              详情
                            </Button>
                          </Group>
                        </Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )
        ) : !queue || queue.jobs.length === 0 ? (
          <Text size="sm" c="dimmed" py="xl" ta="center">
            {loading ? "加载中…" : "暂无任务"}
          </Text>
        ) : (
          <Table.ScrollContainer minWidth={680}>
            <Table className="ledger-clean-table" highlightOnHover={false}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>任务号</Table.Th>
                  <Table.Th>状态</Table.Th>
                  <Table.Th>金额</Table.Th>
                  <Table.Th>耗时</Table.Th>
                  <Table.Th>时间</Table.Th>
                  <Table.Th style={{ textAlign: "right" }}>操作</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {queue.jobs.map((item) => {
                  const failHint = item.status === "failed"
                    ? (item.failure_code ? (FAILURE_LABEL[item.failure_code] || item.failure_code) : "查看原因")
                    : null;
                  const jobTone = item.status === "succeeded"
                    ? "success"
                    : item.status === "failed"
                      ? "failed"
                      : item.status === "unknown" || item.status === "requires_action"
                        ? "warning"
                        : "pending";
                  const totalClock = formatDurationClock(item.timings_ms?.total_ms);

                  return (
                    <Table.Tr
                      key={item.job_id}
                      className="ops-clickable-row"
                      onClick={() => void inspectJob(item.job_id)}
                    >
                      <Table.Td onClick={(e) => e.stopPropagation()}>
                        <CopyIdBadge value={item.job_id} prefixLength={10} />
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          <Group gap={6} wrap="nowrap">
                            <span className={`ledger-pill ledger-pill--status-${jobTone}`}>
                              <span className={`ledger-dot ledger-dot--${jobTone}`} />
                              {item.status === "queued" && item.queue_position
                                ? `排队 #${item.queue_position}`
                                : STAGE_LABEL[item.stage] || item.stage}
                            </span>
                            {item.failure_code && (
                              <span className="ops-fail-code-sub" style={{ marginTop: 0 }}>{item.failure_code}</span>
                            )}
                          </Group>
                          {failHint && (
                            <Text size="xs" c="red" lineClamp={1}>{failHint}</Text>
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td>
                        {item.amount ? (
                          <span className="ledger-amount">{formatAmount(item.amount, item.currency)}</span>
                        ) : (
                          <span className="ledger-muted">-</span>
                        )}
                      </Table.Td>
                      <Table.Td>
                        {totalClock ? (
                          <span className="ledger-duration">
                            <IconClock size={12} stroke={1.8} />
                            {totalClock}
                          </span>
                        ) : (
                          <span className="ledger-muted">-</span>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <span className="ledger-time">{formatMonthDayTime(item.created_at)}</span>
                      </Table.Td>
                      <Table.Td style={{ textAlign: "right" }}>
                        <Button size="compact-xs" variant="subtle" color="gray">详情</Button>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </section>

      <OrderLedgerDetailModal
        order={detailOrder}
        events={detailEvents}
        eventsLoading={detailLoading}
        reconciling={detailOrder != null && reconcilingId === detailOrder.id}
        onClose={() => setDetailOrder(null)}
        onReconcile={(id) => void handleReconcileOrder(id)}
        onOpenFailureDetail={(item) => void openFailureDetail(item)}
        onManualVerdict={(item) => {
          setDetailOrder(null);
          setVerdictOrder(item);
        }}
      />

      <OrderManualVerdictModal
        order={verdictOrder}
        onClose={() => setVerdictOrder(null)}
        onSuccess={(res) => {
          setVerdictOrder(null);
          setNotice(`订单 ${res.order_id.slice(0, 8)} 已更新为 ${res.order_status}。`);
          onLocksChanged?.();
          void loadAll();
        }}
      />

      <OrderFailureDetailModal
        order={failureModalOrder}
        detail={failureDetail}
        loading={failureLoading}
        fetchError={failureFetchError}
        onClose={() => {
          setFailureModalOrder(null);
          setFailureDetail(null);
          setFailureFetchError(null);
        }}
        onOpenAuditDetail={(ord) => void openOrderDetail(ord)}
      />

      <Modal
        opened={jobModalOpen}
        onClose={() => setJobModalOpen(false)}
        title="任务详情"
        size="lg"
      >
        {jobLoading ? (
          <Stack gap="sm" py="md">
            <Skeleton height={24} width="45%" />
            <Skeleton height={72} />
          </Stack>
        ) : selectedJob ? (
          <Stack gap="md">
            <Group gap="xs" wrap="wrap">
              <Badge color={selectedJob.status === "succeeded" ? "green" : selectedJob.status === "failed" ? "red" : "blue"} variant="light">
                {STAGE_LABEL[selectedJob.stage] || selectedJob.stage}
              </Badge>
              {selectedJob.failure_code && (
                <Badge color="red" variant="light">{selectedJob.failure_code}</Badge>
              )}
              {selectedJob.amount && (
                <Badge color="gray" variant="light">
                  {formatAmount(selectedJob.amount, selectedJob.currency)}
                </Badge>
              )}
            </Group>

            <div className="ops-metric-strip ops-metric-strip--2 ops-metric-strip--inset">
              <div className="ops-metric-cell">
                <span className="ops-metric-label">任务 / 订单号</span>
                <Group gap={4} wrap="wrap">
                  <CopyIdBadge value={selectedJob.job_id} prefixLength={10} />
                  {selectedJob.order_id && <CopyIdBadge value={selectedJob.order_id} prefixLength={8} />}
                </Group>
              </div>
              <div className="ops-metric-cell">
                <span className="ops-metric-label">执行统计</span>
                <span className="ops-metric-value ops-metric-value--sm">
                  重试 {selectedJob.attempts ?? 0} · 对账 {selectedJob.reconcile_attempts ?? 0} · {autoRenewLabel(selectedJob.auto_renew_status || "disabled")}
                </span>
              </div>
            </div>

            {selectedJob.message && (
              <Alert color={selectedJob.status === "failed" ? "red" : "blue"}>
                {selectedJob.message}
              </Alert>
            )}

            {selectedJob.timings_ms && Object.keys(selectedJob.timings_ms).length > 0 && (
              <Group gap={6} wrap="wrap">
                {Object.entries(selectedJob.timings_ms).map(([k, v]) => (
                  <Badge key={k} size="sm" variant="light" color="gray">
                    {TIMING_LABEL[k] || k} {formatDurationMs(v)}
                  </Badge>
                ))}
              </Group>
            )}

            {selectedJob.diagnostics && Object.keys(selectedJob.diagnostics).length > 0 && (
              <details className="ops-disclosure">
                <summary>诊断详情</summary>
                <div className="ops-disclosure-body">
                  <JsonCodeBlock label="原始数据" value={selectedJob.diagnostics} />
                </div>
              </details>
            )}
          </Stack>
        ) : null}
      </Modal>
    </Stack>
  );
}
