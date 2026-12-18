import {
  Alert,
  Button,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
} from "@mantine/core";
import { IconAlertCircle, IconCheck, IconRefresh } from "@tabler/icons-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getAdminPortalSite,
  refreshReferencePrices,
  updateLocalReferencePrice,
  type PortalSiteConfig,
} from "../api/adminOps";
import { isAbortError } from "../api/http";
import { AdminPageHeader } from "./AdminPageHeader";

type PlanMeta = {
  id: string;
  label: string;
  desc: string;
  baseUsd: number;
};

const PLAN_ROWS: PlanMeta[] = [
  { id: "go", label: "Go", desc: "轻量日常高频使用", baseUsd: 8 },
  { id: "plus", label: "Plus", desc: "个人进阶主力订阅", baseUsd: 20 },
  { id: "pro_lite", label: "Pro100", desc: "10x Plus 额度 · 专业研发", baseUsd: 100 },
  { id: "pro", label: "Pro200", desc: "20x Plus 额度 · 深度推理", baseUsd: 200 },
  { id: "pro_max", label: "Pro500", desc: "顶配算力 · Ultrafast 极速", baseUsd: 500 },
];

type RegionMeta = {
  code: string;
  flag: string;
  name: string;
  currency: string;
  taxLabel: string;
  zeroTax?: boolean;
};

const REGION_META_BY_CODE: Record<string, RegionMeta> = {
  PH: { code: "PH", flag: "🇵🇭", name: "菲律宾", currency: "PHP", taxLabel: "12% VAT" },
  EG: { code: "EG", flag: "🇪🇬", name: "埃及", currency: "EGP", taxLabel: "14% VAT" },
  CL: { code: "CL", flag: "🇨🇱", name: "智利", currency: "CLP", taxLabel: "19% IVA" },
  JP: { code: "JP", flag: "🇯🇵", name: "日本", currency: "JPY", taxLabel: "10% JCT" },
  US: { code: "US", flag: "🇺🇸", name: "美国", currency: "USD", taxLabel: "0% 免税州", zeroTax: true },
};

const CORE_LOW_PRICE_REGIONS = ["PH", "EG", "CL"] as const;

function formatFxSourceName(source?: string): string {
  if (!source) return "ER-API";
  if (source.includes("er-api")) return "ER-API";
  if (source.includes("jsdelivr")) return "Currency-API";
  if (source === "seed") return "本地种子汇率";
  return source;
}

function formatLocalAmount(amount: number, currency: string): string {
  const isZeroDecimal = currency === "CLP" || currency === "JPY" || Number.isInteger(amount);
  return amount.toLocaleString("en-US", {
    minimumFractionDigits: isZeroDecimal ? 0 : 2,
    maximumFractionDigits: isZeroDecimal ? 0 : 2,
  });
}

function formatRateValue(rate?: number): string {
  if (rate == null || !Number.isFinite(rate)) return "-";
  return rate.toFixed(6);
}

