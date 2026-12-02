/** Only explicit reader choices are retained; preference defaults can still change live. */
export class DisclosureStore {
  private readonly entries = new Map<string, boolean>();
  private readonly limit: number;
  constructor(limit = 500) { this.limit = limit; }

  get size() { return this.entries.size; }

  get(key: string) {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  set(key: string, open: boolean) {
    this.entries.delete(key);
    this.entries.set(key, open);
    if (this.entries.size > this.limit) this.entries.delete(this.entries.keys().next().value!);
  }
}

export const disclosures = new DisclosureStore();
