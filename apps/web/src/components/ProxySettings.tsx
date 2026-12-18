import {
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Modal,
  PasswordInput,
  Stack,
  Switch,
  Text,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconCheck,
  IconPlugConnected,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";

import {
  clearProxy,
  getProxies,
  parseProxy,
  saveProxy,
  setProxyEnabled,
  testProxy,
  type ProxyInfo,
} from "../api/client";
import { AdminPageHeader } from "./AdminPageHeader";

function Facts({ info }: { info: ProxyInfo }) {
  return (
    <Group gap="xs" wrap="wrap">
      <Badge variant="light" color="gray" tt="none">
        {info.scheme}://{info.host}:{info.port}
      </Badge>
      <Badge variant="light" color={info.region ? "indigo" : "gray"} tt="none">
        地区 {info.region || "未检测到"}
      </Badge>
      <Badge variant="light" color={info.sid ? "indigo" : "gray"} tt="none">
        SID {info.sid || "未检测到"}
      </Badge>
      {info.has_username && (
        <Badge variant="light" color="teal" tt="none">
          已保存认证凭据
        </Badge>
      )}
    </Group>
  );
}

export function ProxySettings() {
  const [raw, setRaw] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [saved, setSaved] = useState<ProxyInfo | null>(null);
  const [preview, setPreview] = useState<ProxyInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [message, setMessage] = useState<{ color: "red" | "green"; text: string } | null>(null);
  const [busy, setBusy] = useState<"parse" | "save" | "test" | "toggle" | "clear" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const all = await getProxies();
      setSaved(all.checkout);
    } catch (err) {
      setSaved(null);
      setMessage({ color: "red", text: err instanceof Error ? err.message : "读取代理配置失败" });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(
    kind: "parse" | "save" | "test" | "toggle" | "clear",
    action: () => Promise<void>,
  ) {
    setBusy(kind);
    setMessage(null);
    try {
      await action();
    } catch (err) {
      setMessage({ color: "red", text: err instanceof Error ? err.message : "操作失败" });
    } finally {
      setBusy(null);
    }
  }

  const configured = Boolean(saved?.host);

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="代理网关"
        badge={
          <span className={`ops-live-pill ${configured && saved?.enabled ? "ops-live-pill--ok" : "ops-live-pill--warn"}`}>
            <span className="ops-pulse-dot" aria-hidden="true" />
            {configured ? (saved?.enabled ? "已启用" : "已停用") : "未配置"}
          </span>
        }
        actions={
          <>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconPlugConnected size={14} />}
              disabled={!configured || !saved?.enabled || busy !== null}
              loading={busy === "test"}
              onClick={() =>
                void run("test", async () => {
                  const result = await testProxy();
                  setMessage({
                    color: "green",
                    text: `连接成功：${result.ip}（${result.elapsed_ms} ms）`,
                  });
                })
              }
            >
              测试连接
            </Button>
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

      {message && (
        <Alert
          color={message.color}
          variant="light"
          withCloseButton
          onClose={() => setMessage(null)}
          icon={message.color === "green" ? <IconCheck size={16} /> : <IconAlertCircle size={16} />}
        >
          {message.text}
        </Alert>
      )}

      <section className="ops-panel">
        <div className="ops-panel-head">
          <h3 className="ops-panel-title">当前网关</h3>
          {configured && saved && (
            <Group gap="sm" align="center" wrap="nowrap">
              <Switch
                size="sm"
                label={saved.enabled ? "启用" : "停用"}
                checked={saved.enabled}
                disabled={busy !== null}
                onChange={(event) => {
                  const nextEnabled = event.currentTarget.checked;
                  void run("toggle", async () => {
                    const next = await setProxyEnabled(nextEnabled);
                    setSaved(next);
                    setMessage({
                      color: "green",
                      text: nextEnabled ? "代理已启用。" : "代理已停用。",
                    });
                  });
                }}
              />
              <Button
                size="xs"
                variant="subtle"
                color="red"
                leftSection={<IconTrash size={13} />}
                disabled={busy !== null}
                onClick={() => setClearModalOpen(true)}
              >
                清空
              </Button>
            </Group>
          )}
        </div>

        {configured && saved ? (
          <Facts info={saved} />
        ) : (
          <Text size="sm" c="dimmed">尚未配置</Text>
        )}
      </section>

      <section className="ops-panel">
        <div className="ops-panel-head">
          <h3 className="ops-panel-title">{configured ? "替换网关" : "添加网关"}</h3>
          <span className="ops-panel-sub">密码不回显</span>
        </div>

        <Stack gap="sm" maw={680}>
          <PasswordInput
            label="代理地址"
            placeholder="http://账号-region-US-sid-abc123:密码@host:port 或 socks5://..."
            value={raw}
            onChange={(event) => {
              setRaw(event.currentTarget.value.trim());
              setPreview(null);
            }}
          />
          <Group>
            <Button
              size="xs"
              variant="default"
              loading={busy === "parse"}
              disabled={!raw || busy !== null}
              onClick={() =>
                void run("parse", async () => {
                  setPreview(await parseProxy(raw));
                })
              }
            >
              解析
            </Button>
          </Group>

          {preview && (
            <div className="ops-inset">
              <Stack gap="sm">
                <Text fw={600} size="sm">解析结果</Text>
                <Facts info={preview} />
                {(!preview.has_region_param || !preview.has_sid_param) && (
                  <Alert color="yellow" variant="light" icon={<IconAlertCircle size={16} />}>
                    未检测到
                    {!preview.has_region_param && " 地区"}
                    {!preview.has_region_param && !preview.has_sid_param && "、"}
                    {!preview.has_sid_param && " SID"} 参数，保存后会自动追加 <Code>-region-XX</Code> / <Code>-sid-随机值</Code>。
                  </Alert>
                )}
                <Switch
                  label="保存后启用"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.currentTarget.checked)}
                />
                <Group>
                  <Button
                    size="xs"
                    loading={busy === "save"}
                    disabled={busy !== null}
                    onClick={() =>
                      void run("save", async () => {
                        const next = await saveProxy(raw, enabled);
                        setSaved(next);
                        setPreview(null);
                        setRaw("");
                        setMessage({ color: "green", text: "代理配置已保存。" });
                      })
                    }
                  >
                    保存
                  </Button>
                </Group>
              </Stack>
            </div>
          )}
        </Stack>
      </section>

      <Modal
        opened={clearModalOpen}
        onClose={() => setClearModalOpen(false)}
        title="清空代理配置"
        size="sm"
      >
        <Stack gap="md">
          <Text size="sm" c="dimmed">
            清空后将不再通过代理发送请求，恢复需重新粘贴。
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button size="xs" variant="default" onClick={() => setClearModalOpen(false)} disabled={busy === "clear"}>
              取消
            </Button>
            <Button
              size="xs"
              color="red"
              loading={busy === "clear"}
              onClick={() =>
                void run("clear", async () => {
                  const next = await clearProxy();
                  setSaved(next);
                  setClearModalOpen(false);
                  setMessage({ color: "green", text: "代理配置已清空。" });
                })
              }
            >
              确认清空
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
