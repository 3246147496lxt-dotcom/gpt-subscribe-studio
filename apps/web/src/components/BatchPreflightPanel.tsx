import {
  Alert,
  Badge,
  Button,
  Group,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconChecklist,
  IconDeviceDesktopAnalytics,
  IconPlayerPlay,
  IconTrash,
} from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { Plan } from "../api/client";
import {
  runBatchPreflight,
  startQuickPay,
  type BatchPreflightItemInput,
  type BatchPreflightResult,
} from "../api/quickPay";
import { REGIONS } from "../plans";
import {
  detectDuplicateDevices,
  parseBatchSessions,
  type ParsedBatchEntry,
} from "../utils/batchSessions";
import { AdminPageHeader } from "./AdminPageHeader";
import { CopyIdBadge } from "./CopyIdBadge";

type EnqueueState = {
  jobId?: string;
  status?: string;
  error?: string;
};

const PLAN_OPTIONS: { value: Plan; label: string }[] = [
  { value: "plus", label: "Plus" },
  { value: "go", label: "Go" },
  { value: "pro_lite", label: "Pro100 ($100)" },
  { value: "pro", label: "Pro200 ($200)" },
  { value: "pro_max", label: "Pro500 ($500)" },
];

const REGION_OPTIONS = REGIONS.map((item) => ({
  value: item.code,
  label: `${item.label} (${item.code})`,
}));

