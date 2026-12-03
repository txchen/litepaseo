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
