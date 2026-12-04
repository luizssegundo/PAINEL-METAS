import type { XmenuClosedSale } from "@/lib/xmenu/client";
import { formatCurrency } from "@/lib/format";

/** Items launched more than this many days away from the register's cash date are reported. */
const MAX_ITEM_DAY_DISTANCE = 1;

function num(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function dayNumber(iso: string | null | undefined): number | null {
  const m = iso?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000 : null;
}

export type SanitizeResult = {
  sales: XmenuClosedSale[];
  /** Human-readable notes for the import log; empty when nothing odd was found. */
  lines: string[];
};

/**
 * The XMenu API sometimes returns the same item line (same itemGuid) inside more than one sale,
 * inflating quantities — e.g. Midway 24/11/2026: R$ 24.715,63 in items against R$ 13.694,82 in
 * the portal's report 113. A real item line has a unique guid, so repeats are dropped (the first
 * occurrence stays) and the sale's itemsGross is recomputed from what is left.
 * Items launched far from the register's cash date are only reported, to learn more about the bug.
 */
export function dropRepeatedItems(sales: XmenuClosedSale[]): SanitizeResult {
  const seen = new Set<string>();
  let repeatedCount = 0;
  let repeatedValue = 0;
  let offDateCount = 0;
  let offDateValue = 0;
  const affectedDays = new Set<string>();

  const cleaned = sales.map((sale) => {
    const items = sale.items;
    if (!items?.length) return sale;
    const cashDay = dayNumber(sale.register?.cashDate);

    const kept = items.filter((item) => {
      const value = num(item.lineTotal) + num(item.additionsTotal);
      const soldDay = dayNumber(item.soldAt);
      if (cashDay !== null && soldDay !== null && Math.abs(soldDay - cashDay) > MAX_ITEM_DAY_DISTANCE) {
        offDateCount++;
        offDateValue += value;
      }
      const guid = item.itemGuid?.trim().toUpperCase();
      if (!guid) return true;
      if (seen.has(guid)) {
        repeatedCount++;
        repeatedValue += value;
        const day = sale.register?.cashDate?.slice(0, 10);
        if (day) affectedDays.add(day);
        return false;
      }
      seen.add(guid);
      return true;
    });

    if (kept.length === items.length) return sale;
    return {
      ...sale,
      items: kept,
      totals: {
        ...sale.totals,
        itemsGross: Math.round(kept.reduce((acc, i) => acc + num(i.lineTotal) + num(i.additionsTotal), 0) * 100) / 100,
      },
    };
  });

  const lines: string[] = [];
  if (repeatedCount > 0) {
    const days = [...affectedDays].sort().map((d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`).join(", ");
    lines.push(
      `O Xmenu repetiu ${repeatedCount} item(ns) em mais de uma venda (${formatCurrency(repeatedValue)}${days ? `, dias ${days}` : ""}) — as repetições foram ignoradas.`,
    );
  }
  if (offDateCount > 0) {
    lines.push(
      `Diagnóstico: ${offDateCount} item(ns) lançados a mais de ${MAX_ITEM_DAY_DISTANCE} dia(s) da data do caixa (${formatCurrency(offDateValue)}). Mantidos na contagem.`,
    );
  }
  return { sales: cleaned, lines };
}