export function BatchPreflightPanel() {
  const [rawInput, setRawInput] = useState("");
  const [plan, setPlan] = useState<Plan>("plus");
  const [exitCountry, setExitCountry] = useState("");
  const exitTouchedRef = useRef(false);
  const [checkProxy, setCheckProxy] = useState(false);
  const [checkUpstream, setCheckUpstream] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/settings/proxies", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || exitTouchedRef.current) return;
        const region = String(data?.checkout?.region || "").toUpperCase();
        setExitCountry((current) => current || (/^[A-Z]{2}$/.test(region) ? region : "US"));
      })
      .catch(() => {
        if (!controller.signal.aborted && !exitTouchedRef.current) {
          setExitCountry((current) => current || "US");
        }
      });
    return () => controller.abort();
  }, []);

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BatchPreflightResult | null>(null);
  const [checkedEntries, setCheckedEntries] = useState<ParsedBatchEntry[]>([]);

  const [enqueueing, setEnqueueing] = useState(false);
  const [enqueued, setEnqueued] = useState<Record<number, EnqueueState>>({});

  const parsedEntries = useMemo(() => parseBatchSessions(rawInput), [rawInput]);
  const liveDeviceAudit = useMemo(() => detectDuplicateDevices(parsedEntries), [parsedEntries]);
  const checkedDeviceAudit = useMemo(() => detectDuplicateDevices(checkedEntries), [checkedEntries]);
  const overLimit = parsedEntries.length > 20;

  async function handleRunBatch() {
    setError(null);
    setResult(null);
    setEnqueued({});
    if (parsedEntries.length === 0) {
      setError("请至少粘贴 1 条 Session JSON。");
      return;
    }
    if (parsedEntries.length > 20) {
      setError(`单次最多支持 20 条，当前识别到 ${parsedEntries.length} 条，请分批处理。`);
      return;
    }
    setRunning(true);
    try {
      const payload: BatchPreflightItemInput[] = parsedEntries.map((entry) => ({
        label: entry.label,
        plan,
        ...(exitCountry ? { exit_country: exitCountry } : {}),
        session: entry.session,
        check_proxy_connectivity: checkProxy,
        check_account_upstream: checkUpstream,
      }));
      const res = await runBatchPreflight(payload);
      setCheckedEntries(parsedEntries);
      setResult(res);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "批量体检失败");
    } finally {
      setRunning(false);
    }
  }

  async function handleEnqueuePassedCheckoutOnly() {
    if (!result) return;
    const passedItems = result.items.filter((item) => item.ok);
    if (passedItems.length === 0) return;

    setEnqueueing(true);
    setError(null);
    const stamp = Date.now().toString(36);
    const nextState: Record<number, EnqueueState> = { ...enqueued };

    for (const item of passedItems) {
      if (nextState[item.index]?.jobId) continue;
      const entry = checkedEntries[item.index];
      if (!entry) continue;
      const rand = Math.random().toString(36).slice(2, 8);
      const idempotencyKey = `batch-chk-${stamp}-${item.index}-${rand}`;
      try {
        const job = await startQuickPay(
          {
            plan,
            ...(exitCountry ? { exit_country: exitCountry } : {}),
            session: entry.session,
            debug_checkout_only: true,
            auto_cancel_renew: false,
            mode: {
              account_source: "customer_session",
              card_source: "customer",
              billing_mode: "standard",
              risk_acknowledged: false,
            },
          },
          idempotencyKey,
        );
        nextState[item.index] = { jobId: job.job_id, status: job.status };
      } catch (exc) {
        nextState[item.index] = { error: exc instanceof Error ? exc.message : "入队失败" };
      }
      setEnqueued({ ...nextState });
    }
    setEnqueueing(false);
  }

  function handleClear() {
    setRawInput("");
    setResult(null);
    setCheckedEntries([]);
    setEnqueued({});
    setError(null);
  }

  const passedCount = result?.passed ?? 0;

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="批量体检"
        badge={
          parsedEntries.length > 0 ? (
            <Badge
              size="sm"
              variant="light"
              color={overLimit ? "red" : liveDeviceAudit.conflicts.length > 0 ? "orange" : "blue"}
            >
              {parsedEntries.length} / 20
            </Badge>
          ) : null
        }
        actions={
          (rawInput || result) ? (
            <Button
              size="xs"
              variant="subtle"
              color="gray"
              leftSection={<IconTrash size={14} />}
              onClick={handleClear}
            >
              清空
            </Button>
          ) : undefined
        }
      />

      {liveDeviceAudit.conflicts.length > 0 && (
        <div className="ops-alert-strip ops-alert-strip--warn" role="alert">
          <div className="ops-alert-strip-left">
            <span className="ops-alert-icon"><IconAlertTriangle size={16} /></span>
            <div>
              <Text size="sm" fw={600}>
                {liveDeviceAudit.conflicts.length} 组账号共享同一设备指纹
              </Text>
              <Text size="xs" c="dimmed" mt={2}>
                {liveDeviceAudit.conflicts
                  .map((c) => `${c.deviceIdPrefix} → ${c.labels.join("、")}`)
                  .join("；")}
                ，建议用独立无痕窗口重新导出，或关闭直连模式。
              </Text>
            </div>
          </div>
        </div>
      )}

      <section className="ops-panel">
        <Stack gap="md">
          <Group gap="md" wrap="wrap" align="flex-end">
            <Select
              label="套餐"
              size="xs"
              w={180}
              value={plan}
              onChange={(val) => setPlan((val as Plan) || "plus")}
              data={PLAN_OPTIONS}
            />
            <Select
              label="出口地区"
              placeholder="默认代理地区"
              size="xs"
              w={180}
              searchable
              value={exitCountry || null}
              onChange={(val) => {
                exitTouchedRef.current = true;
                setExitCountry(val || "");
              }}
              data={REGION_OPTIONS}
            />
            <Switch
              size="xs"
              label="测试代理"
              checked={checkProxy}
              onChange={(e) => setCheckProxy(e.currentTarget.checked)}
            />
            <Switch
              size="xs"
              label="查询订阅状态"
              checked={checkUpstream}
              onChange={(e) => setCheckUpstream(e.currentTarget.checked)}
            />
          </Group>

          <Textarea
            label={`Session 列表（${parsedEntries.length}/20）`}
            placeholder={'用空行或 --- 分隔，可选前缀「标签|{...}」\n账号A|{"accessToken":"...","user":{"email":"a@example.com"}}'}
            minRows={6}
            autosize
            maxRows={14}
            value={rawInput}
            onChange={(e) => setRawInput(e.currentTarget.value)}
          />

          <Group justify="space-between" wrap="wrap" gap="sm">
            <Group gap="xs">
              <Button
                size="xs"
                leftSection={<IconChecklist size={14} />}
                loading={running}
                disabled={parsedEntries.length === 0 || overLimit}
                onClick={() => void handleRunBatch()}
              >
                开始体检
              </Button>
              {passedCount > 0 && (
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconPlayerPlay size={14} />}
                  loading={enqueueing}
                  onClick={() => void handleEnqueuePassedCheckoutOnly()}
                >
                  仅建单入队 ({passedCount})
                </Button>
              )}
            </Group>
            {liveDeviceAudit.conflicts.length === 0 && parsedEntries.length > 1 && (
              <Group gap={6}>
                <IconDeviceDesktopAnalytics size={14} color="var(--studio-green)" />
                <Text size="xs" c="dimmed">无重复设备指纹</Text>
              </Group>
            )}
          </Group>
        </Stack>
      </section>

      {error && <Alert color="red" withCloseButton onClose={() => setError(null)}>{error}</Alert>}

      {result && (
        <section className="ops-panel ops-panel--flush">
          <div className="ops-panel-head">
            <div className="ops-panel-title-wrap">
              <h3 className="ops-panel-title">体检结果</h3>
              <span className="ops-panel-sub">
                通过 {result.passed} · 异常 {result.failed}
                {checkedDeviceAudit.conflicts.length > 0 ? ` · 设备冲突 ${checkedDeviceAudit.conflicts.length}` : ""}
              </span>
            </div>
            <span className="ops-panel-sub">{result.elapsed_ms} ms</span>
          </div>

          <Table.ScrollContainer minWidth={760}>
            <Table className="ledger-clean-table" highlightOnHover={false}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th style={{ width: 44 }}>#</Table.Th>
                  <Table.Th style={{ width: 120 }}>标签</Table.Th>
                  <Table.Th style={{ width: 130 }}>设备</Table.Th>
                  <Table.Th style={{ width: 84 }}>结果</Table.Th>
                  <Table.Th>详情</Table.Th>
                  <Table.Th style={{ width: 150 }}>入队</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {result.items.map((item) => {
                  const failedChecks = item.checks.filter((c) => c.status === "fail");
                  const warnChecks = item.checks.filter((c) => c.status === "warn");
                  const eq = enqueued[item.index];
                  const devMeta = checkedDeviceAudit.byIndex[item.index];
                  const hasDup = Boolean(devMeta && devMeta.duplicateLabels.length > 0);
                  const tone = item.ok ? "success" : "failed";

                  return (
                    <Table.Tr key={`${item.index}-${item.label}`}>
                      <Table.Td><span className="ledger-seq">{item.index + 1}</span></Table.Td>
                      <Table.Td fw={600}>{item.label}</Table.Td>
                      <Table.Td>
                        {devMeta?.deviceIdPrefix ? (
                          <Stack gap={3}>
                            <span className="ops-route-tag">{devMeta.deviceIdPrefix}</span>
                            {hasDup && (
                              <Tooltip label={`与 ${devMeta.duplicateLabels.join("、")} 共用同一 oai-did`} withArrow>
                                <Badge size="xs" color="orange" variant="light">设备复用</Badge>
                              </Tooltip>
                            )}
                          </Stack>
                        ) : (
                          <span className="ledger-muted">未提供</span>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <span className={`ledger-pill ledger-pill--status-${tone}`}>
                          <span className={`ledger-dot ledger-dot--${tone}`} />
                          {item.ok ? "通过" : "阻断"}
                        </span>
                      </Table.Td>
                      <Table.Td>
                        <Stack gap={2}>
                          <Text size="xs">{item.summary}</Text>
                          {hasDup && (
                            <Text size="xs" c="orange.8">
                              [设备隔离] 与 {devMeta.duplicateLabels.join("、")} 共享 oai-did，直通模式下易触发 subscription_limit
                            </Text>
                          )}
                          {failedChecks.map((chk) => (
                            <Text key={chk.key} size="xs" c="red">
                              [{chk.label}] {chk.message}
                            </Text>
                          ))}
                          {warnChecks.map((chk) => (
                            <Text key={chk.key} size="xs" c="yellow.8">
                              [{chk.label}] {chk.message}
                            </Text>
                          ))}
                        </Stack>
                      </Table.Td>
                      <Table.Td>
                        {eq?.jobId ? (
                          <Stack gap={2}>
                            <Badge size="xs" color="teal" variant="light">已入队 ({eq.status})</Badge>
                            <CopyIdBadge value={eq.jobId} prefixLength={10} />
                          </Stack>
                        ) : eq?.error ? (
                          <Text size="xs" c="red">{eq.error}</Text>
                        ) : (
                          <span className="ledger-muted">{item.ok ? "待入队" : "已跳过"}</span>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </section>
      )}
    </Stack>
  );
}
