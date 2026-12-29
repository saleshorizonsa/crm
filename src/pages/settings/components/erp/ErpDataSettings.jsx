import React, { useState } from "react";
import { useAuth } from "../../../../contexts/AuthContext";
import ErpUpload from "./ErpUpload";
import ErpBatches from "./ErpBatches";
import ErpMatch from "./ErpMatch";
import ErpSupplyFlags from "./ErpSupplyFlags";
import ErpCustomerActivity from "./ErpCustomerActivity";
import ErpPriceList from "./ErpPriceList";
import ErpForecast from "./ErpForecast";
import { canRunForecast, canLockForecast, useForecastEnabled } from "../../../../services/forecastSimpleService";
import { Note } from "./ui";

/**
 * SETTINGS → ERP DATA (session 50 — Blind forecast, step 1). Admin, director,
 * head and manager; shown only once erp_invoice_data_enabled() exists.
 * Everything here is for the company selected in the header: each company
 * loads its own history.
 *
 * Session 51: "Price list" and "Forecast" are added for admin, director and
 * head once forecast_simple_enabled() exists (migrations/forecast_phase1.sql).
 */
const VIEWS = [
  { id: "upload", label: "Upload" },
  { id: "batches", label: "Batches" },
  { id: "match", label: "Match customers" },
  { id: "supply", label: "Supply flags" },
  { id: "activity", label: "Customer activity" },
];
const FORECAST_VIEWS = [
  { id: "prices", label: "Price list" },
  { id: "forecast", label: "Forecast" },
];

export default function ErpDataSettings() {
  const { company, user, userProfile } = useAuth();
  const forecastRole = canRunForecast(userProfile?.role);
  const forecastOn = useForecastEnabled(forecastRole);
  const views = forecastOn ? [...VIEWS, ...FORECAST_VIEWS] : VIEWS;
  const [view, setView] = useState("upload");
  const [refresh, setRefresh] = useState(0);
  const bump = () => setRefresh((n) => n + 1);

  return (
    <div className="space-y-5" data-testid="erp-data">
      <div>
        <h2 className="text-lg font-semibold text-gray-900">ERP data</h2>
        <p className="text-sm text-gray-600 mt-0.5">
          Invoice lines from the ERP for <span className="font-medium" data-testid="erp-company">{company?.name || "—"}</span>.
          A batch feeds the forecast only after it is checked against its report's monthly totals and marked Reconciled.
        </p>
      </div>
      <div className="flex flex-wrap gap-1 border-b border-gray-200" role="tablist">
        {views.map((v) => (
          <button key={v.id} type="button" role="tab" aria-selected={view === v.id} data-testid={`erp-tab-${v.id}`}
            onClick={() => setView(v.id)}
            className={`px-3 py-2 text-sm -mb-px border-b-2 ${view === v.id ? "border-blue-600 text-blue-700 font-medium" : "border-transparent text-gray-600 hover:text-gray-900"}`}>
            {v.label}
          </button>
        ))}
      </div>
      {!company?.id ? (
        <Note tone="warn">Choose a company in the header first.</Note>
      ) : (
        <div key={company.id}>
          {view === "upload" && <ErpUpload companyId={company.id} companyName={company.name} onImported={() => { bump(); }} onOpenBatches={() => setView("batches")} />}
          {view === "batches" && <ErpBatches companyId={company.id} refresh={refresh} onChanged={bump} />}
          {view === "match" && <ErpMatch companyId={company.id} userId={user?.id} refresh={refresh} />}
          {view === "supply" && <ErpSupplyFlags companyId={company.id} />}
          {view === "activity" && <ErpCustomerActivity companyId={company.id} companyName={company.name} refresh={refresh} />}
          {view === "prices" && forecastOn && <ErpPriceList companyId={company.id} />}
          {view === "forecast" && forecastOn && <ErpForecast companyId={company.id} companyName={company.name} canRun={forecastRole} canLock={canLockForecast(userProfile?.role)} />}
        </div>
      )}
    </div>
  );
}
