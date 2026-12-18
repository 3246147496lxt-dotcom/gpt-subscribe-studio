import {
  ActionIcon,
  Alert,
  Button,
  Group,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconExternalLink,
  IconPlus,
  IconRefresh,
  IconTrash,
} from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getAdminPortalSite,
  updateAdminPortalSite,
  type PortalAnnouncement,
  type PortalSiteConfig,
} from "../api/adminOps";
import { isAbortError } from "../api/http";
import { AdminPageHeader } from "./AdminPageHeader";

function editableSnapshot(cfg: PortalSiteConfig | null): string {
  if (!cfg) return "";
  return JSON.stringify({
    brand_name: cfg.brand_name,
    brand_name_en: cfg.brand_name_en,
    footer_slogan: cfg.footer_slogan,
    footer_slogan_en: cfg.footer_slogan_en,
    hero_title: cfg.hero_title,
    hero_title_en: cfg.hero_title_en,
    hero_subtitle_1: cfg.hero_subtitle_1,
    hero_subtitle_1_en: cfg.hero_subtitle_1_en,
    hero_subtitle_2: cfg.hero_subtitle_2,
    hero_subtitle_2_en: cfg.hero_subtitle_2_en,
    card_shop_url: cfg.card_shop_url,
    card_shop_label: cfg.card_shop_label,
    card_shop_label_en: cfg.card_shop_label_en,
    support_url: cfg.support_url,
    support_label: cfg.support_label,
    support_label_en: cfg.support_label_en,
    support_note: cfg.support_note,
    support_note_en: cfg.support_note_en,
    price_note: cfg.price_note,
    price_note_en: cfg.price_note_en,
    announcements: cfg.announcements,
  });
}

