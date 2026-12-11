// Approximate retained payload budget, not a promise about V8 process RSS.
export class BudgetCache extends Map {
  constructor({ maxEntries = 256, maxBytes = 16 * 1024 * 1024, weight = (_key, value) => JSON.stringify(value).length * 2 } = {}) {
    super(); this.maxEntries = maxEntries; this.maxBytes = maxBytes; this.weight = weight; this.bytes = 0; this.weights = new Map();
  }
  get(key) { if (!super.has(key)) return undefined; const value = super.get(key); super.delete(key); super.set(key, value); return value; }
  delete(key) { this.bytes -= this.weights.get(key) || 0; this.weights.delete(key); return super.delete(key); }
  set(key, value) {
    this.delete(key); const bytes = Math.max(1, this.weight(key, value));
    if (bytes > this.maxBytes) return this;
    super.set(key, value); this.weights.set(key, bytes); this.bytes += bytes;
    while (this.size > this.maxEntries || this.bytes > this.maxBytes) this.delete(this.keys().next().value);
    return this;
  }
  clear() { super.clear(); this.weights?.clear(); this.bytes = 0; }
}
