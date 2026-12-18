import {
  Alert,
  Button,
  Group,
  Modal,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
} from "@mantine/core";
import {
  IconArrowRight,
  IconCheck,
  IconRefresh,
} from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";

import {
  getSystemDiagnostics,
  runSystemMaintenance,
  type MaintenanceResult,
  type SystemDiagnostics,
} from "../api/system";
import { AdminPageHeader } from "./AdminPageHeader";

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

const TABLE_LABELS: Record<string, string> = {
  orders: "订单记录",
  quick_pay_jobs: "快速充值队列",
  order_events: "审计事件",
  account_locks: "资金锁",
  account_subscription_snapshots: "订阅快照",
  portal_users: "门户用户",
  portal_tasks: "门户任务",
  portal_task_ownership: "门户任务归属",
};

const CHECK_NAV_TARGET: Record<string, { tab: string; label: string }> = {
  verified_billing: { tab: "billing", label: "固定账单" },
  proxy: { tab: "proxy", label: "代理网关" },
  background_services: { tab: "flags", label: "策略开关" },
};

export function SystemDiagnosticsPanel({
  embedded = false,
  active = true,
  onNavigate,
}: {
  embedded?: boolean;
  active?: boolean;
  onNavigate?: (tab: string) => void;
}) {
  const [data, setData] = useState<SystemDiagnostics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [retentionDays, setRetentionDays] = useState("90");
  const [maintLoading, setMaintLoading] = useState(false);
  const [maintResult, setMaintResult] = useState<MaintenanceResult | null>(null);
  const [beforeMaintBytes, setBeforeMaintBytes] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getSystemDiagnostics();
      setData(next);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "读取系统自检信息失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      setMaintResult(null);
      void load();
    }
  }, [active, load]);

  async function handleMaintenance() {
    setMaintLoading(true);
    setError(null);
    setMaintResult(null);
    setBeforeMaintBytes(data ? data.db_bytes + data.wal_bytes : null);
    try {
      const days = Number.parseInt(retentionDays, 10) || 90;
      const res = await runSystemMaintenance(days);
      setMaintResult(res);
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "执行 SQLite 维护失败");
    } finally {
      setMaintLoading(false);
    }
  }

  const passCount = data?.checks.filter((c) => c.status === "pass").length ?? 0;
  const failCount = data?.checks.filter((c) => c.status === "fail").length ?? 0;
  const totalBytes = data ? data.db_bytes + data.wal_bytes : 0;
  const walLarge = Boolean(data && data.wal_bytes > 512 * 1024 && data.wal_bytes > data.db_bytes * 2);
  const savedBytes =
    beforeMaintBytes != null && maintResult
      ? Math.max(0, beforeMaintBytes - (maintResult.db_bytes + maintResult.wal_bytes))
      : 0;

  return (
    <Stack gap="lg">
      {!embedded ? (
        <AdminPageHeader
          title="系统自检"
          badge={
            data ? (
              <span className={`ops-live-pill ${data.ok ? "ops-live-pill--ok" : "ops-live-pill--error"}`}>
                <span className="ops-pulse-dot" aria-hidden="true" />
                {data.ok ? `${passCount}/${data.checks.length} 通过` : `${failCount} 项异常`}
              </span>
            ) : null
          }
          actions={
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              onClick={() => void load()}
            >
              重新检查
            </Button>
          }
        />
      ) : (
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Group gap="xs">
            <Text size="sm" fw={650}>系统状态</Text>
            {data && (
              <span className={`ops-metric-tag ${data.ok ? "ops-metric-tag--ok" : "ops-metric-tag--danger"}`}>
                {data.ok ? `${passCount}/${data.checks.length} 通过` : `${failCount} 项异常`}
              </span>
            )}
          </Group>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconRefresh size={14} />}
            loading={loading}
            onClick={() => void load()}
          >
            重新检查
          </Button>
        </Group>
      )}

      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}

      <div className="ops-metric-strip">
        <div className="ops-metric-cell">
          <span className="ops-metric-label">运行环境</span>
          {!data ? (
            <Skeleton height={24} width="65%" radius="sm" />
          ) : (
            <span className="ops-metric-value ops-metric-value--md">Python {data.python_version}</span>
          )}
          <span className="ops-metric-foot">Node {data?.node_version ?? "-"}</span>
        </div>

        <div className="ops-metric-cell">
          <div className="ops-metric-head">
            <span className="ops-metric-label">数据库占用</span>
            {walLarge && <span className="ops-metric-tag ops-metric-tag--warn">可清理</span>}
          </div>
          {!data ? (
            <Skeleton height={24} width="50%" radius="sm" />
          ) : (
            <span className="ops-metric-value ops-metric-value--md">{formatBytes(totalBytes)}</span>
          )}
          <span className="ops-metric-foot">
            {data ? `主库 ${formatBytes(data.db_bytes)} · 日志 ${formatBytes(data.wal_bytes)}` : "检测中…"}
          </span>
        </div>

        <div className="ops-metric-cell">
          <span className="ops-metric-label">内存缓存</span>
          {!data ? (
            <Skeleton height={24} width="40%" radius="sm" />
          ) : (
            <div className="ops-metric-main">
              <span className="ops-metric-value ops-metric-value--md">{data.cached_orders}</span>
              <span className="ops-metric-unit">单</span>
            </div>
          )}
          <span className="ops-metric-foot">
            {data ? `${Object.keys(data.table_counts).length} 张数据表` : "检测中…"}
          </span>
        </div>

        <div className="ops-metric-cell">
          <div className="ops-metric-head">
            <span className="ops-metric-label">可用磁盘</span>
            <span className={`ops-metric-tag ${data && data.disk_free_mb < 1024 ? "ops-metric-tag--danger" : "ops-metric-tag--ok"}`}>
              {data && data.disk_free_mb < 1024 ? "偏低" : "充足"}
            </span>
          </div>
          {!data ? (
            <Skeleton height={24} width="50%" radius="sm" />
          ) : (
            <span className="ops-metric-value ops-metric-value--md">{formatDiskSpace(data.disk_free_mb)}</span>
          )}
          <span className="ops-metric-foot">
            {data ? `${data.disk_free_mb.toLocaleString()} MB` : "检测中…"}
          </span>
        </div>
      </div>

      <section className="ops-panel ops-panel--flush">
        <div className="ops-panel-head">
          <h3 className="ops-panel-title">检查项</h3>
          {data && <span className="ops-panel-sub">{passCount}/{data.checks.length} 通过</span>}
        </div>

        {!data ? (
          <Stack gap="xs" p="md">
            <Skeleton height={32} radius="sm" />
            <Skeleton height={32} radius="sm" />
            <Skeleton height={32} radius="sm" />
          </Stack>
        ) : (
          <Table.ScrollContainer minWidth={540}>
            <Table className="ledger-clean-table" highlightOnHover={false}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th style={{ width: 88 }}>状态</Table.Th>
                  <Table.Th style={{ width: 180 }}>项目</Table.Th>
                  <Table.Th>说明</Table.Th>
                  {onNavigate && <Table.Th style={{ width: 100, textAlign: "right" }}>操作</Table.Th>}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.checks.map((item) => {
                  const tone = item.status === "pass" ? "success" : item.status === "warn" ? "warning" : "failed";
                  const label = item.status === "pass" ? "通过" : item.status === "warn" ? "提醒" : "异常";
                  const nav = CHECK_NAV_TARGET[item.key];
                  return (
                    <Table.Tr key={item.key}>
                      <Table.Td>
                        <span className={`ledger-pill ledger-pill--status-${tone}`}>
                          <span className={`ledger-dot ledger-dot--${tone}`} />
                          {label}
                        </span>
                      </Table.Td>
                      <Table.Td fw={550}>{item.label}</Table.Td>
                      <Table.Td>
                        <Text size="xs" c={item.status === "fail" ? "red" : "dimmed"}>{item.message}</Text>
                      </Table.Td>
                      {onNavigate && (
                        <Table.Td style={{ textAlign: "right" }}>
                          {nav ? (
                            <Button
                              size="compact-xs"
                              variant={item.status === "pass" ? "subtle" : "light"}
                              color={item.status === "fail" ? "red" : item.status === "warn" ? "orange" : "gray"}
                              rightSection={<IconArrowRight size={12} />}
                              onClick={() => onNavigate(nav.tab)}
                            >
                              {nav.label}
                            </Button>
                          ) : (
                            <span className="ledger-muted">—</span>
                          )}
                        </Table.Td>
                      )}
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </section>

      {data && (
        <details className="ops-panel" open={walLarge || maintResult !== null}>
          <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <Group gap={8}>
              <h3 className="ops-panel-title">存储详情与维护</h3>
              {walLarge && <span className="ops-metric-tag ops-metric-tag--warn">建议清理</span>}
            </Group>
            <Text size="xs" c="dimmed">表记录统计与过期日志清理</Text>
          </summary>

          <Stack gap="lg" pt="md">
            <div className="ops-table-counts-grid">
              {Object.entries(data.table_counts).map(([table, count]) => (
                <div key={table} className="ops-table-count-card" title={table}>
                  <span className="ops-table-count-name">{TABLE_LABELS[table] ?? table}</span>
                  <span className="ops-table-count-num">{count.toLocaleString()}</span>
                </div>
              ))}
            </div>

            <div className="order-detail-block">
              <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                <Text size="xs" c="dimmed">
                  仅清理超期已完结订单的历史日志，不影响订单记录与资金锁。
                </Text>
                <Group gap="xs" wrap="wrap">
                  <Select
                    size="xs"
                    w={130}
                    aria-label="保留天数"
                    value={retentionDays}
                    onChange={(val) => setRetentionDays(val || "90")}
                    data={[
                      { value: "30", label: "保留 30 天" },
                      { value: "90", label: "保留 90 天" },
                      { value: "180", label: "保留 180 天" },
                      { value: "365", label: "保留 365 天" },
                    ]}
                  />
                  <Button
                    size="xs"
                    variant={walLarge ? "filled" : "default"}
                    loading={maintLoading}
                    onClick={() => void handleMaintenance()}
                  >
                    清理并压缩
                  </Button>
                </Group>
              </Group>
              {maintResult && (
                <Alert color="teal" icon={<IconCheck size={16} />} mt="sm">
                  已清理 {maintResult.pruned_events} 条记录
                  {savedBytes > 0 ? `，释放 ${formatBytes(savedBytes)}` : ""}。
                </Alert>
              )}
            </div>
          </Stack>
        </details>
      )}
    </Stack>
  );
}

export function SystemDiagnosticsModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title="系统自检与维护" size="lg" centered>
      <SystemDiagnosticsPanel embedded active={opened} />
    </Modal>
  );
}
