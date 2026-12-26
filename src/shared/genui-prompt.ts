/** Prompt instructions and `/ui` slash-command helpers for LitePaseo's self-contained sandboxed GenUI. */

export const GENUI_PROMPT_MARKER = "<!-- litepaseo:genui:v2 -->";

const OFFLINE_RULE = "Offline sandbox (`connect-src 'none'`): no external resources, CDNs or storage.";
const IMAGE_RULE = 'For up to 16 local images use complete quoted literals: <img src="lp-image:///abs/a.png"> or JS img.src = "lp-image://relative/b.jpg" (agent cwd). Never inline base64 raster images (data:image/...;base64,...) in app blocks.';

export const GENUI_SYSTEM_PROMPT = `${GENUI_PROMPT_MARKER}
When an interactive visual (calculator, tuner, diagram, data explorer) is clearer than prose or tables, use a top-level fence:
\`\`\`app title="Concise title"
<!-- HTML, inline CSS, SVG/Canvas and vanilla JS -->
\`\`\`
- Keep explanations, code changes and static tables in Markdown.
- ${OFFLINE_RULE}
- ${IMAGE_RULE}
- Theme via host CSS variables (--surface-0, --surface-1, --surface-2, --fg, --fg-muted, --border, --accent, --accent-fg, --warn, --danger, --font, --mono). Size naturally, never 100vh.
- Optional window.litepaseo.draft(text) fills chat; litepaseo.send(text) proposes a follow-up.`;

const GENUI_SPEC_NOTICE = `<system-notice kind="ui-spec" title="Interactive UI enabled">\n${GENUI_SYSTEM_PROMPT}\n</system-notice>`;
const GENUI_HINT_NOTICE = `<system-notice kind="ui-hint" title="Interactive UI">\nUse a top-level \`\`\`app title="..." block for the interactive view (self-contained HTML/CSS/SVG/JS, offline sandbox, host CSS variables, optional \`window.litepaseo.draft\`/\`send\`). ${IMAGE_RULE}\n</system-notice>`;

/** Appends the GenUI system prompt once when enabled, without duplicating if already present. */
export function withGenUiSystemPrompt(base: string | undefined, enabled?: boolean): string | undefined {
  const trimmed = base?.trim() ?? "";
  if (!enabled) return trimmed || undefined;
  if (trimmed.includes(GENUI_PROMPT_MARKER)) return trimmed;
  // Upgrade a saved v1 prompt without duplicating its instructions or changing surrounding text.
  const oldMarker = "<!-- litepaseo:genui:v1 -->";
  const oldRule = "Offline sandbox (`connect-src 'none'`): never load external scripts, CDNs, fonts, images, or storage; inline everything.";
  if (trimmed.includes(oldMarker) && trimmed.includes(oldRule)) {
    return trimmed.replace(oldMarker, GENUI_PROMPT_MARKER).replace(oldRule, `${OFFLINE_RULE}\n- ${IMAGE_RULE}`);
  }
  return trimmed ? `${trimmed}\n\n${GENUI_SYSTEM_PROMPT}` : GENUI_SYSTEM_PROMPT;
}

const UI_SLASH = /^\/ui(?:\s+([\s\S]*))?$/;

/**
 * Expands a `/ui <request>` composer prompt into `<user text>\n\n<system-notice ...>`.
 * Keeping user text first preserves clean auto-titles and ChatOutline previews while
 * `splitUserSystemEnvelopes` folds the trailing protocol notice.
 */
export function expandGenUiSlashPrompt(input: string, alreadyInstructed = false): { expanded: boolean; text: string } {
  const match = UI_SLASH.exec(input.trim());
  if (!match) return { expanded: false, text: input };
  const body = (match[1] ?? "").trim() || "Create an interactive view for our current discussion.";
  const notice = alreadyInstructed ? GENUI_HINT_NOTICE : GENUI_SPEC_NOTICE;
  return { expanded: true, text: `${body}\n\n${notice}` };
}

const ENVELOPE_TAG = /(^|\n)( {0,3})(<(?:system-notice|task-notification|irc|paseo-system)(?=[\s>]))/gi;

/** Normalizes text sent from a sandboxed frame so it cannot forge host system-notice envelopes. */
export function sanitizeBridgeText(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : String(raw ?? "")).trim();
  if (!text) return "";
  return text.slice(0, 8000).replace(ENVELOPE_TAG, "$1$2\\$3");
}
