import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { applyParsedReport, logImport } from "@/lib/import/apply-report";
import { formatCurrency } from "@/lib/format";
import { fetchCatalog, fetchClosedSales, XmenuApiError } from "@/lib/xmenu/client";
import { closedSalesToReport } from "@/lib/xmenu/to-report";
import { replaceDailyAggregates, salesToDailyAggregates } from "@/lib/xmenu/daily";
import { dropRepeatedItems } from "@/lib/xmenu/sanitize";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export const XMENU_IMPORT_LABEL = "Xmenu (API)";

// Brazil has no DST, so a fixed offset gives the local (Natal/Mossoró/João Pessoa) date.
const BRAZIL_OFFSET_MS = 3 * 60 * 60 * 1000;

// Nov/2026 Mossoró: items were 0.91× payments when correct, 1.68× when the API mixed sales.
const MAX_ITEMS_OVER_PAYMENTS = 1.15;

export type XmenuSyncResult = { ok: boolean; lines: string[] };

/**
 * Pulls a unit's month from the XMenu API (closed registers, day 01 → today or month end) and
 * writes it exactly like a report upload would. Always records the outcome in the audit log.
 */
export async function syncUnitMonthFromXmenu({
  unitId,
  storeId,
  refMonth,
  actorId,
}: {
  unitId: string;
  storeId: string;
  refMonth: string;
  actorId: string | null;
}): Promise<XmenuSyncResult> {
  const [year, month] = refMonth.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1, 1));
  const monthEnd = new Date(Date.UTC(year, month, 0));
  const todayLocal = new Date(Date.now() - BRAZIL_OFFSET_MS);
  const today = new Date(Date.UTC(todayLocal.getUTCFullYear(), todayLocal.getUTCMonth(), todayLocal.getUTCDate()));
  const last = monthEnd < today ? monthEnd : today;

  const finish = async (ok: boolean, lines: string[]) => {
    await logImport(actorId, unitId, refMonth, XMENU_IMPORT_LABEL, lines);
    return { ok, lines };
  };

  if (first > today) {
    return finish(false, ["Mês ainda não começou — nada a importar do Xmenu."]);
  }

  let rawSales;
  let catalog;
  try {
    catalog = await fetchCatalog(storeId);
    rawSales = await fetchClosedSales(storeId, first, last);
  } catch (err) {
    const msg = err instanceof XmenuApiError ? err.message : `Falha ao consultar o Xmenu: ${String(err)}`;
    return finish(false, [`${msg} Nenhuma alteração foi feita.`]);
  }
  const { sales, lines: sanitizeLines } = dropRepeatedItems(rawSales);

  const report = closedSalesToReport(sales, catalog);

  if (report.salesCount === 0) {
    return finish(false, [
      "O Xmenu não retornou vendas de caixas fechados neste mês — nenhuma alteração foi feita.",
      ...report.warnings,
    ]);
  }

  const outOfMonth = report.foundDates.find((d) => {
    const [, mm, yyyy] = d.split("/").map(Number);
    return mm !== month || yyyy !== year;
  });
  if (outOfMonth) {
    return finish(false, [
      `O Xmenu devolveu vendas fora do mês (data do caixa ${outOfMonth}) — importação cancelada por segurança. Nenhuma alteração foi feita.`,
    ]);
  }

  // Item revenue can't exceed what customers paid by much (payments = items + service + delivery
  // − discounts). Far above it means the API mixed items between sales again — don't write it.
  if (report.paymentsTotal > 0 && report.itemsTotal > report.paymentsTotal * MAX_ITEMS_OVER_PAYMENTS) {
    return finish(false, [
      `O Xmenu devolveu itens somando ${formatCurrency(report.itemsTotal)}, bem acima do total de pagamentos (${formatCurrency(report.paymentsTotal)}) — importação cancelada por segurança. Nenhuma alteração foi feita.`,
    ]);
  }

  const db = createAdminClient();
  const lines = await applyParsedReport(db, {
    unitId,
    refMonth,
    parsed: report,
    source: "erp",
    externalRef: XMENU_IMPORT_LABEL,
  });

  // Daily aggregates for the weekly report, from the same sales (no extra API calls). A failure
  // here must not undo the month import above, so it only adds a warning line.
  lines.push(...sanitizeLines);
  try {
    const agg = salesToDailyAggregates(unitId, sales, catalog);
    await replaceDailyAggregates(db, unitId, isoDay(first), isoDay(last), agg);
    // Diagnostic only: a day whose items far exceed what was paid may still carry API noise
    // (it can also be legit, e.g. an event paid in advance).
    const oddDays = agg.totals
      .filter((t) => {
        const paid = t.payments_total ?? 0;
        return paid > 0 && (t.items_total ?? 0) > paid * MAX_ITEMS_OVER_PAYMENTS;
      })
      .map((t) => `${t.sale_date.slice(8, 10)}/${t.sale_date.slice(5, 7)}`)
      .sort();
    if (oddDays.length > 0) {
      lines.push(`Diagnóstico: dias com itens bem acima dos pagamentos: ${oddDays.join(", ")}.`);
    }
  } catch (err) {
    lines.push(`Aviso: os totais diários (relatório semanal) não foram gravados — ${String(err)}`);
  }

  const period =
    report.foundDates.length > 0
      ? `${report.foundDates[0]} a ${report.foundDates[report.foundDates.length - 1]}`
      : "sem data de caixa";
  lines.unshift(`${report.salesCount} venda(s) de caixas fechados (${period}).`);
  const byIssuer = [...report.fiscalRevenueByIssuer]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([issuer, value]) => `${issuer} ${formatCurrency(value)}`)
    .join(" + ");
  lines.push(
    `Faturamento = vendas com nota fiscal, como no relatório "Vendas por emissor fiscal" do Xmenu: ${byIssuer || "nenhuma"}.`,
  );
  if (report.receiptsWithoutInvoice.count > 0) {
    lines.push(
      `${report.receiptsWithoutInvoice.count} recebimento(s) sem nota e sem itens (sinais/adiantamentos), somando ${formatCurrency(report.receiptsWithoutInvoice.total)}, ficaram fora do faturamento.`,
    );
  }

  return finish(true, lines);
}
