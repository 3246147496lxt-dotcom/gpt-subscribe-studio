import {
  Alert,
  Badge,
  Button,
  Code,
  CopyButton,
  Group,
  Modal,
  SimpleGrid,
  Stack,
  Text,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconCheck,
  IconCopy,
  IconCreditCard,
  IconEye,
  IconEyeOff,
  IconGavel,
  IconLock,
  IconShieldCheck,
  IconTrash,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";

import { formatAmount } from "../api/client";
import { isAbortError } from "../api/http";
import {
  getOrderVaultMeta,
  purgeOrderVault,
  revealOrderVault,
  type OrderLedgerItem,
  type OrderVaultMeta,
  type OrderVaultReveal,
} from "../api/ledger";
import type { QuickPayEvent } from "../api/quickPay";
import { planLabel, regionLabel } from "../plans";
import {
  autoRenewColor,
  autoRenewLabel,
  buildTimingBreakdown,
  checkoutKindLabel,
  deliveryStatusLabel,
  formatDateTimeCompact,
  formatDurationMs,
  formatPreciseDuration,
  hasFailureReason,
  paymentStatusLabel,
  planPillTone,
  simpleOrderStatus,
  sourceColor,
  sourceLabel,
} from "../utils/orderLedgerFormat";
import { CopyIdBadge } from "./CopyIdBadge";
import { STAGE_LABEL } from "./quick-pay/constants";

function InfoRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="order-detail-kv">
      <span className="order-detail-k">{label}</span>
      <div className="order-detail-v">{children}</div>
    </div>
  );
}

