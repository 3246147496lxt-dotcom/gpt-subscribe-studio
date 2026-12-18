import { CopyButton, Tooltip } from "@mantine/core";
import { IconCheck, IconCopy } from "@tabler/icons-react";

export function CopyIdBadge({
  value,
  prefixLength = 10,
}: {
  value: string;
  prefixLength?: number;
}) {
  const shown = prefixLength > 0 && value.length > prefixLength ? `${value.slice(0, prefixLength)}…` : value;

  return (
    <CopyButton value={value} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? "已复制" : `点击复制 ${value}`} openDelay={copied ? 0 : 280}>
          <button
            type="button"
            className={`copy-id-btn${copied ? " copy-id-btn--copied" : ""}`}
            onClick={(e) => {
              e.stopPropagation();
              copy();
            }}
            aria-label={`复制 ${value}`}
          >
            <span className="copy-id-text">{shown}</span>
            {copied ? (
              <IconCheck size={12} stroke={2.4} className="copy-id-icon" aria-hidden="true" />
            ) : (
              <IconCopy size={12} stroke={1.8} className="copy-id-icon" aria-hidden="true" />
            )}
          </button>
        </Tooltip>
      )}
    </CopyButton>
  );
}
