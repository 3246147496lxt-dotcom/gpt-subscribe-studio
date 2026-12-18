import {
  Alert, Badge, Button, Group, Loader, Progress, Stack, Text, ThemeIcon,
} from "@mantine/core";
import {
  IconAlertTriangle, IconCheck, IconClock, IconExternalLink, IconShieldCheck, IconX,
} from "@tabler/icons-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { QuickPayJob } from "../../api/quickPay";
import {
  computeQuickPayFlow,
  formatSecondsBrief,
  resolveEffectiveStage,
  SUBSTAGE_DETAIL,
  type ComputedStep,
  type FlowStepId,
} from "../../utils/quickPayProgress";
import { CopyIdBadge } from "../CopyIdBadge";
import { isConfirmedRejection, isQuickPayTerminal, TIMING_LABEL } from "./constants";

const STEP_TAG_LABEL: Record<FlowStepId, { text: string; color: string }> = {
  checkout: { text: "建单", color: "blue" },
  payment: { text: "支付", color: "violet" },
  cancel_renew: { text: "取消续费", color: "teal" },
};

function formatStepTiming(ms?: number): string | null {
  if (ms === undefined || ms === null) return null;
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function StepIcon({ step }: { step: ComputedStep }) {
  if (step.status === "done") {
    return (
      <ThemeIcon size={24} radius="xl" color="green" variant="filled">
        <IconCheck size={14} />
      </ThemeIcon>
    );
  }
  if (step.status === "failed") {
    return (
      <ThemeIcon size={24} radius="xl" color="red" variant="filled">
        <IconX size={14} />
      </ThemeIcon>
    );
  }
  if (step.status === "paused") {
    return (
      <ThemeIcon size={24} radius="xl" color="orange" variant="filled">
        <IconAlertTriangle size={14} />
      </ThemeIcon>
    );
  }
  if (step.status === "active") {
    return (
      <ThemeIcon size={24} radius="xl" color="blue" variant="light">
        <Loader size={13} color="blue" />
      </ThemeIcon>
    );
  }
  return (
    <ThemeIcon size={24} radius="xl" color="gray" variant="light">
      <Text size="xs" fw={700}>{step.index}</Text>
    </ThemeIcon>
  );
}

export function QuickPayJobCard({
  job,
  locked,
  debugOnly,
  autoCancelRenew,
  streamMode,
  reconcilingJob,
  onActionReconcile,
  failureSlot,
}: {
  job: QuickPayJob;
  locked: boolean;
  debugOnly?: boolean;
  autoCancelRenew?: boolean;
  streamMode: "idle" | "sse" | "fallback";
  reconcilingJob: boolean;
  onActionReconcile: () => void;
  failureSlot: ReactNode;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const trackingRef = useRef<{
    jobId: string;
    startedAt: number;
    lastStage: string;
    stageEnteredAt: number;
    highWaterPct: number;
  }>({
    jobId: "",
    startedAt: Date.now(),
    lastStage: "",
    stageEnteredAt: Date.now(),
    highWaterPct: 0,
  });

  const effectiveStage = resolveEffectiveStage(job);
  const running = !isQuickPayTerminal(job) && job.status !== "requires_action";

  if (trackingRef.current.jobId !== job.job_id) {
    const firstEventMs = job.events?.[0]?.created_at ? Date.parse(job.events[0].created_at) : NaN;
    const baseStart = Number.isFinite(firstEventMs) ? firstEventMs : Date.now();
    const lastEventMs = job.events?.length
      ? Date.parse(job.events[job.events.length - 1].created_at)
      : NaN;
    trackingRef.current = {
      jobId: job.job_id,
      startedAt: baseStart,
      lastStage: effectiveStage,
      stageEnteredAt: Number.isFinite(lastEventMs) ? lastEventMs : Date.now(),
      highWaterPct: 0,
    };
  } else if (trackingRef.current.lastStage !== effectiveStage) {
    trackingRef.current.lastStage = effectiveStage;
    trackingRef.current.stageEnteredAt = Date.now();
  }

  useEffect(() => {
    if (!running) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [running, job.job_id]);

  const elapsedMs = Math.max(0, nowMs - trackingRef.current.startedAt);
  const stageElapsedMs = Math.max(0, nowMs - trackingRef.current.stageEnteredAt);

  const flow = computeQuickPayFlow(job, {
    debugOnly,
    autoCancelRenew,
    highWaterPct: job.status === "failed" ? 0 : trackingRef.current.highWaterPct,
    elapsedMs,
    stageElapsedMs,
  });

  if (job.status !== "failed" && flow.percent > trackingRef.current.highWaterPct) {
    trackingRef.current.highWaterPct = flow.percent;
  }

  const headerTitle = job.status === "failed"
    ? (isConfirmedRejection(job, locked)
      ? `第 ${flow.currentStepIndex}/${flow.totalSteps} 步被拒 · ${flow.currentStepTitle}`
      : `第 ${flow.currentStepIndex}/${flow.totalSteps} 步失败 · ${flow.currentStepTitle}`)
    : job.status === "succeeded"
      ? (debugOnly || job.stage === "checkout_created" ? "建单已完成" : "充值完成")
      : `第 ${flow.currentStepIndex}/${flow.totalSteps} 步 · ${flow.currentStepTitle}`;

  const currentTag = STEP_TAG_LABEL[flow.currentStepId];

  const isSuccess = job.status === "succeeded";

  return (
    <section className="ops-panel">
      <Stack gap="md">
        {isSuccess ? (
          <div className="ops-success-banner" role="status">
            <span className="ops-success-pop" aria-hidden="true">
              <IconCheck size={18} stroke={2.6} />
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Text size="md" fw={650}>
                {debugOnly || job.stage === "checkout_created" ? "建单完成" : "充值完成"}
              </Text>
              <Text size="xs" c="dimmed">
                {job.stage === "checkout_created" ? "仅建单，未提交付款。" : job.message || "订阅已到账。"}
                {flow.elapsedSeconds !== null ? ` · 耗时 ${formatSecondsBrief(flow.elapsedSeconds)}` : ""}
              </Text>
            </div>
            {job.amount && (
              <Text size="md" fw={650} style={{ fontVariantNumeric: "tabular-nums" }}>
                {job.amount} {job.currency}
              </Text>
            )}
          </div>
        ) : (
          <>
            <Group justify="space-between" align="center" wrap="wrap" gap="xs">
              <Group gap="xs" align="center" wrap="wrap">
                {running && <Loader size={14} />}
                <Text fw={650} size="md">{headerTitle}</Text>
                <span className="ops-panel-sub">{flow.percent}%</span>
              </Group>

              <Group gap="xs" wrap="wrap">
                {flow.elapsedSeconds !== null && (
                  <span className="ledger-duration">
                    <IconClock size={12} />
                    {formatSecondsBrief(flow.elapsedSeconds)}
                  </span>
                )}
                <span className="ops-panel-sub">{flow.etaText}</span>
                {job.status === "queued" && job.queue_position != null && (
                  <Badge color="blue" variant="light" size="xs">排队 #{job.queue_position}</Badge>
                )}
                {streamMode === "fallback" && <Badge color="gray" variant="light" size="xs">同步中</Badge>}
              </Group>
            </Group>

            <Progress
              value={flow.percent}
              color={flow.color}
              size="sm"
              radius="xl"
              animated={flow.animated}
            />
          </>
        )}

        <div
          className="ops-step-strip"
          style={{ gridTemplateColumns: `repeat(${flow.totalSteps}, minmax(0, 1fr))` }}
        >
          {flow.steps.map((step) => {
            const timing = formatStepTiming(step.elapsedMs);
            return (
              <div key={step.id} className={`ops-step-cell ops-step-cell--${step.status}`}>
                <StepIcon step={step} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <Group justify="space-between" gap={6} wrap="nowrap">
                    <Text size="sm" fw={600} truncate>{step.title}</Text>
                    {timing && <span className="ops-panel-sub">{timing}</span>}
                  </Group>
                  <Text
                    size="xs"
                    c={step.status === "failed" ? "red" : step.status === "paused" ? "orange.7" : "dimmed"}
                    mt={2}
                  >
                    {step.status === "failed"
                      ? `中断于 ${step.substageLabel || step.title}`
                      : step.status === "active" || step.status === "paused"
                        ? (step.actionText || step.shortDesc)
                        : step.status === "done"
                          ? "已完成"
                          : step.shortDesc}
                  </Text>
                </div>
              </div>
            );
          })}
        </div>

        {failureSlot}

        <Group gap="md" wrap="wrap">
          <Group gap={4}>
            <Text size="xs" c="dimmed">任务</Text>
            <CopyIdBadge value={job.job_id} prefixLength={12} />
          </Group>
          {job.order_id && (
            <Group gap={4}>
              <Text size="xs" c="dimmed">订单</Text>
              <CopyIdBadge value={job.order_id} prefixLength={12} />
            </Group>
          )}
          {!isSuccess && job.amount && (
            <Text size="xs" c="dimmed">
              金额 <Text span fw={600} c="var(--studio-ink)">{job.amount} {job.currency}</Text>
            </Text>
          )}
          {job.auto_renew_status === "canceled" && <Badge color="green" variant="light" size="xs">已关续费</Badge>}
          {job.auto_renew_status === "manual_required" && <Badge color="orange" variant="light" size="xs">需手动关续费</Badge>}
        </Group>

        {job.status === "requires_action" && (
          <Alert color="orange" title="需要完成验证">
            <Stack gap="xs">
              <Text size="sm">
                {job.next_action?.message || job.message || "请在浏览器完成验证，完成后点击核验结果，切勿重复付款。"}
              </Text>
              <Group gap="xs">
                {job.next_action?.redirect_url && (
                  <Button
                    component="a"
                    href={job.next_action.redirect_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    size="xs"
                    color="orange"
                    leftSection={<IconExternalLink size={14} />}
                  >
                    打开验证页
                  </Button>
                )}
                <Button
                  size="xs"
                  variant="default"
                  loading={reconcilingJob}
                  leftSection={<IconShieldCheck size={14} />}
                  onClick={onActionReconcile}
                >
                  我已完成，核验结果
                </Button>
              </Group>
            </Stack>
          </Alert>
        )}

        {job.status === "paid_pending_delivery" && (
          <Alert color="orange" title="已扣款，等待到账">
            系统会自动复核，请保留订单号，切勿重复付款。
          </Alert>
        )}

        {job.status === "unknown" && (
          <Alert color="orange" title="扣款待核对（已锁定）" icon={<IconX size={16} />}>
            未收到明确结果，账号已自动锁定。请前往「资金对账」核对或确认账单。
          </Alert>
        )}

        {(Boolean(job.events && job.events.length > 0) || Boolean(job.timings_ms && Object.keys(job.timings_ms).length > 0)) && (
          <details className="ops-disclosure" open={running || job.status === "failed"}>
            <summary>
              执行记录{job.events?.length ? ` (${Math.min(job.events.length, 12)})` : ""}
              {currentTag && running ? ` · ${currentTag.text}` : ""}
            </summary>
            <Stack gap="sm" className="ops-disclosure-body">
              {job.timings_ms && Object.keys(job.timings_ms).length > 0 && (
                <Group gap={6} wrap="wrap">
                  {Object.entries(TIMING_LABEL).map(([key, label]) => {
                    const value = job.timings_ms?.[key];
                    return value === undefined ? null : (
                      <Badge key={key} size="xs" variant="light" color="gray">
                        {label} {formatStepTiming(value)}
                      </Badge>
                    );
                  })}
                </Group>
              )}
              {job.events && job.events.length > 0 && (
                <Stack gap={6}>
                  {job.events.slice(-12).map((event, index) => {
                    const isFailEvent = event.stage === "failed" || event.state === "failed";
                    const meta = SUBSTAGE_DETAIL[event.stage];
                    const stepId: FlowStepId = isFailEvent
                      ? flow.currentStepId
                      : (meta?.step ?? "checkout");
                    const tag = STEP_TAG_LABEL[stepId];
                    const title = isFailEvent
                      ? `${flow.currentStepTitle} · ${flow.currentSubstageLabel}`
                      : (meta?.label || event.stage);
                    const detail = isFailEvent
                      ? flow.currentActionText
                      : (meta?.action || (event.message && event.message !== event.stage ? event.message : ""));
                    return (
                      <Group key={`${event.created_at}-${index}`} gap={6} wrap="wrap" align="center">
                        <Text size="xs" c="dimmed" style={{ fontVariantNumeric: "tabular-nums" }}>
                          {new Date(event.created_at).toLocaleTimeString()}
                        </Text>
                        <Badge size="xs" variant="light" color={isFailEvent ? "red" : tag.color}>
                          {tag.text}
                        </Badge>
                        <Text size="xs" fw={500} c={isFailEvent ? "red" : undefined}>
                          {title}
                        </Text>
                        {detail && (
                          <Text size="xs" c={isFailEvent ? "red" : "dimmed"}>
                            — {detail}
                          </Text>
                        )}
                      </Group>
                    );
                  })}
                </Stack>
              )}
            </Stack>
          </details>
        )}
      </Stack>
    </section>
  );
}
