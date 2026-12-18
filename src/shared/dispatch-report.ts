import { markdownLines } from "./markdown-lines.ts";

const LOCAL_IMAGE_LINE = /^[ \t]*!\[[^\]]*\]\(file:\/\/[^\s)]+\)[ \t]*$/;
const TRUNCATED_IMAGE_BEFORE = /^[ \t]*!\[[^\]]*\]\(file:\/\/[^\s)]*$/;
const TRUNCATED_IMAGE_AFTER =
  /^[ \t]*(?!https?:\/\/)(?:file:\/\/[^\s[\]()]*\/|(?:[^\s[\]()]*\/)?)paseo-attachments(?:-[A-Za-z0-9_-]{1,32})?\/[a-f0-9]{1,64}\.(?:png|jpe?g|gif|webp|avif|bmp)\)[ \t]*$/i;
const TRUNCATION_NOTICE = "… [truncated] …";

export interface StripAttachmentOptions {
  /** Also remove historical `paseo-attachments` fragments cut across `… [truncated] …`. */
  stripTruncatedFragments?: boolean;
}

/**
 * Strips daemon-injected `![Image](file://...)` attachment lines outside fenced code blocks.
 * Leaves untouched reports byte-for-byte identical, and only collapses blank lines adjacent to
 * removed attachment lines so fenced code and unrelated indentation/spacing are preserved.
 */
export function stripLocalAttachmentImages(
  source: string,
  options?: StripAttachmentOptions,
): { text: string; omitted: number } {
  const lines = markdownLines(source);
  const stripFragments = !!options?.stripTruncatedFragments;
  const removed = new Set<number>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.fenced) continue;
    if (LOCAL_IMAGE_LINE.test(line.text)) {
      removed.add(i);
      continue;
    }
    if (!stripFragments) continue;
    if (
      i + 1 < lines.length
      && !lines[i + 1].fenced
      && lines[i + 1].text.trim() === TRUNCATION_NOTICE
      && TRUNCATED_IMAGE_BEFORE.test(line.text)
    ) {
      removed.add(i);
      continue;
    }
    if (
      i > 0
      && !lines[i - 1].fenced
      && lines[i - 1].text.trim() === TRUNCATION_NOTICE
      && TRUNCATED_IMAGE_AFTER.test(line.text)
    ) {
      removed.add(i);
    }
  }

  if (!removed.size) return { text: source, omitted: 0 };

  const out: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const isGap = (idx: number) => removed.has(idx) || (!lines[idx].fenced && lines[idx].text.trim() === "");
    if (!isGap(i)) {
      out.push(source.slice(lines[i].start, lines[i].end));
      i++;
      continue;
    }
    let j = i;
    let hasRemoved = false;
    let firstBlank = -1;
    while (j < lines.length && isGap(j)) {
      if (removed.has(j)) hasRemoved = true;
      else if (firstBlank < 0) firstBlank = j;
      j++;
    }
    if (!hasRemoved) {
      // Untouched blank-line run: preserve exact original slices and line endings.
      out.push(source.slice(lines[i].start, lines[j - 1].end));
    } else if (out.length > 0 && j < lines.length && firstBlank >= 0) {
      // Collapse blank padding left behind between two kept blocks to one blank line.
      out.push(source.slice(lines[firstBlank].start, lines[firstBlank].end));
    }
    i = j;
  }

  let result = out.join("");
  if (result && !source.endsWith("\n") && !source.endsWith("\r")) {
    result = result.replace(/\r?\n$/, "");
  }
  return { text: result, omitted: removed.size };
}
