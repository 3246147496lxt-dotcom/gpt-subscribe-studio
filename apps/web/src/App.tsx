import {
  ActionIcon,
  AppShell,
  Badge,
  Burger,
  Center,
  Group,
  Loader,
  Modal,
  NavLink,
  ScrollArea,
  Stack,
  Tooltip,
  useComputedColorScheme,
  useMantineColorScheme,
} from "@mantine/core";
import {
  IconActivity,
  IconAdjustments,
  IconBell,
  IconBolt,
  IconChecklist,
  IconCode,
  IconCurrencyDollar,
  IconExternalLink,
  IconHelpCircle,
  IconKey,
  IconLayoutDashboard,
  IconListDetails,
  IconLockOpen,
  IconLogout,
  IconMapPin,
  IconMoon,
  IconNetwork,
  IconSun,
  IconUserCircle,
  IconWorld,
} from "@tabler/icons-react";
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from "react";

import { getHealth, type HealthSnapshot } from "./api/adminOps";
import type { Order } from "./api/client";
import { loadHistory, recordOrder } from "./api/history";
import { getPaymentLocks } from "./api/ledger";
import { ErrorBoundary } from "./components/ErrorBoundary";

const OpsOverviewPanel = lazy(() =>
  import("./components/OpsOverviewPanel").then((m) => ({ default: m.OpsOverviewPanel })),
);
const SystemDiagnosticsPanel = lazy(() =>
  import("./components/SystemDiagnosticsModal").then((m) => ({ default: m.SystemDiagnosticsPanel })),
);
const AccountInspectorPanel = lazy(() =>
  import("./components/AccountDetailModal").then((m) => ({ default: m.AccountInspectorPanel })),
);
const PortalSitePanel = lazy(() =>
  import("./components/PortalSitePanel").then((m) => ({ default: m.PortalSitePanel })),
);
const ReferencePricingPanel = lazy(() =>
  import("./components/ReferencePricingPanel").then((m) => ({ default: m.ReferencePricingPanel })),
);
const DeveloperApiPanel = lazy(() =>
  import("./components/DeveloperApiPanel").then((m) => ({ default: m.DeveloperApiPanel })),
);
const BatchPreflightPanel = lazy(() =>
  import("./components/BatchPreflightPanel").then((m) => ({ default: m.BatchPreflightPanel })),
);
const LocksPanel = lazy(() =>
  import("./components/LocksPanel").then((m) => ({ default: m.LocksPanel })),
);
const ProxySettings = lazy(() =>
  import("./components/ProxySettings").then((m) => ({ default: m.ProxySettings })),
);
const FixedBillingSettings = lazy(() =>
  import("./components/FixedBillingSettings").then((m) => ({ default: m.FixedBillingSettings })),
);
const RuntimeFlagsPanel = lazy(() =>
  import("./components/RuntimeFlagsPanel").then((m) => ({ default: m.RuntimeFlagsPanel })),
);
const ServerLedgerPanel = lazy(() =>
  import("./components/ServerLedgerPanel").then((m) => ({ default: m.ServerLedgerPanel })),
);
const WebhookSettings = lazy(() =>
  import("./components/WebhookSettings").then((m) => ({ default: m.WebhookSettings })),
);
const QuickPay = lazy(() =>
  import("./pages/QuickPay").then((m) => ({ default: m.QuickPay })),
);
const OrderNew = lazy(() =>
  import("./pages/OrderNew").then((m) => ({ default: m.OrderNew })),
);

type NavTab =
  | "overview"
  | "diagnostics"
  | "history"
  | "locks"
  | "account"
  | "portal-site"
  | "pricing"
  | "developer"
  | "proxy"
  | "billing"
  | "flags"
  | "webhooks"
  | "batch"
  | "quick"
  | "order";

const VALID_TABS = new Set<string>([
  "overview",
  "diagnostics",
  "history",
  "locks",
  "account",
  "portal-site",
  "pricing",
  "developer",
  "proxy",
  "billing",
  "flags",
  "webhooks",
  "batch",
  "quick",
  "order",
]);

