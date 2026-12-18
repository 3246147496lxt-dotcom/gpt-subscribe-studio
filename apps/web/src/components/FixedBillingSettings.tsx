import {
  Alert,
  Button,
  Code,
  Group,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconDeviceFloppy,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  deleteFixedBillingSettings,
  getFixedBillingSettings,
  saveFixedBillingSettings,
  type FixedBillingAddress,
  type FixedBillingSettings as FixedBillingSnapshot,
  type FixedBillingSource,
} from "../api/fixedBilling";
import { AdminPageHeader } from "./AdminPageHeader";

const FALLBACK_STATES = [
  { value: "OR", label: "Oregon (OR · 俄勒冈州)" },
  { value: "DE", label: "Delaware (DE · 特拉华州)" },
  { value: "MT", label: "Montana (MT · 蒙大拿州)" },
  { value: "NH", label: "New Hampshire (NH · 新罕布什尔州)" },
  { value: "AK", label: "Alaska (AK · 阿拉斯加州)" },
];

const EMPTY_FORM: FixedBillingAddress = {
  name: "",
  email: "",
  line1: "",
  city: "",
  state: "OR",
  postal_code: "",
  country: "US",
};

const SOURCE_META: Record<FixedBillingSource, { label: string; color: string }> = {
  managed: { label: "后台托管文件", color: "teal" },
  env_fixed: { label: "环境变量指定", color: "blue" },
  legacy_env: { label: "旧版核验文件", color: "grape" },
  none: { label: "尚未配置", color: "gray" },
};

