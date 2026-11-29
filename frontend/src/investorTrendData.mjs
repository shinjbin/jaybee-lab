export function cumulativeFlow(history, field) {
  let total = 0;
  const byDate = new Map();
  for (const row of history) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date || '')) continue;
    const raw = row[field];
    if (raw === null || raw === undefined || raw === '' || !Number.isFinite(Number(raw))) continue;
    byDate.set(row.date, Number(raw));
  }
  return [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([time, value]) => ({ time, value: total += value }));
}
