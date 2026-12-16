import type { TimelineItem } from "../shared/wire.ts";
import { providerData } from "./timeline-display.ts";

const list = (v: unknown): any[] => Array.isArray(v) ? v : [];
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";

export function questionHistory(item: TimelineItem) {
  const detail = providerData(item.detail);
  const meta = providerData(item.metadata);
  const input = providerData(detail.input);
  const output = providerData(detail.output);
  const answers = meta.answers ?? input.answers ?? output.answers;
  const lookup = (key: unknown) => answers && typeof answers === "object" &&
    (typeof key === "string" || typeof key === "number") && Object.hasOwn(answers, key) ? answers[key] : undefined;
  const result = meta.questionResult ?? output;
  let questions = list(meta.questions ?? input.questions);
  if (!questions.length && item.name === "request_user_input_async") {
    const blocks = text(detail.text).replaceAll("\r", "").split("\n\n");
    const dismissed = blocks.at(-1) === "Dismissed";
    if (dismissed) blocks.pop();
    questions = blocks.map(block => {
      const lines = block.split("\n");
      const last = lines.length > 1 ? lines.pop() : "";
      return { question: lines.join("\n"), options: dismissed ? last?.split(", ") : [], answer: dismissed ? "" : last };
    });
  }
  const lines = new Map<string, string>();
  for (const match of text(detail.output).matchAll(/^A(\d+): (.+)$/gm)) lines.set(match[1], match[2]);
  return questions.flatMap((q, i) => {
    const prompt = text(q?.question ?? q?.title ?? q?.prompt);
    if (!prompt) return [];
    const options = list(q.options).map(o => ({ id: text(o?.id), label: text(o?.label ?? o?.text ?? o), description: text(o?.description) })).filter(o => o.label);
    const row = list(result.results ?? result.answers).find(r => r?.question === prompt)
      ?? (result.question === prompt || questions.length === 1 ? result : {});
    const answer = lookup(q.id) ?? lookup(prompt) ?? lookup(q.header) ?? lookup(i) ?? q.answer ?? q.selected ?? q.selectedOptions ?? q.selected_option_ids ?? q.selectedOptionIds
      ?? lines.get(String(i + 1));
    const raw = answer?.answers ?? answer?.selectedOptions ?? answer?.selected ?? row.selectedOptions ?? row.selected ?? answer;
    let values = (Array.isArray(raw) ? raw : [raw]).map(text).filter(Boolean);
    if (values.length === 1 && !options.some(o => o.label === values[0])) {
      const parts = values[0].split(", ");
      if (parts.every(p => options.some(o => o.label === p))) values = parts;
    }
    const selected = options.map(o => ({ ...o, selected: values.includes(o.label) || values.includes(o.id) }));
    const custom = values.filter(v => !options.some(o => o.id === v || o.label === v));
    custom.push(text(q.write_in_response ?? q.writeInResponse ?? q.customInput ?? answer?.customInput ?? answer?.answer ?? row.customInput ?? row.answer));
    return [{ header: text(q.header), prompt, options: selected, custom: [...new Set(custom.filter(Boolean))].join(", ") }];
  });
}
