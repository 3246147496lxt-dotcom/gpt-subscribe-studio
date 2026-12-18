import React from "react";
import type { PortalPlanConfig, PortalSiteConfig } from "./api";
import type { PortalLang } from "./i18n";

export type PortalPlanGridProps = {
  lang: PortalLang;
  choosePlanTitle: string;
  codexComingSoonText: string;
  displayCurrency: "USD" | "RMB";
  onChangeCurrency: (currency: "USD" | "RMB") => void;
  siteConfig: PortalSiteConfig;
  selectedPlan: PortalPlanConfig;
  onSelectPlan: (plan: PortalPlanConfig) => void;
  formatPlanRefPrice: (plan: PortalPlanConfig) => string;
};

export const PortalPlanGrid = React.memo(function PortalPlanGrid({
  lang,
  choosePlanTitle,
  codexComingSoonText,
  displayCurrency,
  onChangeCurrency,
  siteConfig,
  selectedPlan,
  onSelectPlan,
  formatPlanRefPrice,
}: PortalPlanGridProps) {
  return (
    <>
      <div className="portal-section-head">
        <h2 className="portal-section-title">{choosePlanTitle}</h2>
        <div className="portal-currency-toggle" role="group" aria-label="Currency">
          <button
            type="button"
            className={`portal-currency-btn ${displayCurrency === "USD" ? "active" : ""}`}
            onClick={() => onChangeCurrency("USD")}
          >
            USD
          </button>
          <span>/</span>
          <button
            type="button"
            className={`portal-currency-btn ${displayCurrency === "RMB" ? "active" : ""}`}
            onClick={() => onChangeCurrency("RMB")}
          >
            RMB
          </button>
        </div>
      </div>

      <div className="portal-plan-grid">
        {siteConfig.plans.map((plan) => {
          const active = selectedPlan.id === plan.id;
          const priceStr = formatPlanRefPrice(plan);
          const discountText = lang === "en" ? plan.discount_en : plan.discount;
          return (
            <button
              key={plan.id}
              type="button"
              className={`portal-plan-card ${active ? "active" : ""}`}
              onClick={() => onSelectPlan(plan)}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                e.currentTarget.style.setProperty("--mx", `${e.clientX - rect.left}px`);
                e.currentTarget.style.setProperty("--my", `${e.clientY - rect.top}px`);
              }}
            >
              <div className="portal-plan-top">
                <span className="portal-plan-title">
                  {lang === "en" ? plan.title_en : plan.title}
                </span>
                {plan.coming_soon ? (
                  <span className="portal-plan-soon">
                    {lang === "en" ? "Soon" : "即将开放"}
                  </span>
                ) : discountText ? (
                  <span className="portal-plan-discount">{discountText}</span>
                ) : null}
              </div>
              {priceStr && <div className="portal-plan-price">{priceStr}</div>}
            </button>
          );
        })}
      </div>

      <p className="portal-price-caption">
        {selectedPlan.id === "codex"
          ? codexComingSoonText
          : `${lang === "en" ? siteConfig.price_note_en : siteConfig.price_note}${siteConfig.price_updated_at ? ` · ${lang === "en" ? "Updated" : "参考价更新于"} ${siteConfig.price_updated_at}` : ""}${siteConfig.reference_price_status?.stale ? (lang === "en" ? " · Refresh pending, showing last valid rates." : " · 参考价更新暂未完成，沿用上次有效价格。") : ""}`}
      </p>
    </>
  );
});
