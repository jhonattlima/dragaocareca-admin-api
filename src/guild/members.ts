import type { DatabaseSync } from "node:sqlite";

/** Calendar-day arithmetic preserves the existing inclusive-period/overlap semantics. */
export function supportMonths(
  periods: { start_date: string; end_date: string | null }[],
  today: string,
): number {
  const parse = (text: string) => Date.parse(text.slice(0, 10) + "T00:00:00Z");
  const ranges = periods
    .map((p) => [
      parse(p.start_date),
      parse(
        p.end_date && p.end_date.slice(0, 10) < today ? p.end_date : today,
      ) + 86400000,
    ])
    .filter(
      (r) => Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[0]! < r[1]!,
    )
    .sort((a, b) => a[0]! - b[0]!);
  const merged: number[][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0]! <= last[1]!) last[1] = Math.max(last[1]!, range[1]!);
    else merged.push(range.slice());
  }
  let whole = 0,
    days = 0;
  for (const range of merged) {
    const start = new Date(range[0]!),
      end = new Date(range[1]!);
    let months =
      (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
      end.getUTCMonth() -
      start.getUTCMonth();
    const anchor = (n: number) => {
      const d = new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1),
      );
      d.setUTCDate(
        Math.min(
          start.getUTCDate(),
          new Date(
            Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
          ).getUTCDate(),
        ),
      );
      return +d;
    };
    if (anchor(months) > range[1]!) months--;
    whole += months;
    days += (range[1]! - anchor(months)) / 86400000;
  }
  return whole + Math.floor(days / 30);
}
const todayInBrasilia = () => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return ["year", "month", "day"]
    .map((type) => parts.find((p) => p.type === type)!.value)
    .join("-");
};
export function publicFileUrl(id: unknown, fallback: unknown): string | null {
  if (typeof id === "string" && id)
    return "/v1/guild/public/files/" + encodeURIComponent(id);
  if (typeof fallback === "string" && fallback) {
    if (
      /^\/guild\/(?:portraits|achievements)\/[a-zA-Z0-9_.-]+\.(?:webp|png|jpe?g)$/.test(
        fallback,
      )
    )
      return fallback;
    try {
      const u = new URL(fallback);
      if (
        ["http:", "https:"].includes(u.protocol) &&
        !u.username &&
        !u.password
      )
        return u.href;
    } catch {}
  }
  return null;
}
export function listPublicGuildMembers(
  db: DatabaseSync,
  limit: number,
  offset: number,
) {
  const members = db
    .prepare(
      `SELECT id,display_name,slug,character_name,role,is_host,avatar_file_id,avatar_url,support_months_prior
    FROM guild_members WHERE status='active' AND role IN ('admin','guilder','teleouvinte') ORDER BY display_name,id LIMIT ? OFFSET ?`,
    )
    .all(limit, offset);
  if (!members.length) return [];
  const periods = db
    .prepare(
      `SELECT member_id,start_date,end_date FROM guild_support_periods WHERE member_id IN (${members.map(() => "?").join(",")})`,
    )
    .all(...members.map((m) => m.id!));
  const today = todayInBrasilia();
  return members.map((m) => ({
    id: m.id,
    display_name: m.display_name,
    slug: m.slug,
    character_name: m.character_name,
    role_name:
      m.role === "admin"
        ? "Equipe"
        : m.role === "guilder"
          ? "Guilder"
          : "Teleouvinte",
    is_host: Boolean(m.is_host),
    avatar_url: publicFileUrl(m.avatar_file_id, m.avatar_url),
    support_months:
      Number(m.support_months_prior) +
      supportMonths(
        periods
          .filter((p) => p.member_id === m.id)
          .map((p) => ({
            start_date: String(p.start_date),
            end_date: p.end_date ? String(p.end_date) : null,
          })),
        today,
      ),
  }));
}
