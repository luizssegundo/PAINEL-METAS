import { normalizeName } from "@/lib/import/normalize";
import { classifySubgrupo, isGenericSeller, EXCLUDE_KEYWORDS, type CategoryKey } from "@/lib/import/classify-subgrupo";
import { addProductGroups, type ParsedHierarchicalReport } from "@/lib/import/parse-erp-report-hierarchical";
import type { XmenuCatalog, XmenuClosedSale } from "@/lib/xmenu/client";

export type XmenuReport = ParsedHierarchicalReport & {
  salesCount: number;
  /** Service fee actually charged, per the API. */
  serviceChargeTotal: number;
  /** Sum of payments of every sale (incl. receipts without an invoice). */
  paymentsTotal: number;
  /**
   * Payments of sales with a fiscal document, by type (NFCE, MEI) — the revenue figure. Matches
   * XMenu's "102 - Vendas por emissor fiscal" report to the cent (checked Nov/2026).
   */
  fiscalRevenueByIssuer: Map<string, number>;
  /** Receipts without an invoice (event deposits, advances — no items): not revenue. */
  receiptsWithoutInvoice: { count: number; total: number };
  /** Items + add-ons, without service fee (sanity check against payments). */
  itemsTotal: number;
};

const NO_SELLER = "Sem vendedor";

function num(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function brDate(iso: string): string | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/**
 * Turns XMenu closed-register sales into the same shape the PDF/xlsx parsers produce, so the
 * import pipeline (sellers, revenue, categories, campaigns) runs unchanged on API data.
 * Mirrors the "Atendente → Subgrupo → produto" report: seller = item attendant (falling back to
 * the sale's waiter), category = item subgroup.
 */
export function closedSalesToReport(sales: XmenuClosedSale[], catalog: XmenuCatalog): XmenuReport {
  const sellerCategoryQty = new Map<string, Map<CategoryKey, number>>();
  const sellerProductQty = new Map<string, Map<string, number>>();
  const productGroups = new Map<string, Set<string>>();
  const sellerNames = new Set<string>();
  const genericSellerNames = new Set<string>();
  const unmappedSubgrupos = new Set<string>();
  const dates = new Set<string>();
  const warnings: string[] = [];

  let itemsTotal = 0;
  let rowsRead = 0;
  let salesCount = 0;
  let salesWithoutItems = 0;
  let serviceChargeTotal = 0;
  let paymentsTotal = 0;
  const fiscalRevenueByIssuer = new Map<string, number>();
  const receiptsWithoutInvoice = { count: 0, total: 0 };

  for (const sale of sales) {
    if (sale.header?.cancelled) continue;
    salesCount++;
    if (sale.register?.cashDate) dates.add(sale.register.cashDate.slice(0, 10));

    serviceChargeTotal += num(sale.totals?.serviceCharge);
    paymentsTotal += num(sale.totals?.paymentsTotal);
    const issuer = sale.fiscal && !sale.fiscal.cancelled ? sale.fiscal.documentType?.trim().toUpperCase() : null;
    if (issuer) {
      fiscalRevenueByIssuer.set(issuer, (fiscalRevenueByIssuer.get(issuer) ?? 0) + num(sale.totals?.paymentsTotal));
    } else {
      receiptsWithoutInvoice.count++;
      receiptsWithoutInvoice.total += num(sale.totals?.paymentsTotal);
    }

    const items = sale.items ?? [];
    if (items.length === 0) salesWithoutItems++;

    const itemsGross =
      sale.totals?.itemsGross ?? items.reduce((acc, i) => acc + num(i.lineTotal) + num(i.additionsTotal), 0);
    itemsTotal += num(itemsGross);

    const fallbackSeller = sale.header?.waiterName?.trim() || null;

    // Each item counts once, plus each of its combo components with the component's own
    // subgroup — like the "Listagem" report, where a "Carne de sol à moda" also adds its
    // farofa/pirão/feijão under PORÇÕES.
    const lines = items.flatMap((item) => [
      { item, productName: item.productName, qty: item.quantity, groupName: item.groupName, subgroupName: item.subgroupName },
      ...(item.components ?? []).map((c) => {
        const cat = typeof c.productId === "number" ? catalog.get(c.productId) : undefined;
        return {
          item,
          productName: c.productName,
          qty: c.quantity,
          groupName: cat?.groupName ?? null,
          subgroupName: cat?.subgroupName ?? null,
        };
      }),
    ]);

    for (const line of lines) {
      const { item } = line;
      const productName = line.productName?.trim();
      const qty = num(line.qty);
      if (!productName || qty === 0) continue;
      rowsRead++;

      const seller = item.attendantName?.trim() || fallbackSeller || NO_SELLER;
      if (isGenericSeller(seller)) {
        genericSellerNames.add(seller);
        continue;
      }
      sellerNames.add(seller);

      const subName = line.subgroupName?.trim() ?? "";
      const category = subName ? classifySubgrupo(subName) : null;
      if (category === null && subName && !EXCLUDE_KEYWORDS.some((k) => normalizeName(subName).includes(k))) {
        unmappedSubgrupos.add(subName);
      }

      if (category) {
        if (!sellerCategoryQty.has(seller)) sellerCategoryQty.set(seller, new Map());
        const catMap = sellerCategoryQty.get(seller)!;
        catMap.set(category, (catMap.get(category) ?? 0) + qty);
      }

      if (!sellerProductQty.has(seller)) sellerProductQty.set(seller, new Map());
      const prodMap = sellerProductQty.get(seller)!;
      prodMap.set(productName, (prodMap.get(productName) ?? 0) + qty);
      addProductGroups(productGroups, productName, line.groupName, line.subgroupName);
    }
  }

  if (salesCount > 0 && salesWithoutItems === salesCount) {
    warnings.push(
      "A API do Xmenu devolveu as vendas sem os itens — vendas por categoria e campanha não puderam ser calculadas.",
    );
  }
  if (unmappedSubgrupos.size > 0) {
    warnings.push(
      `Subgrupos do Xmenu sem categoria reconhecida (não contam em "vendas por categoria"): ${[...unmappedSubgrupos].join(", ")}.`,
    );
  }

  const fiscalRevenue = [...fiscalRevenueByIssuer.values()].reduce((a, b) => a + b, 0);

  const foundDates = [...dates]
    .sort()
    .map(brDate)
    .filter((d): d is string => d !== null);

  return {
    headerFound: salesCount > 0,
    rowsRead,
    // Real revenue = what customers paid on invoiced sales (items + service actually charged +
    // delivery − discounts), as in "Vendas por emissor fiscal". No fixed 10% on top.
    totalRevenue: salesCount > 0 ? Math.round(fiscalRevenue * 100) / 100 : null,
    revenueIncludesServiceFee: true,
    sellerCategoryQty,
    sellerProductQty,
    productGroups,
    sellerNames,
    genericSellerNames,
    unmappedSubgrupos,
    warnings,
    foundDates,
    salesCount,
    serviceChargeTotal: Math.round(serviceChargeTotal * 100) / 100,
    paymentsTotal: Math.round(paymentsTotal * 100) / 100,
    fiscalRevenueByIssuer,
    receiptsWithoutInvoice: {
      count: receiptsWithoutInvoice.count,
      total: Math.round(receiptsWithoutInvoice.total * 100) / 100,
    },
    itemsTotal: Math.round(itemsTotal * 100) / 100,
  };
}
