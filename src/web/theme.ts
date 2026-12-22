import { computed, ref, watch } from "vue";
import { safeGetItem, safeRemoveItem, safeSetItem } from "./safe-storage.ts";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "litepaseo-theme";
const read = (): ThemeChoice => {
  const stored = safeGetItem(KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
};

/** "system" follows prefers-color-scheme; an explicit choice pins the mode. */
export const theme = ref<ThemeChoice>(read());
const systemDark = matchMedia("(prefers-color-scheme: dark)");
const prefersDark = ref(systemDark.matches);
systemDark.addEventListener("change", event => { prefersDark.value = event.matches; });
export const isDark = computed(() => theme.value === "dark" || (theme.value === "system" && prefersDark.value));

export type LightThemeId =
  | "warm-paper"
  | "soft-parchment"
  | "everforest-light"
  | "rose-pine-dawn"
  | "soft-mist"
  | "crisp";

export type DarkThemeId =
  | "one-dark"
  | "warm-dusk"
  | "everforest-dark"
  | "nordic-slate"
  | "catppuccin-frappe"
  | "graphite";

export interface ThemePreview {
  surface: string;
  sidebar: string;
  bubble: string;
  code: string;
  border: string;
  fg: string;
  muted: string;
  accent: string;
}

type Vars = Record<string, string>;

export interface ThemePreset<Id extends string = string> {
  id: Id;
  label: string;
  note: string;
  preview: ThemePreview;
  /** Inline token overrides on <html>. Empty for the CSS defaults in tokens.css. */
  vars: Vars;
}

/** Curated light themes ordered from everyday comfort to high-brightness options. */
export const LIGHT_THEMES: ThemePreset<LightThemeId>[] = [
  {
    id: "warm-paper",
    label: "Warm Paper",
    note: "Soft book paper, calm contrast",
    preview: {
      surface: "#f5f2eb", sidebar: "#ece8de", bubble: "#e8e3d8", code: "#eeeae0",
      border: "#dfd9cc", fg: "#3a3732", muted: "#666057", accent: "#0e7490",
    },
    vars: {},
  },
  {
    id: "soft-parchment",
    label: "Soft Parchment",
    note: "Deeper paper, lowest glare",
    preview: {
      surface: "#eee9de", sidebar: "#e5e0d4", bubble: "#e2dccd", code: "#e7e2d5",
      border: "#d6d0c2", fg: "#3b3730", muted: "#635d53", accent: "#9e471c",
    },
    vars: {
      "--surface-0": "#eee9de",
      "--surface-1": "#f4f0e6",
      "--surface-2": "#e4dfd2",
      "--surface-3": "#d8d2c3",
      "--sidebar": "#e5e0d4",
      "--fg": "#3b3730",
      "--fg-muted": "#635d53",
      "--fg-faint": "#736c61",
      "--border": "#d6d0c2",
      "--border-strong": "#c2bba9",
      "--hover": "rgba(59, 55, 48, 0.05)",
      "--selected": "rgba(59, 55, 48, 0.085)",
      "--accent": "#9e471c",
      "--accent-hover": "#823815",
      "--accent-soft": "rgba(158, 71, 28, 0.11)",
      "--accent-fg": "#ffffff",
      "--link": "#9e471c",
      "--running": "#2a5eb5",
      "--running-soft": "rgba(42, 94, 181, 0.12)",
      "--pulse": "rgba(42, 94, 181, 0.38)",
      "--unread": "#286e3b",
      "--seg-track": "#d8d2c3",
      "--seg-thumb": "#f4f0e6",
      "--warn": "#8a5000",
      "--warn-soft": "rgba(176, 112, 14, 0.14)",
      "--danger": "#9e352e",
      "--danger-soft": "rgba(158, 53, 46, 0.11)",
      "--user-bubble": "#e2dccd",
      "--code-bg": "#e7e2d5",
      "--hl-keyword": "#9e2f29",
      "--hl-string": "#1d655e",
      "--hl-number": "#964212",
      "--hl-comment": "#6e675d",
      "--hl-function": "#583c94",
      "--hl-type": "#7f5208",
      "--hl-variable": "#1d528f",
      "--hl-tag": "#316322",
      "--hl-attr": "#1d528f",
      "--hl-meta": "#583c94",
      "--hl-add": "#286125",
      "--hl-add-bg": "rgba(40, 97, 37, 0.12)",
      "--hl-del": "#992c26",
      "--hl-del-bg": "rgba(153, 44, 38, 0.11)",
    },
  },
  {
    id: "everforest-light",
    label: "Everforest Light",
    note: "Gentle sage paper for long sessions",
    preview: {
      surface: "#f0ede0", sidebar: "#e6e3d3", bubble: "#e3dfd0", code: "#e8e5d6",
      border: "#d6d2c1", fg: "#354143", muted: "#5a6662", accent: "#3d6c36",
    },
    vars: {
      "--surface-0": "#f0ede0",
      "--surface-1": "#f7f4e9",
      "--surface-2": "#e6e2d3",
      "--surface-3": "#dad5c4",
      "--sidebar": "#e6e3d3",
      "--fg": "#354143",
      "--fg-muted": "#5a6662",
      "--fg-faint": "#6d7873",
      "--border": "#d6d2c1",
      "--border-strong": "#c1bda9",
      "--hover": "rgba(53, 65, 67, 0.05)",
      "--selected": "rgba(53, 65, 67, 0.085)",
      "--accent": "#3d6c36",
      "--accent-hover": "#31592b",
      "--accent-soft": "rgba(61, 108, 54, 0.12)",
      "--accent-fg": "#ffffff",
      "--link": "#3a6f4d",
      "--running": "#2f6b8a",
      "--running-soft": "rgba(47, 107, 138, 0.12)",
      "--pulse": "rgba(47, 107, 138, 0.38)",
      "--unread": "#3a7842",
      "--seg-track": "#dad5c4",
      "--seg-thumb": "#f7f4e9",
      "--warn": "#916210",
      "--warn-soft": "rgba(178, 125, 24, 0.14)",
      "--danger": "#ad3e42",
      "--danger-soft": "rgba(173, 62, 66, 0.11)",
      "--user-bubble": "#e3dfd0",
      "--code-bg": "#e8e5d6",
      "--hl-keyword": "#b04045",
      "--hl-string": "#4c7a34",
      "--hl-number": "#8b4f82",
      "--hl-comment": "#758079",
      "--hl-function": "#3a6f6b",
      "--hl-type": "#8a6214",
      "--hl-variable": "#2f648a",
      "--hl-tag": "#3d7335",
      "--hl-attr": "#2f648a",
      "--hl-meta": "#7d4f85",
      "--hl-add": "#3d7335",
      "--hl-add-bg": "rgba(61, 115, 53, 0.12)",
      "--hl-del": "#a83c40",
      "--hl-del-bg": "rgba(168, 60, 64, 0.11)",
    },
  },
  {
    id: "rose-pine-dawn",
    label: "Rosé Pine Dawn",
    note: "Warm ivory with muted plum ink",
    preview: {
      surface: "#f7f1ea", sidebar: "#efe7de", bubble: "#ebe1d7", code: "#f0e8df",
      border: "#e2d7cc", fg: "#433e5c", muted: "#69637f", accent: "#286983",
    },
    vars: {
      "--surface-0": "#f7f1ea",
      "--surface-1": "#fcf8f3",
      "--surface-2": "#eee5dc",
      "--surface-3": "#e3d8cd",
      "--sidebar": "#efe7de",
      "--fg": "#433e5c",
      "--fg-muted": "#69637f",
      "--fg-faint": "#7b7590",
      "--border": "#e2d7cc",
      "--border-strong": "#cfc2b6",
      "--hover": "rgba(67, 62, 92, 0.048)",
      "--selected": "rgba(67, 62, 92, 0.08)",
      "--accent": "#286983",
      "--accent-hover": "#1f5469",
      "--accent-soft": "rgba(40, 105, 131, 0.11)",
      "--accent-fg": "#ffffff",
      "--link": "#286983",
      "--running": "#3a6b8c",
      "--running-soft": "rgba(58, 107, 140, 0.12)",
      "--pulse": "rgba(58, 107, 140, 0.38)",
      "--unread": "#2e7567",
      "--seg-track": "#e3d8cd",
      "--seg-thumb": "#fcf8f3",
      "--warn": "#945716",
      "--warn-soft": "rgba(196, 126, 42, 0.14)",
      "--danger": "#a63f58",
      "--danger-soft": "rgba(166, 63, 88, 0.11)",
      "--user-bubble": "#ebe1d7",
      "--code-bg": "#f0e8df",
      "--hl-keyword": "#9e425c",
      "--hl-string": "#286983",
      "--hl-number": "#a65938",
      "--hl-comment": "#7c7592",
      "--hl-function": "#74528f",
      "--hl-type": "#9c621c",
      "--hl-variable": "#a65938",
      "--hl-tag": "#2c7065",
      "--hl-attr": "#74528f",
      "--hl-meta": "#74528f",
      "--hl-add": "#2c7065",
      "--hl-add-bg": "rgba(44, 112, 101, 0.12)",
      "--hl-del": "#a13d55",
      "--hl-del-bg": "rgba(161, 61, 85, 0.11)",
    },
  },
  {
    id: "soft-mist",
    label: "Soft Mist",
    note: "Cool slate, zero yellow tint",
    preview: {
      surface: "#eff1f5", sidebar: "#e6e9f0", bubble: "#e2e6ef", code: "#e7eaf1",
      border: "#d5dae5", fg: "#3c4054", muted: "#60657b", accent: "#4f46e5",
    },
    vars: {
      "--surface-0": "#eff1f5",
      "--surface-1": "#f5f7fa",
      "--surface-2": "#e5e8f0",
      "--surface-3": "#d8dce7",
      "--sidebar": "#e6e9f0",
      "--fg": "#3c4054",
      "--fg-muted": "#60657b",
      "--fg-faint": "#71768c",
      "--border": "#d5dae5",
      "--border-strong": "#c1c7d6",
      "--hover": "rgba(60, 64, 84, 0.05)",
      "--selected": "rgba(60, 64, 84, 0.085)",
      "--accent": "#4f46e5",
      "--accent-hover": "#4338ca",
      "--accent-soft": "rgba(79, 70, 229, 0.1)",
      "--accent-fg": "#ffffff",
      "--link": "#4f46e5",
      "--running": "#3366cc",
      "--running-soft": "rgba(51, 102, 204, 0.12)",
      "--pulse": "rgba(51, 102, 204, 0.38)",
      "--unread": "#1d7a46",
      "--seg-track": "#d8dce7",
      "--seg-thumb": "#f5f7fa",
      "--warn": "#945905",
      "--warn-soft": "rgba(196, 130, 22, 0.13)",
      "--danger": "#b0364c",
      "--danger-soft": "rgba(176, 54, 76, 0.1)",
      "--user-bubble": "#e2e6ef",
      "--code-bg": "#e7eaf1",
      "--hl-keyword": "#a63050",
      "--hl-string": "#286e40",
      "--hl-number": "#a85214",
      "--hl-comment": "#72778d",
      "--hl-function": "#6640b0",
      "--hl-type": "#8c5c0c",
      "--hl-variable": "#1e5fa8",
      "--hl-tag": "#276b3d",
      "--hl-attr": "#1e5fa8",
      "--hl-meta": "#6640b0",
      "--hl-add": "#276b3d",
      "--hl-add-bg": "rgba(39, 107, 61, 0.12)",
      "--hl-del": "#a62e45",
      "--hl-del-bg": "rgba(166, 46, 69, 0.11)",
      "--shadow-lg": "0 12px 36px -12px rgba(24, 30, 48, 0.16), 0 2px 6px rgba(24, 30, 48, 0.04)",
      "--shadow-sm": "0 1px 2px rgba(24, 30, 48, 0.06)",
    },
  },
  {
    id: "crisp",
    label: "Crisp",
    note: "Bright neutral for sunlit rooms",
    preview: {
      surface: "#fafafb", sidebar: "#f2f3f5", bubble: "#ecedf1", code: "#f3f4f6",
      border: "#e2e4ea", fg: "#232329", muted: "#5e5e68", accent: "#0e7490",
    },
    vars: {
      "--surface-0": "#fafafb",
      "--surface-1": "#ffffff",
      "--surface-2": "#f1f2f5",
      "--surface-3": "#e4e6eb",
      "--sidebar": "#f2f3f5",
      "--fg": "#232329",
      "--fg-muted": "#5e5e68",
      "--fg-faint": "#71717c",
      "--border": "#e2e4ea",
      "--border-strong": "#cfd2dc",
      "--hover": "rgba(35, 35, 41, 0.045)",
      "--selected": "rgba(35, 35, 41, 0.075)",
      "--accent": "#0e7490",
      "--accent-hover": "#0b5f76",
      "--accent-soft": "rgba(14, 116, 144, 0.1)",
      "--accent-fg": "#ffffff",
      "--link": "#0e7490",
      "--running": "#2f6fde",
      "--running-soft": "rgba(47, 111, 222, 0.12)",
      "--pulse": "rgba(47, 111, 222, 0.4)",
      "--unread": "#16a34a",
      "--seg-track": "#e4e6eb",
      "--seg-thumb": "#ffffff",
      "--warn": "#9a5b00",
      "--warn-soft": "rgba(201, 132, 18, 0.12)",
      "--danger": "#b4413a",
      "--danger-soft": "rgba(180, 65, 58, 0.1)",
      "--user-bubble": "#ecedf1",
      "--code-bg": "#f3f4f6",
      "--hl-keyword": "#bd2530",
      "--hl-string": "#0f4c5c",
      "--hl-number": "#0a53a8",
      "--hl-comment": "#6b7280",
      "--hl-function": "#7445cc",
      "--hl-type": "#954208",
      "--hl-variable": "#0a53a8",
      "--hl-tag": "#156e32",
      "--hl-attr": "#0a53a8",
      "--hl-meta": "#6639ba",
      "--hl-add": "#156e32",
      "--hl-add-bg": "rgba(46, 160, 67, 0.12)",
      "--hl-del": "#991b2b",
      "--hl-del-bg": "rgba(248, 81, 73, 0.12)",
      "--shadow-lg": "0 12px 40px -12px rgba(15, 15, 20, 0.18), 0 2px 6px rgba(15, 15, 20, 0.04)",
      "--shadow-sm": "0 1px 2px rgba(15, 15, 20, 0.05)",
    },
  },
];

/** Curated dark themes covering low-contrast eye comfort through high-contrast monochrome. */
export const DARK_THEMES: ThemePreset<DarkThemeId>[] = [
  {
    id: "one-dark",
    label: "One Dark",
    note: "Balanced blue-slate, easy on the eyes",
    preview: {
      surface: "#282c34", sidebar: "#21252b", bubble: "#353b46", code: "#21252b",
      border: "#353b45", fg: "#d0d4dc", muted: "#9aa1ad", accent: "#5cc8dc",
    },
    vars: {},
  },
  {
    id: "warm-dusk",
    label: "Warm Dusk",
    note: "Warm charcoal, reduced blue glare",
    preview: {
      surface: "#24221f", sidebar: "#1d1b18", bubble: "#332f29", code: "#1c1a17",
      border: "#35312c", fg: "#d6cfc4", muted: "#9e968a", accent: "#e0935c",
    },
    vars: {
      "--surface-0": "#24221f",
      "--surface-1": "#2b2824",
      "--surface-2": "#322f2a",
      "--surface-3": "#3d3933",
      "--sidebar": "#1d1b18",
      "--fg": "#d6cfc4",
      "--fg-muted": "#9e968a",
      "--fg-faint": "#8a8276",
      "--border": "#35312c",
      "--border-strong": "#47423b",
      "--hover": "rgba(255, 244, 228, 0.048)",
      "--selected": "rgba(255, 244, 228, 0.082)",
      "--accent": "#e0935c",
      "--accent-hover": "#eba777",
      "--accent-soft": "rgba(224, 147, 92, 0.15)",
      "--accent-fg": "#24170c",
      "--link": "#e8a878",
      "--running": "#7aa8d9",
      "--running-soft": "rgba(122, 168, 217, 0.14)",
      "--pulse": "rgba(122, 168, 217, 0.42)",
      "--unread": "#7ec487",
      "--seg-track": "#191715",
      "--seg-thumb": "#3d3933",
      "--warn": "#e2b866",
      "--warn-soft": "rgba(226, 184, 102, 0.14)",
      "--danger": "#d9756c",
      "--danger-soft": "rgba(217, 117, 108, 0.14)",
      "--user-bubble": "#332f29",
      "--code-bg": "#1c1a17",
      "--hl-keyword": "#d67a6c",
      "--hl-string": "#9db874",
      "--hl-number": "#d99a62",
      "--hl-comment": "#857d71",
      "--hl-function": "#7aa8d9",
      "--hl-type": "#dfc076",
      "--hl-variable": "#c494d4",
      "--hl-tag": "#d67a6c",
      "--hl-attr": "#d99a62",
      "--hl-meta": "#78b5ab",
      "--hl-add": "#9db874",
      "--hl-add-bg": "rgba(157, 184, 116, 0.13)",
      "--hl-del": "#d67a6c",
      "--hl-del-bg": "rgba(214, 122, 108, 0.13)",
    },
  },
  {
    id: "everforest-dark",
    label: "Everforest Dark",
    note: "Soft forest slate with cream ink",
    preview: {
      surface: "#293136", sidebar: "#22292d", bubble: "#354046", code: "#20272b",
      border: "#3a454b", fg: "#d8ccb3", muted: "#9faaa1", accent: "#a7c080",
    },
    vars: {
      "--surface-0": "#293136",
      "--surface-1": "#30393f",
      "--surface-2": "#374147",
      "--surface-3": "#424e55",
      "--sidebar": "#22292d",
      "--fg": "#d8ccb3",
      "--fg-muted": "#9faaa1",
      "--fg-faint": "#89968d",
      "--border": "#3a454b",
      "--border-strong": "#4c5960",
      "--hover": "rgba(216, 204, 179, 0.05)",
      "--selected": "rgba(216, 204, 179, 0.085)",
      "--accent": "#a7c080",
      "--accent-hover": "#b8ce95",
      "--accent-soft": "rgba(167, 192, 128, 0.15)",
      "--accent-fg": "#1d2618",
      "--link": "#83c092",
      "--running": "#7fbbb3",
      "--running-soft": "rgba(127, 187, 179, 0.15)",
      "--pulse": "rgba(127, 187, 179, 0.42)",
      "--unread": "#a7c080",
      "--seg-track": "#1e2428",
      "--seg-thumb": "#424e55",
      "--warn": "#dbbc7f",
      "--warn-soft": "rgba(219, 188, 127, 0.14)",
      "--danger": "#e67e80",
      "--danger-soft": "rgba(230, 126, 128, 0.14)",
      "--user-bubble": "#354046",
      "--code-bg": "#20272b",
      "--hl-keyword": "#e67e80",
      "--hl-string": "#a7c080",
      "--hl-number": "#d699b6",
      "--hl-comment": "#859289",
      "--hl-function": "#7fbbb3",
      "--hl-type": "#dbbc7f",
      "--hl-variable": "#d699b6",
      "--hl-tag": "#e69875",
      "--hl-attr": "#dbbc7f",
      "--hl-meta": "#83c092",
      "--hl-add": "#a7c080",
      "--hl-add-bg": "rgba(167, 192, 128, 0.13)",
      "--hl-del": "#e67e80",
      "--hl-del-bg": "rgba(230, 126, 128, 0.13)",
    },
  },
  {
    id: "nordic-slate",
    label: "Nordic Slate",
    note: "Calm arctic dusk, soft contrast",
    preview: {
      surface: "#2b303b", sidebar: "#232832", bubble: "#373e4d", code: "#222731",
      border: "#3a4252", fg: "#d5dce6", muted: "#9aa5b6", accent: "#88a8e6",
    },
    vars: {
      "--surface-0": "#2b303b",
      "--surface-1": "#313744",
      "--surface-2": "#383f4e",
      "--surface-3": "#434c5e",
      "--sidebar": "#232832",
      "--fg": "#d5dce6",
      "--fg-muted": "#9aa5b6",
      "--fg-faint": "#8692a6",
      "--border": "#3a4252",
      "--border-strong": "#4c566a",
      "--hover": "rgba(216, 222, 233, 0.05)",
      "--selected": "rgba(216, 222, 233, 0.085)",
      "--accent": "#88a8e6",
      "--accent-hover": "#9eb9ee",
      "--accent-soft": "rgba(136, 168, 230, 0.15)",
      "--accent-fg": "#141d2e",
      "--link": "#9bb8f0",
      "--running": "#88c0d0",
      "--running-soft": "rgba(136, 192, 208, 0.15)",
      "--pulse": "rgba(136, 192, 208, 0.42)",
      "--unread": "#8fbc8f",
      "--seg-track": "#1e222b",
      "--seg-thumb": "#434c5e",
      "--warn": "#ebcb8b",
      "--warn-soft": "rgba(235, 203, 139, 0.14)",
      "--danger": "#df838c",
      "--danger-soft": "rgba(223, 131, 140, 0.14)",
      "--user-bubble": "#373e4d",
      "--code-bg": "#222731",
      "--hl-keyword": "#b48ead",
      "--hl-string": "#a3be8c",
      "--hl-number": "#d08770",
      "--hl-comment": "#7b88a1",
      "--hl-function": "#88c0d0",
      "--hl-type": "#ebcb8b",
      "--hl-variable": "#81a1c1",
      "--hl-tag": "#81a1c1",
      "--hl-attr": "#8fbcbb",
      "--hl-meta": "#8fbcbb",
      "--hl-add": "#a3be8c",
      "--hl-add-bg": "rgba(163, 190, 140, 0.13)",
      "--hl-del": "#bf616a",
      "--hl-del-bg": "rgba(191, 97, 106, 0.14)",
    },
  },
  {
    id: "catppuccin-frappe",
    label: "Catppuccin Frappé",
    note: "Soft muted indigo, community favourite",
    preview: {
      surface: "#2c3040", sidebar: "#242735", bubble: "#383e54", code: "#222634",
      border: "#3e445b", fg: "#ccd5f5", muted: "#9ca4c2", accent: "#8caaee",
    },
    vars: {
      "--surface-0": "#2c3040",
      "--surface-1": "#33384b",
      "--surface-2": "#3b4156",
      "--surface-3": "#474e66",
      "--sidebar": "#242735",
      "--fg": "#ccd5f5",
      "--fg-muted": "#9ca4c2",
      "--fg-faint": "#8991ae",
      "--border": "#3e445b",
      "--border-strong": "#515873",
      "--hover": "rgba(204, 213, 245, 0.05)",
      "--selected": "rgba(204, 213, 245, 0.085)",
      "--accent": "#8caaee",
      "--accent-hover": "#a3bcf2",
      "--accent-soft": "rgba(140, 170, 238, 0.15)",
      "--accent-fg": "#181e30",
      "--link": "#99d1db",
      "--running": "#8caaee",
      "--running-soft": "rgba(140, 170, 238, 0.15)",
      "--pulse": "rgba(140, 170, 238, 0.42)",
      "--unread": "#a6d189",
      "--seg-track": "#202330",
      "--seg-thumb": "#474e66",
      "--warn": "#e5c890",
      "--warn-soft": "rgba(229, 200, 144, 0.14)",
      "--danger": "#e78284",
      "--danger-soft": "rgba(231, 130, 132, 0.14)",
      "--user-bubble": "#383e54",
      "--code-bg": "#222634",
      "--hl-keyword": "#ca9ee6",
      "--hl-string": "#a6d189",
      "--hl-number": "#ef9f76",
      "--hl-comment": "#838ba7",
      "--hl-function": "#8caaee",
      "--hl-type": "#e5c890",
      "--hl-variable": "#ea999c",
      "--hl-tag": "#e78284",
      "--hl-attr": "#ef9f76",
      "--hl-meta": "#81c8be",
      "--hl-add": "#a6d189",
      "--hl-add-bg": "rgba(166, 209, 137, 0.13)",
      "--hl-del": "#e78284",
      "--hl-del-bg": "rgba(231, 130, 132, 0.13)",
    },
  },
  {
    id: "graphite",
    label: "Graphite",
    note: "Near-black monochrome, like Paseo",
    preview: {
      surface: "#18191c", sidebar: "#141517", bubble: "#27282d", code: "#141517",
      border: "#2a2b30", fg: "#e4e4e7", muted: "#a1a1aa", accent: "#e4e4e7",
    },
    vars: {
      "--surface-0": "#18191c",
      "--surface-1": "#1d1e22",
      "--surface-2": "#232429",
      "--surface-3": "#2d2e34",
      "--sidebar": "#141517",
      "--fg": "#e4e4e7",
      "--fg-muted": "#a1a1aa",
      "--fg-faint": "#8e8e98",
      "--border": "#2a2b30",
      "--border-strong": "#3a3b42",
      "--accent": "#e4e4e7",
      "--accent-hover": "#ffffff",
      "--accent-soft": "rgba(255, 255, 255, 0.08)",
      "--accent-fg": "#18191c",
      "--link": "#8ab4f8",
      "--unread": "#4ade80",
      "--user-bubble": "#27282d",
      "--code-bg": "#141517",
      "--seg-track": "#141517",
      "--seg-thumb": "#2d2e34",
    },
  },
];

const LIGHT_KEY = "litepaseo-light-theme";
const DARK_KEY = "litepaseo-dark-theme";

const readLightTheme = (): LightThemeId => {
  const stored = safeGetItem(LIGHT_KEY);
  return LIGHT_THEMES.some((t) => t.id === stored) ? (stored as LightThemeId) : "warm-paper";
};

const readDarkTheme = (): DarkThemeId => {
  const stored = safeGetItem(DARK_KEY);
  return DARK_THEMES.some((t) => t.id === stored) ? (stored as DarkThemeId) : "one-dark";
};

export const lightTheme = ref<LightThemeId>(readLightTheme());
export const darkTheme = ref<DarkThemeId>(readDarkTheme());
export const activeThemeId = computed<LightThemeId | DarkThemeId>(() =>
  isDark.value ? darkTheme.value : lightTheme.value,
);

let applied: string[] = [];
let lastPainted = "";

/** The browser and PWA chrome (status bar, title bar) match the sidebar of the theme in use. */
function syncThemeColor() {
  const color = getComputedStyle(document.documentElement).getPropertyValue("--sidebar").trim();
  if (!color) return;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => (meta.content = color));
}

