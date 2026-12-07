import "server-only";
import { createClient } from "@/lib/supabase/server";
import { normalizeName } from "@/lib/import/normalize";

// Weekly sales report, read only from the daily XMenu tables (no API calls). Weeks run Monday →
// Sunday. Row-level security limits every query to the viewer's units.

const DAY_MS = 86_400_000;
const PAGE = 1000; // PostgREST returns at most 1000 rows per request.
export const WEEKDAY_LABELS = ["SEG", "TER", "QUA", "QUI", "SEX", "SÁB", "DOM"];

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function parseDay(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function addDays(iso: string, days: number): string {
  return isoDay(new Date(parseDay(iso).getTime() + days * DAY_MS));
}
/** Monday of the week that contains `iso`. */
export function mondayOf(iso: string): string {
  const dow = (parseDay(iso).getUTCDay() + 6) % 7; // 0 = Monday
  return addDays(iso, -dow);
}
export function shortDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/** Categories compared week over week. Matched on the XMenu subgroup name (accents and case ignored). */
const CATEGORIES: { label: string; match: (subgroup: string) => boolean }[] = [
  { label: "Pratos para 2 Pessoas", match: (s) => s === "pratos p/ dois" || s === "trad tabua (p/2)" },
  { label: "Pratos Individuais", match: (s) => s === "pratos individuais" || s === "trad tabua (ind)" },
  { label: "Tábuas (todas)", match: (s) => s.startsWith("tabua -") },
  { label: "Grill Chef Tábua", match: (s) => s === "grill chef tabua" },
  { label: "Parrilla", match: (s) => s === "parrilla" || s === "classicos da parrilla" },
  { label: "Happy Hour", match: (s) => s === "happy hour" },
  { label: "Pratos Dia a Dia", match: (s) => isDailyDishSubgroup(s) },
  { label: "Drinks", match: (s) => s === "drinks" },
  {
    label: "Vinhos em Garrafa",
    match: (s) => ["vinhos brancos", "vinhos tintos", "garrafas especiais", "espumantes/frisantes"].includes(s),
  },
  { label: "Vinho em Taça", match: (s) => s.startsWith("vinho taca") || s.startsWith("vinho 187") },
  { label: "Cafés", match: (s) => s === "cafes" },
  { label: "Licores", match: (s) => s === "licores" },
];

function isDailyDishSubgroup(s: string) {
  // Midway calls it "DIA A DIA DO TÁBUA"; the other stores "PRATOS DIA A DIA".
  return s === "pratos dia a dia" || s === "dia a dia do tabua";
}
function isDailyDish(product: string, subgroup: string) {
  return isDailyDishSubgroup(subgroup) || product.startsWith("dia a dia");
}
/** One-off launches that distort the comparison (event packages, corkage). */
function isAtypical(product: string) {
  return /pacote evento|pacote sem tx|taxa de rolha/.test(product);
}
function isTestItem(product: string, subgroup: string) {
  return product.startsWith("teste") || subgroup.startsWith("teste");
}

type ProductRow = { unit_id: string; sale_date: string; product_name: string; subgroup_name: string | null; qty: number; amount: number };
type TotalsRow = { unit_id: string; sale_date: string; items_total: number; fiscal_revenue: number; sales_count: number; people: number };
type DeliveryRow = { unit_id: string; sale_date: string; origin: string; is_pickup: boolean; orders: number; amount: number };

export type Compare = { cur: number; prev: number };
export type DeliveryOrigin = { orders: Compare; amount: Compare };

export type UnitWeek = {
  unitId: string;
  name: string;
  itemsTotal: Compare;
  fiscalRevenue: Compare;
  sales: Compare;
  people: Compare;
  /** Revenue as in the goals panel (fiscal sales) per day of the current week (index 0 = Monday). */
  daily: number[];
  categories: { label: string; qty: Compare }[];
  happyHour: { product: string; qty: Compare }[];
  dailyDishes: { product: string; qty: Compare }[];
  rodizio: { perDay: number[]; total: Compare; halves: Compare } | null;
  delivery: { ifood: DeliveryOrigin; telefone: DeliveryOrigin; pickups: Compare };
  weekendDailyDishes: { date: string; weekday: string; product: string; qty: number }[];
  atypical: { week: "atual" | "anterior"; date: string; product: string; amount: number }[];
  testItems: { qty: number; amount: number };
};

export type WeeklyReport = {
  weekStart: string;
  weekEnd: string;
  /** Last day of the current week with data; before weekEnd while the week is still running. */
  dataEnd: string;
  prevStart: string;
  prevEnd: string;
  partial: boolean;
  lastDataDay: string | null;
  units: UnitWeek[];
};

async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

/**
 * Most recent day with XMenu daily data among the viewer's units, or null when there is none.
 * Read through a database function so quantities-only viewers (who can't read the totals) get it too.
 */
export async function lastDataDay(unitIds: string[]): Promise<string | null> {
  if (unitIds.length === 0) return null;
  const supabase = await createClient();
  const { data } = await supabase.rpc("app_last_xmenu_day");
  return data ?? null;
}

type Client = Awaited<ReturnType<typeof createClient>>;

async function loadWithValues(supabase: Client, unitIds: string[], from: string, to: string) {
  return Promise.all([
    fetchAll<TotalsRow>((a, b) =>
      supabase
        .from("xmenu_daily_totals")
        .select("unit_id, sale_date, items_total, fiscal_revenue, sales_count, people")
        .in("unit_id", unitIds)
        .gte("sale_date", from)
        .lte("sale_date", to)
        .order("unit_id")
        .order("sale_date")
        .range(a, b),
    ),
    fetchAll<ProductRow>((a, b) =>
      supabase
        .from("xmenu_daily_products")
        .select("unit_id, sale_date, product_name, subgroup_name, qty, amount")
        .in("unit_id", unitIds)
        .eq("from_combo", false)
        .gte("sale_date", from)
        .lte("sale_date", to)
        .order("unit_id")
        .order("sale_date")
        .order("product_name")
        .range(a, b),
    ),
    fetchAll<DeliveryRow>((a, b) =>
      supabase
        .from("xmenu_daily_delivery")
        .select("unit_id, sale_date, origin, is_pickup, orders, amount")
        .in("unit_id", unitIds)
        .gte("sale_date", from)
        .lte("sale_date", to)
        .order("unit_id")
        .order("sale_date")
        .range(a, b),
    ),
  ]);
}

/** Quantities only, through database functions that return no money columns. */
async function loadQuantitiesOnly(supabase: Client, from: string, to: string) {
  const [products, delivery] = await Promise.all([
    fetchAll<Omit<ProductRow, "amount">>((a, b) =>
      supabase.rpc("app_daily_product_qty", { p_from: from, p_to: to }).range(a, b),
    ),
    fetchAll<Omit<DeliveryRow, "amount">>((a, b) =>
      supabase.rpc("app_daily_delivery_orders", { p_from: from, p_to: to }).range(a, b),
    ),
  ]);
  return [
    [] as TotalsRow[],
    products.map((p): ProductRow => ({ ...p, amount: 0 })),
    delivery.map((d): DeliveryRow => ({ ...d, amount: 0 })),
  ] as const;
}

export async function loadWeeklyReport(
  weekStart: string,
  units: { id: string; name: string }[],
  /** False for quantities-only viewers: money tables are closed to them, so read quantities only. */
  seesValues = true,
): Promise<WeeklyReport> {
  const supabase = await createClient();
  const unitIds = units.map((u) => u.id);
  const weekEnd = addDays(weekStart, 6);
  const last = await lastDataDay(unitIds);

  // A running week is compared with the same days of the week before.
  const dataEnd = last && last < weekEnd ? last : weekEnd;
  const days = Math.max(1, Math.round((parseDay(dataEnd).getTime() - parseDay(weekStart).getTime()) / DAY_MS) + 1);
  const prevStart = addDays(weekStart, -7);
  const prevEnd = addDays(prevStart, days - 1);
  const partial = dataEnd < weekEnd;

  const [totals, products, delivery] = seesValues
    ? await loadWithValues(supabase, unitIds, prevStart, dataEnd)
    : await loadQuantitiesOnly(supabase, prevStart, dataEnd);

  // Which week a day belongs to, or null for the days of the previous week past the comparison window.
  const weekOf = (day: string): "cur" | "prev" | null =>
    day >= weekStart && day <= dataEnd ? "cur" : day >= prevStart && day <= prevEnd ? "prev" : null;
  const dayIndex = (day: string) => Math.round((parseDay(day).getTime() - parseDay(weekStart).getTime()) / DAY_MS);
  const zero = (): Compare => ({ cur: 0, prev: 0 });

  const result: UnitWeek[] = [];
  for (const unit of units) {
    const unitTotals = totals.filter((t) => t.unit_id === unit.id);
    const unitProducts = products.filter((p) => p.unit_id === unit.id);
    if (unitTotals.length === 0 && unitProducts.length === 0) continue; // not on XMenu yet (e.g. Ponta Negra)

    const u: UnitWeek = {
      unitId: unit.id,
      name: unit.name,
      itemsTotal: zero(),
      fiscalRevenue: zero(),
      sales: zero(),
      people: zero(),
      daily: Array(7).fill(0),
      categories: [],
      happyHour: [],
      dailyDishes: [],
      rodizio: null,
      delivery: {
        ifood: { orders: zero(), amount: zero() },
        telefone: { orders: zero(), amount: zero() },
        pickups: zero(),
      },
      weekendDailyDishes: [],
      atypical: [],
      testItems: { qty: 0, amount: 0 },
    };

    for (const t of unitTotals) {
      const w = weekOf(t.sale_date);
      if (!w) continue;
      u.itemsTotal[w] += Number(t.items_total);
      u.fiscalRevenue[w] += Number(t.fiscal_revenue);
      u.sales[w] += Number(t.sales_count);
      u.people[w] += Number(t.people);
      if (w === "cur") u.daily[dayIndex(t.sale_date)] += Number(t.fiscal_revenue);
    }

    const categoryQty = new Map<string, Compare>();
    const happyHour = new Map<string, Compare>();
    const dailyDishes = new Map<string, Compare>();
    let rodizio: NonNullable<UnitWeek["rodizio"]> | null = null;
    const weekend = new Map<string, UnitWeek["weekendDailyDishes"][number]>();

    for (const p of unitProducts) {
      const w = weekOf(p.sale_date);
      if (!w) continue;
      const qty = Number(p.qty);
      const amount = Number(p.amount);
      const product = normalizeName(p.product_name);
      const subgroup = normalizeName(p.subgroup_name ?? "");

      for (const c of CATEGORIES) {
        if (!c.match(subgroup)) continue;
        const entry = categoryQty.get(c.label) ?? zero();
        entry[w] += qty;
        categoryQty.set(c.label, entry);
      }
      if (subgroup === "happy hour") {
        const entry = happyHour.get(p.product_name) ?? zero();
        entry[w] += qty;
        happyHour.set(p.product_name, entry);
      }
      if (isDailyDish(product, subgroup)) {
        const entry = dailyDishes.get(p.product_name) ?? zero();
        entry[w] += qty;
        dailyDishes.set(p.product_name, entry);
        const idx = dayIndex(p.sale_date);
        if (w === "cur" && idx >= 5 && qty > 0) {
          const key = `${p.sale_date}|${p.product_name}`;
          const prev = weekend.get(key);
          weekend.set(key, {
            date: p.sale_date,
            weekday: idx === 5 ? "SÁBADO" : "DOMINGO",
            product: p.product_name,
            qty: (prev?.qty ?? 0) + qty,
          });
        }
      }
      if (subgroup === "rodizio de petiscos") {
        rodizio ??= { perDay: Array(7).fill(0), total: zero(), halves: zero() };
        // Half and kids rodízios ("1/2 ROD PETISCO", "RODIZIL INFANTIL") are counted apart, as the
        // portal report counts only the full one.
        if (product.startsWith("1/2") || product.includes("infantil")) {
          rodizio.halves[w] += qty;
        } else {
          rodizio.total[w] += qty;
          if (w === "cur") rodizio.perDay[dayIndex(p.sale_date)] += qty;
        }
      }
      if (isAtypical(product)) {
        u.atypical.push({ week: w === "cur" ? "atual" : "anterior", date: p.sale_date, product: p.product_name, amount });
      }
      if (w === "cur" && isTestItem(product, subgroup)) {
        u.testItems.qty += qty;
        u.testItems.amount += amount;
      }
    }

    u.categories = CATEGORIES.filter((c) => {
      const q = categoryQty.get(c.label);
      return q && (q.cur > 0 || q.prev > 0);
    }).map((c) => ({ label: c.label, qty: categoryQty.get(c.label)! }));
    const byCurrent = (a: { qty: Compare }, b: { qty: Compare }) => b.qty.cur - a.qty.cur || b.qty.prev - a.qty.prev;
    u.happyHour = [...happyHour].map(([product, qty]) => ({ product, qty })).sort(byCurrent);
    u.dailyDishes = [...dailyDishes].map(([product, qty]) => ({ product, qty })).sort(byCurrent);
    u.rodizio = rodizio;
    u.weekendDailyDishes = [...weekend.values()].sort((a, b) => a.date.localeCompare(b.date));
    u.atypical.sort((a, b) => a.date.localeCompare(b.date));

    for (const d of delivery) {
      if (d.unit_id !== unit.id) continue;
      const w = weekOf(d.sale_date);
      if (!w) continue;
      // Report 605 counts pickups inside their origin (Via Costeira 23–29/11: telefone 31 = 27 + 4).
      if (d.is_pickup) u.delivery.pickups[w] += Number(d.orders);
      const origin = d.origin === "ifood" ? u.delivery.ifood : u.delivery.telefone;
      origin.orders[w] += Number(d.orders);
      origin.amount[w] += Number(d.amount);
    }

    result.push(u);
  }

  return { weekStart, weekEnd, dataEnd, prevStart, prevEnd, partial, lastDataDay: last, units: result };
}
