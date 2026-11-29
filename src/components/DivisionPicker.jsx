// Which division a TARGET ROW or a PLAN ITEM belongs to.
//
// WHY THIS EXISTS. Targets and plan items used to be attributed per PERSON,
// while deals were attributed by deals.division_id. Someone in two divisions
// therefore had their whole target and whole plan counted in BOTH: Mohamed
// Kamal is in Export and PVC Compound, and the October panel summed to 5.75M of
// target against a company target of 3.70M. Business decision 2026-10-06
// (option 2) attributes them by division, like deals — which means whoever
// writes the row has to say which division it is for.
//
// SHOWN ONLY WHEN THERE IS A CHOICE. A person in one division has nothing to
// pick, and a field with a single option is a question with one answer: the
// component renders null, and the BEFORE INSERT trigger in
// migrations/division_attribution.sql fills the column from the owner's primary
// division. So the forms look exactly as they do today for everyone except the
// handful of people who actually span divisions.
//
// ONE implementation for all five write paths (the four target-assignment
// components and the plan-item form) rather than a copy per form, for the same
// reason the figures live in utils/: five copies drift, and a division picker
// that disagrees with itself puts the same business in two divisions again.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "lib/supabase";
import { fetchAdditionalDivisions, divisionIdsForUser } from "utils/divisionMembership";

/**
 * Loads the divisions one person belongs to.
 *
 * @returns {{ options: Array<{id: string, name: string}>, primaryId: string|null, loading: boolean, loadedFor: string|null }}
 *   `options` is primary-first and empty while loading or when the person has
 *   no division at all. `loadedFor` is the person the options are ABOUT; until
 *   it equals `userId` they are not this person's (session 50a: acting on the
 *   empty list a fresh mount starts with is what put a chosen division back to
 *   the primary).
 */
export function useDivisionsForUser({ companyId, userId }) {
  const [state, setState] = useState({ options: [], primaryId: null, loading: false, loadedFor: null });

  useEffect(() => {
    let cancelled = false;
    if (!companyId || !userId) {
      setState({ options: [], primaryId: null, loading: false, loadedFor: null });
      return () => {};
    }
    setState((s) => ({ ...s, loading: true }));

    (async () => {
      try {
        const [{ data: user }, additionalByUser, { data: divisions }] = await Promise.all([
          supabase.from("users").select("id, sales_division_id").eq("id", userId).maybeSingle(),
          fetchAdditionalDivisions({ companyId, userIds: [userId] }),
          supabase
            .from("sales_divisions")
            .select("id, name, sort_order")
            .eq("company_id", companyId)
            .order("sort_order"),
        ]);
        if (cancelled) return;

        // divisionIdsForUser() puts the primary first and de-duplicates, so a
        // primary that is also listed in user_sales_divisions appears once.
        const ids = divisionIdsForUser(user || { id: userId }, additionalByUser);
        const byId = {};
        (divisions || []).forEach((d) => { byId[d.id] = d; });
        setState({
          options: ids.map((id) => ({ id, name: byId[id]?.name || "Unnamed division" })),
          primaryId: user?.sales_division_id || null,
          loading: false,
          loadedFor: userId,
        });
      } catch (err) {
        // Degrade to "no choice", which is the pre-multi-division behaviour:
        // the picker hides and the trigger supplies the owner's primary. Better
        // than blocking a target assignment because one lookup failed.
        console.error("useDivisionsForUser:", err);
        if (!cancelled) setState({ options: [], primaryId: null, loading: false, loadedFor: userId });
      }
    })();

    return () => { cancelled = true; };
  }, [companyId, userId]);

  // Only ever an answer about THIS person (the session-25 rule for export
  // flags): while another person's options are still held, report "loading".
  return state.loadedFor === userId
    ? state
    : { options: [], primaryId: null, loading: !!(companyId && userId), loadedFor: null };
}

/**
 * The division a target form is filing its row under, for the person chosen.
 *
 * WHAT RESETS IT (session 50a): only choosing a DIFFERENT person. A save that
 * clears the form, a target-type change, the customer list loading, or picking
 * the same person again all leave the choice as it was. On 3 Nov a by-customer
 * target for an export customer went in under the assignee's primary division
 * because nothing tied it to Export and nothing held the division on screen.
 *
 * `prefill(personId, divisionId)` is for an edit: it sets the person and the
 * stored division together, so loading a row is not mistaken for a person
 * change that would wipe the division it was loaded with.
 */
export function useDivisionChoice(personId, initialDivisionId = null) {
  const [divisionId, setDivisionId] = useState(initialDivisionId || null);
  const forPerson = useRef(personId || null);
  useEffect(() => {
    if (!personId) return; // a cleared form keeps the choice
    if (forPerson.current && forPerson.current !== personId) setDivisionId(null);
    forPerson.current = personId;
  }, [personId]);
  const prefill = useCallback((pid, id) => {
    forPerson.current = pid || null;
    setDivisionId(id || null);
  }, []);
  return { divisionId, setDivisionId, prefill };
}