/** Applies the active preset's CSS variables inline on <html>: no extra stylesheet, one write per change. */
function paint() {
  const dark = isDark.value;
  const preset = dark
    ? (DARK_THEMES.find((t) => t.id === darkTheme.value) ?? DARK_THEMES[0])
    : (LIGHT_THEMES.find((t) => t.id === lightTheme.value) ?? LIGHT_THEMES[0]);
  const key = `${dark ? "dark" : "light"}:${preset.id}`;
  if (key === lastPainted) return;
  lastPainted = key;
  const root = document.documentElement.style;
  for (const name of applied) root.removeProperty(name);
  for (const [name, value] of Object.entries(preset.vars)) root.setProperty(name, value);
  applied = Object.keys(preset.vars);
  document.documentElement.dataset.themePreset = preset.id;
  syncThemeColor();
}

export function applyTheme(choice: ThemeChoice = theme.value) {
  theme.value = choice;
  if (choice === "system") {
    delete document.documentElement.dataset.theme;
    safeRemoveItem(KEY);
  } else {
    document.documentElement.dataset.theme = choice;
    safeSetItem(KEY, choice);
  }
  paint();
}

export function applyLightTheme(id: LightThemeId) {
  lightTheme.value = id;
  safeSetItem(LIGHT_KEY, id);
  if (theme.value === "dark") applyTheme("light");
  else if (!isDark.value) paint();
}

export function applyDarkTheme(id: DarkThemeId) {
  darkTheme.value = id;
  safeSetItem(DARK_KEY, id);
  if (theme.value === "light") applyTheme("dark");
  else if (isDark.value) paint();
}

const ORDER: ThemeChoice[] = ["system", "light", "dark"];
export function cycleTheme() {
  applyTheme(ORDER[(ORDER.indexOf(theme.value) + 1) % ORDER.length]);
}

watch(isDark, paint);
