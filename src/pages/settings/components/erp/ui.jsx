import React from "react";

/** Small shared pieces for the ERP data screens (session 50). */
export const SAR = (n, d = 0) => `${(Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
export const pctText = (x, d = 1) => `${((Number(x) || 0) * 100).toFixed(d)}%`;
export const monthLabel = (ym) => {
  const [y, m] = String(ym || "").slice(0, 7).split("-").map(Number);
  if (!y || !m) return String(ym || "");
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
};
export const dayLabel = (d) => (d ? String(d).slice(0, 10) : "—");

export function Btn({ kind = "primary", className = "", ...p }) {
  const k = {
    primary: "bg-blue-600 text-white hover:bg-blue-700 disabled:bg-blue-300",
    secondary: "bg-white text-gray-700 border border-gray-300 hover:bg-gray-50 disabled:text-gray-400",
    danger: "bg-white text-red-700 border border-red-200 hover:bg-red-50 disabled:text-red-300",
    link: "text-blue-700 hover:underline px-0 py-0",
  }[kind];
  return <button type="button" className={`text-sm rounded-md ${kind === "link" ? "" : "px-3 py-1.5"} ${k} ${className}`} {...p} />;
}

export function Note({ tone = "info", children, ...p }) {
  const t = {
    info: "bg-blue-50 border-blue-200 text-blue-900",
    ok: "bg-emerald-50 border-emerald-200 text-emerald-900",
    warn: "bg-amber-50 border-amber-200 text-amber-900",
    error: "bg-red-50 border-red-200 text-red-900",
  }[tone];
  return <div className={`text-sm border rounded-md px-3 py-2 ${t}`} {...p}>{children}</div>;
}

export function Section({ title, sub, right, children, ...p }) {
  return (
    <section className="space-y-3" {...p}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-gray-900">{title}</h3>
          {sub && <p className="text-xs text-gray-500 mt-0.5">{sub}</p>}
        </div>
        {right}
      </div>
      {children}
    </section>
  );
}

/** A table that scrolls sideways inside its own box on a narrow screen. */
/**
 * wrap: long headings go over two lines, for a table with many columns.
 * groups: a row above the headings, [{ label, span, className }], its spans adding up to the columns.
 */
export function Table({ head, children, testid, wrap = false, groups = null }) {
  return (
    <div className="overflow-x-auto border border-gray-200 rounded-md" data-testid={testid}>
      <table className="min-w-full text-sm">
        <thead className="bg-gray-50 text-gray-600">
          {groups && <tr>{groups.map((g, i) => <th key={i} colSpan={g.span} className={`px-3 pt-2 pb-1 text-center font-semibold ${g.className || ""}`}>{g.label}</th>)}</tr>}
          <tr>{head.map((h, i) => <th key={i} className={`px-3 py-2 font-medium ${wrap ? "align-bottom" : "whitespace-nowrap"} ${h.right ? "text-right" : "text-left"} ${h.className || ""}`}>{h.label ?? h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-100">{children}</tbody>
      </table>
    </div>
  );
}
export const Td = ({ right, className = "", ...p }) => <td className={`px-3 py-2 align-top ${right ? "text-right tabular-nums whitespace-nowrap" : ""} ${className}`} {...p} />;
