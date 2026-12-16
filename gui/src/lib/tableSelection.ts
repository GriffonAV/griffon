export function isTableValueSelected(selected: unknown, transmitted: unknown[]): boolean {
  if (!Array.isArray(selected)) return false;
  return selected.includes(String(transmitted)) || selected.some(
    (value) => JSON.stringify(value) === JSON.stringify(transmitted),
  );
}