type NavItemDef = {
  id: NavTab;
  label: string;
  icon: ReactNode;
};

type NavGroupDef = {
  title: string;
  items: NavItemDef[];
};

const NAV_GROUPS: NavGroupDef[] = [
  {
    title: "概览",
    items: [
      { id: "overview", label: "总览", icon: <IconLayoutDashboard size={15} stroke={1.75} /> },
      { id: "diagnostics", label: "系统自检", icon: <IconActivity size={15} stroke={1.75} /> },
    ],
  },
  {
    title: "业务",
    items: [
      { id: "history", label: "订单记录", icon: <IconListDetails size={15} stroke={1.75} /> },
      { id: "locks", label: "资金对账", icon: <IconLockOpen size={15} stroke={1.75} /> },
      { id: "account", label: "账号查询", icon: <IconUserCircle size={15} stroke={1.75} /> },
    ],
  },
  {
    title: "运营",
    items: [
      { id: "portal-site", label: "门户配置", icon: <IconWorld size={15} stroke={1.75} /> },
      { id: "pricing", label: "地区比价", icon: <IconCurrencyDollar size={15} stroke={1.75} /> },
      { id: "developer", label: "开发者 API", icon: <IconKey size={15} stroke={1.75} /> },
    ],
  },
  {
    title: "设置",
    items: [
      { id: "proxy", label: "代理网关", icon: <IconNetwork size={15} stroke={1.75} /> },
      { id: "billing", label: "固定账单", icon: <IconMapPin size={15} stroke={1.75} /> },
      { id: "flags", label: "策略开关", icon: <IconAdjustments size={15} stroke={1.75} /> },
      { id: "webhooks", label: "告警通知", icon: <IconBell size={15} stroke={1.75} /> },
    ],
  },
  {
    title: "工具",
    items: [
      { id: "batch", label: "批量体检", icon: <IconChecklist size={15} stroke={1.75} /> },
      { id: "quick", label: "内部代充", icon: <IconBolt size={15} stroke={1.75} /> },
      { id: "order", label: "分步调试", icon: <IconCode size={15} stroke={1.75} /> },
    ],
  },
];

const TAB_LABEL_MAP: Record<NavTab, string> = NAV_GROUPS.reduce(
  (acc, group) => {
    for (const item of group.items) {
      acc[item.id] = item.label;
    }
    return acc;
  },
  {} as Record<NavTab, string>,
);

function readTabFromUrl(): NavTab {
  try {
    const tab = new URLSearchParams(window.location.search).get("tab") || "";
    return VALID_TABS.has(tab) ? (tab as NavTab) : "overview";
  } catch {
    return "overview";
  }
}

function writeTabToUrl(tab: NavTab) {
  try {
    const url = new URL(window.location.href);
    if (tab === "overview") {
      url.searchParams.delete("tab");
    } else {
      url.searchParams.set("tab", tab);
    }
    const nextHref = `${url.pathname}${url.search}${url.hash}`;
    const currHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextHref !== currHref) {
      window.history.pushState({ tab }, "", nextHref);
    }
  } catch {
    // ignore history API failures in restricted environments
  }
}

function shouldShowLogout(): boolean {
  try {
    const host = window.location.hostname;
    const isLocalLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    return !isLocalLoopback || Boolean(document.cookie.trim());
  } catch {
    return false;
  }
}

const helpItems = [
  {
    title: "查询与导出订单",
    body: "进入「订单记录」，按状态、关键词或展开筛选查找，支持导出 CSV。",
  },
  {
    title: "待核对或待交付订单",
    body: "系统会自动复核；也可以在「资金对账」手动核对，或确认未扣款后解锁。",
  },
  {
    title: "修改前台文案与参考价",
    body: "在「门户配置」和「地区比价」保存后，刷新前台即可生效。",
  },
];