export function OrderLedgerDetailModal({
  order,
  events,
  eventsLoading,
  reconciling,
  onClose,
  onReconcile,
  onOpenFailureDetail,
  onManualVerdict,
}: {
  order: OrderLedgerItem | null;
  events: QuickPayEvent[];
  eventsLoading: boolean;
  reconciling: boolean;
  onClose: () => void;
  onReconcile: (orderId: string) => void;
  onOpenFailureDetail: (item: OrderLedgerItem) => void;
  onManualVerdict?: (item: OrderLedgerItem) => void;
}) {
  const [vaultMeta, setVaultMeta] = useState<OrderVaultMeta | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultRevealed, setVaultRevealed] = useState<OrderVaultReveal | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultError, setVaultError] = useState<string | null>(null);
  const [confirmPurge, setConfirmPurge] = useState(false);

  const orderId = order?.id || null;

  useEffect(() => {
    setVaultRevealed(null);
    setVaultError(null);
    setConfirmPurge(false);
    if (!orderId) {
      setVaultMeta(null);
      return;
    }
    const controller = new AbortController();
    setVaultLoading(true);
    void getOrderVaultMeta(orderId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setVaultMeta(res);
      })
      .catch((exc) => {
        if (!isAbortError(exc) && !controller.signal.aborted) {
          setVaultMeta(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setVaultLoading(false);
      });
    return () => controller.abort();
  }, [orderId]);

  if (!order) {
    return <Modal opened={false} onClose={onClose} title="订单详情" size="lg" centered />;
  }

  async function handleRevealVault() {
    if (!order || vaultBusy) return;
    setVaultBusy(true);
    setVaultError(null);
    try {
      const res = await revealOrderVault(order.id, { reason: "管理后台订单详情售后核查" });
      setVaultMeta(res.meta);
      setVaultRevealed(res);
    } catch (exc) {
      setVaultError(exc instanceof Error ? exc.message : "解密失败");
    } finally {
      setVaultBusy(false);
    }
  }

  async function handlePurgeVault() {
    if (!order || vaultBusy) return;
    setVaultBusy(true);
    setVaultError(null);
    try {
      const meta = await purgeOrderVault(order.id, { reason: "管理后台人工销毁凭证" });
      setVaultMeta(meta);
      setVaultRevealed(null);
      setConfirmPurge(false);
    } catch (exc) {
      setVaultError(exc instanceof Error ? exc.message : "销毁失败");
    } finally {
      setVaultBusy(false);
    }
  }

  const statusInfo = simpleOrderStatus(order.status);
  const planTone = planPillTone(order.plan);
  const amountText = formatAmount(order.amount, order.currency);
  const emailText = order.account_email || order.masked_email || null;
  const hasFail = hasFailureReason(order);
  const canReconcile =
    order.status === "unknown"
    || (order.payment_status === "succeeded" && order.delivery_status !== "delivered");
  const { totalMs, segments } = buildTimingBreakdown(order);
  const barSegments = segments.filter((s) => s.ms != null && s.ms > 0);
  const barTotal = barSegments.reduce((acc, s) => acc + (s.ms ?? 0), 0);

  const idRows = [
    { label: "订单号", value: order.id },
    order.external_order_id ? { label: "商户外部单号", value: order.external_order_id } : null,
    order.job_id ? { label: "作业号", value: order.job_id } : null,
    order.checkout_session_id ? { label: "Checkout ID", value: order.checkout_session_id } : null,
    order.payment_intent_id ? { label: "PaymentIntent", value: order.payment_intent_id } : null,
    order.purchase_attempt_id ? { label: "购买尝试号", value: order.purchase_attempt_id } : null,
    order.active_lock_id ? { label: "活跃资金锁", value: order.active_lock_id } : null,
  ].filter((x): x is { label: string; value: string } => x !== null);

  return (
    <Modal
      opened
      onClose={onClose}
      size="lg"
      title={
        <Group gap="xs" align="center" wrap="wrap">
          <span>订单详情</span>
          <span className={`ledger-pill ledger-pill--status-${statusInfo.tone}`}>
            <span className={`ledger-dot ledger-dot--${statusInfo.tone}`} />
            {statusInfo.label}
          </span>
          <span className={`ledger-pill ledger-pill--plan ledger-pill--plan-${planTone}`}>
            {planLabel(order.plan)}
          </span>
          {order.active_lock_id && (
            <Badge color="red" variant="light" size="xs">已锁定</Badge>
          )}
        </Group>
      }
    >
      <Stack gap="md">
        <div className="ops-metric-strip ops-metric-strip--inset">
          <div className="ops-metric-cell">
            <span className="ops-metric-label">金额</span>
            <span className="ops-metric-value ops-metric-value--md">{amountText ?? "—"}</span>
            <span className="ops-metric-foot">
              {order.currency ? `${order.currency}${order.tax_delta ? ` · 税差 ${order.tax_delta}` : ""}` : "未报价"}
            </span>
          </div>
          <div className="ops-metric-cell">
            <span className="ops-metric-label">耗时</span>
            <span className="ops-metric-value ops-metric-value--md">
              {totalMs != null ? formatDurationMs(totalMs) : "—"}
            </span>
            <span className="ops-metric-foot">
              {totalMs != null ? `${totalMs.toLocaleString()} ms` : "—"}
            </span>
          </div>
          <div className="ops-metric-cell">
            <span className="ops-metric-label">账号</span>
            <span className="ops-metric-value ops-metric-value--sm" title={emailText || undefined}>
              {emailText || (order.account_tag ? `#${order.account_tag}` : "—")}
            </span>
            <span className="ops-metric-foot">
              {order.card_brand || "未提交卡片"}
            </span>
          </div>
          <div className="ops-metric-cell">
            <span className="ops-metric-label">自动续费</span>
            <div style={{ marginTop: 2 }}>
              <Badge size="xs" variant="light" color={autoRenewColor(order.auto_renew_status)}>
                {autoRenewLabel(order.auto_renew_status)}
              </Badge>
            </div>
            <span className="ops-metric-foot">
              {order.auto_renew_canceled_at
                ? formatDateTimeCompact(order.auto_renew_canceled_at)
                : order.auto_cancel_renew
                  ? "已勾选"
                  : "未勾选"}
            </span>
          </div>
        </div>

        {hasFail && (
          <Alert
            color="red"
            icon={<IconAlertCircle size={16} />}
            title={order.failure_code ? order.failure_code.toUpperCase() : "订单异常"}
          >
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Text size="xs">
                {order.last_error || order.auto_renew_error || "执行未成功。"}
              </Text>
              <Button size="compact-xs" variant="white" color="red" onClick={() => onOpenFailureDetail(order)}>
                查看原因
              </Button>
            </Group>
          </Alert>
        )}

        <section className="order-detail-block">
          <div className="order-detail-block-head">
            <span>耗时细分</span>
            <span className="order-detail-section-right">
              {totalMs != null ? formatPreciseDuration(totalMs) : "—"}
            </span>
          </div>

          {barSegments.length > 0 && barTotal > 0 && (
            <div className="timing-stacked-bar" role="img" aria-label="阶段耗时占比">
              {barSegments.map((seg) => {
                const widthPct = Math.max(2, ((seg.ms ?? 0) / barTotal) * 100);
                return (
                  <div
                    key={seg.key}
                    className="timing-stacked-seg"
                    style={{ width: `${widthPct}%`, background: seg.color }}
                    title={`${seg.label}：${formatPreciseDuration(seg.ms)} (${seg.percent}%)`}
                  />
                );
              })}
            </div>
          )}

          <div className="timing-rows">
            {segments.map((seg) => {
              const hasVal = seg.ms != null;
              return (
                <div key={seg.key} className="timing-row">
                  <div className="timing-row-name">
                    <span className="timing-dot" style={{ background: hasVal ? seg.color : "var(--studio-line-strong)" }} />
                    <span>{seg.label}</span>
                  </div>
                  <div className="timing-row-track">
                    <div
                      className="timing-row-fill"
                      style={{
                        width: hasVal ? `${Math.max(seg.ms! > 0 ? 3 : 0, seg.percent)}%` : "0%",
                        background: seg.color,
                      }}
                    />
                  </div>
                  <div className="timing-row-val">
                    {hasVal ? (
                      <>
                        <strong>{formatPreciseDuration(seg.ms)}</strong>
                        <span className="timing-row-pct">{seg.percent}%</span>
                      </>
                    ) : (
                      <span className="timing-row-empty">{seg.emptyText || "—"}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="order-detail-block">
          <div className="order-detail-block-head">
            <span>订单信息</span>
            <Group gap={6}>
              {order.api_key_name && (
                <Badge size="xs" variant="light" color="gray">{order.api_key_name}</Badge>
              )}
              <Badge size="xs" variant="light" color={sourceColor(order.source)}>
                {sourceLabel(order.source)}
              </Badge>
            </Group>
          </div>
          <div className="order-detail-kv-grid">
            <InfoRow label="支付 / 交付">
              <span>{paymentStatusLabel(order.payment_status)} / {deliveryStatusLabel(order.delivery_status)}</span>
            </InfoRow>
            <InfoRow label="地区">
              <span>
                {regionLabel(order.exit_country || order.billing_country)}
                {order.exit_country && order.exit_country !== order.billing_country ? ` · 账单 ${order.billing_country}` : ""}
              </span>
            </InfoRow>
            <InfoRow label="协议">
              <span>
                {[checkoutKindLabel(order.checkout_kind) ?? "未建单", order.route_profile || null].filter(Boolean).join(" · ")}
              </span>
            </InfoRow>
            <InfoRow label="账单状态">
              <Group gap={6} justify="flex-end" wrap="wrap">
                <span>{order.billing_verified ? "已核验" : "未核验"}</span>
                {order.session_reissued && <Badge size="xs" variant="light" color="gray">已重签</Badge>}
              </Group>
            </InfoRow>
            <InfoRow label="创建">
              <span className="order-detail-mono">{formatDateTimeCompact(order.created_at)}</span>
            </InfoRow>
            <InfoRow label="更新">
              <span className="order-detail-mono">{formatDateTimeCompact(order.finished_at || order.updated_at)}</span>
            </InfoRow>
            <InfoRow label="重试 / 对账">
              <span>{order.job_attempts ?? 0} / {order.reconcile_attempts} 次</span>
            </InfoRow>
            <InfoRow label="出口">
              <span>
                {order.proxy_last_exit_ip || order.proxy_last_sid || (order.proxy_rotations ?? 0) > 0
                  ? [
                    order.proxy_last_exit_ip,
                    (order.proxy_rotations ?? 0) > 0 ? `换线 ${order.proxy_rotations} 次` : null,
                  ].filter(Boolean).join(" · ")
                  : "默认"}
              </span>
            </InfoRow>
          </div>
        </section>

        <section className="order-detail-block">
          <div className="order-detail-block-head">
            <span>关联编号</span>
          </div>
          <div className="order-detail-kv-grid">
            {idRows.map((row) => (
              <InfoRow key={row.label} label={row.label}>
                <CopyIdBadge value={row.value} prefixLength={14} />
              </InfoRow>
            ))}
          </div>
        </section>

        <section className="order-detail-block">
          <div className="order-detail-block-head">
            <Group gap={6} wrap="nowrap">
              <IconLock size={13} />
              <span>售后凭证</span>
            </Group>
            {vaultLoading ? (
              <span className="order-detail-section-right">检查中…</span>
            ) : vaultMeta?.available ? (
              <span className="ops-metric-tag ops-metric-tag--ok">剩余 {vaultMeta.remaining_days ?? 0} 天</span>
            ) : vaultMeta?.purged_at || vaultMeta?.expired ? (
              <span className="order-detail-section-right">
                {vaultMeta.purge_reason === "manual_purge" ? "已销毁" : "已过期清理"}
              </span>
            ) : (
              <span className="order-detail-section-right">未留存</span>
            )}
          </div>

          {vaultLoading ? (
            <Text size="xs" c="dimmed">读取中…</Text>
          ) : !vaultMeta || (!vaultMeta.available && !vaultMeta.purged_at && !vaultMeta.expired) ? (
            <Text size="xs" c="dimmed">该订单未保存原始凭证。</Text>
          ) : (
            <Stack gap="xs">
              <div className="order-detail-kv-grid">
                <InfoRow label="Session">
                  <span>{vaultMeta.has_session ? "已加密保存" : vaultMeta.purged_at ? "已清理" : "未保存"}</span>
                </InfoRow>
                <InfoRow label="卡片">
                  <span>
                    {vaultMeta.card_last4
                      ? `${vaultMeta.card_brand || "Card"} •••• ${vaultMeta.card_last4}${vaultMeta.card_exp ? ` (${vaultMeta.card_exp})` : ""}`
                      : vaultMeta.has_card
                        ? "已加密保存"
                        : "未记录"}
                  </span>
                </InfoRow>
                {vaultMeta.card_fingerprint && (
                  <InfoRow label="卡指纹">
                    <Code fz={11}>{vaultMeta.card_fingerprint}</Code>
                  </InfoRow>
                )}
                {vaultMeta.expires_at && (
                  <InfoRow label={vaultMeta.purged_at ? "清理时间" : "过期时间"}>
                    <span className="order-detail-mono">
                      {formatDateTimeCompact(vaultMeta.purged_at || vaultMeta.expires_at)}
                    </span>
                  </InfoRow>
                )}
              </div>

              {vaultError && (
                <Alert color="red" p="xs">
                  <Text size="xs">{vaultError}</Text>
                </Alert>
              )}

              {vaultMeta.available && (
                <Group justify="space-between" align="center" wrap="wrap" gap="xs" pt={2}>
                  {!vaultRevealed ? (
                    <Button
                      size="compact-xs"
                      variant="default"
                      leftSection={<IconEye size={13} />}
                      loading={vaultBusy}
                      onClick={() => void handleRevealVault()}
                    >
                      查看凭证
                    </Button>
                  ) : (
                    <Button
                      size="compact-xs"
                      variant="default"
                      leftSection={<IconEyeOff size={13} />}
                      onClick={() => setVaultRevealed(null)}
                    >
                      隐藏凭证
                    </Button>
                  )}

                  {!confirmPurge ? (
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="red"
                      leftSection={<IconTrash size={13} />}
                      disabled={vaultBusy}
                      onClick={() => setConfirmPurge(true)}
                    >
                      销毁
                    </Button>
                  ) : (
                    <Group gap={6}>
                      <Text size="xs" c="red">确认永久销毁？</Text>
                      <Button size="compact-xs" color="red" loading={vaultBusy} onClick={() => void handlePurgeVault()}>
                        确认
                      </Button>
                      <Button size="compact-xs" variant="default" disabled={vaultBusy} onClick={() => setConfirmPurge(false)}>
                        取消
                      </Button>
                    </Group>
                  )}
                </Group>
              )}

              {vaultRevealed && (
                <Stack gap="xs" mt={4}>
                  {vaultRevealed.card && (
                    <div className="ops-inset">
                      <Group justify="space-between" mb={6}>
                        <Group gap={6}>
                          <IconCreditCard size={14} />
                          <Text size="xs" fw={600}>卡片信息</Text>
                        </Group>
                        <CopyButton
                          value={`${vaultRevealed.card.number}|${vaultRevealed.card.exp_month}/${vaultRevealed.card.exp_year}|${vaultRevealed.card.cvc}`}
                        >
                          {({ copied, copy }) => (
                            <Button size="compact-xs" variant="subtle" leftSection={copied ? <IconCheck size={12} /> : <IconCopy size={12} />} onClick={copy}>
                              {copied ? "已复制" : "复制全部"}
                            </Button>
                          )}
                        </CopyButton>
                      </Group>
                      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
                        <div>
                          <Text size="xs" c="dimmed">卡号</Text>
                          <Group gap={4} wrap="nowrap">
                            <Code fz={12} fw={600}>{vaultRevealed.card.number}</Code>
                            <CopyButton value={vaultRevealed.card.number}>
                              {({ copied, copy }) => (
                                <Button size="compact-xs" variant="subtle" px={4} onClick={copy}>
                                  {copied ? "✓" : "复制"}
                                </Button>
                              )}
                            </CopyButton>
                          </Group>
                        </div>
                        <div>
                          <Text size="xs" c="dimmed">有效期</Text>
                          <Code fz={12}>{vaultRevealed.card.exp_month}/{vaultRevealed.card.exp_year}</Code>
                        </div>
                        <div>
                          <Text size="xs" c="dimmed">CVC</Text>
                          <Code fz={12}>{vaultRevealed.card.cvc || "-"}</Code>
                        </div>
                      </SimpleGrid>
                      {vaultRevealed.card.billing && Object.keys(vaultRevealed.card.billing).length > 0 && (
                        <Text size="xs" c="dimmed" mt={6}>
                          {Object.entries(vaultRevealed.card.billing).map(([k, v]) => `${k}=${v}`).join(" · ")}
                        </Text>
                      )}
                    </div>
                  )}

                  {vaultRevealed.session && (
                    <div className="ops-inset">
                      <Group justify="space-between" mb={6}>
                        <Text size="xs" fw={600}>Session JSON</Text>
                        <CopyButton value={vaultRevealed.session}>
                          {({ copied, copy }) => (
                            <Button size="compact-xs" variant="subtle" leftSection={copied ? <IconCheck size={12} /> : <IconCopy size={12} />} onClick={copy}>
                              {copied ? "已复制" : "复制"}
                            </Button>
                          )}
                        </CopyButton>
                      </Group>
                      <Code
                        block
                        fz={11}
                        style={{
                          maxHeight: 160,
                          overflowY: "auto",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-all",
                        }}
                      >
                        {vaultRevealed.session}
                      </Code>
                    </div>
                  )}
                </Stack>
              )}
            </Stack>
          )}
        </section>

        <details className="ops-disclosure" open={events.length > 0 && events.length <= 8}>
          <summary>执行时间线 ({events.length})</summary>
          <div className="ops-disclosure-body">
            {eventsLoading ? (
              <Text size="xs" c="dimmed">加载中…</Text>
            ) : events.length === 0 ? (
              <Text size="xs" c="dimmed">暂无记录</Text>
            ) : (
              <div className="order-timeline">
                {events.map((ev, idx) => (
                  <div key={`${ev.created_at}-${idx}`} className="order-timeline-item">
                    <span
                      className={`order-timeline-dot order-timeline-dot--${
                        ev.state === "failed" ? "failed" : ev.state === "succeeded" ? "success" : "info"
                      }`}
                    />
                    <div className="order-timeline-main">
                      <Group justify="space-between" gap="xs" wrap="nowrap">
                        <Text size="xs" fw={550}>{STAGE_LABEL[ev.stage] ?? ev.stage}</Text>
                        <span className="order-detail-mono order-timeline-time">
                          {formatDateTimeCompact(ev.created_at)}
                        </span>
                      </Group>
                      {ev.message && <Text size="xs" c="dimmed" mt={2}>{ev.message}</Text>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>

        <Group justify="flex-end" gap="xs" pt="xs" style={{ borderTop: "1px solid var(--studio-line-subtle)" }}>
          {onManualVerdict && (
            <Button
              size="xs"
              variant="default"
              leftSection={<IconGavel size={14} />}
              onClick={() => onManualVerdict(order)}
            >
              人工判定
            </Button>
          )}
          {canReconcile && (
            <Button
              size="xs"
              color="orange"
              variant="light"
              leftSection={<IconShieldCheck size={14} />}
              loading={reconciling}
              onClick={() => onReconcile(order.id)}
            >
              重新核对
            </Button>
          )}
          <Button size="xs" variant="default" onClick={onClose}>
            关闭
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
