export interface SelectableModel { id: string; label: string; legacy?: boolean }

/** Preferences lead; every other model remains reachable, including the current selection. */
export function modelSelection<T extends SelectableModel>(models: T[], shownModels?: string[], currentModelId?: string | null) {
  const preferred = shownModels?.length
    ? shownModels.flatMap((id) => models.find((m) => m.id === id) ?? [])
    : models.filter((m) => !m.legacy);
  const remaining = models.filter((m) => !preferred.some((p) => p.id === m.id));
  return {
    preferred,
    more: remaining.filter((m) => !m.legacy),
    legacy: remaining.filter((m) => m.legacy),
    missingCurrent: currentModelId && !models.some((m) => m.id === currentModelId) ? currentModelId : null,
  };
}

/** Search ignores collapsed sections and provider filters, without reordering preferences. */
export function searchModels<T extends SelectableModel, P extends { id: string; label: string; models: T[]; shownModels?: string[] }>(providers: P[], query: string) {
  const needle = query.trim().toLowerCase();
  return providers.flatMap(provider => {
    const groups = modelSelection(provider.models, provider.shownModels);
    return [...groups.preferred, ...groups.more, ...groups.legacy]
      .filter(model => `${provider.id} ${provider.label} ${model.id} ${model.label}`.toLowerCase().includes(needle))
      .map(model => ({ provider, model }));
  });
}
