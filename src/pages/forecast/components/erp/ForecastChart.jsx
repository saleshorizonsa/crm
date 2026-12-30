import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts";
import { monthLabel, SAR } from "../../../settings/components/erp/ui";
import { withFlatAverages, AVERAGE_PERIODS } from "../../../../utils/erpForecastView";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): actual ERP sales of the last 24 months,
 * then the 12-month forecast with the model's Min – Max. points from utils/erpForecastView:chartPoints.
 * `width` fixes the size (for the PDF); without it the chart fills its box.
 */
const short = (x) => {
  const v = Number(x) || 0;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(Math.round(v));
};

export const AVG_ACTUAL_COLOUR = "#db2777";

/**
 * The bottom axis: every 3rd month on a chart of up to 3 years, every 6th up to
 * 6 years, and beyond that only the year, under each January (28 Dec 2026: 20
 * years of "Nov 2006" labels ran into each other). Labels that still do not fit,
 * as on a phone, are left out at an even step.
 */
export function monthAxis(points) {
  const months = (points || []).map((p) => String(p.month));
  const byYear = months.length > 80;
  const step = months.length <= 40 ? 3 : 6;
  return {
    dataKey: "month",
    ticks: months.filter((m, i) => (byYear ? m.slice(5, 7) === "01" : i % step === 0)),
    tickFormatter: (m) => (byYear ? String(m).slice(0, 4) : monthLabel(m)),
    tick: { fontSize: 11 },
    interval: "equidistantPreserveStart",
    minTickGap: 8,
  };
}

/**
 * The average lines (23 Dec 2026): actual (per year as steps, or over the last
 * N months) and forecast (over the next N months, or all of it per year).
 */
export function averageLines(L, animate = false, mode = null) {
  const perYear = mode === "year";
  return [
    <Line key="avgActual" type={mode ? "stepAfter" : "linear"} dataKey="avgActual" name={perYear ? L("Average per year", "المتوسط لكل سنة") : L("Average actual", "متوسط الفعلي")} stroke={AVG_ACTUAL_COLOUR} strokeWidth={2} dot={false} isAnimationActive={animate} connectNulls={false} />,
    <Line key="avgForecast" type={mode ? "stepAfter" : "linear"} dataKey="avgForecast" name={L("Average forecast", "متوسط التوقع")} stroke={AVG_ACTUAL_COLOUR} strokeWidth={2} strokeDasharray="8 4" dot={false} isAnimationActive={animate} connectNulls={false} />,
  ];
}

/** "Average: per year · 3 · 6 · 12 · 24 months" and what the lines are. */
export function AveragePicker({ avg, period, onPeriod, L, unit = "SAR", testid = "erpfc-avg" }) {
  const fmt = (v) => SAR(v, unit === "tons" ? 1 : 0); // full figures, not 1.3M
  const u = unit === "SAR" ? L("SAR", "ريال") : unit === "tons" ? L("t", "طن") : "";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600" data-testid={testid}>
      <span>{L("Average", "المتوسط")}</span>
      <div className="inline-flex rounded-md border border-gray-300 overflow-hidden" role="group">
        {AVERAGE_PERIODS.map((n) => (
          <button key={n} type="button" onClick={() => onPeriod(n)} data-testid={`${testid}-${n}`}
            className={`px-2 py-0.5 ${period === n ? "bg-pink-600 text-white" : "bg-white text-gray-700"}`}>{n === "year" ? L("Per year", "لكل سنة") : n}</button>
        ))}
      </div>
      {period !== "year" && <span>{L("months", "شهراً")}</span>}
      {period === "year" ? (
        <span data-testid={`${testid}-text`}>
          {" · "}{L("monthly average", "المتوسط الشهري")}:{" "}
          {(avg.years || []).map((y, i) => (
            <span key={y.year}>{i ? " · " : ""}{y.year}{y.months < 12 ? ` (${y.months} ${L("mo", "ش")})` : ""} <b>{y.avg == null ? "—" : fmt(y.avg)}</b></span>
          ))}
          {avg.forecastAvg != null && <>{" → "}{L("forecast", "التوقع")} <b>{fmt(avg.forecastAvg)}</b></>} {u}{L("/month", "/شهر")}
          {avg.change != null && <b className={avg.change >= 0 ? "text-emerald-700" : "text-rose-700"}> ({avg.change >= 0 ? "+" : ""}{(avg.change * 100).toFixed(0)}% {L("on the last 12 months", "على آخر 12 شهراً")})</b>}
        </span>
      ) : (
      <span data-testid={`${testid}-text`}>
        {" · "}{L(`Actual, last ${avg.actualMonths}`, `الفعلي، آخر ${avg.actualMonths}`)}: <b>{avg.actualAvg == null ? "—" : fmt(avg.actualAvg)}</b> {u}{L("/month", "/شهر")}
        {avg.forecastMonths > 0 && <>{" → "}{L(`forecast, next ${avg.forecastMonths}`, `التوقع، الـ${avg.forecastMonths} القادمة`)}: <b>{avg.forecastAvg == null ? "—" : fmt(avg.forecastAvg)}</b> {u}{L("/month", "/شهر")}</>}
        {avg.change != null && <b className={avg.change >= 0 ? "text-emerald-700" : "text-rose-700"}> ({avg.change >= 0 ? "+" : ""}{(avg.change * 100).toFixed(0)}%)</b>}
      </span>
      )}
    </div>
  );
}