/**
 * The picker itself. Renders NOTHING unless the person holds more than one
 * division, and reports the primary as the default the moment it knows it.
 *
 * @param {string} p.companyId
 * @param {string} p.userId      whose divisions to offer (assignee or plan owner)
 * @param {string|null} p.value  currently selected division id
 * @param {function} p.onChange  (divisionId) => void — also called with the
 *                               default (the primary) when the person changes
 * @param {string} [p.label]
 * @param {{id: string, label: string}} [p.locked]  the row's division is not
 *        the person's to choose — an export customer's is always Export
 *        (session 22). Shown read-only and reported as the value.
 */
export default function DivisionPicker({
  companyId,
  userId,
  value,
  onChange,
  label = "Division",
  className = "",
  locked = null,
}) {
  const { options, primaryId, loadedFor } = useDivisionsForUser({ companyId, userId });
  const loaded = !!userId && loadedFor === userId;

  // LOCKED: report the locked division and show it read-only, whatever the
  // person belongs to.
  //
  // And when the lock LIFTS (the customer turned out not to be export, or a
  // different one was chosen), put back what the lock replaced — never leave
  // the row on Export (session 25). What it replaced belongs to the person it
  // was chosen for: if the person changed meanwhile, the new person starts
  // from their own default instead (session 50a).
  const lockedFromRef = useRef(null);   // { lockedId, previous, userId }
  // Set for the one commit in which a lift puts a value back: the default
  // effect below runs in that same commit with the still-locked value in hand,
  // and must not overwrite what was just restored with the primary.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (locked?.id) {
      if (value !== locked.id) {
        if (!lockedFromRef.current) lockedFromRef.current = { lockedId: locked.id, previous: value ?? null, userId };
        onChange(locked.id);
      }
      return;
    }
    const from = lockedFromRef.current;
    if (from) {
      lockedFromRef.current = null;
      if (value === from.lockedId) {
        restoredRef.current = true;
        onChange(from.userId === userId && from.previous !== from.lockedId ? from.previous : null);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked?.id, value]);

  // Default to the primary, and re-default when the selected person changes or
  // when the current value is not one this person belongs to — otherwise
  // switching assignee could silently file the row under the previous
  // assignee's division.
  //
  // REPORTS NOTHING WHEN THERE IS NO CHOICE. For the great majority — one
  // division, no picker on screen — the form sends no division_id at all and
  // the BEFORE INSERT trigger fills it from the owner's primary. Reporting the
  // primary here instead would come to the same number today, but it would make
  // the app the thing that decides, and the trigger (which also covers every
  // other insert path, including the ones with no form at all) the thing that
  // never fires. One rule, in one place.
  //
  // NOTHING UNTIL THIS PERSON'S DIVISIONS ARE KNOWN (session 50a). A fresh
  // mount starts with no options, and treating that as "one division" cleared
  // the value, so by the time the options arrived whatever had been chosen (or
  // loaded for an edit) was gone and the primary took its place. A value that
  // IS one of this person's divisions is never replaced.
  useEffect(() => {
    if (restoredRef.current) { restoredRef.current = false; return; }
    if (locked?.id || !loaded) return;
    if (options.length < 2) {
      if (value) onChange(null);
      return;
    }
    const valid = options.some((o) => o.id === value);
    if (!valid) onChange(primaryId || options[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, options.map((o) => o.id).join(","), primaryId, value, locked?.id]);

  // No person chosen yet: nothing to show. Forms keep the picker mounted while
  // the person is cleared, so the choice and the lock memory above survive.
  if (!userId) return null;

  if (locked?.id) {
    return (
      <div className={className} data-testid="division-locked-export">
        <label className="block text-sm font-medium text-card-foreground mb-1">{label}</label>
        <div className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-muted text-foreground" aria-readonly="true">
          {locked.label}
        </div>
      </div>
    );
  }

  if (options.length < 2) return null;

  return (
    <div className={className}>
      <label className="block text-sm font-medium text-card-foreground mb-1">
        {label}
      </label>
      <select
        value={value || primaryId || ""}
        onChange={(e) => onChange(e.target.value || null)}
        className="w-full border border-border rounded-lg px-3 py-2 text-sm bg-card text-foreground focus:outline-none focus:border-blue-400"
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
            {o.id === primaryId ? " (primary)" : ""}
          </option>
        ))}
      </select>
      <p className="mt-1 text-xs text-muted-foreground">
        This person belongs to {options.length} divisions — the figure is
        counted in the one chosen here, not in both.
      </p>
    </div>
  );
}
