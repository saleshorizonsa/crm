import React, { useMemo, useState } from "react";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts";
import { monthLabel, SAR } from "../../../settings/components/erp/ui";
import { withFlatAverages, AVERAGE_PERIODS } from "../../../../utils/erpForecastView";

/**
 * FORECAST PAGE (Phase A, 21 Dec 2026): actual ERP sales of the last 24 months,
 * then the 12-month forecast with its likely range. points from utils/erpForecastView:chartPoints.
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
 * Month labels on the bottom axis (23 Dec 2026): every 3rd month on a chart of
 * up to 3 years, every 6th on the 6-year customer charts, every 12th beyond,
 * so labels like "Sept 2022" never run into each other.
 */
export const monthTickInterval = (n) => (n <= 40 ? 2 : n <= 80 ? 5 : 11);

/** The two flat average lines (23 Dec 2026): actual over the last N months, forecast over the next N. */
export function averageLines(L, animate = false) {
  return [
    <Line key="avgActual" type="linear" dataKey="avgActual" name={L("Average actual", "متوسط الفعلي")} stroke={AVG_ACTUAL_COLOUR} strokeWidth={2} dot={false} isAnimationActive={animate} connectNulls={false} />,
    <Line key="avgForecast" type="linear" dataKey="avgForecast" name={L("Average forecast", "متوسط التوقع")} stroke={AVG_ACTUAL_COLOUR} strokeWidth={2} strokeDasharray="8 4" dot={false} isAnimationActive={animate} connectNulls={false} />,
  ];
}

/** "Average over 3 · 6 · 12 · 24 months" and what the two lines are. */
export function AveragePicker({ avg, period, onPeriod, L, unit = "SAR", testid = "erpfc-avg" }) {
  const fmt = (v) => SAR(v, unit === "tons" ? 1 : 0); // full figures, not 1.3M
  const u = unit === "SAR" ? L("SAR", "ريال") : unit === "tons" ? L("t", "طن") : "";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600" data-testid={testid}>
      <span>{L("Average over", "المتوسط على")}</span>
      <div className="inline-flex rounded-md border border-gray-300 overflow-hidden" role="group">
        {AVERAGE_PERIODS.map((n) => (
          <button key={n} type="button" onClick={() => onPeriod(n)} data-testid={`${testid}-${n}`}
            className={`px-2 py-0.5 ${period === n ? "bg-pink-600 text-white" : "bg-white text-gray-700"}`}>{n}</button>
        ))}
      </div>
      <span>{L("months", "شهراً")}</span>
      <span data-testid={`${testid}-text`}>
        {" · "}{L(`Actual, last ${avg.actualMonths}`, `الفعلي، آخر ${avg.actualMonths}`)}: <b>{avg.actualAvg == null ? "—" : fmt(avg.actualAvg)}</b> {u}{L("/month", "/شهر")}
        {" → "}{L(`forecast, next ${avg.forecastMonths}`, `التوقع، الـ${avg.forecastMonths} القادمة`)}: <b>{avg.forecastAvg == null ? "—" : fmt(avg.forecastAvg)}</b> {u}{L("/month", "/شهر")}
        {avg.change != null && <b className={avg.change >= 0 ? "text-emerald-700" : "text-rose-700"}> ({avg.change >= 0 ? "+" : ""}{(avg.change * 100).toFixed(0)}%)</b>}
      </span>
    </div>
  );
}

export default function ForecastChart({ points: raw, L, width, height = 280, unit = "SAR", testid = "erpfc-chart" }) {
  const [period, setPeriod] = useState(12);
  const avg = useMemo(() => withFlatAverages(raw || [], width ? 12 : period), [raw, period, width]);
  const points = avg.points;
  const body = (
    <ComposedChart data={points} width={width} height={width ? height : undefined} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
      <XAxis dataKey="month" tickFormatter={(m) => monthLabel(m)} tick={{ fontSize: 11 }} interval={monthTickInterval(points.length)} />
      <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={48} />
      <Tooltip
        labelFormatter={(m) => monthLabel(m)}
        formatter={(v, name) => [Array.isArray(v) ? `${SAR(v[0])} – ${SAR(v[1])}` : SAR(v), name]}
      />
      <Legend wrapperStyle={{ fontSize: 12 }} />
      <Area type="monotone" dataKey="range" name={L("Likely range", "النطاق المرجّح")} stroke="none" fill="#93c5fd" fillOpacity={0.35} isAnimationActive={!width} connectNulls={false} />
      <Line type="monotone" dataKey="actual" name={L(`Actual, ${unit}`, `الفعلي، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#0f172a" strokeWidth={2} dot={false} isAnimationActive={!width} connectNulls={false} />
      <Line type="monotone" dataKey="forecast" name={L(`Forecast, ${unit}`, `التوقع، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={!width} connectNulls={false} />
      {averageLines(L, !width)}
    </ComposedChart>
  );
  if (width) return <div data-testid={testid}>{body}</div>;
  return (
    <div className="space-y-1">
      <AveragePicker avg={avg} period={period} onPeriod={setPeriod} L={L} unit={unit} testid={`${testid}-avg`} />
      <div style={{ width: "100%", height }} data-testid={testid}>
        <ResponsiveContainer>{body}</ResponsiveContainer>
      </div>
    </div>
  );
}
