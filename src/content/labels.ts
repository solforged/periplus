/**
 * Prefix-free hint labels: no label is a prefix of another, so typing a full label always
 * selects exactly one target. Expands the shortest label into children until there are enough
 * leaves, then reverses each label so consecutive targets differ in their first character.
 */
export function hintLabels(count: number, chars: string): string[] {
  if (count <= 0) return [];
  const labels = [""];
  let offset = 0;
  while (labels.length - offset < count || labels.length === 1) {
    const label = labels[offset++]!;
    for (const ch of chars) labels.push(ch + label);
  }
  return labels
    .slice(offset, offset + count)
    .sort()
    .map((label) => [...label].reverse().join(""));
}