export function ReferencePricingPanel() {
  const [config, setConfig] = useState<PortalSiteConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshingFx, setRefreshingFx] = useState(false);
  const [savingPrice, setSavingPrice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [editPlan, setEditPlan] = useState("plus");
  const [editCountry, setEditCountry] = useState("PH");
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState<number | string>(982.14);
  const [overrideOpen, setOverrideOpen] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const cfg = await getAdminPortalSite(signal);
      if (!signal?.aborted) {
        setConfig(cfg);
      }
    } catch (exc) {
      if (isAbortError(exc)) return;
      setError(exc instanceof Error ? exc.message : "读取动态汇率与地区价格失败");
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

  useEffect(() => {
    const cell = config?.reference_prices?.[editPlan]?.region_prices?.[editCountry];
    if (cell && Number.isFinite(cell.local_price)) {
      setEditAmount(cell.local_price);
    } else {
      setEditAmount("");
    }
  }, [config, editPlan, editCountry]);

  async function handleRefreshFx() {
    setRefreshingFx(true);
    setError(null);
    setNotice(null);
    try {
      const res = await refreshReferencePrices();
      setNotice(
        `汇率已更新：1 USD = ${res.status.usd_cny_rate ?? "-"} CNY。`,
      );
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "刷新汇率失败");
    } finally {
      setRefreshingFx(false);
    }
  }

  async function handleSaveOverride() {
    const numeric = typeof editAmount === "number" ? editAmount : Number(editAmount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setError("请输入大于 0 的金额。");
      return;
    }
    const meta = REGION_META_BY_CODE[editCountry];
    const currency = meta?.currency || "USD";
    setSavingPrice(true);
    setError(null);
    setNotice(null);
    try {
      await updateLocalReferencePrice({
        plan: editPlan,
        country: editCountry,
        currency,
        amount: numeric,
      });
      setNotice(`已更新 ${editPlan}（${meta?.name || editCountry}）为 ${currency} ${formatLocalAmount(numeric, currency)}。`);
      await load();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : "更新失败");
    } finally {
      setSavingPrice(false);
    }
  }

  const refStatus = config?.reference_price_status;
  const refPrices = config?.reference_prices ?? {};
  const fxRates = config?.fx_rates ?? {};
  const fxSourceLabel = formatFxSourceName(refStatus?.fx_source);
  const cnyRate = fxRates.CNY ?? config?.usd_cny_rate;
  const updatedFull = refStatus?.updated_full_label || config?.price_updated_at || "-";

  const discountRegions = useMemo<RegionMeta[]>(() => {
    const codes: string[] = [...CORE_LOW_PRICE_REGIONS];
    for (const plan of PLAN_ROWS) {
      const winnerCode = refPrices[plan.id]?.country;
      if (winnerCode && winnerCode !== "US" && !codes.includes(winnerCode) && REGION_META_BY_CODE[winnerCode]) {
        codes.push(winnerCode);
      }
    }
    return codes.map((c) => REGION_META_BY_CODE[c]).filter(Boolean);
  }, [refPrices]);

  const editRegionMeta = REGION_META_BY_CODE[editCountry];

  return (
    <Stack gap="lg">
      <AdminPageHeader
        title="地区比价"
        badge={
          refStatus ? (
            <span className={`ops-live-pill ${refStatus.stale ? "ops-live-pill--warn" : "ops-live-pill--ok"}`}>
              <span className="ops-pulse-dot" aria-hidden="true" />
              {refStatus.stale ? "缓存汇率" : "实时汇率"}
            </span>
          ) : null
        }
        subtitle={[
          fxSourceLabel,
          cnyRate != null ? `1 USD = ${formatRateValue(cnyRate)} CNY` : null,
          updatedFull !== "-" ? `更新于 ${updatedFull}` : null,
        ].filter(Boolean).join(" · ")}
        actions={
          <>
            <Button
              size="xs"
              variant="default"
              loading={loading}
              onClick={() => void load()}
            >
              重新读取
            </Button>
            <Button
              size="xs"
              leftSection={<IconRefresh size={14} />}
              loading={refreshingFx}
              onClick={() => void handleRefreshFx()}
            >
              刷新汇率
            </Button>
          </>
        }
      />

      {error && <Alert color="red" icon={<IconAlertCircle size={16} />} withCloseButton onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert color="teal" icon={<IconCheck size={16} />} withCloseButton onClose={() => setNotice(null)}>{notice}</Alert>}

      <section className="ops-panel ops-panel--flush">
        <div className="pricing-region-strip">
          {discountRegions.map((reg) => {
            const rate = fxRates[reg.currency];
            return (
              <div key={reg.code} className="pricing-region-cell">
                <div className="pricing-region-head">
                  <span>{reg.flag} {reg.name} {reg.code}</span>
                  <span className={`pricing-region-tax${reg.zeroTax ? " pricing-region-tax--zero" : ""}`}>
                    {reg.taxLabel}
                  </span>
                </div>
                <div className="pricing-region-rate">
                  1 USD = {formatRateValue(rate)} {reg.currency}
                </div>
              </div>
            );
          })}
        </div>

        <div className="pricing-scroll">
          <table className="pricing-matrix-table">
            <thead>
              <tr>
                <th className="pricing-matrix-plan-col">套餐</th>
                {discountRegions.map((reg) => (
                  <th key={reg.code}>
                    <span className="pricing-matrix-region-title">
                      <span>{reg.flag}</span>
                      <span>{reg.name}</span>
                    </span>
                    <span className="pricing-matrix-region-sub">{reg.currency}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PLAN_ROWS.map((plan) => {
                const regionMap = refPrices[plan.id]?.region_prices ?? {};
                let bestCode: string | null = null;
                let bestUsd = Number.POSITIVE_INFINITY;
                for (const reg of discountRegions) {
                  const cell = regionMap[reg.code];
                  if (cell && Number.isFinite(cell.usd) && cell.usd < bestUsd) {
                    bestUsd = cell.usd;
                    bestCode = reg.code;
                  }
                }

                return (
                  <tr key={plan.id}>
                    <th className="pricing-matrix-plan-col" scope="row">
                      <div className="pricing-plan-name">{plan.label}</div>
                      <div className="pricing-plan-base">美区 ${plan.baseUsd} / 月</div>
                    </th>
                    {discountRegions.map((reg) => {
                      const cell = regionMap[reg.code];
                      const isBest = bestCode === reg.code && cell != null;
                      const isSelected = selectedCell === `${plan.id}:${reg.code}`;
                      return (
                        <td
                          key={reg.code}
                          className={[
                            "pricing-cell",
                            isBest ? "pricing-cell--best" : "",
                            isSelected ? "pricing-cell--selected" : "",
                          ].filter(Boolean).join(" ")}
                          title="点击校准价格"
                          onClick={() => {
                            setEditPlan(plan.id);
                            setEditCountry(reg.code);
                            setSelectedCell(`${plan.id}:${reg.code}`);
                            setOverrideOpen(true);
                          }}
                        >
                          {cell ? (
                            <>
                              <div className="pricing-usd-line">
                                <strong className="pricing-usd">${cell.usd.toFixed(2)}</strong>
                                {isBest && <span className="pricing-best-badge">最低</span>}
                              </div>
                              <div className="pricing-cny">¥{cell.cny.toFixed(2)}</div>
                              <div className="pricing-local">
                                {cell.currency} {formatLocalAmount(cell.local_price, cell.currency)}
                              </div>
                            </>
                          ) : (
                            <span className="pricing-closed">未开通</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <details
        className="ops-panel"
        open={overrideOpen}
        onToggle={(e) => setOverrideOpen(e.currentTarget.open)}
      >
        <summary style={{ cursor: "pointer", listStyle: "none", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <Text fw={600} size="sm">手动校准免税本地价</Text>
          <Text size="xs" c="dimmed">{overrideOpen ? "收起" : "点击表格或展开修改"}</Text>
        </summary>
        <Group align="flex-end" wrap="wrap" gap="sm" pt="md">
          <Select
            size="xs"
            w={180}
            label="套餐"
            value={editPlan}
            onChange={(v) => setEditPlan(v || "plus")}
            data={PLAN_ROWS.map((p) => ({
              value: p.id,
              label: `${p.label} ($${p.baseUsd})`,
            }))}
          />
          <Select
            size="xs"
            w={170}
            label="地区"
            value={editCountry}
            onChange={(v) => setEditCountry(v || "PH")}
            data={discountRegions.map((r) => ({
              value: r.code,
              label: `${r.flag} ${r.name} (${r.code})`,
            }))}
          />
          <NumberInput
            size="xs"
            w={170}
            label={`金额 (${editRegionMeta?.currency || "PHP"})`}
            placeholder="不含税本地价"
            min={0.01}
            decimalScale={2}
            value={editAmount}
            onChange={setEditAmount}
          />
          <Button size="xs" loading={savingPrice} onClick={() => void handleSaveOverride()}>
            保存
          </Button>
        </Group>
      </details>
    </Stack>
  );
}
