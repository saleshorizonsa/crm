import { exportToExcel } from "./exportUtils";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026) exports. Pure builders (tested) + the file writers.
 *   viewSheets  — Excel of what the page shows, for its current view
 *   tonsSheets  — tons by product group by month, for production / purchasing
 *   boardPdf    — one A4 landscape page from a rendered summary node
 */
const r0 = (x) => Math.round(Number(x) || 0);
const r1 = (x) => Math.round((Number(x) || 0) * 10) / 10;
const ym = (d) => String(d || "").slice(0, 7);

/**
 * v: { companyName, viewName, run, tiles: {next12, low, high, last12, change, error},
 *      months: monthRows+, groups: groupRows, divisions, salesmen, customers, accuracy, names: {div(id), user(id)} }
 */
export function viewSheets(v) {
  const t = v.tiles || {};
  const summary = [
    { Item: "Company", Value: v.companyName || "" },
    { Item: "View", Value: v.viewName },
    { Item: "Run made", Value: String(v.run?.created_at || "").slice(0, 10) },
    { Item: "Data through", Value: ym(v.run?.data_through) },
    { Item: "Status", Value: v.run?.status === "locked" ? `Locked ${String(v.run.locked_at || "").slice(0, 10)}` : "Preview — not locked yet" },
    { Item: "Next 12 months, SAR", Value: r0(t.next12) },
    ...(t.newCustomers == null ? [] : [
      { Item: "  of which existing customers, SAR", Value: r0(t.existing) },
      { Item: "  of which new customers (estimate), SAR", Value: r0(t.newCustomers) },
    ]),
    { Item: "Min – Max / Model, SAR", Value: t.low == null ? "" : `${r0(t.low)} – ${r0(t.high)}` },
    { Item: "Next 12 months, tons", Value: r1(t.tons) },
    { Item: "Last 12 months actual, SAR", Value: t.last12 == null ? "" : r0(t.last12) },
    { Item: "Change vs last 12 months", Value: t.change == null ? "" : `${(t.change * 100).toFixed(1)}%` },
    { Item: "Typical monthly error", Value: t.error == null ? "" : `±${(t.error * 100).toFixed(0)}%` },
  ];
  if (v.accuracy) {
    summary.push(
      { Item: "Typical 3-month error", Value: v.accuracy.quarterly == null ? "" : `±${(v.accuracy.quarterly * 100).toFixed(0)}%` },
      { Item: "Error on 12-month total", Value: v.accuracy.year == null ? "" : `±${(v.accuracy.year * 100).toFixed(0)}%` },
      { Item: "Bias (above 0 = forecast too low)", Value: v.accuracy.bias == null ? "" : `${(v.accuracy.bias * 100).toFixed(1)}%` },
    );
  }
  const sheets = [
    { name: "Summary", data: summary },
    { name: "Months", data: (v.months || []).map((m) => ({
      Month: m.month, ...(m.blind == null ? { "Forecast SAR": r0(m.value) } : { "Blind forecast SAR": r0(m.blind), ...(m.blindQty == null ? {} : { "Blind forecast tons": r1(m.blindQty) }),
        "Customer Adjusted forecast SAR": r0(m.adjusted), ...(m.blindQty == null ? {} : { "Customer Adjusted forecast tons": r1(m.adjustedQty) }) }), ...(m.newCustomers == null ? {} : { "of which new customers SAR": r0(m.newCustomers) }),
      "Min / Model SAR": m.low == null ? "" : r0(m.low), "Max / Model SAR": m.high == null ? "" : r0(m.high),
      ...(m.blindQty == null ? { "Forecast tons": r1(m.qty) } : {}), "Same month last year SAR": m.lastYear == null ? "" : r0(m.lastYear), "Actual SAR": m.actual == null ? "" : r0(m.actual),
    })) },
    { name: "Product groups", data: (v.groups || []).map((g) => ({
      "Product group": g.group, "Next 12 months SAR": r0(g.value), "Next 12 months tons": r1(g.qty),
      "Last 12 months SAR": r0(g.lastValue), "Last 12 months tons": r1(g.lastQty),
    })) },
  ];
  if ((v.divisions || []).length) sheets.push({ name: "Divisions", data: v.divisions.map((e) => ({ Division: v.names.div(e.id), "SAR": r0(e.value), Tons: r1(e.qty), "Min / Model": e.low == null ? "" : r0(e.low), "Max / Model": e.high == null ? "" : r0(e.high) })) });
  if ((v.teams || []).length) sheets.push({ name: "Teams", data: v.teams.map((e) => ({ Team: v.names.user(e.id), "SAR": r0(e.value), Tons: r1(e.qty) })) });
  if ((v.regions || []).length) sheets.push({ name: "Regions", data: v.regions.map((e) => ({ Region: e.name, "SAR": r0(e.value), Tons: r1(e.qty) })) });
  if ((v.salesmen || []).length) sheets.push({ name: "Salesmen", data: v.salesmen.map((e) => ({ Salesman: v.names.user(e.id), "SAR": r0(e.value), Tons: r1(e.qty), "Min / Model": e.low == null ? "" : r0(e.low), "Max / Model": e.high == null ? "" : r0(e.high) })) });
  sheets.push({ name: "Customers", data: (v.customers || []).map((c) => ({
    Customer: c.name, "ERP key": c.key, Matched: c.matched ? "Yes" : "Not matched", "Product groups": c.groups.join(", "), Status: c.statusText,
    Salesman: v.names.user(c.owner_id), ...(v.teamName ? { Team: v.teamName(c) } : { Division: v.names.div(c.division_id) }), ...(v.regionName ? { Region: v.regionName(c) } : {}), "Next 12 months SAR": r0(c.value), "Next 12 months tons": r1(c.qty),
  })) });
  if (v.accuracy) {
    sheets.push({ name: "Accuracy months", data: v.accuracy.months.map((m) => ({ Month: m.month, "Actual SAR": r0(m.actual), "Model SAR": r0(m.model), "Same month last year SAR": r0(m.bench) })) });
  }
  return sheets;
}

