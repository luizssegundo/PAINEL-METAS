import Link from "next/link";
import { requireViewer } from "@/lib/viewer";
import {
  WEEKDAY_LABELS,
  addDays,
  lastDataDay,
  loadWeeklyReport,
  mondayOf,
  parseDay,
  shortDate,
  type Compare,
  type UnitWeek,
} from "./data";

const brl = (v: number) =>
  v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const sum = (xs: Compare[]): Compare => xs.reduce((a, x) => ({ cur: a.cur + x.cur, prev: a.prev + x.prev }), { cur: 0, prev: 0 });
const ratio = (a: number, b: number) => (b ? a / b : 0);

function Variation({ c }: { c: Compare }) {
  if (c.prev === 0) {
    return c.cur === 0 ? (
      <span className="text-ink-soft">—</span>
    ) : (
      <span className="font-semibold text-[#1a7a3c]">NOVO</span>
    );
  }
  const pct = ((c.cur - c.prev) / c.prev) * 100;
  const cls = pct > 0.05 ? "text-[#1a7a3c]" : pct < -0.05 ? "text-[#c0392b]" : "text-ink-soft";
  return (
    <span className={`font-semibold ${cls}`}>
      {pct > 0 ? "+" : ""}
      {pct.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
    </span>
  );
}

const TH = "px-3 py-2 text-center first:text-left";
const TD = "px-3 py-1.5 text-center tabular-nums first:text-left";

function CompareTable({
  title,
  head,
  rows,
  total,
  format = qtyFmt,
}: {
  title: string;
  head: string;
  rows: { label: string; c: Compare }[];
  total?: string;
  format?: (v: number) => string;
}) {
  if (rows.length === 0) return null;
  const t = sum(rows.map((r) => r.c));
  return (
    <div className="min-w-0">
      <h3 className="mb-2 font-serif text-base font-semibold text-navy">{title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-table-head font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">
            <tr>
              <th className={TH}>{head}</th>
              <th className={TH}>Atual</th>
              <th className={TH}>Anterior</th>
              <th className={TH}>Var.</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.label} className="border-t border-border-navy-soft">
                <td className={TD}>{r.label}</td>
                <td className={TD}>{format(r.c.cur)}</td>
                <td className={TD}>{format(r.c.prev)}</td>
                <td className={TD}>
                  <Variation c={r.c} />
                </td>
              </tr>
            ))}
            {total ? (
              <tr className="border-t border-border-navy bg-yellow/25 font-semibold">
                <td className={TD}>{total}</td>
                <td className={TD}>{format(t.cur)}</td>
                <td className={TD}>{format(t.prev)}</td>
                <td className={TD}>
                  <Variation c={t} />
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DayBars({ values, dates, format }: { values: number[]; dates: string[]; format: (v: number) => string }) {
  const max = Math.max(...values, 1);
  return (
    <div className="flex h-36 items-end gap-2">
      {values.map((v, i) => (
        <div key={dates[i]} className="flex h-full flex-1 flex-col items-center justify-end">
          <span className="mb-1 text-[11px] font-semibold text-navy">{format(v)}</span>
          <div className="w-full rounded-t bg-seafoam" style={{ height: `${(v / max) * 100}%`, minHeight: 2 }} />
          <span className={`mt-1 text-[11px] ${i >= 5 ? "font-semibold text-navy" : "text-ink-soft"}`}>
            {WEEKDAY_LABELS[i]} {shortDate(dates[i])}
          </span>
        </div>
      ))}
    </div>
  );
}

function UnitSection({ u, dates, showValues }: { u: UnitWeek; dates: string[]; showValues: boolean }) {
  const deliveryOrders = sum([u.delivery.telefone.orders, u.delivery.ifood.orders]);
  const deliveryAmount = sum([u.delivery.telefone.amount, u.delivery.ifood.amount]);
  return (
    <section className="overflow-hidden rounded-lg border border-border-navy bg-white">
      <div className="flex flex-wrap items-baseline justify-between gap-2 bg-navy px-5 py-3 text-white">
        <h2 className="font-serif text-xl font-semibold">{u.name}</h2>
        {showValues ? (
        <p className="text-sm">
          <span className="font-semibold">{brl(u.fiscalRevenue.cur)}</span>{" "}
          <span className="text-white/70">vs. {brl(u.fiscalRevenue.prev)}</span>{" "}
          <span className="rounded bg-white px-1.5 py-0.5">
            <Variation c={u.fiscalRevenue} />
          </span>
        </p>
        ) : null}
      </div>
      <div className="space-y-6 p-5">
        {u.weekendDailyDishes.length > 0 ? (
          <p className="rounded border-l-4 border-[#c0392b] bg-[#fdecea] px-4 py-2 text-sm font-semibold text-[#c0392b]">
            Dia a dia vendido no fim de semana:{" "}
            {u.weekendDailyDishes.map((w) => `${w.weekday} (${shortDate(w.date)}) ${w.product}: ${qtyFmt(w.qty)}`).join("; ")}
          </p>
        ) : null}

        {showValues ? (
        <div>
          <h3 className="mb-2 font-serif text-base font-semibold text-navy">Faturamento por dia</h3>
          <DayBars values={u.daily} dates={dates} format={(v) => (v ? `${(v / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mil` : "0")} />
        </div>
        ) : null}

        {u.rodizio ? (
          <div>
            <h3 className="mb-2 font-serif text-base font-semibold text-navy">Rodízio de Petiscos por dia</h3>
            <DayBars values={u.rodizio.perDay} dates={dates} format={qtyFmt} />
            <p className="mt-2 text-sm text-ink-soft">
              Semana: <span className="font-semibold text-ink">{qtyFmt(u.rodizio.total.cur)}</span> contra{" "}
              {qtyFmt(u.rodizio.total.prev)} <Variation c={u.rodizio.total} />
              {u.rodizio.halves.cur || u.rodizio.halves.prev
                ? ` · meio e infantil: ${qtyFmt(u.rodizio.halves.cur)} contra ${qtyFmt(u.rodizio.halves.prev)}`
                : ""}
            </p>
          </div>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-2">
          <CompareTable
            title="Totais por categoria"
            head="Categoria"
            rows={u.categories.map((c) => ({ label: c.label, c: c.qty }))}
          />
          <CompareTable
            title="Pratos Dia a Dia"
            head="Prato"
            rows={u.dailyDishes.map((d) => ({ label: d.product, c: d.qty }))}
            total="Total"
          />
          <CompareTable
            title="Happy Hour"
            head="Produto"
            rows={u.happyHour.map((d) => ({ label: d.product, c: d.qty }))}
            total="Total Happy Hour"
          />
          <div className="min-w-0 space-y-4">
            <CompareTable
              title="Entregas: pedidos"
              head="Origem"
              rows={[
                { label: "Telefone", c: u.delivery.telefone.orders },
                { label: "iFood", c: u.delivery.ifood.orders },
              ]}
              total="Total"
            />
            {showValues ? (
            <CompareTable
              title="Entregas: valor"
              head="Origem"
              rows={[
                { label: "Telefone", c: u.delivery.telefone.amount },
                { label: "iFood", c: u.delivery.ifood.amount },
              ]}
              total="Total"
              format={brl}
            />
            ) : null}
            <p className="text-sm text-ink-soft">
              {showValues ? (
                <>
                  Ticket médio: <span className="font-semibold text-ink">{brl(ratio(deliveryAmount.cur, deliveryOrders.cur))}</span>{" "}
                  contra {brl(ratio(deliveryAmount.prev, deliveryOrders.prev))}{" "}
                  <Variation
                    c={{ cur: ratio(deliveryAmount.cur, deliveryOrders.cur), prev: ratio(deliveryAmount.prev, deliveryOrders.prev) }}
                  />
                </>
              ) : null}
              {u.delivery.pickups.cur ? ` · ${u.delivery.pickups.cur} retirada(s) no balcão incluída(s)` : ""}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

export default async function SemanalPage({ searchParams }: { searchParams: Promise<{ semana?: string }> }) {
  const sp = await searchParams;
  const viewer = await requireViewer();
  if (!viewer.hasProfile || viewer.units.length === 0) {
    return <p className="text-sm text-ink-soft">Nenhuma unidade liberada para o seu usuário.</p>;
  }

  const units = viewer.units.map((u) => ({ id: u.id, name: u.name }));
  const last = await lastDataDay(units.map((u) => u.id));
  if (!last) {
    return <p className="text-sm text-ink-soft">Ainda não há vendas diárias do XMenu para as suas unidades.</p>;
  }

  const latestWeek = mondayOf(last);
  // Default: the last complete week (a week is complete once its Sunday is in).
  const defaultWeek = addDays(last, 1) === addDays(latestWeek, 7) ? latestWeek : addDays(latestWeek, -7);
  const asked = sp.semana && /^\d{4}-\d{2}-\d{2}$/.test(sp.semana) && !Number.isNaN(parseDay(sp.semana).getTime()) ? mondayOf(sp.semana) : null;
  const weekStart = asked && asked <= latestWeek ? asked : defaultWeek;

  // Quantities-only viewers (maîtres) get no money values; the database doesn't hand them any.
  const showValues = viewer.seesValues;
  const report = await loadWeeklyReport(weekStart, units, showValues);
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const us = report.units;

  const total = sum(us.map((u) => u.fiscalRevenue));
  const people = sum(us.map((u) => u.people));
  const ranked = [...us].sort((a, b) => b.fiscalRevenue.cur - a.fiscalRevenue.cur);
  const maxCur = Math.max(...us.map((u) => u.fiscalRevenue.cur), 1);
  const weekend = us.flatMap((u) => u.weekendDailyDishes.map((w) => ({ unit: u.name, ...w })));
  const atypical = us.flatMap((u) => u.atypical.map((a) => ({ unit: u.name, ...a })));
  const atypicalTotal = {
    cur: atypical.filter((a) => a.week === "atual").reduce((s, a) => s + a.amount, 0),
    prev: atypical.filter((a) => a.week === "anterior").reduce((s, a) => s + a.amount, 0),
  };
  const tests = us.filter((u) => u.testItems.qty > 0);

  const period = (a: string, b: string) => `${shortDate(a)}/${a.slice(0, 4)} a ${shortDate(b)}/${b.slice(0, 4)}`;
  const weekLink = (monday: string) => `/painel/semanal?semana=${monday}`;
  const chip = "rounded-full border border-border-navy bg-white px-3 py-1 text-xs font-medium text-navy hover:bg-table-head";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl font-semibold text-navy">Relatório semanal</h1>
          <div className="mt-1 h-0.5 w-9 bg-yellow" />
          <p className="mt-2 text-sm text-ink-soft">
            Semana {period(report.weekStart, report.weekEnd)}
            {report.partial ? ` (em andamento, dados até ${shortDate(report.dataEnd)})` : ""} · comparada com{" "}
            {period(report.prevStart, report.prevEnd)}
            {report.partial ? " (mesmos dias)" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href={weekLink(addDays(weekStart, -7))} className={chip}>
            ← Semana anterior
          </Link>
          {weekStart < latestWeek ? (
            <Link href={weekLink(addDays(weekStart, 7))} className={chip}>
              Próxima semana →
            </Link>
          ) : null}
          {weekStart !== latestWeek && latestWeek !== defaultWeek ? (
            <Link href={weekLink(latestWeek)} className={chip}>
              Semana em andamento
            </Link>
          ) : null}
        </div>
      </div>

      {us.length === 0 ? (
        <p className="text-sm text-ink-soft">Sem vendas do XMenu nesta semana.</p>
      ) : (
        <>
          {showValues ? (
          <>
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border-l-4 border-navy bg-white p-4">
              <p className="font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">Faturamento da semana</p>
              <p className="mt-1 text-2xl font-bold text-navy">{brl(total.cur)}</p>
              <p className="text-xs text-ink-soft">contra {brl(total.prev)}</p>
            </div>
            <div className="rounded-lg border-l-4 border-navy bg-white p-4">
              <p className="font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">Variação</p>
              <p className="mt-1 text-2xl">
                <Variation c={total} />
              </p>
              <p className="text-xs text-ink-soft">{us.length} loja(s) no XMenu</p>
            </div>
            <div className="rounded-lg border-l-4 border-navy bg-white p-4">
              <p className="font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">Pessoas / ticket por pessoa</p>
              <p className="mt-1 text-2xl font-bold text-navy">{qtyFmt(people.cur)}</p>
              <p className="text-xs text-ink-soft">
                {brl(ratio(total.cur, people.cur))} por pessoa{" "}
                <Variation c={{ cur: ratio(total.cur, people.cur), prev: ratio(total.prev, people.prev) }} />
              </p>
            </div>
            <div className="rounded-lg border-l-4 border-navy bg-white p-4">
              <p className="font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">Maior / menor</p>
              <p className="mt-1 text-sm font-semibold text-navy">
                {ranked[0].name}: {brl(ranked[0].fiscalRevenue.cur)}
              </p>
              <p className="text-sm text-ink-soft">
                {ranked[ranked.length - 1].name}: {brl(ranked[ranked.length - 1].fiscalRevenue.cur)}
              </p>
            </div>
          </section>

          <section className="rounded-lg border border-border-navy bg-white p-5">
            <h2 className="mb-3 font-serif text-lg font-semibold text-navy">Comparativo por loja</h2>
            <div className="space-y-2">
              {ranked.map((u) => (
                <div key={u.unitId} className="flex items-center gap-3 text-sm">
                  <span className="w-28 shrink-0 font-semibold text-ink">{u.name}</span>
                  <div className="h-5 flex-1 overflow-hidden rounded bg-table-head">
                    <div className="h-full rounded bg-navy" style={{ width: `${(u.fiscalRevenue.cur / maxCur) * 100}%` }} />
                  </div>
                  <span className="w-32 text-right font-semibold tabular-nums">{brl(u.fiscalRevenue.cur)}</span>
                  <span className="w-16 text-right">
                    <Variation c={u.fiscalRevenue} />
                  </span>
                </div>
              ))}
            </div>
            <div className="mt-5 overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-table-head font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">
                  <tr>
                    <th className={TH}>Loja</th>
                    <th className={TH}>Faturamento atual</th>
                    <th className={TH}>Anterior</th>
                    <th className={TH}>Var.</th>
                    <th className={TH}>Pessoas</th>
                    <th className={TH}>Var.</th>
                    <th className={TH}>Ticket p/ pessoa</th>
                    <th className={TH}>Var.</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ...us.map((u) => ({ key: u.unitId, name: u.name, rev: u.fiscalRevenue, ppl: u.people })),
                    { key: "total", name: "Total", rev: total, ppl: people },
                  ].map((r) => {
                    const ticket = { cur: ratio(r.rev.cur, r.ppl.cur), prev: ratio(r.rev.prev, r.ppl.prev) };
                    return (
                      <tr
                        key={r.key}
                        className={
                          r.key === "total"
                            ? "border-t border-border-navy bg-yellow/25 font-semibold"
                            : "border-t border-border-navy-soft"
                        }
                      >
                        <td className={TD}>{r.name}</td>
                        <td className={TD}>{brl(r.rev.cur)}</td>
                        <td className={TD}>{brl(r.rev.prev)}</td>
                        <td className={TD}>
                          <Variation c={r.rev} />
                        </td>
                        <td className={TD}>{qtyFmt(r.ppl.cur)}</td>
                        <td className={TD}>
                          <Variation c={r.ppl} />
                        </td>
                        <td className={TD}>{brl(ticket.cur)}</td>
                        <td className={TD}>
                          <Variation c={ticket} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-ink-soft">
              Faturamento igual ao do painel de metas: vendas com nota fiscal (NFC-e + MEI), com a taxa de serviço. A soma
              das semanas de um mês dá o faturamento do mês no painel. Pessoas = número informado nas mesas.
            </p>
          </section>
          </>
          ) : null}

          <section className="rounded-lg border border-border-navy bg-white p-5">
            <h2 className="mb-3 font-serif text-lg font-semibold text-navy">Entregas por loja</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-table-head font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">
                  <tr>
                    <th className={TH}>Loja</th>
                    <th className={TH}>Pedidos</th>
                    <th className={TH}>Anterior</th>
                    <th className={TH}>Var.</th>
                    {showValues ? (
                      <>
                        <th className={TH}>Valor</th>
                        <th className={TH}>Anterior</th>
                        <th className={TH}>Var.</th>
                        <th className={TH}>Ticket</th>
                        <th className={TH}>Var.</th>
                      </>
                    ) : null}
                  </tr>
                </thead>
                <tbody>
                  {[
                    ...us.map((u) => ({ key: u.unitId, name: u.name, list: [u] })),
                    { key: "total", name: "Total", list: us },
                  ].map((row) => {
                    const orders = sum(row.list.flatMap((u) => [u.delivery.telefone.orders, u.delivery.ifood.orders]));
                    const amount = sum(row.list.flatMap((u) => [u.delivery.telefone.amount, u.delivery.ifood.amount]));
                    const ticket = { cur: ratio(amount.cur, orders.cur), prev: ratio(amount.prev, orders.prev) };
                    return (
                      <tr
                        key={row.key}
                        className={
                          row.key === "total"
                            ? "border-t border-border-navy bg-yellow/25 font-semibold"
                            : "border-t border-border-navy-soft"
                        }
                      >
                        <td className={TD}>{row.name}</td>
                        <td className={TD}>{qtyFmt(orders.cur)}</td>
                        <td className={TD}>{qtyFmt(orders.prev)}</td>
                        <td className={TD}>
                          <Variation c={orders} />
                        </td>
                        {showValues ? (
                          <>
                            <td className={TD}>{brl(amount.cur)}</td>
                            <td className={TD}>{brl(amount.prev)}</td>
                            <td className={TD}>
                              <Variation c={amount} />
                            </td>
                            <td className={TD}>{brl(ticket.cur)}</td>
                            <td className={TD}>
                              <Variation c={ticket} />
                            </td>
                          </>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-ink-soft">
              {showValues ? "Valor pago pelo cliente, com a taxa de entrega, como no relatório 605. " : ""}Retiradas no
              balcão entram na origem do pedido.
            </p>
          </section>

          {weekend.length > 0 ? (
            <section className="rounded-lg border border-[#f5b5ac] border-l-[6px] border-l-[#c0392b] bg-[#fdecea] p-4">
              <h2 className="font-semibold text-[#c0392b]">Alerta: pratos &quot;dia a dia&quot; vendidos no fim de semana</h2>
              <ul className="mt-1 list-disc pl-5 text-sm font-semibold text-[#c0392b]">
                {weekend.map((w) => (
                  <li key={`${w.unit}-${w.date}-${w.product}`}>
                    {w.unit}: {w.weekday} ({shortDate(w.date)}) {w.product}: {qtyFmt(w.qty)} un.
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {atypical.length > 0 ? (
            <section className="rounded-lg border border-[#e8d29a] border-l-[6px] border-l-[#b8860b] bg-[#fff8e6] p-4">
              <h2 className="font-semibold text-[#8a6500]">Lançamentos atípicos (pacotes de evento, taxa de rolha)</h2>
              {showValues ? (
              <p className="mt-1 text-sm text-ink">
                Somam {brl(atypicalTotal.cur)} na semana atual e {brl(atypicalTotal.prev)} na anterior. Sem eles, o faturamento
                fica em {brl(total.cur - atypicalTotal.cur)} contra {brl(total.prev - atypicalTotal.prev)} (
                <Variation c={{ cur: total.cur - atypicalTotal.cur, prev: total.prev - atypicalTotal.prev }} />
                ).
              </p>
              ) : null}
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="font-mono text-[10.5px] uppercase tracking-wide text-ink-soft">
                    <tr>
                      <th className={TH}>Loja</th>
                      <th className={TH}>Semana</th>
                      <th className={TH}>Data</th>
                      <th className={TH}>Item</th>
                      {showValues ? <th className={TH}>Valor</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {atypical.map((a, i) => (
                      <tr key={i} className="border-t border-[#e8d29a]">
                        <td className={TD}>{a.unit}</td>
                        <td className={TD}>{a.week}</td>
                        <td className={TD}>
                          {WEEKDAY_LABELS[(parseDay(a.date).getUTCDay() + 6) % 7]} {shortDate(a.date)}
                        </td>
                        <td className={TD}>{a.product}</td>
                        {showValues ? <td className={TD}>{brl(a.amount)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          {tests.length > 0 ? (
            <p className="rounded-lg border border-border-navy bg-white px-4 py-3 text-sm text-ink-soft">
              Itens de TESTE lançados na semana:{" "}
              {tests.map((u) => `${u.name} (${qtyFmt(u.testItems.qty)})`).join(", ")}. Não pesam no valor, mas aparecem nas
              contagens de itens.
            </p>
          ) : null}

          {us.map((u) => (
            <UnitSection key={u.unitId} u={u} dates={dates} showValues={showValues} />
          ))}

          <p className="text-center text-xs text-ink-soft">
            Dados do XMenu gravados todo dia às 6h (caixas fechados até o dia anterior). Última data com vendas:{" "}
            {report.lastDataDay ? shortDate(report.lastDataDay) : "—"}.
          </p>
        </>
      )}
    </div>
  );
}