/** Years of history on a chart, oldest first (for the "From" picker). */
export const historyYears = (pts) => [...new Set((pts || []).filter((p) => p.hist).map((p) => String(p.month).slice(0, 4)))].sort();
/** Every year on a chart, the forecast's too (for the "To" picker). */
export const chartYears = (pts) => [...new Set((pts || []).map((p) => String(p.month).slice(0, 4)))].sort();
/**
 * The chart's points from Jan of `from` to Dec of `to` (null = no limit). Without `to` the
 * forecast months always stay; with it, they stay only up to that December.
 */
export const fromYear = (pts, from, to = null) => (pts || []).filter((p) => {
  const y = String(p.month).slice(0, 4);
  return (!from || !p.hist || y >= from) && (!to || y <= to);
});

/** "From 2022 · To 2024" (29 Dec 2026): whole years; To never goes before From. */
export function FromToYears({ points, from, to, onFrom, onTo, L, testid }) {
  const years = historyYears(points);
  if (years.length < 2) return null;
  return (
    <span className="inline-flex items-center gap-2">
      <FromYearPicker years={to ? years.filter((y) => y <= to) : years} value={from} onChange={onFrom} L={L} testid={`${testid}-from`} />
      <label className="inline-flex items-center gap-1 text-xs text-gray-600">
        {L("To", "إلى")}
        <select className="border border-gray-300 rounded-md px-1.5 py-0.5 text-xs bg-white" value={to || ""}
          onChange={(e) => onTo(e.target.value || null)} data-testid={`${testid}-to`}>
          <option value="">{L("Latest", "الأحدث")}</option>
          {chartYears(points).filter((y) => !from || y >= from).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>
    </span>
  );
}

/** "From: All years · 2021 … 2026" (24 Dec 2026): the chart starts at Jan of the picked year. */
export function FromYearPicker({ years, value, onChange, L, testid = "erpfc-from" }) {
  if (!years || !years.length) return null;
  return (
    <label className="inline-flex items-center gap-1 text-xs text-gray-600">
      {L("From", "من")}
      <select className="border border-gray-300 rounded-md px-1.5 py-0.5 text-xs bg-white" value={value || ""}
        onChange={(e) => onChange(e.target.value || null)} data-testid={testid}>
        <option value="">{L("All years", "كل السنوات")}</option>
        {years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
    </label>
  );
}

/**
 * `title` adds the Expand button (the chart full screen, 29 Dec 2026). `forecastName` names the
 * forecast line; points with `blind` also draw the model's own line, which Min – Max is around.
 */
export default function ForecastChart({ points: all, L, width, height = 280, unit = "SAR", testid = "erpfc-chart", title = null, forecastName = null }) {
  const [period, setPeriod] = useState("year");
  const [from, setFrom] = useState(null);
  const [to, setTo] = useState(null);
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (!big) return undefined;
    const esc = (e) => { if (e.key === "Escape") setBig(false); };
    const scroll = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden"; // the page behind does not scroll
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("keydown", esc, true); document.documentElement.style.overflow = scroll; };
  }, [big]);
  const raw = useMemo(() => (width ? all || [] : fromYear(all, from, to)), [all, from, to, width]);
  const avg = useMemo(() => withFlatAverages(raw || [], width ? "year" : period), [raw, period, width]);
  const points = avg.points;
  const hasForecast = points.some((p) => !p.hist);
  const body = (
    <ComposedChart data={points} width={width} height={width ? height : undefined} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
      <XAxis {...monthAxis(points)} />
      <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={48} />
      <Tooltip
        labelFormatter={(m) => monthLabel(m)}
        formatter={(v, name) => [Array.isArray(v) ? `${SAR(v[0])} – ${SAR(v[1])}` : SAR(v), name]}
      />
      <Legend wrapperStyle={{ fontSize: 12 }} />
      {points.some((p) => p.range) && <Area type="monotone" dataKey="range" name={L("Min – Max / Model", "الأدنى – الأعلى / النموذج")} stroke="none" fill="#93c5fd" fillOpacity={0.35} isAnimationActive={!width} connectNulls={false} />}
      <Line type="monotone" dataKey="actual" name={L(`Actual, ${unit}`, `الفعلي، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#0f172a" strokeWidth={2} dot={false} isAnimationActive={!width} connectNulls={false} />
      {hasForecast && <Line type="monotone" dataKey="forecast" name={forecastName ? `${forecastName}, ${unit === "SAR" ? L("SAR", "ريال") : L("tons", "طن")}` : L(`Forecast, ${unit}`, `التوقع، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={!width} connectNulls={false} />}
      {points.some((p) => p.blind != null) && <Line type="monotone" dataKey="blind" name={L("Blind forecast", "التوقع الآلي")} stroke="#64748b" strokeWidth={1.5} strokeDasharray="2 3" dot={false} isAnimationActive={!width} connectNulls={false} />}
      {averageLines(L, !width, avg.mode).filter((x) => hasForecast || x.key !== "avgForecast")}
    </ComposedChart>
  );
  if (width) return <div data-testid={testid}>{body}</div>;
  const button = "ms-auto text-xs px-2 py-1 rounded-md border border-gray-300 bg-white text-gray-700 hover:bg-gray-50";
  const controls = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <FromToYears points={all} from={from} to={to} onFrom={setFrom} onTo={setTo} L={L} testid={testid} />
      <AveragePicker avg={avg} period={period} onPeriod={setPeriod} L={L} unit={unit} testid={`${testid}-avg`} />
      {title && !big && <button type="button" className={button} onClick={() => setBig(true)} data-testid={`${testid}-expand`}>{L("Expand", "تكبير")}</button>}
    </div>
  );
  if (big) {
    return (
      <>
        <div style={{ height }} />
        {createPortal(
          <div className="fixed inset-0 z-[800] bg-white p-4 flex flex-col gap-2" role="dialog" aria-modal="true" aria-label={title} data-testid={`${testid}-big`} dir={L("ltr", "rtl")}>
            <div className="flex items-center">
              <h3 className="text-base font-semibold text-gray-900">{title}</h3>
              <button type="button" autoFocus className={button} onClick={() => setBig(false)} data-testid={`${testid}-close`}>{L("Close", "إغلاق")}</button>
            </div>
            {controls}
            <div className="flex-1 min-h-0" data-testid={testid}><ResponsiveContainer>{body}</ResponsiveContainer></div>
          </div>, document.body)}
      </>
    );
  }
  return (
    <div className="space-y-1">
      {controls}
      <div style={{ width: "100%", height }} data-testid={testid}>
        <ResponsiveContainer>{body}</ResponsiveContainer>
      </div>
    </div>
  );
}
