import {
  Alert,
  Button,
  Checkbox,
  Code,
  Group,
  NumberInput,
  PasswordInput,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import {
  IconBrandTelegram,
  IconCheck,
  IconRefresh,
  IconSend,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getWebhookSettings,
  saveWebhookSettings,
  testWebhook,
  type WebhookDelivery,
  type WebhookSettings as WebhookSettingsData,
} from "../api/webhooks";
import { formatMonthDayTime } from "../utils/orderLedgerFormat";
import { AdminPageHeader } from "./AdminPageHeader";

const EVENT_LABELS: Record<string, string> = {
  succeeded: "充值成功",
  failed: "下单失败",
  unknown: "扣款待核对（已锁定）",
  requires_action: "需要持卡人验证",
  paid_pending_delivery: "已扣款待交付",
  reconcile_resolved: "自动对账完成",
  manual_verdict: "人工判定完成",
};

const CRITICAL_EVENTS = ["failed", "unknown", "requires_action", "paid_pending_delivery", "manual_verdict"];

export function WebhookSettings() {
  const [settings, setSettings] = useState<WebhookSettingsData | null>(null);

  // Telegram Bot channel state
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgTokenInput, setTgTokenInput] = useState("");
  const [tgClearToken, setTgClearToken] = useState(false);
  const [tgChatId, setTgChatId] = useState("");
  const [tgThreadId, setTgThreadId] = useState("");
  const [tgApiBase, setTgApiBase] = useState("https://api.telegram.org");
  const [tgSilent, setTgSilent] = useState(false);
  const [tgBotCommands, setTgBotCommands] = useState(true);
  const [tgDigestEnabled, setTgDigestEnabled] = useState(true);
  const [tgDigestHour, setTgDigestHour] = useState<number>(22);
  const [tgStreakThreshold, setTgStreakThreshold] = useState<number>(3);
  const [tgDiskWarnMb, setTgDiskWarnMb] = useState<number>(1024);

  // Generic Webhook channel state
  const [enabled, setEnabled] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [secretInput, setSecretInput] = useState("");
  const [clearSecret, setClearSecret] = useState(false);

  // Shared subscribed events
  const [events, setEvents] = useState<string[]>(Object.keys(EVENT_LABELS));

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingChannel, setTestingChannel] = useState<null | "telegram" | "webhook">(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getWebhookSettings();
      setSettings(data);
      const cfg = data.config;
      setTgEnabled(Boolean(cfg.telegram_enabled));
      setTgTokenInput("");
      setTgClearToken(false);
      setTgChatId(cfg.telegram_chat_id || "");
      setTgThreadId(cfg.telegram_thread_id != null ? String(cfg.telegram_thread_id) : "");
      setTgApiBase(cfg.telegram_api_base || "https://api.telegram.org");
      setTgSilent(Boolean(cfg.telegram_silent));
      setTgBotCommands(cfg.telegram_bot_commands_enabled ?? true);
      setTgDigestEnabled(cfg.telegram_digest_enabled ?? true);
      setTgDigestHour(cfg.telegram_digest_hour ?? 22);
      setTgStreakThreshold(cfg.telegram_streak_threshold ?? 3);
      setTgDiskWarnMb(cfg.telegram_disk_warn_mb ?? 1024);

      setEnabled(Boolean(cfg.enabled));
      setUrlInput("");
      setSecretInput("");
      setClearSecret(false);

      setEvents(cfg.events);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "加载通知配置失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const isDirty = useMemo(() => {
    if (!settings) return false;
    const cfg = settings.config;
    if (tgEnabled !== Boolean(cfg.telegram_enabled)) return true;
    if (tgTokenInput.trim() !== "") return true;
    if (tgClearToken) return true;
    if (tgChatId.trim() !== (cfg.telegram_chat_id || "")) return true;
    const prevThread = cfg.telegram_thread_id != null ? String(cfg.telegram_thread_id) : "";
    if (tgThreadId.trim() !== prevThread) return true;
    const prevBase = (cfg.telegram_api_base || "https://api.telegram.org").replace(/\/+$/, "");
    const currBase = (tgApiBase.trim() || "https://api.telegram.org").replace(/\/+$/, "");
    if (currBase !== prevBase) return true;
    if (tgSilent !== Boolean(cfg.telegram_silent)) return true;
    if (tgBotCommands !== (cfg.telegram_bot_commands_enabled ?? true)) return true;
    if (tgDigestEnabled !== (cfg.telegram_digest_enabled ?? true)) return true;
    if (tgDigestHour !== (cfg.telegram_digest_hour ?? 22)) return true;
    if (tgStreakThreshold !== (cfg.telegram_streak_threshold ?? 3)) return true;
    if (tgDiskWarnMb !== (cfg.telegram_disk_warn_mb ?? 1024)) return true;

    if (enabled !== Boolean(cfg.enabled)) return true;
    if (urlInput.trim() !== "") return true;
    if (secretInput.trim() !== "") return true;
    if (clearSecret) return true;

    const prevSorted = [...cfg.events].sort().join(",");
    const currSorted = [...events].sort().join(",");
    return prevSorted !== currSorted;
  }, [
    settings,
    tgEnabled,
    tgTokenInput,
    tgClearToken,
    tgChatId,
    tgThreadId,
    tgApiBase,
    tgSilent,
    tgBotCommands,
    tgDigestEnabled,
    tgDigestHour,
    tgStreakThreshold,
    tgDiskWarnMb,
    enabled,
    urlInput,
    secretInput,
    clearSecret,
    events,
  ]);

  function handleDiscard() {
    if (!settings) return;
    const cfg = settings.config;
    setTgEnabled(Boolean(cfg.telegram_enabled));
    setTgTokenInput("");
    setTgClearToken(false);
    setTgChatId(cfg.telegram_chat_id || "");
    setTgThreadId(cfg.telegram_thread_id != null ? String(cfg.telegram_thread_id) : "");
    setTgApiBase(cfg.telegram_api_base || "https://api.telegram.org");
    setTgSilent(Boolean(cfg.telegram_silent));
    setTgBotCommands(cfg.telegram_bot_commands_enabled ?? true);
    setTgDigestEnabled(cfg.telegram_digest_enabled ?? true);
    setTgDigestHour(cfg.telegram_digest_hour ?? 22);
    setTgStreakThreshold(cfg.telegram_streak_threshold ?? 3);
    setTgDiskWarnMb(cfg.telegram_disk_warn_mb ?? 1024);

    setEnabled(Boolean(cfg.enabled));
    setUrlInput("");
    setSecretInput("");
    setClearSecret(false);

    setEvents(cfg.events);
    setError(null);
  }

  async function handleSave() {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const payload: Parameters<typeof saveWebhookSettings>[0] = {
        enabled,
        events,
        clear_secret: clearSecret,
        telegram_enabled: tgEnabled,
        clear_telegram_token: tgClearToken,
        telegram_chat_id: tgChatId.trim(),
        telegram_api_base: tgApiBase.trim() || "https://api.telegram.org",
        telegram_silent: tgSilent,
        telegram_bot_commands_enabled: tgBotCommands,
        telegram_digest_enabled: tgDigestEnabled,
        telegram_digest_hour: tgDigestHour,
        telegram_streak_threshold: tgStreakThreshold,
        telegram_disk_warn_mb: tgDiskWarnMb,
      };
      if (urlInput.trim()) payload.url = urlInput.trim();
      if (secretInput.trim()) payload.secret = secretInput.trim();
      if (tgTokenInput.trim()) payload.telegram_bot_token = tgTokenInput.trim();
      if (tgThreadId.trim() === "") {
        payload.clear_telegram_thread_id = true;
      } else {
        payload.telegram_thread_id = tgThreadId.trim();
      }
      await saveWebhookSettings(payload);
      setNotice("告警设置已保存。");
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleTest(channel: "telegram" | "webhook") {
    setTestingChannel(channel);
    setError(null);
    setNotice(null);
    try {
      const res = await testWebhook(channel);
      const label = channel === "telegram" ? "Telegram" : "Webhook";
      if (res.ok) {
        setNotice(`${label} 测试已发送（${res.elapsed_ms} ms）。`);
      } else {
        setError(`${label} 测试失败：${res.error || "未知错误"}`);
      }
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "发送测试失败");
    } finally {
      setTestingChannel(null);
    }
  }

  const deliveries: WebhookDelivery[] = settings?.deliveries ?? [];
  const tgActive = Boolean(settings?.config.telegram_enabled && settings?.config.telegram_configured);
  const whActive = Boolean(settings?.config.enabled && settings?.config.has_url);
  const activeLabels = [tgActive ? "Telegram" : null, whActive ? "Webhook" : null].filter(Boolean);
  const activeReady = activeLabels.length > 0;
  const hasTgAdvanced = Boolean(tgThreadId.trim() || tgSilent || (tgApiBase.trim() && tgApiBase.trim() !== "https://api.telegram.org"));

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="告警通知"
        badge={
          <span className={`ops-live-pill ${activeReady ? "ops-live-pill--ok" : "ops-live-pill--warn"}`}>
            <span className="ops-pulse-dot" aria-hidden="true" />
            {activeReady ? activeLabels.join(" · ") : "未启用"}
          </span>
        }
        actions={
          <>
            {settings?.config.telegram_configured && (
              <Button
                size="xs"
                variant="default"
                leftSection={<IconBrandTelegram size={14} />}
                loading={testingChannel === "telegram"}
                disabled={testingChannel !== null || saving || isDirty}
                onClick={() => void handleTest("telegram")}
              >
                测试 Telegram
              </Button>
            )}
            {settings?.config.has_url && (
              <Button
                size="xs"
                variant="default"
                leftSection={<IconSend size={13} />}
                loading={testingChannel === "webhook"}
                disabled={testingChannel !== null || saving || isDirty}
                onClick={() => void handleTest("webhook")}
              >
                测试 Webhook
              </Button>
            )}
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              onClick={() => void load()}
            >
              刷新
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
        <Alert color="red" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      <section className="ops-panel">
        <div className="ops-panel-head">
          <div className="ops-panel-title-wrap">
            <h3 className="ops-panel-title">Telegram</h3>
            <span className={`ops-metric-tag ${tgActive ? "ops-metric-tag--ok" : ""}`}>
              {tgActive ? "运行中" : settings?.config.telegram_configured ? "已停用" : "未配置"}
            </span>
          </div>
          <Switch
            size="sm"
            checked={tgEnabled}
            onChange={(e) => setTgEnabled(e.currentTarget.checked)}
            aria-label="启用 Telegram"
          />
        </div>

        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <PasswordInput
              label="Bot Token"
              placeholder={
                settings?.config.telegram_has_token
                  ? `已保存（${settings.config.telegram_token_masked}）`
                  : "从 @BotFather 获取"
              }
              value={tgTokenInput}
              onChange={(e) => {
                setTgTokenInput(e.currentTarget.value);
                setTgClearToken(false);
              }}
            />
            <TextInput
              label="Chat ID"
              placeholder="个人数字 ID 或群组 -100..."
              value={tgChatId}
              onChange={(e) => setTgChatId(e.currentTarget.value)}
            />
          </SimpleGrid>

          {settings?.config.telegram_has_token && (
            <Checkbox
              checked={tgClearToken}
              onChange={(e) => setTgClearToken(e.currentTarget.checked)}
              label="清除已保存的 Token"
              size="xs"
            />
          )}

          <Stack gap="xs">
            <Switch
              size="sm"
              checked={tgBotCommands}
              onChange={(e) => setTgBotCommands(e.currentTarget.checked)}
              label="允许机器人指令与快捷按钮"
              description="仅响应当前 Chat ID，支持查询与对账。"
            />
            <Switch
              size="sm"
              checked={tgDigestEnabled}
              onChange={(e) => setTgDigestEnabled(e.currentTarget.checked)}
              label="每日运行简报"
            />
          </Stack>

          <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
            <NumberInput
              label="简报时间（北京时间）"
              min={0}
              max={23}
              suffix=" 点"
              disabled={!tgDigestEnabled}
              value={tgDigestHour}
              onChange={(val) => setTgDigestHour(typeof val === "number" ? val : 22)}
            />
            <NumberInput
              label="连续失败预警（0 关闭）"
              min={0}
              max={20}
              suffix=" 单"
              value={tgStreakThreshold}
              onChange={(val) => setTgStreakThreshold(typeof val === "number" ? val : 3)}
            />
            <NumberInput
              label="磁盘预警（0 关闭）"
              min={0}
              max={51200}
              step={256}
              suffix=" MB"
              value={tgDiskWarnMb}
              onChange={(val) => setTgDiskWarnMb(typeof val === "number" ? val : 1024)}
            />
          </SimpleGrid>

          <details className="ops-disclosure" open={hasTgAdvanced}>
            <summary>高级选项</summary>
            <Stack gap="sm" className="ops-disclosure-body">
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <TextInput
                  label="话题 ID（可选）"
                  placeholder="超级群 Topics 留空则发主频道"
                  value={tgThreadId}
                  onChange={(e) => setTgThreadId(e.currentTarget.value)}
                />
                <TextInput
                  label="Bot API 地址"
                  placeholder="https://api.telegram.org"
                  value={tgApiBase}
                  onChange={(e) => setTgApiBase(e.currentTarget.value)}
                />
              </SimpleGrid>
              <Checkbox
                checked={tgSilent}
                onChange={(e) => setTgSilent(e.currentTarget.checked)}
                label="静默推送（不响铃震动）"
                size="sm"
              />
            </Stack>
          </details>
        </Stack>
      </section>

      <section className="ops-panel">
        <div className="ops-panel-head">
          <div className="ops-panel-title-wrap">
            <h3 className="ops-panel-title">通知事件</h3>
            <span className="ops-panel-sub">
              {events.length}/{Object.keys(EVENT_LABELS).length}
            </span>
          </div>
          <Group gap={4}>
            <Button size="compact-xs" variant="subtle" onClick={() => setEvents(Object.keys(EVENT_LABELS))}>
              全选
            </Button>
            <Button size="compact-xs" variant="subtle" onClick={() => setEvents(CRITICAL_EVENTS)}>
              仅异常
            </Button>
          </Group>
        </div>

        <Checkbox.Group value={events} onChange={setEvents}>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
            {Object.entries(EVENT_LABELS).map(([key, label]) => (
              <Checkbox key={key} value={key} label={label} size="sm" />
            ))}
          </SimpleGrid>
        </Checkbox.Group>
      </section>

      <details className="ops-panel" open={whActive || enabled || Boolean(settings?.config.has_url)}>
        <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Group gap={8}>
            <h3 className="ops-panel-title">Webhook</h3>
            <span className={`ops-metric-tag ${whActive ? "ops-metric-tag--ok" : ""}`}>
              {whActive ? "运行中" : settings?.config.has_url ? "已停用" : "未配置"}
            </span>
          </Group>
          <Text size="xs" c="dimmed">飞书 / 钉钉 / Slack</Text>
        </summary>

        <Stack gap="md" pt="md">
          <Switch
            size="sm"
            checked={enabled}
            onChange={(e) => setEnabled(e.currentTarget.checked)}
            label="启用 Webhook"
          />

          <TextInput
            label="Webhook URL"
            placeholder={
              settings?.config.has_url
                ? `已保存（${settings.config.url_masked}）`
                : "https://hooks.example.com/..."
            }
            value={urlInput}
            onChange={(e) => setUrlInput(e.currentTarget.value)}
          />

          <Group grow align="end" wrap="wrap">
            <PasswordInput
              label="签名密钥（可选）"
              placeholder={settings?.config.has_secret ? "已设置（留空不变）" : "留空不签名"}
              value={secretInput}
              onChange={(e) => {
                setSecretInput(e.currentTarget.value);
                setClearSecret(false);
              }}
            />
            {settings?.config.has_secret && (
              <Checkbox
                checked={clearSecret}
                onChange={(e) => setClearSecret(e.currentTarget.checked)}
                label="清除密钥"
                pb={8}
              />
            )}
          </Group>
        </Stack>
      </details>

      <section className="ops-panel ops-panel--flush">
        <div className="ops-panel-head">
          <div className="ops-panel-title-wrap">
            <h3 className="ops-panel-title">发送记录</h3>
            <span className="ops-panel-sub">最近 {deliveries.length} 条</span>
          </div>
        </div>

        {deliveries.length === 0 ? (
          <Text size="sm" c="dimmed" py="xl" ta="center">暂无发送记录</Text>
        ) : (
          <Table.ScrollContainer minWidth={600}>
            <Table className="ledger-clean-table" highlightOnHover={false}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>结果</Table.Th>
                  <Table.Th>通道</Table.Th>
                  <Table.Th>事件</Table.Th>
                  <Table.Th>状态</Table.Th>
                  <Table.Th>耗时</Table.Th>
                  <Table.Th>时间</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {deliveries.map((d) => {
                  const tone = d.ok ? "success" : "failed";
                  return (
                    <Table.Tr key={d.id}>
                      <Table.Td>
                        <span className={`ledger-pill ledger-pill--status-${tone}`}>
                          <span className={`ledger-dot ledger-dot--${tone}`} />
                          {d.ok ? "成功" : "失败"}
                        </span>
                      </Table.Td>
                      <Table.Td>{d.channel === "telegram" ? "Telegram" : "Webhook"}</Table.Td>
                      <Table.Td>{EVENT_LABELS[d.event] || <Code>{d.event}</Code>}</Table.Td>
                      <Table.Td>{d.error ? d.error : (d.status_code ?? "-")}</Table.Td>
                      <Table.Td><span className="ledger-time">{d.elapsed_ms} ms</span></Table.Td>
                      <Table.Td>
                        <Tooltip label={new Date(d.created_at).toLocaleString()}>
                          <span className="ledger-time">{formatMonthDayTime(d.created_at)}</span>
                        </Tooltip>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </section>

      {isDirty && (
        <div className="ops-sticky-save" role="status">
          <div className="ops-sticky-save-left">
            <span className="ops-dirty-dot" aria-hidden="true" />
            <span>有未保存的更改</span>
          </div>
          <Group gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={handleDiscard}>
              放弃
            </Button>
            <Button size="xs" loading={saving} onClick={() => void handleSave()}>
              保存
            </Button>
          </Group>
        </div>
      )}
    </Stack>
  );
}
