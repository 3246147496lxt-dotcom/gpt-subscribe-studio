import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Code,
  Group,
  NumberInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconCheck,
  IconInfoCircle,
  IconRefresh,
  IconRotate,
  IconSearch,
  IconX,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getRuntimeFlags,
  resetRuntimeFlags,
  updateRuntimeFlags,
  type RuntimeFlagItem,
  type RuntimeFlagsSnapshot,
  type RuntimeFlagValue,
} from "../api/flags";
import { AdminPageHeader } from "./AdminPageHeader";

type CategoryFilter = "all" | RuntimeFlagItem["category"];

const CATEGORY_META: Record<RuntimeFlagItem["category"], { title: string }> = {
  session: { title: "会话与身份" },
  protocol: { title: "协议与代理" },
  runtime: { title: "队列与对账" },
};

const CATEGORY_ORDER: RuntimeFlagItem["category"][] = ["session", "protocol", "runtime"];

const SOURCE_BADGE: Record<RuntimeFlagItem["source"], { label: string; color: string }> = {
  override: { label: "已修改", color: "blue" },
  env: { label: "环境变量", color: "gray" },
  default: { label: "默认", color: "gray" },
};

const FLAG_HINT_TAG: Record<string, { label: string; color: string }> = {
  direct_session_checkout: { label: "推荐", color: "teal" },
  checkout_rotate: { label: "推荐", color: "teal" },
};

type PresetDef = {
  id: string;
  title: string;
  desc: string;
  badge: string;
  color: string;
  values: Record<string, RuntimeFlagValue>;
};

const PRESETS: PresetDef[] = [
  {
    id: "direct_recommended",
    title: "直连原会话 + 代理容错",
    desc: "保留原会话直接建单，遇代理超时自动换节点",
    badge: "推荐",
    color: "teal",
    values: {
      direct_session_checkout: true,
      checkout_rotate: true,
      client_os_profile: "auto",
      har_telemetry: "full",
    },
  },
  {
    id: "reissue_standard",
    title: "出口重新签发",
    desc: "旧凭证过期时先在目标出口换新，失败自动换节点",
    badge: "标准",
    color: "blue",
    values: {
      direct_session_checkout: false,
      reissue_session_on_exit: true,
      checkout_rotate: true,
      client_os_profile: "auto",
    },
  },
  {
    id: "mac_bare_st",
    title: "Mac 跨机模式",
    desc: "Linux 服务器跑 Mac 导出凭证时统一发 macOS 特征",
    badge: "跨机",
    color: "gray",
    values: {
      client_os_profile: "macos",
      checkout_rotate: true,
      reissue_session_on_exit: true,
    },
  },
];

function formatFlagValue(item: RuntimeFlagItem, val: RuntimeFlagValue | null | undefined): string {
  if (val === null || val === undefined) return "-";
  if (item.kind === "bool") return val ? "开" : "关";
  if (item.kind === "enum") {
    const opt = item.options.find((o) => o.value === String(val));
    return opt ? opt.label : String(val);
  }
  return String(val);
}

