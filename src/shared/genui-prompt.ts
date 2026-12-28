/** Prompt instructions and `/ui` slash-command helpers for LitePaseo's self-contained sandboxed GenUI. */

export const GENUI_PROMPT_MARKER = "<!-- litepaseo:genui:v3 -->";

const ROUTING = 'Markdown for prose, static tables and simple images. For UI prefer top-level ```app template="NAME" title="..." fences (optional title, JSON only):';
const IMAGE_RULE = 'Up to 16 local raster images: literal "lp-image:///abs/a.png" or "lp-image://relative/b.jpg" (agent cwd), even in JS. Never inline base64 raster images.';
const CUSTOM = 'Only for custom interactions: ```app without template, offline HTML/inline CSS/SVG/vanilla JS (no network or storage). Native controls, .card .row .grid .pill .primary .muted pre-styled.';
export const GENUI_SYSTEM_PROMPT = `${GENUI_PROMPT_MARKER}
${ROUTING}
gallery {items:[{src,label?,caption?,badge?,pixelated?}],mode?:tabs|grid|compare(pair)}
choices {prompt?,subtitle?,mode?:single|multi,options:[{label,id?,summary?,badge?,tags?,pros?,cons?,src?,selected?}],submitLabel?,submitMode?:draft|send}
metrics {kpis?:[{label,value,delta?,tone?,note?}],bars?:[{label,value,max?,display?,tone?}],table?:{columns,rows,sortable?}}
steps {steps:[{title,status:done|active|pending|blocked,summary?,details?,refs?,action?}]}
Any: actions?:[{label,draft OR send (text),tone?}]. Tones ok|warn|danger|neutral. Draft fills chat; send proposes a reply.
${IMAGE_RULE}
${CUSTOM} Use --surface-0, --surface-1, --surface-2, --fg, --fg-muted, --border, --accent, --accent-fg, --warn, --danger, --font, --mono. Natural height. Optional window.litepaseo.draft(text) / litepaseo.send(text).`;

const GENUI_SPEC_NOTICE = `<system-notice kind="ui-spec" title="Interactive UI enabled">\n${GENUI_SYSTEM_PROMPT}\n</system-notice>`;
const GENUI_HINT_NOTICE = `<system-notice kind="ui-hint" title="Interactive UI">
${ROUTING} gallery (items), choices (options), metrics (kpis/bars/table), steps (steps).
${IMAGE_RULE}
${CUSTOM}
</system-notice>`;

// Match only the generated instruction lines, not user text following a saved prompt.
// v1 also existed with the v2 image rule substituted in place.
const LEGACY_PROMPT = /<!-- litepaseo:genui:v[12] -->(?:\r?\nWhen an interactive visual .*(?:\r?\n.*){1,9}?\r?\n- Optional (?:host bridge|window\.litepaseo).*follow-up(?: message)?\.|\r?\n- Offline sandbox .*inline everything\.)?/g;

export function withGenUiSystemPrompt(base: string | undefined, enabled?: boolean): string | undefined {
  const trimmed = base?.trim() ?? "";
  if (!enabled) return trimmed || undefined;
  let present = false;
  const upgraded = trimmed.replace(LEGACY_PROMPT, GENUI_SYSTEM_PROMPT).replaceAll(GENUI_SYSTEM_PROMPT, () => {
    if (present) return "";
    present = true;
    return GENUI_SYSTEM_PROMPT;
  }).trim();
  if (upgraded.includes(GENUI_PROMPT_MARKER)) return upgraded;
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

/** Neither sandbox nor template actions may forge host system-notice envelopes. */
export function sanitizeBridgeText(raw: unknown): string {
  const text = (typeof raw === "string" ? raw : String(raw ?? "")).trim();
  if (!text) return "";
  return text.slice(0, 8000).replace(ENVELOPE_TAG, "$1$2\\$3");
}