function PanelFallback() {
  return (
    <Center py="xl">
      <Loader size="sm" />
    </Center>
  );
}

function TabPane({
  visited,
  active,
  title,
  children,
}: {
  visited?: boolean;
  active: boolean;
  title: string;
  children: ReactNode;
}) {
  if (!visited) return null;
  return (
    <div
      className={active ? "admin-tab-panel admin-tab-panel--active" : "admin-tab-panel"}
      hidden={!active}
    >
      <ErrorBoundary title={title}>
        <Suspense fallback={<PanelFallback />}>{children}</Suspense>
      </ErrorBoundary>
    </div>
  );
}

export function App() {
  const [history, setHistory] = useState(loadHistory);
  const [view, setView] = useState<NavTab>(() => readTabFromUrl());
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>(() => {
    const initial = readTabFromUrl();
    return { overview: true, [initial]: true };
  });
  const [navOpened, setNavOpened] = useState(false);
  const [helpOpened, setHelpOpened] = useState(false);
  const [heldLocks, setHeldLocks] = useState(0);
  const [lockRevision, setLockRevision] = useState(0);
  const [health, setHealth] = useState<HealthSnapshot | null>(null);
  const [showLogout] = useState<boolean>(() => shouldShowLogout());

  const scheme = useComputedColorScheme("light");
  const { toggleColorScheme } = useMantineColorScheme();
  const record = useCallback((order: Order) => setHistory(recordOrder(order)), []);

  useEffect(() => {
    const label = TAB_LABEL_MAP[view] || "总览";
    document.title = `${label} · 订阅后台`;
  }, [view]);

  useEffect(() => {
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", scheme === "dark" ? "#0c1015" : "#f7f8fa");
    }
    const schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) {
      schemeMeta.setAttribute("content", scheme);
    }
    document.documentElement.style.colorScheme = scheme;
  }, [scheme]);

  useEffect(() => {
    const onPopState = () => {
      const next = readTabFromUrl();
      setView(next);
      setVisitedTabs((prev) => (prev[next] ? prev : { ...prev, [next]: true }));
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const refreshHeaderTelemetry = useCallback(async (signal?: AbortSignal) => {
    try {
      const [locksRes, healthRes] = await Promise.all([
        getPaymentLocks({ state: "held", limit: 1 }, signal),
        getHealth(signal),
      ]);
      if (signal?.aborted) return;
      setHeldLocks(locksRes.counts?.held ?? 0);
      setHealth(healthRes);
    } catch {
      // ignore transient telemetry errors in header
    }
  }, []);

  const notifyLocksChanged = useCallback(() => {
    setLockRevision((rev) => rev + 1);
    void refreshHeaderTelemetry();
  }, [refreshHeaderTelemetry]);

  useEffect(() => {
    let activeController: AbortController | null = null;
    const poll = () => {
      if (document.visibilityState !== "visible") return;
      activeController?.abort();
      activeController = new AbortController();
      void refreshHeaderTelemetry(activeController.signal);
    };
    poll();
    const timer = window.setInterval(poll, 25_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      activeController?.abort();
    };
  }, [refreshHeaderTelemetry]);

  const navigate = useCallback((next: string) => {
    const target: NavTab = VALID_TABS.has(next) ? (next as NavTab) : "overview";
    setView(target);
    setVisitedTabs((prev) => (prev[target] ? prev : { ...prev, [target]: true }));
    setNavOpened(false);
    writeTabToUrl(target);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  async function logout() {
    await fetch("/logout", { method: "POST" });
    window.location.href = "/login";
  }

  const queueBusy = Boolean(
    health && (health.queue.running > 0 || health.queue.queued > 0 || health.queue.draining),
  );
  const statusTone = !health
    ? "muted"
    : health.queue.draining || health.fake_adapters
      ? "warning"
      : "success";
  const statusLabel = !health
    ? ""
    : health.queue.draining
      ? "排空中"
      : health.fake_adapters
        ? "模拟模式"
        : "正常";

  return (
    <AppShell
      className="studio-app"
      header={{ height: 52 }}
      navbar={{ width: 188, breakpoint: "md", collapsed: { mobile: !navOpened } }}
      padding={0}
    >
      <AppShell.Header className="admin-header">
        <div className="admin-header-inner">
          <Group gap="xs" wrap="nowrap">
            <Burger
              opened={navOpened}
              onClick={() => setNavOpened((o) => !o)}
              hiddenFrom="md"
              size="sm"
              aria-label="切换导航"
            />
            <h1 className="studio-identity">
              <button
                type="button"
                className="studio-brand"
                onClick={() => navigate("overview")}
                aria-label="订阅后台首页"
              >
                <span className="brand-mark"><IconBolt size={15} stroke={2.2} aria-hidden="true" /></span>
                <span>订阅后台</span>
              </button>
            </h1>
          </Group>

          <Group gap={6} wrap="nowrap" className="header-tools">
            {health && (
              <button
                type="button"
                className="header-status-btn"
                onClick={() => navigate("diagnostics")}
              >
                <span className={`ledger-dot ledger-dot--${statusTone}`} aria-hidden="true" />
                <span>{statusLabel}</span>
              </button>
            )}

            {queueBusy && health && (
              <button
                type="button"
                className="header-status-btn header-status-btn--active"
                onClick={() => navigate("overview")}
              >
                <span className="ledger-dot ledger-dot--pending ops-dot-live" aria-hidden="true" />
                <span>
                  处理中 {health.queue.running}/{health.queue.max_concurrency}
                  {health.queue.queued > 0 ? ` · 排队 ${health.queue.queued}` : ""}
                </span>
              </button>
            )}

            {heldLocks > 0 && (
              <Badge
                size="sm"
                color="red"
                variant="light"
                style={{ cursor: "pointer" }}
                onClick={() => navigate("locks")}
              >
                待核对 {heldLocks}
              </Badge>
            )}

            <Tooltip label="使用说明">
              <ActionIcon
                variant="subtle"
                color="gray"
                className="theme-toggle"
                onClick={() => setHelpOpened(true)}
                aria-label="使用说明"
              >
                <IconHelpCircle size={16} stroke={1.75} />
              </ActionIcon>
            </Tooltip>

            <Tooltip label="打开前台">
              <ActionIcon
                component="a"
                href="/"
                target="_blank"
                rel="noopener noreferrer"
                variant="subtle"
                color="gray"
                className="theme-toggle"
                aria-label="打开前台"
              >
                <IconExternalLink size={16} stroke={1.75} />
              </ActionIcon>
            </Tooltip>

            <Tooltip label={scheme === "dark" ? "浅色" : "深色"}>
              <ActionIcon
                variant="subtle"
                color="gray"
                className="theme-toggle"
                onClick={toggleColorScheme}
                aria-label="切换主题"
              >
                {scheme === "dark" ? <IconSun size={16} stroke={1.75} /> : <IconMoon size={16} stroke={1.75} />}
              </ActionIcon>
            </Tooltip>

            {showLogout && (
              <button type="button" className="logout-button" onClick={() => void logout()}>
                <IconLogout size={15} stroke={1.75} />
                <span>退出</span>
              </button>
            )}
          </Group>
        </div>
      </AppShell.Header>

      <AppShell.Navbar className="admin-navbar" p={10}>
        <AppShell.Section grow component={ScrollArea} scrollbarSize={4}>
          <nav className="admin-nav-groups" aria-label="主导航">
            {NAV_GROUPS.map((group) => (
              <div key={group.title} className="admin-nav-group">
                <div className="admin-nav-group-label">{group.title}</div>
                <Stack gap={1}>
                  {group.items.map((item) => (
                    <NavLink
                      key={item.id}
                      label={item.label}
                      leftSection={item.icon}
                      rightSection={
                        item.id === "locks" && heldLocks > 0 ? (
                          <span className="admin-nav-count">{heldLocks}</span>
                        ) : undefined
                      }
                      active={view === item.id}
                      onClick={() => navigate(item.id)}
                      className="admin-nav-item"
                    />
                  ))}
                </Stack>
              </div>
            ))}
          </nav>
        </AppShell.Section>
      </AppShell.Navbar>

      <AppShell.Main className="admin-main">
        <div className="admin-content">
          <ErrorBoundary title="后台加载失败">
            <TabPane visited={visitedTabs.overview} active={view === "overview"} title="总览加载失败">
              <OpsOverviewPanel
                active={view === "overview"}
                onNavigate={navigate}
                onHealthUpdate={setHealth}
                onLocksChanged={notifyLocksChanged}
              />
            </TabPane>

            <TabPane visited={visitedTabs.diagnostics} active={view === "diagnostics"} title="系统自检加载失败">
              <SystemDiagnosticsPanel active={view === "diagnostics"} onNavigate={navigate} />
            </TabPane>

            <TabPane visited={visitedTabs.history} active={view === "history"} title="订单记录加载失败">
              <ServerLedgerPanel
                active={view === "history"}
                localHistory={history}
                onLocksChanged={notifyLocksChanged}
              />
            </TabPane>

            <TabPane visited={visitedTabs.locks} active={view === "locks"} title="资金对账加载失败">
              <LocksPanel
                active={view === "locks"}
                onCountChange={setHeldLocks}
                onLocksChanged={notifyLocksChanged}
              />
            </TabPane>

            <TabPane visited={visitedTabs.account} active={view === "account"} title="账号查询加载失败">
              <AccountInspectorPanel />
            </TabPane>

            <TabPane visited={visitedTabs["portal-site"]} active={view === "portal-site"} title="门户配置加载失败">
              <PortalSitePanel />
            </TabPane>

            <TabPane visited={visitedTabs.pricing} active={view === "pricing"} title="地区比价加载失败">
              <ReferencePricingPanel />
            </TabPane>

            <TabPane visited={visitedTabs.developer} active={view === "developer"} title="开发者 API 加载失败">
              <DeveloperApiPanel active={view === "developer"} />
            </TabPane>

            <TabPane visited={visitedTabs.proxy} active={view === "proxy"} title="代理网关加载失败">
              <ProxySettings />
            </TabPane>

            <TabPane visited={visitedTabs.billing} active={view === "billing"} title="固定账单加载失败">
              <FixedBillingSettings onNavigate={navigate} />
            </TabPane>

            <TabPane visited={visitedTabs.flags} active={view === "flags"} title="策略开关加载失败">
              <RuntimeFlagsPanel />
            </TabPane>

            <TabPane visited={visitedTabs.webhooks} active={view === "webhooks"} title="告警通知加载失败">
              <WebhookSettings />
            </TabPane>

            <TabPane visited={visitedTabs.batch} active={view === "batch"} title="批量体检加载失败">
              <BatchPreflightPanel />
            </TabPane>

            <TabPane visited={visitedTabs.quick} active={view === "quick"} title="内部代充加载失败">
              <QuickPay lockRevision={lockRevision} onLocksChanged={notifyLocksChanged} />
            </TabPane>

            <TabPane visited={visitedTabs.order} active={view === "order"} title="分步调试加载失败">
              <OrderNew onRecord={record} />
            </TabPane>
          </ErrorBoundary>
        </div>
      </AppShell.Main>

      <Modal
        opened={helpOpened}
        onClose={() => setHelpOpened(false)}
        title="使用说明"
        size="sm"
      >
        <div className="ops-list-divide">
          {helpItems.map(({ title, body }) => (
            <div key={title} className="admin-help-item">
              <div className="admin-help-item-title">{title}</div>
              <div className="admin-help-item-body">{body}</div>
            </div>
          ))}
        </div>
      </Modal>
    </AppShell>
  );
}
