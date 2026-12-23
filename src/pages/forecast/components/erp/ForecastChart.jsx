import React from "react";
import { ResponsiveContainer, ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from "recharts";
import { monthLabel, SAR } from "../../../settings/components/erp/ui";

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

export default function ForecastChart({ points, L, width, height = 280, unit = "SAR", testid = "erpfc-chart" }) {
  const body = (
    <ComposedChart data={points} width={width} height={width ? height : undefined} margin={{ top: 8, right: 12, bottom: 4, left: 4 }}>
      <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
      <XAxis dataKey="month" tickFormatter={(m) => monthLabel(m)} tick={{ fontSize: 11 }} interval={2} />
      <YAxis tickFormatter={short} tick={{ fontSize: 11 }} width={48} />
      <Tooltip
        labelFormatter={(m) => monthLabel(m)}
        formatter={(v, name) => [Array.isArray(v) ? `${SAR(v[0])} – ${SAR(v[1])}` : SAR(v), name]}
      />
      <Legend wrapperStyle={{ fontSize: 12 }} />
      <Area type="monotone" dataKey="range" name={L("Likely range", "النطاق المرجّح")} stroke="none" fill="#93c5fd" fillOpacity={0.35} isAnimationActive={!width} connectNulls={false} />
      <Line type="monotone" dataKey="actual" name={L(`Actual, ${unit}`, `الفعلي، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#0f172a" strokeWidth={2} dot={false} isAnimationActive={!width} connectNulls={false} />
      <Line type="monotone" dataKey="forecast" name={L(`Forecast, ${unit}`, `التوقع، ${unit === "SAR" ? "ريال" : "طن"}`)} stroke="#2563eb" strokeWidth={2} strokeDasharray="6 4" dot={false} isAnimationActive={!width} connectNulls={false} />
      {/* 12-month moving average (23 Dec 2026): actual, then forecast, averaged over the 12 months up to each point */}
      <Line type="monotone" dataKey="avg12" name={L("12-month average", "متوسط 12 شهراً")} stroke="#db2777" strokeWidth={2} dot={false} isAnimationActive={!width} connectNulls={false} />
    </ComposedChart>
  );
  if (width) return <div data-testid={testid}>{body}</div>;
  return (
    <div style={{ width: "100%", height }} data-testid={testid}>
      <ResponsiveContainer>{body}</ResponsiveContainer>
    </div>
  );
}