function formatTimestamp(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function FixedBillingSettings({ onNavigate }: { onNavigate?: (tab: string) => void }) {
  const [snapshot, setSnapshot] = useState<FixedBillingSnapshot | null>(null);
  const [form, setForm] = useState<FixedBillingAddress>(EMPTY_FORM);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const syncSnapshot = useCallback((data: FixedBillingSnapshot) => {
    setSnapshot(data);
    if (data.address) {
      setForm({
        name: data.address.name || "",
        email: data.address.email || "",
        line1: data.address.line1 || "",
        city: data.address.city || "",
        state: data.address.state || "OR",
        postal_code: data.address.postal_code || "",
        country: "US",
      });
    } else {
      setForm((prev) => ({
        ...EMPTY_FORM,
        state: prev.state || "OR",
      }));
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getFixedBillingSettings();
      syncSnapshot(data);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "加载固定账单配置失败");
    } finally {
      setLoading(false);
    }
  }, [syncSnapshot]);

  useEffect(() => {
    void load();
  }, [load]);

  const stateOptions = useMemo(
    () => (snapshot?.tax_free_states?.length ? snapshot.tax_free_states : FALLBACK_STATES),
    [snapshot],
  );

  function updateField<K extends keyof FixedBillingAddress>(key: K, value: FixedBillingAddress[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  function handleFillSample() {
    const sample = snapshot?.default_sample;
    if (!sample) return;
    setForm({
      name: sample.name,
      email: sample.email,
      line1: sample.line1,
      city: sample.city,
      state: sample.state,
      postal_code: sample.postal_code,
      country: "US",
    });
    setError(null);
    setNotice("已填入示例地址，保存后生效。");
  }

  async function handleSave() {
    const payload: FixedBillingAddress = {
      name: form.name.trim(),
      email: form.email.trim(),
      line1: form.line1.trim(),
      city: form.city.trim(),
      state: form.state.trim().toUpperCase(),
      postal_code: form.postal_code.trim(),
      country: "US",
    };
    if (!payload.name || !payload.email || !payload.line1 || !payload.city || !payload.state || !payload.postal_code) {
      setError("请填写完整账单信息。");
      setNotice(null);
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const data = await saveFixedBillingSettings(payload);
      syncSnapshot(data);
      setNotice("固定账单已保存。");
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      const data = await deleteFixedBillingSettings();
      syncSnapshot(data);
      setNotice("已清除固定账单。");
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "清除失败");
    } finally {
      setDeleting(false);
    }
  }

  const sourceInfo = SOURCE_META[snapshot?.source ?? "none"] ?? SOURCE_META.none;
  const statusTone = snapshot?.valid ? "ok" : snapshot?.configured ? "error" : "warn";
  const statusLabel = snapshot?.valid
    ? `已就绪 · US ${snapshot.address?.state || ""}`.trim()
    : snapshot?.configured
      ? "配置异常"
      : "未配置";

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="固定账单"
        badge={
          <span className={`ops-live-pill ops-live-pill--${statusTone}`}>
            <span className="ops-pulse-dot" aria-hidden="true" />
            {statusLabel}
          </span>
        }
        subtitle="所有个人套餐共用此美国免税地址，出口地区仍可按单切换。"
        actions={
          <Button
            size="xs"
            variant="default"
            leftSection={<IconRefresh size={14} />}
            loading={loading}
            onClick={() => void load()}
          >
            刷新
          </Button>
        }
      />

      {snapshot?.error && (
        <Alert color="red" icon={<IconAlertTriangle size={16} />}>
          {snapshot.error}
        </Alert>
      )}

      {snapshot && !snapshot.configured && !snapshot.error && (
        <Alert color="yellow" icon={<IconAlertTriangle size={16} />}>
          未配置有效账单前无法发起新结账。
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

      <section className="ops-panel">
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            <TextInput
              label="姓名"
              placeholder="Daniel Mercer"
              required
              value={form.name}
              onChange={(e) => updateField("name", e.currentTarget.value)}
            />
            <TextInput
              label="邮箱"
              placeholder="billing@example.com"
              required
              value={form.email}
              onChange={(e) => updateField("email", e.currentTarget.value)}
            />
            <TextInput
              label="街道地址"
              placeholder="1425 SW Morrison Street"
              required
              value={form.line1}
              onChange={(e) => updateField("line1", e.currentTarget.value)}
            />
            <TextInput
              label="城市"
              placeholder="Portland"
              required
              value={form.city}
              onChange={(e) => updateField("city", e.currentTarget.value)}
            />
            <Select
              label="免税州"
              required
              allowDeselect={false}
              data={stateOptions}
              value={form.state}
              onChange={(val) => updateField("state", val || "OR")}
            />
            <TextInput
              label="邮编"
              placeholder="97205"
              required
              value={form.postal_code}
              onChange={(e) => updateField("postal_code", e.currentTarget.value)}
            />
            <TextInput label="国家" value="美国 (US)" readOnly disabled />
            <Stack gap={4} justify="flex-end">
              <Text size="xs" c="dimmed">出口匹配</Text>
              <Group gap="xs" wrap="wrap">
                <Text size="sm" fw={500}>
                  {snapshot?.strict_exit_match ? "出口必须为美国" : "出口可自由选择"}
                </Text>
                {onNavigate && (
                  <Button size="compact-xs" variant="subtle" onClick={() => onNavigate("flags")}>
                    修改
                  </Button>
                )}
              </Group>
            </Stack>
          </SimpleGrid>

          <Group justify="space-between" align="center" wrap="wrap" pt="xs">
            <Group gap="xs">
              <Button
                variant="default"
                size="xs"
                disabled={saving || deleting}
                onClick={handleFillSample}
              >
                填入示例
              </Button>
              {snapshot?.can_delete && (
                <Button
                  variant="subtle"
                  color="red"
                  size="xs"
                  leftSection={<IconTrash size={14} />}
                  loading={deleting}
                  disabled={saving || deleting}
                  onClick={() => void handleDelete()}
                >
                  清空
                </Button>
              )}
            </Group>
            <Button
              size="xs"
              leftSection={<IconDeviceFloppy size={14} />}
              loading={saving}
              disabled={saving || deleting}
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          </Group>

          <details className="ops-disclosure">
            <summary>存储与核验信息</summary>
            <div className="ops-disclosure-body">
              <div className="order-detail-kv-grid">
                <div className="order-detail-kv">
                  <span className="order-detail-k">来源</span>
                  <span className="order-detail-v">{sourceInfo.label}</span>
                </div>
                <div className="order-detail-kv">
                  <span className="order-detail-k">更新时间</span>
                  <span className="order-detail-v">{formatTimestamp(snapshot?.updated_at)}</span>
                </div>
                <div className="order-detail-kv">
                  <span className="order-detail-k">文件</span>
                  <span className="order-detail-v"><Code>{snapshot?.storage_label || "-"}</Code></span>
                </div>
                <div className="order-detail-kv">
                  <span className="order-detail-k">核验指纹</span>
                  <span className="order-detail-v"><Code>{snapshot?.verification_id || "-"}</Code></span>
                </div>
              </div>
            </div>
          </details>
        </Stack>
      </section>
    </Stack>
  );
}
