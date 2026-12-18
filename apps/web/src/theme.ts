import {
  Button,
  createTheme,
  Menu,
  Modal,
  Paper,
  Popover,
  SegmentedControl,
  Select,
  TextInput,
  Tooltip,
} from "@mantine/core";

export const theme = createTheme({
  colors: {
    studio: [
      "#eff4ff",
      "#dbeafe",
      "#bfdbfe",
      "#93c5fd",
      "#60a5fa",
      "#3b82f6",
      "#2563eb",
      "#1d4ed8",
      "#1e40af",
      "#1e3a8a",
    ],
    dark: [
      "#f3f4f6",
      "#d1d5db",
      "#9ca3af",
      "#8b949e",
      "#4b5563",
      "#30363d",
      "#262e39",
      "#141920",
      "#0f141a",
      "#0c1015",
    ],
  },
  primaryColor: "studio",
  primaryShade: { light: 6, dark: 5 },
  defaultRadius: "md",
  radius: {
    xs: "4px",
    sm: "6px",
    md: "8px",
    lg: "12px",
    xl: "16px",
  },
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  fontFamilyMonospace:
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  headings: {
    fontWeight: "650",
    textWrap: "balance",
  },
  cursorType: "pointer",
  respectReducedMotion: true,
  components: {
    Modal: Modal.extend({
      defaultProps: {
        radius: "lg",
        padding: "lg",
        centered: true,
        overlayProps: { backgroundOpacity: 0.36, blur: 2 },
        transitionProps: { transition: "fade-up", duration: 170, timingFunction: "cubic-bezier(0.22, 1, 0.36, 1)" },
      },
    }),
    Menu: Menu.extend({
      defaultProps: {
        radius: "md",
        shadow: "sm",
        transitionProps: { transition: "fade-down", duration: 120 },
      },
    }),
    Popover: Popover.extend({
      defaultProps: {
        radius: "md",
        shadow: "sm",
        transitionProps: { transition: "fade-down", duration: 140 },
      },
    }),
    Tooltip: Tooltip.extend({
      defaultProps: {
        radius: "sm",
        openDelay: 240,
        transitionProps: { transition: "fade", duration: 110 },
      },
    }),
    Paper: Paper.extend({
      defaultProps: {
        shadow: "none",
      },
    }),
    Button: Button.extend({
      defaultProps: {
        radius: "md",
      },
    }),
    TextInput: TextInput.extend({
      defaultProps: {
        radius: "md",
      },
    }),
    Select: Select.extend({
      defaultProps: {
        radius: "md",
      },
    }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: {
        radius: "md",
      },
    }),
  },
});
