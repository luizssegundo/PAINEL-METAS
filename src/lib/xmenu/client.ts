import "server-only";

// XMenu Data API (NetControll) — read-only, v2. Docs: docs/xmenu/ (PDF reference + Postman
// collection) and https://aws.netcontroll.com.br/XMenuDataApi/PublicApi/docs/index.html
const DEFAULT_BASE_URL = "https://aws.netcontroll.com.br/XMenuDataApi/PublicApi";

// One cash date per request. Sale numbers restart every day, and on multi-day periods the API
// attaches to each sale the items of every same-numbered sale in the period (seen Nov/2026:
// itemsGross came out ~2× the payments). A single-day period returns each sale's own items.
const MAX_WINDOW_DAYS = 1;
// Days fetched in parallel per store (each takes ~5–7 s).
const CONCURRENT_DAYS = 5;
// closed-sales caps a page at 200 records.
const PAGE_SIZE = 200;
// Safety net against an endless hasMore loop (200 × 200 = 40k sales per window).
const MAX_PAGES_PER_WINDOW = 200;

export type XmenuClosedSale = {
  register?: { cashDate?: string | null } | null;
  header?: {
    saleId?: number;
    waiterName?: string | null;
    operatorName?: string | null;
    cancelled?: boolean | null;
    people?: number | null;
  } | null;
  /**
   * Present on delivery/pickup sales. It also carries the customer's name, phone and address:
   * never store that — only the aggregates in daily.ts are kept.
   */
  delivery?: {
    isDelivery?: boolean | null;
    isPickup?: boolean | null;
    fee?: number | null;
    /** Set on marketplace (iFood) orders; null on orders taken by phone. */
    marketplaceOrderId?: string | null;
  } | null;
  /** Present when the sale has a fiscal document. documentType: "NFCE" | "MEI" | … */
  fiscal?: { documentType?: string | null; cancelled?: boolean | null } | null;
  totals?: {
    itemsGross?: number | null;
    serviceCharge?: number | null;
    paymentsTotal?: number | null;
  } | null;
  items?: XmenuSaleItem[] | null;
};

export type XmenuSaleItem = {
  /** Unique per item line. The same guid in two sales means the API repeated the item. */
  itemGuid?: string | null;
  /** When the item was launched (local time, ISO without offset). */
  soldAt?: string | null;
  productId?: number | null;
  productName?: string | null;
  groupName?: string | null;
  subgroupName?: string | null;
  quantity?: number | null;
  lineTotal?: number | null;
  additionsTotal?: number | null;
  attendantName?: string | null;
  operatorName?: string | null;
  /** Combo parts (e.g. the sides of a "à moda" dish). They carry no group/subgroup — see the catalog. */
  components?: XmenuSaleItemComponent[] | null;
};

export type XmenuSaleItemComponent = {
  productId?: number | null;
  productName?: string | null;
  quantity?: number | null;
};

/** productId → group/subgroup names, from the store catalog. */
export type XmenuCatalog = Map<number, { groupName: string | null; subgroupName: string | null }>;

type ApiEnvelope<T> = {
  data?: T[] | null;
  pagination?: { hasMore?: boolean | null } | null;
};

export class XmenuApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * XMenu issues one token per store, so `XMENU_API_TOKEN_<storeId>` wins; a shared
 * `XMENU_API_TOKEN` covers any store without its own.
 */
function tokenFor(storeId: string) {
  const perStoreKey = `XMENU_API_TOKEN_${storeId.replace(/[^A-Za-z0-9]/g, "")}`;
  const raw = process.env[perStoreKey]?.trim() || process.env.XMENU_API_TOKEN?.trim();
  return { perStoreKey, token: raw?.replace(/^Bearer\s+/i, "") || undefined };
}

export function hasXmenuToken(storeId: string): boolean {
  return Boolean(tokenFor(storeId).token);
}

function config(storeId: string) {
  const { perStoreKey, token } = tokenFor(storeId);
  if (!token) throw new XmenuApiError(`${perStoreKey} não está configurada no servidor.`);
  const baseUrl = (process.env.XMENU_API_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
  return { token, baseUrl };
}

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Splits [first, last] (inclusive, UTC dates) into windows of at most MAX_WINDOW_DAYS days. */
function dateWindows(first: Date, last: Date): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  let start = first;
  while (start <= last) {
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + MAX_WINDOW_DAYS - 1);
    const windowEnd = end > last ? last : end;
    windows.push({ from: `${isoDate(start)}T00:00:00`, to: `${isoDate(windowEnd)}T23:59:59` });
    start = new Date(windowEnd);
    start.setUTCDate(start.getUTCDate() + 1);
  }
  return windows;
}

