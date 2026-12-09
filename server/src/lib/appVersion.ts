/** "0.1.4" older than "0.1.5"? Compares the dotted numbers; anything after them ("-beta") is ignored. */
export function olderThan(version: string, minimum: string): boolean {
  const parts = (v: string) => (v.match(/^\s*v?(\d+(?:\.\d+)*)/)?.[1] ?? '0').split('.').map(Number);
  const a = parts(version);
  const b = parts(minimum);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}