export function RuntimeFlagsPanel() {
  const [snapshot, setSnapshot] = useState<RuntimeFlagsSnapshot | null>(null);
  const [draft, setDraft] = useState<Record<string, RuntimeFlagValue>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [onlyModified, setOnlyModified] = useState(false);
  const [showEnvVars, setShowEnvVars] = useState(false);

  const syncSnapshot = useCallback((data: RuntimeFlagsSnapshot) => {
    setSnapshot(data);
    const nextDraft: Record<string, RuntimeFlagValue> = {};
    for (const item of data.items) {
      nextDraft[item.key] = item.value;
    }
    setDraft(nextDraft);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getRuntimeFlags();
      syncSnapshot(data);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "加载策略开关失败");
    } finally {
      setLoading(false);
    }
  }, [syncSnapshot]);

  useEffect(() => {
    void load();
  }, [load]);

  const dirtyUpdates = useMemo(() => {
    const out: Record<string, RuntimeFlagValue> = {};
    if (!snapshot) return out;
    for (const item of snapshot.items) {
      const current = draft[item.key];
      if (current !== undefined && current !== item.value) {
        out[item.key] = current;
      }
    }
    return out;
  }, [snapshot, draft]);

  const dirtyItems = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.items.filter((item) => {
      const current = draft[item.key];
      return current !== undefined && current !== item.value;
    });
  }, [snapshot, draft]);

  const dirtyCount = dirtyItems.length;

  function applyPreset(preset: PresetDef) {
    setError(null);
    setNotice(null);
    setDraft((prev) => {
      const next = { ...prev };
      for (const [k, v] of Object.entries(preset.values)) {
        if (k in next) {
          next[k] = v;
        }
      }
      return next;
    });
  }

  function discardDraft() {
    if (!snapshot) return;
    const next: Record<string, RuntimeFlagValue> = {};
    for (const item of snapshot.items) {
      next[item.key] = item.value;
    }
    setDraft(next);
  }

  async function handleSave() {
    if (dirtyCount === 0) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const data = await updateRuntimeFlags(dirtyUpdates);
      syncSnapshot(data);
      setNotice(`已保存 ${dirtyCount} 项更改，立即生效。`);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleReset(keys?: string[]) {
    const marker = keys && keys.length === 1 ? keys[0] : "__all__";
    setResettingKey(marker);
    setError(null);
    setNotice(null);
    try {
      const data = await resetRuntimeFlags(keys);
      syncSnapshot(data);
      setNotice(keys ? "已恢复默认。" : "已全部恢复默认。");
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "恢复默认失败");
    } finally {
      setResettingKey(null);
    }
  }

  const categoryCounts = useMemo(() => {
    const counts: Record<CategoryFilter, number> = { all: 0, session: 0, protocol: 0, runtime: 0 };
    for (const item of snapshot?.items ?? []) {
      counts.all += 1;
      counts[item.category] += 1;
    }
    return counts;
  }, [snapshot]);

  const grouped = useMemo(() => {
    const map: Record<RuntimeFlagItem["category"], RuntimeFlagItem[]> = {
      session: [],
      protocol: [],
      runtime: [],
    };
    const kw = query.trim().toLowerCase();
    for (const item of snapshot?.items ?? []) {
      if (categoryFilter !== "all" && item.category !== categoryFilter) continue;
      const val = draft[item.key] ?? item.value;
      const isDirty = val !== item.value;
      if (onlyModified && !isDirty && item.source !== "override") continue;
      if (kw) {
        const hay = `${item.key} ${item.label} ${item.description} ${item.env_var}`.toLowerCase();
        if (!hay.includes(kw)) continue;
      }
      map[item.category]?.push(item);
    }
    return map;
  }, [snapshot, query, categoryFilter, onlyModified, draft]);

  const visibleCount = grouped.session.length + grouped.protocol.length + grouped.runtime.length;

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="策略开关"
        badge={
          (snapshot?.override_count ?? 0) > 0 ? (
            <span className="ops-hero-meta">已修改 {snapshot?.override_count} 项</span>
          ) : null
        }
        subtitle="保存后立即对新任务生效。"
        actions={
          <>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconRefresh size={14} />}
              loading={loading}
              onClick={() => void load()}
            >
              刷新
            </Button>
            {(snapshot?.override_count ?? 0) > 0 && (
              <Button
                size="xs"
                variant="default"
                leftSection={<IconRotate size={14} />}
                disabled={saving || resettingKey !== null}
                loading={resettingKey === "__all__"}
                onClick={() => void handleReset()}
              >
                全部重置
              </Button>
            )}
            <Button
              size="xs"
              disabled={dirtyCount === 0 || saving || resettingKey !== null}
              loading={saving}
              onClick={() => void handleSave()}
            >
              保存{dirtyCount > 0 ? ` (${dirtyCount})` : ""}
            </Button>
          </>
        }
      />

      {snapshot?.fake_mode && (
        <Alert color="blue" variant="light" icon={<IconInfoCircle size={16} />}>
          当前为离线模拟模式，部分开关默认值与真实模式不同。
        </Alert>
      )}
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

      {/* 筛选栏 */}
      <Group justify="space-between" align="center" wrap="wrap" gap="sm">
        <SegmentedControl
          size="xs"
          value={categoryFilter}
          onChange={(v) => setCategoryFilter(v as CategoryFilter)}
          data={[
            { value: "all", label: `全部 (${categoryCounts.all})` },
            { value: "session", label: `会话 (${categoryCounts.session})` },
            { value: "protocol", label: `协议 (${categoryCounts.protocol})` },
            { value: "runtime", label: `队列 (${categoryCounts.runtime})` },
          ]}
        />
        <Group gap="sm" wrap="wrap">
          <TextInput
            placeholder="搜索开关"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            leftSection={<IconSearch size={14} />}
            rightSection={
              query ? (
                <ActionIcon size="xs" variant="subtle" color="gray" aria-label="清空" onClick={() => setQuery("")}>
                  <IconX size={13} />
                </ActionIcon>
              ) : null
            }
            size="xs"
            w={200}
          />
          <Switch
            size="xs"
            label="仅已修改"
            checked={onlyModified}
            onChange={(e) => setOnlyModified(e.currentTarget.checked)}
          />
          <Switch
            size="xs"
            label="显示键名"
            checked={showEnvVars}
            onChange={(e) => setShowEnvVars(e.currentTarget.checked)}
          />
        </Group>
      </Group>

      <details className="ops-disclosure ops-disclosure--bare">
        <summary>场景预设</summary>
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm" className="ops-disclosure-body">
          {PRESETS.map((preset) => (
            <button key={preset.id} type="button" className="ops-preset-btn" onClick={() => applyPreset(preset)}>
              <Group justify="space-between" align="center" wrap="nowrap">
                <Text fw={600} size="sm" lineClamp={1}>{preset.title}</Text>
                <Badge size="xs" color={preset.color} variant="light">{preset.badge}</Badge>
              </Group>
              <Text size="xs" c="dimmed" lh={1.45}>{preset.desc}</Text>
            </button>
          ))}
        </SimpleGrid>
      </details>

      {snapshot && visibleCount === 0 && (
        <section className="ops-panel">
          <Stack align="center" gap="xs" py="md">
            <Text size="sm" c="dimmed">没有匹配的开关</Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => {
                setQuery("");
                setCategoryFilter("all");
                setOnlyModified(false);
              }}
            >
              重置筛选
            </Button>
          </Stack>
        </section>
      )}

      {CATEGORY_ORDER.map((category) => {
        const items = grouped[category];
        if (!items || items.length === 0) return null;
        const meta = CATEGORY_META[category];
        return (
          <section key={category} className="ops-panel ops-panel--flush">
            <div className="ops-panel-head">
              <div className="ops-panel-title-wrap">
                <h3 className="ops-panel-title">{meta.title}</h3>
                <span className="ops-panel-sub">{items.length}</span>
              </div>
            </div>

            <div>
              {items.map((item) => {
                const val = draft[item.key] ?? item.value;
                const isDirty = val !== item.value;
                const srcBadge = SOURCE_BADGE[item.source];
                const hintTag = FLAG_HINT_TAG[item.key];
                const rowClass = [
                  "ops-flag-row",
                  isDirty ? "ops-flag-row--dirty" : item.source === "override" ? "ops-flag-row--override" : "",
                ].filter(Boolean).join(" ");

                return (
                  <div key={item.key} className={rowClass}>
                    <Stack gap={4} style={{ flex: "1 1 360px", minWidth: 240, maxWidth: 720 }}>
                      <Group gap={6} wrap="wrap" align="center">
                        <Text fw={550} size="sm">{item.label}</Text>
                        {hintTag && (
                          <Badge size="xs" color={hintTag.color} variant="light">{hintTag.label}</Badge>
                        )}
                        {item.source !== "default" && (
                          <Badge size="xs" color={srcBadge.color} variant="light">{srcBadge.label}</Badge>
                        )}
                        {isDirty && (
                          <Badge size="xs" color="orange" variant="light">未保存</Badge>
                        )}
                        {item.source === "override" && (
                          <Button
                            size="compact-xs"
                            variant="subtle"
                            color="gray"
                            loading={resettingKey === item.key}
                            disabled={saving || resettingKey !== null}
                            onClick={() => void handleReset([item.key])}
                          >
                            恢复默认
                          </Button>
                        )}
                      </Group>

                      <Text size="xs" c="dimmed" lh={1.5}>{item.description}</Text>

                      {showEnvVars && (
                        <Group gap={6} mt={2}>
                          <Code fz={11}>{item.key}</Code>
                          <Code fz={11}>{item.env_var}</Code>
                          <Text size="xs" c="dimmed">默认 {formatFlagValue(item, item.default)}</Text>
                        </Group>
                      )}
                    </Stack>

                    <div style={{ flexShrink: 0, paddingTop: 2 }}>
                      {item.kind === "bool" && (
                        <Switch
                          size="sm"
                          checked={Boolean(val)}
                          disabled={saving || resettingKey !== null}
                          aria-label={item.label}
                          onChange={(e) => {
                            const next = e.currentTarget.checked;
                            setDraft((prev) => ({ ...prev, [item.key]: next }));
                          }}
                        />
                      )}
                      {item.kind === "enum" && item.options.length <= 2 && (
                        <SegmentedControl
                          size="xs"
                          value={String(val)}
                          disabled={saving || resettingKey !== null}
                          data={item.options.map((opt) => ({ value: opt.value, label: opt.label }))}
                          onChange={(next) => setDraft((prev) => ({ ...prev, [item.key]: next }))}
                        />
                      )}
                      {item.kind === "enum" && item.options.length > 2 && (
                        <Select
                          size="xs"
                          w={210}
                          allowDeselect={false}
                          aria-label={item.label}
                          value={String(val)}
                          disabled={saving || resettingKey !== null}
                          data={item.options.map((opt) => ({ value: opt.value, label: opt.label }))}
                          onChange={(next) => {
                            if (next) setDraft((prev) => ({ ...prev, [item.key]: next }));
                          }}
                        />
                      )}
                      {item.kind === "int" && (
                        <NumberInput
                          size="xs"
                          w={96}
                          min={item.min_value ?? 1}
                          max={item.max_value ?? 32}
                          step={1}
                          clampBehavior="strict"
                          aria-label={item.label}
                          value={typeof val === "number" ? val : Number(val)}
                          disabled={saving || resettingKey !== null}
                          onChange={(next) => {
                            if (typeof next === "number" && Number.isFinite(next)) {
                              setDraft((prev) => ({ ...prev, [item.key]: Math.trunc(next) }));
                            }
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      {dirtyCount > 0 && (
        <div className="ops-sticky-save" role="status">
          <div className="ops-sticky-save-left">
            <span className="ops-dirty-dot" aria-hidden="true" />
            <span>{dirtyCount} 项未保存</span>
            <Text size="xs" c="dimmed" lineClamp={1} visibleFrom="sm">
              {dirtyItems.map((item) => item.label).join("、")}
            </Text>
          </div>
          <Group gap="xs">
            <Button size="xs" variant="default" disabled={saving} onClick={discardDraft}>
              放弃
            </Button>
            <Button size="xs" loading={saving} onClick={() => void handleSave()}>
              保存 ({dirtyCount})
            </Button>
          </Group>
        </div>
      )}
    </Stack>
  );
}