async function getPage<T>(url: URL, token: string): Promise<ApiEnvelope<T>> {
  // No retries: per the docs (docs/xmenu), insisting after a 429 escalates the token into
  // progressive lockouts, the last of which only XMenu support can lift.
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const retryAfter = res.headers.get("retry-after");
    const hint =
      res.status === 401
        ? "token inválido ou sem o escopo ClosedSalesRead"
        : res.status === 403
          ? "loja não autorizada no token, ou token bloqueado temporariamente"
          : res.status === 429
            ? `limite de consultas atingido${retryAfter ? ` (tente de novo em ${retryAfter}s)` : ""}`
            : "erro na API";
    throw new XmenuApiError(`XMenu respondeu HTTP ${res.status} — ${hint}. ${body.slice(0, 300)}`.trim(), res.status);
  }
  return (await res.json()) as ApiEnvelope<T>;
}

/**
 * Every sale from closed cash registers whose cash date ("Data Caixa") falls in [first, last],
 * with items. A day takes ~5–7 s to answer, so a few days are fetched at once.
 */
export async function fetchClosedSales(storeId: string, first: Date, last: Date): Promise<XmenuClosedSale[]> {
  const { token, baseUrl } = config(storeId);
  const windows = dateWindows(first, last);
  const perWindow: XmenuClosedSale[][] = new Array(windows.length);

  let next = 0;
  let failed = false;
  const worker = async () => {
    // After any error (429 above all) the other workers stop asking for more days.
    while (!failed && next < windows.length) {
      const i = next++;
      try {
        perWindow[i] = await fetchWindow(windows[i]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };

  const fetchWindow = async (window: { from: string; to: string }) => {
    const sales: XmenuClosedSale[] = [];
    for (let page = 0; page < MAX_PAGES_PER_WINDOW; page++) {
      const url = new URL(`${baseUrl}/v2/stores/${encodeURIComponent(storeId)}/cash-registers/closed-sales`);
      url.searchParams.set("date_field", "cash_date");
      url.searchParams.set("from", window.from);
      url.searchParams.set("to", window.to);
      // "fiscal" tells sales with an invoice (NFC-e/MEI — what counts as revenue) from bare receipts.
      // "delivery" gives the order origin (iFood vs phone) for the weekly report.
      url.searchParams.set("include", "items,fiscal,delivery");
      url.searchParams.set("detail", "full");
      url.searchParams.set("limit", String(PAGE_SIZE));
      url.searchParams.set("offset", String(page * PAGE_SIZE));

      const body = await getPage<XmenuClosedSale>(url, token);
      const rows = body.data ?? [];
      sales.push(...rows);
      if (!body.pagination?.hasMore || rows.length === 0) break;
    }
    return sales;
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENT_DAYS, windows.length) }, worker));
  return perWindow.flat();
}

async function fetchAllPages<T>(baseUrl: string, token: string, path: string): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES_PER_WINDOW; page++) {
    const url = new URL(`${baseUrl}${path}`);
    url.searchParams.set("limit", String(PAGE_SIZE));
    url.searchParams.set("offset", String(page * PAGE_SIZE));
    const body = await getPage<T>(url, token);
    const data = body.data ?? [];
    rows.push(...data);
    if (!body.pagination?.hasMore || data.length === 0) break;
  }
  return rows;
}

/**
 * The store's products with their group/subgroup names. Needed to classify combo components,
 * which the sales API returns without a subgroup.
 */
export async function fetchCatalog(storeId: string): Promise<XmenuCatalog> {
  const { token, baseUrl } = config(storeId);
  const base = `/v2/stores/${encodeURIComponent(storeId)}/catalog`;
  const [items, groups, subgroups] = await Promise.all([
    fetchAllPages<{ productId?: number; groupId?: number | null; subgroupId?: number | null }>(baseUrl, token, `${base}/items`),
    fetchAllPages<{ groupId?: number; name?: string | null }>(baseUrl, token, `${base}/groups`),
    fetchAllPages<{ subgroupId?: number; name?: string | null }>(baseUrl, token, `${base}/subgroups`),
  ]);
  const groupName = new Map(groups.map((g) => [g.groupId, g.name?.trim() || null]));
  const subgroupName = new Map(subgroups.map((s) => [s.subgroupId, s.name?.trim() || null]));
  const catalog: XmenuCatalog = new Map();
  for (const p of items) {
    if (typeof p.productId !== "number") continue;
    catalog.set(p.productId, {
      groupName: groupName.get(p.groupId ?? undefined) ?? null,
      subgroupName: subgroupName.get(p.subgroupId ?? undefined) ?? null,
    });
  }
  return catalog;
}