/** Tons for production: month × product group, and customer × group × month. */
export function tonsSheets({ tons, lines, viewName, names }) {
  const byMonth = tons.rows.map((r) => {
    const row = { Month: r.month };
    let total = 0;
    tons.groups.forEach((g) => { row[g] = r1(r[g]); total += Number(r[g]) || 0; });
    row.Total = r1(total);
    return row;
  });
  const detail = [...(lines || [])].sort((a, b) => String(a.customer_name).localeCompare(String(b.customer_name))
    || String(a.product_group).localeCompare(String(b.product_group)) || String(a.target_month).localeCompare(String(b.target_month)))
    .filter((l) => Number(l.qty))
    .map((l) => ({ Customer: l.customer_name, "Product group": l.product_group, Month: ym(l.target_month), Tons: r1(l.qty),
      Salesman: names.user(l.owner_id), Division: names.div(l.division_id) }));
  return [
    { name: "Tons by group", data: [{ Month: `View: ${viewName}` }, ...byMonth] },
    { name: "Tons by customer", data: detail },
  ];
}

const fileSafe = (s) => String(s || "").replace(/[^\w\u0600-\u06FF]+/g, "_").replace(/^_+|_+$/g, "");
export const exportView = (v, base) => exportToExcel(viewSheets(v), `Forecast_${fileSafe(base)}`);
export const exportTons = (t, base) => exportToExcel(tonsSheets(t), `Forecast_tons_${fileSafe(base)}`);

/** One A4 landscape page from a rendered node (scaled to fit). */
export async function boardPdf(node, base) {
  const [mod, h2c] = await Promise.all([import("jspdf"), import("html2canvas")]);
  // jspdf's ES build exports the class as jsPDF (and default); reportExport.js reaches it as jsPDF.jsPDF.
  const J = mod.jsPDF || mod.default;
  const PDF = typeof J === "function" ? J : J.jsPDF;
  const capture = h2c.default || h2c;
  // JPEG at 1.6x keeps the page sharp enough to print and well under 1 MB (PNG at 2x was ~10 MB).
  const canvas = await capture(node, { scale: 1.6, backgroundColor: "#ffffff", logging: false, useCORS: true });
  const pdf = new PDF("l", "mm", "a4");
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const m = 8;
  const k = Math.min((W - 2 * m) / canvas.width, (H - 2 * m) / canvas.height);
  const w = canvas.width * k;
  const h = canvas.height * k;
  pdf.addImage(canvas.toDataURL("image/jpeg", 0.85), "JPEG", (W - w) / 2, m, w, h);
  pdf.save(`Forecast_board_${fileSafe(base)}.pdf`);
}
