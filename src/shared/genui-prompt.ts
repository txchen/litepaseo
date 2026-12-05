/** Prompt instructions and `/ui` slash-command helpers for LitePaseo's self-contained sandboxed GenUI. */

export const GENUI_PROMPT_MARKER = "<!-- litepaseo:genui:v1 -->";

export const GENUI_SYSTEM_PROMPT = `${GENUI_PROMPT_MARKER}
When an interactive visual (calculator, parameter tuner, clickable architecture/state diagram, or data explorer) helps clearly more than prose or tables, output a top-level fenced block:
\`\`\`app title="Concise title"
<!-- self-contained HTML, CSS, inline SVG/Canvas, and vanilla JS -->
\`\`\`
Constraints for \`app\` blocks:
- Keep ordinary explanations, code changes, and static tables in standard Markdown.
- Offline sandbox (\`connect-src 'none'\`): never load external scripts, CDNs, fonts, images, or storage; inline everything.
- Use injected host CSS variables (\`--surface-0\`, \`--surface-1\`, \`--surface-2\`, \`--fg\`, \`--fg-muted\`, \`--border\`, \`--accent\`, \`--accent-fg\`, \`--warn\`, \`--danger\`, \`--font\`, \`--mono\`) for automatic light/dark theming; let content size naturally (never \`100vh\`).
- Optional host bridge \`window.litepaseo\`: \`litepaseo.draft(text)\` fills the chat box; \`litepaseo.send(text)\` proposes sending a follow-up message.`;

const GENUI_SPEC_NOTICE = `<system-notice kind="ui-spec" title="Interactive UI enabled">\n${GENUI_SYSTEM_PROMPT}\n</system-notice>`;
const GENUI_HINT_NOTICE = `<system-notice kind="ui-hint" title="Interactive UI">\nUse a top-level \`\`\`app title="..." block for the interactive view (self-contained HTML/CSS/SVG/JS, offline sandbox, host CSS variables, optional \`window.litepaseo.draft\`/\`send\`).\n</system-notice>`;

/** Appends the GenUI system prompt once when enabled, without duplicating if already present. */
export function withGenUiSystemPrompt(base: string | undefined, enabled?: boolean): string | undefined {
  const trimmed = base?.trim() ?? "";
  if (!enabled) return trimmed || undefined;
  if (trimmed.includes(GENUI_PROMPT_MARKER)) return trimmed;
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
