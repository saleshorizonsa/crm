import React, { useEffect, useState } from "react";
import { supabase } from "../../../lib/supabase";
import { useAuth } from "../../../contexts/AuthContext";
import Button from "components/ui/Button";
import CompanyTicks from "./CompanyTicks";

/**
 * The companies of a view-only user, or "change this Funnel Viewer to View only".
 * Administrators only; the database function set_view_only checks it again.
 */
export default function ViewOnlyAccess({ user, onSaved, onDirtyChange }) {
  const { userProfile } = useAuth();
  const already = user?.is_read_only === true;
  const show = userProfile?.role === "admin" && (already || user?.role === "viewer");
  const [companies, setCompanies] = useState([]);
  const [saved, setSaved] = useState([]);
  const [ticked, setTicked] = useState([]);
  const [open, setOpen] = useState(already);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (!show) return undefined;
    let alive = true;
    (async () => {
      const [cos, links] = await Promise.all([
        supabase.from("companies").select("id, name").eq("is_active", true).order("name"),
        already
          ? supabase.from("director_companies").select("company_id").eq("user_id", user.id)
          : Promise.resolve({ data: user.company_id ? [{ company_id: user.company_id }] : [] }),
      ]);
      if (!alive) return;
      if (cos.error || links.error) setMsg({ bad: true, text: `Could not load the companies: ${(cos.error || links.error).message}` });
      setCompanies(cos.data || []);
      const have = new Set((links.data || []).map((l) => l.company_id));
      const list = (cos.data || []).map((c) => c.id).filter((id) => have.has(id));
      setSaved(list);
      setTicked(list);
    })();
    return () => { alive = false; };
  }, [show, already, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const changed = ticked.join() !== saved.join();
  useEffect(() => { onDirtyChange?.(open && changed); }, [open, changed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!show) return null;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc("set_view_only", { p_user: user.id, p_companies: ticked });
    setBusy(false);
    if (error) {
      const missing = error.code === "PGRST202";
      setMsg({ bad: true, text: missing ? "View-only access is not switched on in the database yet." : error.message });
      return;
    }
    setSaved(ticked);
    setMsg({ text: "Saved. It applies the next time they open the app." });
    onSaved?.();
  };

  return (
    <div className="border border-gray-200 rounded p-4 space-y-3" data-testid="view-only-access">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-base text-gray-900">{already ? "View only: companies" : "View only"}</h3>
          <p className="text-xs text-gray-500 mt-0.5">
            {already
              ? "This user sees every page like a director, in the ticked companies, and can change nothing."
              : "Let this user see every page, targets and values included, without changing anything."}
          </p>
        </div>
        {!open && <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Change to View only</Button>}
      </div>
      {open && (
        <>
          <CompanyTicks companies={companies} value={ticked} onChange={setTicked} disabled={busy} />
          <div className="flex justify-end gap-2">
            {!already && <Button size="sm" variant="outline" onClick={() => { setOpen(false); setTicked(saved); }} disabled={busy}>Cancel</Button>}
            <Button size="sm" onClick={save} disabled={busy || !ticked.length || (already && !changed)} data-testid="view-only-save">
              {busy ? "Saving..." : already ? "Save companies" : "Change to View only"}
            </Button>
          </div>
        </>
      )}
      {msg && <p className={`text-sm ${msg.bad ? "text-red-700" : "text-green-700"}`}>{msg.text}</p>}
    </div>
  );
}
