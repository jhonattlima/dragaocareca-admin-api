// Calendar days follow the same Brasília clock as the daily games.
const DAY = 86400000;
const day = (now) =>
  new Date((now === undefined ? Date.now() : now) - 3 * 3600000)
    .toISOString()
    .slice(0, 10);
const valid = (value) =>
  /^\d{4}-\d{2}-\d{2}$/.test(value || "") &&
  Number.isFinite(Date.parse(value + "T00:00:00Z")) &&
  new Date(value + "T00:00:00Z").toISOString().slice(0, 10) === value;
const shift = (value, days) =>
  new Date(Date.parse(value + "T00:00:00Z") + days * DAY)
    .toISOString()
    .slice(0, 10);
function period(mode, start, end, now) {
  const today = day(now);
  if (mode === "all") {
    start = "1970-01-01";
    end = today;
  } else if (mode === "custom") {
    if (!valid(start) || !valid(end) || start > end)
      throw new Error("Escolha um intervalo de datas válido.");
  } else if (mode === "month") {
    start = today.slice(0, 7) + "-01";
    const at = new Date(start + "T00:00:00Z");
    end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0))
      .toISOString()
      .slice(0, 10);
  } else if (mode === "year") {
    start = today.slice(0, 4) + "-01-01";
    end = today.slice(0, 4) + "-12-31";
  } else {
    mode = "week";
    start = shift(today, -new Date(today + "T00:00:00Z").getUTCDay());
    end = shift(start, 6);
  }
  return {
    mode,
    start,
    end,
    from: start + " 03:00:00.000Z",
    until: shift(end, 1) + " 03:00:00.000Z",
  };
}
// Union of supporting days within the interval. Undated prior credit is deliberately excluded.
function supportDays(rows, range, now) {
  const cap = shift(day(now), 1);
  const spans = rows
    .map((row) => [
      row.start_date > range.start ? row.start_date : range.start,
      [
        row.end_date ? shift(row.end_date, 1) : cap,
        shift(range.end, 1),
        cap,
      ].sort()[0],
    ])
    .filter(([a, b]) => valid(a) && valid(b) && a < b)
    .sort((a, b) => a[0].localeCompare(b[0]));
  const merged = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1])
      last[1] = last[1] > span[1] ? last[1] : span[1];
    else merged.push(span.slice());
  }
  return merged.reduce(
    (sum, [a, b]) =>
      sum + (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY,
    0,
  );
}
module.exports = { period, supportDays, day };