export function PortalSitePanel() {
  const [form, setForm] = useState<PortalSiteConfig | null>(null);
  const [baseline, setBaseline] = useState<PortalSiteConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [lang, setLang] = useState<"zh" | "en">("zh");

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const cfg = await getAdminPortalSite(signal);
      if (!signal?.aborted) {
        setForm(cfg);
        setBaseline(cfg);
      }
    } catch (exc) {
      if (isAbortError(exc)) return;
      setError(exc instanceof Error ? exc.message : "读取门户站点配置失败");
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const isDirty = useMemo(
    () => Boolean(form && baseline && editableSnapshot(form) !== editableSnapshot(baseline)),
    [form, baseline],
  );

  function setField<K extends keyof PortalSiteConfig>(key: K, value: PortalSiteConfig[K]) {
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
    setSavedMsg(null);
  }

  function updateAnnouncement(idx: number, patch: Partial<PortalAnnouncement>) {
    setForm((prev) => {
      if (!prev) return prev;
      const next = prev.announcements.map((item, i) => (i === idx ? { ...item, ...patch } : item));
      return { ...prev, announcements: next };
    });
    setSavedMsg(null);
  }

  function addAnnouncement() {
    setForm((prev) => {
      if (!prev) return prev;
      const nextId = String(Date.now());
      return {
        ...prev,
        announcements: [...prev.announcements, { id: nextId, text: "", text_en: "" }],
      };
    });
    setSavedMsg(null);
  }

  function removeAnnouncement(idx: number) {
    setForm((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        announcements: prev.announcements.filter((_, i) => i !== idx),
      };
    });
    setSavedMsg(null);
  }

  function moveAnnouncement(idx: number, delta: -1 | 1) {
    setForm((prev) => {
      if (!prev) return prev;
      const target = idx + delta;
      if (target < 0 || target >= prev.announcements.length) return prev;
      const next = [...prev.announcements];
      [next[idx], next[target]] = [next[target], next[idx]];
      return { ...prev, announcements: next };
    });
    setSavedMsg(null);
  }

  function handleDiscard() {
    if (!baseline) return;
    setForm(baseline);
    setError(null);
    setSavedMsg(null);
  }

  async function handleSave() {
    if (!form) return;
    setSaving(true);
    setError(null);
    setSavedMsg(null);
    try {
      const cleanedAnnouncements = form.announcements
        .filter((item) => item.text.trim())
        .map((item, i) => ({
          id: item.id || String(i + 1),
          text: item.text.trim(),
          text_en: (item.text_en || item.text).trim(),
        }));
      const updated = await updateAdminPortalSite({
        brand_name: form.brand_name,
        brand_name_en: form.brand_name_en,
        footer_slogan: form.footer_slogan,
        footer_slogan_en: form.footer_slogan_en,
        hero_title: form.hero_title,
        hero_title_en: form.hero_title_en,
        hero_subtitle_1: form.hero_subtitle_1,
        hero_subtitle_1_en: form.hero_subtitle_1_en,
        hero_subtitle_2: form.hero_subtitle_2,
        hero_subtitle_2_en: form.hero_subtitle_2_en,
        card_shop_url: form.card_shop_url,
        card_shop_label: form.card_shop_label,
        card_shop_label_en: form.card_shop_label_en,
        support_url: form.support_url,
        support_label: form.support_label,
        support_label_en: form.support_label_en,
        support_note: form.support_note,
        support_note_en: form.support_note_en,
        price_note: form.price_note,
        price_note_en: form.price_note_en,
        announcements: cleanedAnnouncements,
      });
      setForm(updated);
      setBaseline(updated);
      setSavedMsg("门户配置已保存，刷新前台生效。");
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="门户配置"
        badge={
          isDirty ? (
            <span className="ops-live-pill ops-live-pill--warn">
              <span className="ops-pulse-dot" aria-hidden="true" />
              未保存
            </span>
          ) : null
        }
        actions={
          <>
            <SegmentedControl
              size="xs"
              value={lang}
              onChange={(v) => setLang(v as "zh" | "en")}
              data={[
                { value: "zh", label: "中文" },
                { value: "en", label: "English" },
              ]}
            />
            <Button
              component="a"
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              size="xs"
              variant="default"
              rightSection={<IconExternalLink size={13} />}
            >
              预览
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
            <Button
              size="xs"
              loading={saving}
              disabled={!form || !isDirty}
              onClick={() => void handleSave()}
            >
              保存
            </Button>
          </>
        }
      />

      {error && (
        <Alert color="red" icon={<IconAlertCircle size={16} />} withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {savedMsg && (
        <Alert color="teal" icon={<IconCheck size={16} />} withCloseButton onClose={() => setSavedMsg(null)}>
          {savedMsg}
        </Alert>
      )}

      {!form ? (
        <section className="ops-panel">
          <Stack gap="sm">
            <Skeleton height={24} width="30%" />
            <Skeleton height={80} />
            <Skeleton height={80} />
          </Stack>
        </section>
      ) : (
        <>
          <section className="ops-panel">
            <div className="ops-panel-head">
              <h3 className="ops-panel-title">品牌与标题</h3>
              <span className="ops-panel-sub">{lang === "zh" ? "中文" : "English"}</span>
            </div>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <TextInput
                label="品牌名"
                value={lang === "zh" ? form.brand_name : form.brand_name_en}
                onChange={(e) => setField(lang === "zh" ? "brand_name" : "brand_name_en", e.currentTarget.value)}
              />
              <TextInput
                label="主标题"
                value={lang === "zh" ? form.hero_title : form.hero_title_en}
                onChange={(e) => setField(lang === "zh" ? "hero_title" : "hero_title_en", e.currentTarget.value)}
              />
              <TextInput
                label="副标题 1"
                value={lang === "zh" ? form.hero_subtitle_1 : form.hero_subtitle_1_en}
                onChange={(e) => setField(lang === "zh" ? "hero_subtitle_1" : "hero_subtitle_1_en", e.currentTarget.value)}
              />
              <TextInput
                label="副标题 2"
                value={lang === "zh" ? form.hero_subtitle_2 : form.hero_subtitle_2_en}
                onChange={(e) => setField(lang === "zh" ? "hero_subtitle_2" : "hero_subtitle_2_en", e.currentTarget.value)}
              />
              <TextInput
                label="页脚文案"
                value={lang === "zh" ? form.footer_slogan : form.footer_slogan_en}
                onChange={(e) => setField(lang === "zh" ? "footer_slogan" : "footer_slogan_en", e.currentTarget.value)}
              />
            </SimpleGrid>
          </section>

          <section className="ops-panel">
            <div className="ops-panel-head">
              <h3 className="ops-panel-title">链接与说明</h3>
              <span className="ops-panel-sub">留空自动隐藏入口</span>
            </div>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
              <TextInput
                label="购卡链接"
                placeholder="https://example.com/cards"
                value={form.card_shop_url}
                onChange={(e) => setField("card_shop_url", e.currentTarget.value)}
              />
              <TextInput
                label="客服链接"
                placeholder="https://t.me/your_support"
                value={form.support_url}
                onChange={(e) => setField("support_url", e.currentTarget.value)}
              />
              <TextInput
                label="购卡按钮文案"
                value={lang === "zh" ? form.card_shop_label : form.card_shop_label_en}
                onChange={(e) => setField(lang === "zh" ? "card_shop_label" : "card_shop_label_en", e.currentTarget.value)}
              />
              <TextInput
                label="客服按钮文案"
                value={lang === "zh" ? form.support_label : form.support_label_en}
                onChange={(e) => setField(lang === "zh" ? "support_label" : "support_label_en", e.currentTarget.value)}
              />
              <Textarea
                label="客服说明"
                autosize
                minRows={2}
                value={lang === "zh" ? form.support_note : form.support_note_en}
                onChange={(e) => setField(lang === "zh" ? "support_note" : "support_note_en", e.currentTarget.value)}
              />
              <Textarea
                label="参考价提示"
                autosize
                minRows={2}
                value={lang === "zh" ? form.price_note : form.price_note_en}
                onChange={(e) => setField(lang === "zh" ? "price_note" : "price_note_en", e.currentTarget.value)}
              />
            </SimpleGrid>
          </section>

          <section className="ops-panel">
            <div className="ops-panel-head">
              <div className="ops-panel-title-wrap">
                <h3 className="ops-panel-title">顶部公告</h3>
                <span className="ops-panel-sub">{form.announcements.length} 条</span>
              </div>
              <Button size="xs" variant="default" leftSection={<IconPlus size={14} />} onClick={addAnnouncement}>
                新增
              </Button>
            </div>

            {form.announcements.length === 0 ? (
              <Text size="sm" c="dimmed" py="md" ta="center">暂无公告</Text>
            ) : (
              <div className="ops-list-divide">
                {form.announcements.map((item, idx) => (
                  <Group key={`${item.id}-${idx}`} gap="xs" py="sm" align="center" wrap="nowrap">
                    <Text size="xs" c="dimmed" w={22} style={{ fontVariantNumeric: "tabular-nums" }}>
                      {idx + 1}
                    </Text>
                    <TextInput
                      size="sm"
                      style={{ flex: 1 }}
                      placeholder={lang === "zh" ? "输入中文公告" : "Enter English announcement"}
                      value={lang === "zh" ? item.text : item.text_en}
                      onChange={(e) =>
                        updateAnnouncement(
                          idx,
                          lang === "zh" ? { text: e.currentTarget.value } : { text_en: e.currentTarget.value },
                        )
                      }
                    />
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color="gray"
                      disabled={idx === 0}
                      aria-label="上移"
                      onClick={() => moveAnnouncement(idx, -1)}
                    >
                      <IconArrowUp size={14} />
                    </ActionIcon>
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color="gray"
                      disabled={idx === form.announcements.length - 1}
                      aria-label="下移"
                      onClick={() => moveAnnouncement(idx, 1)}
                    >
                      <IconArrowDown size={14} />
                    </ActionIcon>
                    <ActionIcon
                      size="sm"
                      variant="subtle"
                      color="red"
                      aria-label="删除"
                      onClick={() => removeAnnouncement(idx)}
                    >
                      <IconTrash size={14} />
                    </ActionIcon>
                  </Group>
                ))}
              </div>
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
        </>
      )}
    </Stack>
  );
}
