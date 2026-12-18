import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  Stack,
  Table,
  Text,
  Textarea,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconCheck,
  IconExternalLink,
  IconRefresh,
  IconSearch,
  IconTrash,
} from "@tabler/icons-react";
import { useState } from "react";

import { fetchAccountSubscription, fetchStripePortal, type AccountSubscription } from "../api/account";
import { cancelAccountAutoRenew } from "../api/adminOps";
import { AdminPageHeader } from "./AdminPageHeader";
import { SessionPreviewBar } from "./SessionPreviewBar";

interface Props {
  opened: boolean;
  onClose: () => void;
}

function StatusBadge({ status }: { status: string }) {
  const tone = status === "使用中" ? "success" : status === "已过期" ? "warning" : "pending";
  return (
    <span className={`ledger-pill ledger-pill--status-${tone}`}>
      <span className={`ledger-dot ledger-dot--${tone}`} />
      {status}
    </span>
  );
}

export function AccountInspectorPanel({
  embedded = false,
  onClose,
}: {
  embedded?: boolean;
  onClose?: () => void;
}) {
  const [session, setSession] = useState("");
  const [detail, setDetail] = useState<AccountSubscription | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError] = useState<string | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelNotice, setCancelNotice] = useState<string | null>(null);

  async function run(forceRefresh: boolean) {
    if (loading) return;
    if (!session.trim()) {
      setError("请先粘贴 ChatGPT Session JSON。");
      return;
    }
    setLoading(true);
    setError(null);
    setCancelNotice(null);
    try {
      const next = await fetchAccountSubscription({ session: session.trim(), forceRefresh });
      setDetail(next);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "查询失败，请稍后重试。");
    } finally {
      setLoading(false);
    }
  }

  function handleReset() {
    setSession("");
    setDetail(null);
    setError(null);
    setPortalError(null);
    setCancelNotice(null);
  }

  const invoices = detail?.invoices ?? [];
  const hasInvoiceLinks = invoices.some((item) => Boolean(item.invoiceUrl));

  async function openPortal() {
    if (portalLoading) return;
    if (!session.trim()) {
      setPortalError("请先粘贴 Session JSON。");
      return;
    }
    setPortalLoading(true);
    setPortalError(null);
    try {
      const portal = await fetchStripePortal({ session: session.trim() });
      window.open(portal.url, "_blank", "noopener,noreferrer");
    } catch (exc) {
      setPortalError(exc instanceof Error ? exc.message : "无法打开账单门户。");
    } finally {
      setPortalLoading(false);
    }
  }

  async function handleCancelAutoRenew() {
    if (cancelBusy || !session.trim() || !detail) return;
    setCancelBusy(true);
    setError(null);
    setCancelNotice(null);
    try {
      const res = await cancelAccountAutoRenew({
        session: session.trim(),
        accountId: detail.accountId,
      });
      if (res.canceled || res.already_canceled) {
        setCancelNotice(
          res.message
            || (res.already_canceled ? "自动续费已处于关闭状态。" : "已关闭下期自动续费，当前周期权益不受影响。"),
        );
        setDetail((prev) => (prev ? { ...prev, autoRenew: "已关闭" } : prev));
      } else {
        setError(res.message || "未能关闭自动续费，请重试。");
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "关闭自动续费失败，请重试。");
    } finally {
      setCancelBusy(false);
    }
  }

  return (
    <Stack gap="lg">
      {!embedded && (
        <AdminPageHeader
          title="账号查询"
        />
      )}

      <section className={embedded ? undefined : "ops-panel"}>
        <Stack gap="xs">
          <Textarea
            label="Session JSON"
            placeholder="粘贴 ChatGPT Session JSON，按 ⌘/Ctrl + Enter 查询"
            autosize
            minRows={3}
            maxRows={6}
            value={session}
            onChange={(event) => setSession(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && session.trim() && !loading) {
                event.preventDefault();
                void run(true);
              }
            }}
            disabled={loading}
          />
          <SessionPreviewBar value={session} onClear={handleReset} disabled={loading} />

          <Group justify="flex-end" gap="xs" mt={4}>
            {(session || detail) && (
              <Button
                size="xs"
                variant="subtle"
                color="gray"
                leftSection={<IconTrash size={14} />}
                disabled={loading}
                onClick={handleReset}
              >
                清空
              </Button>
            )}
            <Button
              size="xs"
              leftSection={<IconSearch size={14} />}
              onClick={() => void run(true)}
              loading={loading}
              disabled={!session.trim()}
            >
              查询
            </Button>
          </Group>
        </Stack>
      </section>

      {error && (
        <Alert color="red" icon={<IconAlertCircle size={16} />} withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {cancelNotice && (
        <Alert color="teal" icon={<IconCheck size={16} />} withCloseButton onClose={() => setCancelNotice(null)}>
          <Group justify="space-between" align="center" wrap="wrap" gap="xs">
            <Text size="xs">{cancelNotice}</Text>
            <Button size="compact-xs" variant="subtle" color="teal" loading={loading} onClick={() => void run(true)}>
              重新查询
            </Button>
          </Group>
        </Alert>
      )}

      {loading && !detail && (
        <Group justify="center" py="xl" gap="sm">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">查询中…</Text>
        </Group>
      )}

      {detail && (
        <>
          <section className={embedded ? undefined : "ops-panel"}>
            <Stack gap="md">
              {detail.warning && <Alert color="orange">{detail.warning}</Alert>}

              <div className="ops-panel-head" style={{ marginBottom: 0 }}>
                <div className="ops-panel-title-wrap">
                  <h3 className="ops-panel-title">{detail.email || "未知账号"}</h3>
                  <StatusBadge status={detail.status} />
                </div>
                <Group gap="xs">
                  <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {detail.queriedAt.slice(11, 16)}
                  </Text>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<IconRefresh size={13} />}
                    loading={loading}
                    onClick={() => void run(true)}
                  >
                    刷新
                  </Button>
                  {embedded && onClose && (
                    <Button size="xs" variant="light" onClick={onClose} disabled={loading}>
                      完成
                    </Button>
                  )}
                </Group>
              </div>

              <div className="ops-metric-strip ops-metric-strip--inset">
                <div className="ops-metric-cell">
                  <span className="ops-metric-label">当前套餐</span>
                  <span className="ops-metric-value ops-metric-value--md">{detail.planName}</span>
                  <span
                    className={`ops-metric-foot ${
                      detail.status === "使用中"
                        ? detail.remainingDays != null && detail.remainingDays <= 7
                          ? "ops-metric-tag--warn"
                          : "ops-metric-tag--ok"
                        : ""
                    }`}
                  >
                    {detail.status === "使用中" && detail.remainingDays != null
                      ? `剩余 ${detail.remainingDays} 天`
                      : detail.status === "未订阅"
                        ? "未订阅"
                        : "—"}
                  </span>
                </div>

                <div className="ops-metric-cell">
                  <span className="ops-metric-label">自动续费</span>
                  <Group justify="space-between" align="center" wrap="nowrap" gap={6}>
                    <span className="ops-metric-value ops-metric-value--md">{detail.autoRenew}</span>
                    {detail.status === "使用中" && detail.autoRenew === "已开启" && (
                      <Button
                        size="compact-xs"
                        variant="light"
                        color="orange"
                        loading={cancelBusy}
                        disabled={!session.trim()}
                        onClick={() => void handleCancelAutoRenew()}
                      >
                        关闭
                      </Button>
                    )}
                  </Group>
                  <span className="ops-metric-foot">
                    {detail.autoRenew === "已关闭" ? "到期不续费" : "到期自动扣款"}
                  </span>
                </div>

                <div className="ops-metric-cell">
                  <span className="ops-metric-label">到期时间</span>
                  <span className="ops-metric-value ops-metric-value--sm">
                    {detail.endTime ?? "—"}
                  </span>
                  <span className="ops-metric-foot">
                    起 {detail.startTime ?? "—"}
                  </span>
                </div>

                <div className="ops-metric-cell">
                  <span className="ops-metric-label">支付渠道</span>
                  <span className="ops-metric-value ops-metric-value--sm">
                    {detail.paymentChannel || "—"}
                  </span>
                  <span className="ops-metric-foot">{detail.currency || "—"}</span>
                </div>
              </div>
            </Stack>
          </section>

          <section className={embedded ? undefined : "ops-panel ops-panel--flush"}>
            <div className="ops-panel-head">
              <div className="ops-panel-title-wrap">
                <h3 className="ops-panel-title">历史账单</h3>
                {invoices.length > 0 && <span className="ops-panel-sub">{invoices.length}</span>}
              </div>
              <Button
                variant="subtle"
                size="compact-xs"
                rightSection={<IconExternalLink size={13} />}
                onClick={() => void openPortal()}
                loading={portalLoading}
                disabled={!session.trim()}
              >
                Stripe 账单
              </Button>
            </div>

            {portalError && <Alert color="red" mx={embedded ? 0 : 20} mb="sm">{portalError}</Alert>}

            {invoices.length === 0 ? (
              <Text c="dimmed" size="sm" py="xl" ta="center">
                {detail.billingNote || "暂无账单"}
              </Text>
            ) : (
              <Table.ScrollContainer minWidth={hasInvoiceLinks ? 540 : 460}>
                <Table className="ledger-clean-table" highlightOnHover={false}>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>套餐</Table.Th>
                      <Table.Th>时间</Table.Th>
                      <Table.Th>状态</Table.Th>
                      <Table.Th>金额</Table.Th>
                      {hasInvoiceLinks && <Table.Th style={{ textAlign: "right" }}>发票</Table.Th>}
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {invoices.map((invoice, index) => (
                      <Table.Tr key={`${invoice.paidAt}-${invoice.plan}-${index}`}>
                        <Table.Td fw={550}>{invoice.plan}</Table.Td>
                        <Table.Td><span className="ledger-time">{invoice.paidAt}</span></Table.Td>
                        <Table.Td>
                          <Badge
                            size="xs"
                            color={
                              invoice.status === "已支付"
                                ? "green"
                                : invoice.status === "已退款"
                                  ? "blue"
                                  : invoice.status === "支付失败"
                                    ? "red"
                                    : "gray"
                            }
                            variant="light"
                          >
                            {invoice.status}
                          </Badge>
                        </Table.Td>
                        <Table.Td><span className="ledger-amount">{invoice.amount}</span></Table.Td>
                        {hasInvoiceLinks && (
                          <Table.Td style={{ textAlign: "right" }}>
                            {invoice.invoiceUrl ? (
                              <Anchor
                                href={invoice.invoiceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                size="xs"
                              >
                                查看
                              </Anchor>
                            ) : (
                              <span className="ledger-muted">—</span>
                            )}
                          </Table.Td>
                        )}
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </section>
        </>
      )}
    </Stack>
  );
}

export function AccountDetailModal({ opened, onClose }: Props) {
  return (
    <Modal opened={opened} onClose={onClose} size="lg" title="账号详情">
      <AccountInspectorPanel embedded onClose={onClose} />
    </Modal>
  );
}
