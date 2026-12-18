import { Textarea } from "@mantine/core";

import { SessionPreviewBar } from "./SessionPreviewBar";

interface Props {
  value: string;
  onChange: (value: string) => void;
  team: boolean;
  disabled?: boolean;
}

export function SessionField({ value, onChange, team, disabled }: Props) {
  return (
    <div>
      <Textarea
        label="Session JSON"
        description={team ? undefined : "Plus / Pro 请粘贴完整 JSON。"}
        placeholder='{"accessToken": "…"}'
        autosize
        minRows={team ? 3 : 4}
        maxRows={team ? 6 : 10}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        disabled={disabled}
        styles={{ input: { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12 } }}
      />
      <SessionPreviewBar value={value} onClear={() => onChange("")} disabled={disabled} />
    </div>
  );
}
