import { Button, Group, Stack, Table, Text } from "@mantine/core";
import { IconRefresh } from "@tabler/icons-react";

import type { QueueJobSummary } from "../../api/quickPay";
import { formatDurationMs, formatMonthDayTime } from "../../utils/orderLedgerFormat";
import { CopyIdBadge } from "../CopyIdBadge";
import { FAILURE_LABEL, STAGE_LABEL } from "./constants";

export function QuickPayQueueTable({
  jobs,
  activeJobId,
  loading,
  onRefresh,
  onSelectJob,
}: {
  jobs: QueueJobSummary[];
  activeJobId?: string | null;
  loading: boolean;
  onRefresh: () => void;
  onSelectJob: (jobId: string) => void;
}) {
  if (jobs.length === 0) return null;

  return (
    <section className="ops-panel ops-panel--flush">
      <div className="ops-panel-head">
        <div className="ops-panel-title-wrap">
          <h3 className="ops-panel-title">近期任务</h3>
          <span className="ops-panel-sub">{jobs.length}</span>
        </div>
        <Button size="compact-xs" variant="subtle" color="gray" leftSection={<IconRefresh size={13} />} loading={loading} onClick={onRefresh}>
          刷新
        </Button>
      </div>
      <Table.ScrollContainer minWidth={620}>
        <Table className="ledger-clean-table" highlightOnHover={false}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>任务号</Table.Th>
              <Table.Th>状态</Table.Th>
              <Table.Th>金额</Table.Th>
              <Table.Th>耗时</Table.Th>
              <Table.Th>时间</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {jobs.map((item) => {
              const selected = activeJobId === item.job_id;
              const failHint = item.status === "failed"
                ? (item.failure_code ? (FAILURE_LABEL[item.failure_code] || item.failure_code) : "查看原因")
                : null;
              const tone = item.status === "succeeded"
                ? "success"
                : item.status === "failed"
                  ? "failed"
                  : item.status === "unknown" || item.status === "requires_action"
                    ? "warning"
                    : "pending";
              const duration = formatDurationMs(item.timings_ms?.total_ms);

              return (
                <Table.Tr
                  key={item.job_id}
                  className="ops-clickable-row"
                  style={{ background: selected ? "var(--studio-tint)" : undefined }}
                  onClick={() => onSelectJob(item.job_id)}
                >
                  <Table.Td onClick={(e) => e.stopPropagation()}>
                    <CopyIdBadge value={item.job_id} prefixLength={10} />
                  </Table.Td>
                  <Table.Td>
                    <Stack gap={2}>
                      <Group gap={6} wrap="nowrap">
                        <span className={`ledger-pill ledger-pill--status-${tone}`}>
                          <span className={`ledger-dot ledger-dot--${tone}`} />
                          {item.status === "queued" && item.queue_position
                            ? `排队 #${item.queue_position}`
                            : STAGE_LABEL[item.stage] || item.stage}
                        </span>
                        {item.failure_code && (
                          <span className="ops-fail-code-sub" style={{ marginTop: 0 }}>{item.failure_code}</span>
                        )}
                      </Group>
                      {failHint && (
                        <Text size="xs" c="red" lineClamp={1}>{failHint}</Text>
                      )}
                    </Stack>
                  </Table.Td>
                  <Table.Td>
                    {item.amount ? <span className="ledger-amount">{item.amount} {item.currency || ""}</span> : <span className="ledger-muted">-</span>}
                  </Table.Td>
                  <Table.Td>
                    <span className="ledger-time">{duration ?? "-"}</span>
                  </Table.Td>
                  <Table.Td>
                    <span className="ledger-time">{formatMonthDayTime(item.created_at)}</span>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </section>
  );
}
