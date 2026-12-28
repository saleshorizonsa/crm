import React from "react";

/** Tick the companies a view-only user may open. */
export default function CompanyTicks({ companies, value, onChange, disabled = false }) {
  const on = new Set(value);
  const toggle = (id) => onChange(companies.map((c) => c.id).filter((x) => (x === id ? !on.has(x) : on.has(x))));
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5" data-testid="company-ticks">
      {companies.map((c) => (
        <label key={c.id} className={`flex items-center gap-2 px-3 py-2 border rounded-lg text-sm cursor-pointer ${on.has(c.id) ? "border-blue-300 bg-blue-50 text-blue-900" : "border-gray-200 text-gray-700"}`}>
          <input type="checkbox" checked={on.has(c.id)} disabled={disabled} onChange={() => toggle(c.id)} />
          {c.name}
        </label>
      ))}
    </div>
  );
}
