import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/supabase/types";
import type { XmenuCatalog, XmenuClosedSale } from "@/lib/xmenu/client";

type Db = SupabaseClient<Database>;
type TotalsRow = Database["public"]["Tables"]["xmenu_daily_totals"]["Insert"];
type ProductRow = Database["public"]["Tables"]["xmenu_daily_products"]["Insert"];
type SellerProductRow = Database["public"]["Tables"]["xmenu_daily_seller_products"]["Insert"];
type DeliveryRow = Database["public"]["Tables"]["xmenu_daily_delivery"]["Insert"];

const NO_SELLER = "Sem vendedor";
const INSERT_CHUNK = 500;
const DAILY_TABLES = [
  "xmenu_daily_totals",
  "xmenu_daily_products",
  "xmenu_daily_seller_products",
  "xmenu_daily_delivery",
] as const;

function num(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Trims and collapses inner spaces ("CHOPP  HEINEKEN " → "CHOPP HEINEKEN"). */
function cleanName(name: string | null | undefined): string | null {
  const s = name?.replace(/\s+/g, " ").trim();
  return s ? s : null;
}

export type DailyAggregates = {
  totals: TotalsRow[];
  products: ProductRow[];
  sellerProducts: SellerProductRow[];
  delivery: DeliveryRow[];
};

/**
 * Per-day aggregates of closed-register sales: totals, quantity/value per product, quantity per
 * seller and product, and deliveries per origin. Same rules as closedSalesToReport (cancelled
 * sales skipped, combo components counted with their catalog subgroup), but split by cash date.
 * Nothing about the customer is kept.
 */
export function salesToDailyAggregates(
  unitId: string,
  sales: XmenuClosedSale[],
  catalog: XmenuCatalog,
): DailyAggregates {
  const totals = new Map<string, TotalsRow & Required<Pick<TotalsRow,
    "sales_count" | "people" | "fiscal_revenue" | "payments_total" | "service_charge" | "items_total" |
    "receipts_without_invoice_count" | "receipts_without_invoice_total">>>();
  const products = new Map<string, ProductRow & { qty: number; amount: number }>();
  const sellerProducts = new Map<string, SellerProductRow & { qty: number }>();
  const delivery = new Map<string, DeliveryRow & { orders: number; amount: number; delivery_fee: number }>();

  for (const sale of sales) {
    if (sale.header?.cancelled) continue;
    const day = sale.register?.cashDate?.slice(0, 10);
    if (!day) continue;

    let t = totals.get(day);
    if (!t) {
      t = {
        unit_id: unitId,
        sale_date: day,
        sales_count: 0,
        people: 0,
        fiscal_revenue: 0,
        payments_total: 0,
        service_charge: 0,
        items_total: 0,
        receipts_without_invoice_count: 0,
        receipts_without_invoice_total: 0,
      };
      totals.set(day, t);
    }

    const payments = num(sale.totals?.paymentsTotal);
    const items = sale.items ?? [];
    t.sales_count++;
    t.people += num(sale.header?.people);
    t.payments_total += payments;
    t.service_charge += num(sale.totals?.serviceCharge);
    t.items_total += num(
      sale.totals?.itemsGross ?? items.reduce((acc, i) => acc + num(i.lineTotal) + num(i.additionsTotal), 0),
    );
    const invoiced = Boolean(sale.fiscal && !sale.fiscal.cancelled && sale.fiscal.documentType?.trim());
    if (invoiced) {
      t.fiscal_revenue += payments;
    } else {
      t.receipts_without_invoice_count++;
      t.receipts_without_invoice_total += payments;
    }

    const d = sale.delivery;
    if (d?.isDelivery || d?.isPickup) {
      const origin = d.marketplaceOrderId?.trim() ? "ifood" : "telefone";
      const isPickup = Boolean(d.isPickup);
      const key = `${day}|${origin}|${isPickup}`;
      let row = delivery.get(key);
      if (!row) {
        row = { unit_id: unitId, sale_date: day, origin, is_pickup: isPickup, orders: 0, amount: 0, delivery_fee: 0 };
        delivery.set(key, row);
      }
      row.orders++;
      row.amount += payments;
      row.delivery_fee += num(d.fee);
    }

    const fallbackSeller = cleanName(sale.header?.waiterName);
    for (const item of items) {
      const seller = cleanName(item.attendantName) ?? fallbackSeller ?? NO_SELLER;
      const lines = [
        {
          name: item.productName,
          qty: item.quantity,
          amount: num(item.lineTotal) + num(item.additionsTotal),
          fromCombo: false,
          groupName: item.groupName,
          subgroupName: item.subgroupName,
        },
        ...(item.components ?? []).map((c) => {
          const cat = typeof c.productId === "number" ? catalog.get(c.productId) : undefined;
          return {
            name: c.productName,
            qty: c.quantity,
            amount: 0,
            fromCombo: true,
            groupName: cat?.groupName ?? null,
            subgroupName: cat?.subgroupName ?? null,
          };
        }),
      ];

      for (const line of lines) {
        const productName = cleanName(line.name);
        const qty = num(line.qty);
        if (!productName || qty === 0) continue;

        // The same name can exist in two subgroups (Midway: CHOPP HEINEKEN in CERVEJAS and in
        // HAPPY HOUR), so the subgroup is part of the key. "" stands for "no subgroup".
        const subgroupName = cleanName(line.subgroupName) ?? "";
        const pKey = `${day}|${productName}|${line.fromCombo}|${subgroupName}`;
        let p = products.get(pKey);
        if (!p) {
          p = {
            unit_id: unitId,
            sale_date: day,
            product_name: productName,
            from_combo: line.fromCombo,
            group_name: cleanName(line.groupName),
            subgroup_name: subgroupName,
            qty: 0,
            amount: 0,
          };
          products.set(pKey, p);
        }
        p.qty += qty;
        p.amount += line.amount;

        const spKey = `${day}|${seller}|${productName}`;
        let sp = sellerProducts.get(spKey);
        if (!sp) {
          sp = { unit_id: unitId, sale_date: day, seller_name: seller, product_name: productName, qty: 0 };
          sellerProducts.set(spKey, sp);
        }
        sp.qty += qty;
      }
    }
  }

  return {
    totals: [...totals.values()].map((t) => ({
      ...t,
      fiscal_revenue: round2(t.fiscal_revenue),
      payments_total: round2(t.payments_total),
      service_charge: round2(t.service_charge),
      items_total: round2(t.items_total),
      receipts_without_invoice_total: round2(t.receipts_without_invoice_total),
    })),
    products: [...products.values()].map((p) => ({ ...p, qty: round3(p.qty), amount: round2(p.amount) })),
    sellerProducts: [...sellerProducts.values()].map((sp) => ({ ...sp, qty: round3(sp.qty) })),
    delivery: [...delivery.values()].map((r) => ({
      ...r,
      amount: round2(r.amount),
      delivery_fee: round2(r.delivery_fee),
    })),
  };
}

async function insertChunks<T extends (typeof DAILY_TABLES)[number]>(
  db: Db,
  table: T,
  rows: Database["public"]["Tables"][T]["Insert"][],
) {
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await db.from(table).insert(rows.slice(i, i + INSERT_CHUNK) as never);
    if (error) throw new Error(`${table}: ${error.message}`);
  }
}

/**
 * Replaces the stored daily aggregates of [firstDay, lastDay] (YYYY-MM-DD, inclusive) with the
 * ones computed from `sales`. Days without sales end up empty, so re-running is safe.
 */
export async function replaceDailyAggregates(
  db: Db,
  unitId: string,
  firstDay: string,
  lastDay: string,
  agg: DailyAggregates,
): Promise<void> {
  for (const table of DAILY_TABLES) {
    const { error } = await db
      .from(table)
      .delete()
      .eq("unit_id", unitId)
      .gte("sale_date", firstDay)
      .lte("sale_date", lastDay);
    if (error) throw new Error(`${table}: ${error.message}`);
  }
  await insertChunks(db, "xmenu_daily_totals", agg.totals);
  await insertChunks(db, "xmenu_daily_products", agg.products);
  await insertChunks(db, "xmenu_daily_seller_products", agg.sellerProducts);
  await insertChunks(db, "xmenu_daily_delivery", agg.delivery);
}
