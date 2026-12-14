import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { useLanguage } from "../../../../i18n";
import { parsePriceRows, priceKey, PRICE_TEMPLATE } from "../../../../utils/priceListImport";
import { listPrices, importPrices } from "../../../../services/forecastSimpleService";
import { Btn, Note, Section, Table, Td, dayLabel } from "./ui";

/**
 * SETTINGS → ERP DATA → PRICE LIST (session 51). Admin, director and head.
 * List prices per material and unit from a date; the forecast prices a month
 * with the latest valid_from on or before it. Prices are only added (history
 * stays); a new price is a new row with a later "valid from".
 */
async function readRows(file) {
  const buf = file.arrayBuffer
    ? await file.arrayBuffer()
    : await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsArrayBuffer(file); });
  const isCsv = /\.csv$/i.test(file.name || "");
  const wb = XLSX.read(buf, { type: "array", cellDates: false, codepage: 65001, dense: true, ...(isCsv ? { raw: true } : {}) });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: true, blankrows: false });
}

const SHOW = 200;

export default function ErpPriceList({ companyId }) {
  const { language } = useLanguage();
  const L = (en, ar) => (language === "ar" ? ar : en);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [parsed, setParsed] = useState(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(SHOW);

  const load = useCallback(() => {
    setError("");
    listPrices(companyId).then(setRows).catch((e) => setError(e.message));
  }, [companyId]);
  useEffect(() => { load(); }, [load]);

  const existing = useMemo(() => new Set((rows || []).map(priceKey)), [rows]);
  const fresh = useMemo(() => (parsed ? parsed.items.filter((p) => !existing.has(priceKey(p))) : []), [parsed, existing]);

  const onFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    setDone(""); setError(""); setParsed(null);
    if (!f) return;
    setFileName(f.name);
    try { setParsed(parsePriceRows(await readRows(f))); } catch (err) { setError(err.message); }
  };
  const save = async () => {
    setBusy(true); setError("");
    try {
      const n = await importPrices(companyId, fresh);
      setDone(L(`${n} prices added.`, `تمت إضافة ${n} سعراً.`));
      setParsed(null);
      load();
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  const template = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(PRICE_TEMPLATE), "Price list");
    XLSX.writeFile(wb, "Price_list_template.xlsx");
  };

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (rows || []).filter((r) => !s || String(r.material_code).toLowerCase().includes(s) || String(r.unit || "").toLowerCase().includes(s));
  }, [rows, q]);
  const current = useMemo(() => {
    // The price in force today per material + unit (rows are newest first).
    const d = new Date();
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const seen = new Set();
    const ids = new Set();
    (rows || []).forEach((r) => {
      const k = `${r.material_code}\u0001${r.unit || ""}`;
      if (String(r.valid_from) <= today && !seen.has(k)) { seen.add(k); ids.add(r.id); }
    });
    return ids;
  }, [rows]);

  return (
    <div className="space-y-6" data-testid="erp-price-list">
      <Section title={L("Price list", "قائمة الأسعار")}
        sub={L("List price per material and unit from a date. The forecast prices each month with the latest price valid on or before it; a material with no list price uses its average ERP price of its last 3 months (shown as ERP fallback).",
          "سعر القائمة لكل مادة ووحدة من تاريخ معيّن. يسعّر التوقع كل شهر بآخر سعر ساري في ذلك الشهر أو قبله؛ والمادة بلا سعر قائمة تأخذ متوسط سعرها في ERP لآخر 3 أشهر (يظهر كسعر ERP بديل).")}
        right={<Btn kind="secondary" onClick={template} data-testid="price-template">{L("Download template", "تنزيل النموذج")}</Btn>}>
        <div className="flex flex-wrap items-center gap-3 border border-gray-200 rounded-md p-3">
          <label className="text-sm">
            <span className="block text-xs text-gray-600 mb-0.5">{L("Excel file: material code, unit, price, valid from", "ملف Excel: رمز المادة، الوحدة، السعر، ساري من")}</span>
            <input type="file" accept=".xlsx,.xls,.csv" onChange={onFile} data-testid="price-file" className="text-sm" />
          </label>
          {fileName && <span className="text-xs text-gray-500">{fileName}</span>}
        </div>
        {parsed && parsed.missing.length > 0 && (
          <Note tone="error" data-testid="price-missing">{L("Columns not found: ", "أعمدة غير موجودة: ")}{parsed.missing.join(", ")}</Note>
        )}
        {parsed && !parsed.missing.length && (
          <div className="space-y-2" data-testid="price-preview">
            <Note tone={fresh.length ? "info" : "warn"}>
              {L(`${parsed.items.length} prices read; ${parsed.items.length - fresh.length} already in the list (skipped); ${fresh.length} new.`,
                `قُرئ ${parsed.items.length} سعراً؛ ${parsed.items.length - fresh.length} موجودة مسبقاً (تُتخطى)؛ ${fresh.length} جديدة.`)}
              {parsed.duplicatesInFile > 0 && L(` ${parsed.duplicatesInFile} repeated rows in the file: the last one is kept.`, ` ${parsed.duplicatesInFile} صفوف مكررة في الملف: يُؤخذ الأخير.`)}
              {parsed.errors.length > 0 && L(` ${parsed.errors.length} rows not read.`, ` ${parsed.errors.length} صفوف لم تُقرأ.`)}
            </Note>
            {parsed.errors.length > 0 && (
              <Table testid="price-errors" head={[L("Row", "الصف"), L("Problem", "المشكلة")]}>
                {parsed.errors.slice(0, 50).map((x) => <tr key={x.line}><Td>{x.line}</Td><Td>{x.reason}</Td></tr>)}
              </Table>
            )}
            <div className="flex gap-2">
              <Btn onClick={save} disabled={busy || !fresh.length} data-testid="price-save">{busy ? L("Saving…", "جارٍ الحفظ…") : L(`Add ${fresh.length} prices`, `إضافة ${fresh.length} سعراً`)}</Btn>
              <Btn kind="secondary" onClick={() => setParsed(null)} disabled={busy}>{L("Cancel", "إلغاء")}</Btn>
            </div>
          </div>
        )}
        {done && <Note tone="ok" data-testid="price-done">{done}</Note>}
        {error && <Note tone="error">{error}</Note>}
      </Section>

      <Section title={L("History", "السجل")} sub={L("Every price ever loaded, newest first. Bold = the price in force today.", "كل سعر حُمّل، الأحدث أولاً. الخط العريض = السعر الساري اليوم.")}
        right={<input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(SHOW); }} placeholder={L("Search material or unit", "ابحث عن مادة أو وحدة")}
          className="px-2 py-1 text-sm border border-gray-300 rounded-md" data-testid="price-search" />}>
        {!rows ? <p className="text-sm text-gray-500">{L("Loading…", "جارٍ التحميل…")}</p> : rows.length === 0 ? (
          <Note tone="info">{L("No price yet. Until prices are loaded the forecast values every material at its ERP fallback price.", "لا توجد أسعار بعد. حتى تُحمَّل الأسعار يقيّم التوقع كل مادة بسعر ERP البديل.")}</Note>
        ) : (
          <>
            <Table testid="price-history" head={[L("Material", "المادة"), L("Unit", "الوحدة"), { label: L("Price", "السعر"), right: true }, L("Valid from", "ساري من"), L("Source", "المصدر"), L("Added", "أُضيف")]}>
              {shown.slice(0, limit).map((r) => (
                <tr key={r.id} data-testid="price-row" className={current.has(r.id) ? "font-semibold" : ""}>
                  <Td>{r.material_code}</Td><Td>{r.unit || L("any", "أي")}</Td>
                  <Td right>{Number(r.unit_price).toLocaleString("en-US", { maximumFractionDigits: 4 })}</Td>
                  <Td>{dayLabel(r.valid_from)}</Td>
                  <Td>{r.source === "import" ? L("Upload", "رفع ملف") : L("Sales admin", "إدارة المبيعات")}</Td>
                  <Td className="text-xs text-gray-500">{dayLabel(r.created_at)}</Td>
                </tr>
              ))}
            </Table>
            {shown.length > limit && <Btn kind="link" onClick={() => setLimit((n) => n + SHOW)}>{L(`Show more (${shown.length - limit})`, `عرض المزيد (${shown.length - limit})`)}</Btn>}
          </>
        )}
      </Section>
    </div>
  );
}
