import React, { useState, useEffect, useMemo } from "react";
import useDiscardGuard from "../hooks/useDiscardGuard";
import Input from "./ui/Input";
import Select from "./ui/Select";
import Button from "./ui/Button";
import Icon from "./AppIcon";
import ProductTargetSelector from "./ProductTargetSelector";
import { salesTargetService, userService, activityService } from "../services/supabaseService";
import { useAuth } from "../contexts/AuthContext";
import { useCurrency } from "../contexts/CurrencyContext";
import { capitalize } from "utils/helper";
import { ownAllocation, sumTargetAmount } from "utils/selfTarget";
import { formatLocalDateYMD } from "utils/dateFormat";
import { supabase } from "../lib/supabase";
import DivisionPicker, { useDivisionChoice } from "./DivisionPicker";
import TargetExportNotice from "./TargetExportNotice";
import { useTargetExportLock, targetFormCustomerIds } from "utils/targetExportDivision";
import AnnualAllocationBanner from "./AnnualAllocationBanner";
import {
  fetchAdditionalDivisions, MAX_DIVISIONS_PER_USER,
} from "utils/divisionMembership";
import {
  PRODUCT_TARGET_TYPE,
  calculateProductTargetValue,
  toProductTargetRows,
  validateProductTargets,
  enteredTargetTotal,
} from "../utils/productTargetUtils";

const ManagerSalesTargetAssignment = ({
  onTargetCreated,
  companyId,
  onClose,
  managerTargets = [], // Targets assigned to this manager by director
  existingTeamTargets = [], // Targets already assigned to team
  editingTarget = null, // Target being edited (if any)
  onCancelEdit, // Callback to cancel editing
  onDeleteTarget, // Callback to delete target
}) => {
  const { userProfile } = useAuth();
  const { preferredCurrency, formatCurrency } = useCurrency();

  // Determine if we're in edit mode
  const isEditing = editingTarget !== null;

  // Form state - initialize with editing data if available
  const [selectedSubordinate, setSelectedSubordinate] = useState(
    editingTarget?.assigned_to || ""
  );
  const [targetType, setTargetType] = useState(
    editingTarget?.target_type || "total_value"
  );
  const [formData, setFormData] = useState({
    targetAmount: editingTarget?.target_amount?.toString() || "",
    periodType: "monthly", // Always monthly
    periodStart: editingTarget?.period_start || "",
    periodEnd: editingTarget?.period_end || "",
    notes: editingTarget?.notes || "",
  });
  // Which division this target belongs to (see DivisionPicker). Only a change
  // of person resets it (session 50a); an edit starts from the stored one.
  const {
    divisionId, setDivisionId, prefill: prefillDivision,
  } = useDivisionChoice(selectedSubordinate, editingTarget?.division_id);

  // Month selection state
  const [selectedMonth, setSelectedMonth] = useState("");

  // Generate month options for current year
  const currentYear = new Date().getFullYear();
  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const date = new Date(currentYear, i, 1);
    const monthName = date.toLocaleString('en-US', { month: 'short' });
    return {
      value: `${currentYear}-${String(i + 1).padStart(2, '0')}`,
      label: `${monthName} ${currentYear}`
    };
  });

  // Effect to update form when editingTarget changes
  useEffect(() => {
    if (editingTarget) {
      prefillDivision(editingTarget.assigned_to, editingTarget.division_id);
      setSelectedSubordinate(editingTarget.assigned_to || "");
      setTargetType(editingTarget.target_type || "total_value");
      setFormData({
        targetAmount: editingTarget.target_amount?.toString() || "",
        periodType: "monthly", // Always monthly
        periodStart: editingTarget.period_start || "",
        periodEnd: editingTarget.period_end || "",
        notes: editingTarget.notes || "",
      });
      // Set selected month from editing target
      if (editingTarget.period_start) {
        const date = new Date(editingTarget.period_start);
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        setSelectedMonth(`${year}-${month}`);
      }
    } else {
      // Reset form when not editing
      setSelectedSubordinate("");
      setTargetType("total_value");
      setSelectedMonth("");
      setFormData({
        targetAmount: "",
        periodType: "monthly",
        periodStart: "",
        periodEnd: "",
        notes: "",
      });
    }
  }, [editingTarget]);

  // Client-based target state
  const [clientTargets, setClientTargets] = useState([]);
  const [showCreateClient, setShowCreateClient] = useState(false);
  // An export customer's by-customer target is Export (session 50a).
  const targetCustomerIds = useMemo(() => targetFormCustomerIds(clientTargets), [clientTargets]);
  const exportLock = useTargetExportLock({
    companyId,
    userId: selectedSubordinate,
    targetType,
    contactIds: targetCustomerIds,
    divisionId,
    editingTargetId: isEditing ? editingTarget?.id : null,
  });

  const [newClient, setNewClient] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    company_name: "",
  });

  // Product-based target state
  const [productTargets, setProductTargets] = useState([]);

  // Data state
  const [subordinates, setSubordinates] = useState([]);
  const [subordinateClients, setSubordinateClients] = useState([]);
  const [loading, setLoading] = useState(false);
  // Session 52b: the Create Customer window asks before X / Cancel / Escape
  // throw away what was typed.
  const createClientGuard = useDiscardGuard({ open: showCreateClient, values: newClient, onClose: () => setShowCreateClient(false), disabled: loading });
  const [loadingSubordinates, setLoadingSubordinates] = useState(true);
  const [loadingClients, setLoadingClients] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  // ── live annual-allocation preview ───────────────────────────────────────
  // The value of the row being entered right now, so the banner can show what
  // it does to the remaining allocation BEFORE it is saved. Read-only: it never
  // validates, never blocks, and the submit handler keeps its own computation.
  const pendingAmount = useMemo(
    () => enteredTargetTotal({
      targetType,
      targetAmount: formData.targetAmount,
      clientTargets,
      productTargets,
    }),
    [targetType, formData.targetAmount, clientTargets, productTargets],
  );
  // Only a MONTHLY row spends the year's allocation; a yearly row IS the
  // allocation, so previewing it against itself would be nonsense.
  const pendingMonth = (formData.periodType || "monthly") === "monthly" && formData.periodStart
    ? String(formData.periodStart).slice(0, 7)
    : null;
  // The year the form is working in, not the year it happens to be.
  const allocYear = formData.periodStart
    ? Number(String(formData.periodStart).slice(0, 4))
    : new Date().getFullYear();
  // Bumped after a save so the banner re-reads instead of showing the figures
  // from before the row that was just created.
  const [allocRefresh, setAllocRefresh] = useState(0);


  // Sales Division filter (sales_divisions + users.sales_division_id). Purely a
  // filter on the "Assign To" list: targets are created exactly as before.
  // Hidden while the table or column doesn't exist, so the screen keeps working
  // before the migration is applied.
  const [divisions, setDivisions] = useState([]);
  const [divisionByUser, setDivisionByUser] = useState({});
  const [selectedDivision, setSelectedDivision] = useState("all");
  // Assigning members to a division — the other half of the filter above, which
  // could read users.sales_division_id but never set it. Scoped to this
  // manager's own team plus himself; nothing company-wide here.
  const [showDivisionManager, setShowDivisionManager] = useState(false);
  const [savingDivisionFor, setSavingDivisionFor] = useState(null);
  const [divisionError, setDivisionError] = useState("");
  // Picking a division stages the choice; a Save button per row writes it. The
  // first version saved on change with no button and no confirmation, so there
  // was no way to tell whether anything had happened.
  const [pendingDivision, setPendingDivision] = useState({});
  const [savedDivisionFor, setSavedDivisionFor] = useState(null);
  // ADDITIONAL divisions per user (user_sales_divisions), on top of the primary
  // sales_division_id above. { userId: [divisionId, ...] }, empty for anyone in
  // a single division. Read below alongside the primary, so the "Assign To"
  // filter and the member list both count either route into a division.
  const [extraDivisions, setExtraDivisions] = useState({});
  const [extraOpenFor, setExtraOpenFor] = useState(null);     // which row's popover is open
  const [savingExtraFor, setSavingExtraFor] = useState(null); // "userId:divisionId" being written

  const periodTypes = [
    { value: "weekly", label: "Weekly" },
    { value: "monthly", label: "Monthly" },
    { value: "quarterly", label: "Quarterly" },
    { value: "yearly", label: "Yearly" },
  ];

  // Calculate available budget
  //
  // A target the manager set for HIMSELF lands in both lists: it is a row
  // assigned TO him (so it arrives in managerTargets) and a row assigned BY him
  // (so it arrives in existingTeamTargets). Counted in both it would cancel
  // out, leaving the budget untouched by money he has already earmarked.
  // Excluding it from the allocation side — utils/selfTarget.js — makes it
  // behave exactly like a team member's target: it spends the budget once, and
  // his own allocation stays whatever the Director gave him.
  const calculateAvailableBudget = () => {
    const totalAllocated = sumTargetAmount(ownAllocation(managerTargets));
    const totalAssigned = sumTargetAmount(existingTeamTargets);
    return Math.max(0, totalAllocated - totalAssigned);
  };

  // Load subordinates (managers for heads, supervisors and salesmen for managers)
  useEffect(() => {
    const loadSubordinates = async () => {
      if (!userProfile?.id) return;

      setLoadingSubordinates(true);
      try {
        const { data, error } = await userService.getUserSubordinates(
          userProfile.id
        );

        if (error) throw error;

        // Head can assign to managers, Manager can assign to supervisors and salesmen
        let filtered = [];
        if (userProfile.role === "head") {
          filtered = data?.filter((user) => user.role === "manager") || [];
        } else if (userProfile.role === "manager") {
          filtered = data?.filter(
            (user) => user.role === "supervisor" || user.role === "salesman"
          ) || [];
        }
        setSubordinates(filtered);
      } catch (error) {
        console.error("Error loading subordinates:", error);
        setError("Failed to load team members");
      } finally {
        setLoadingSubordinates(false);
      }
    };

    loadSubordinates();
  }, [userProfile?.id, userProfile?.role]);

  // Load the company's divisions and which one each team member belongs to.
  // Read separately from getUserSubordinates so a missing column can't break
  // the team list itself.
  useEffect(() => {
    const divisionCompanyId = companyId || userProfile?.company_id;
    // Loaded whenever there is a company, not only when the manager has
    // subordinates: he can put HIMSELF in a division, and the divisions have to
    // be listable for that even with an empty team.
    if (!divisionCompanyId) {
      setDivisions([]);
      setDivisionByUser({});
      return;
    }
    let cancelled = false;
    (async () => {
      const [
        { data: divisionRows, error: divisionsError },
        { data: memberRows, error: membersError },
      ] = await Promise.all([
        supabase
          .from("sales_divisions")
          .select("id, name, sort_order")
          .eq("company_id", divisionCompanyId)
          .order("sort_order", { ascending: true }),
        supabase
          .from("users")
          .select("id, sales_division_id")
          .in("id", [userProfile?.id, ...subordinates.map((s) => s.id)].filter(Boolean)),
      ]);
      if (cancelled) return;
      if (divisionsError || membersError) {
        setDivisions([]);
        setDivisionByUser({});
        setExtraDivisions({});
        return;
      }
      setDivisions(divisionRows || []);
      setDivisionByUser(
        Object.fromEntries((memberRows || []).map((m) => [m.id, m.sales_division_id]))
      );

      // Additional divisions, read AFTER the primary and in its own call so a
      // missing user_sales_divisions table cannot break the primary-division
      // control that works without it. fetchAdditionalDivisions already
      // degrades to {} on error rather than throwing.
      const extraByUser = await fetchAdditionalDivisions({
        companyId: divisionCompanyId,
        userIds: [userProfile?.id, ...subordinates.map((s) => s.id)].filter(Boolean),
      });
      if (!cancelled) setExtraDivisions(extraByUser);
    })();
    return () => {
      cancelled = true;
    };
  }, [companyId, userProfile?.company_id, userProfile?.id, subordinates]);

  const showDivisionFilter = divisions.length > 0 && !isEditing;

  // Who this manager may place in a division: his own subtree (the same list the
  // "Assign To" dropdown uses — getUserSubordinates already returns ACTIVE users
  // only, so an inactive person never appears) plus himself. Deliberately not
  // company-wide: assigning outside his team would be an admin concern.
  const assignableMembers = useMemo(() => {
    const self = userProfile?.id
      ? [{
          id: userProfile.id,
          full_name: userProfile.full_name || userProfile.email,
          email: userProfile.email,
          role: userProfile.role,
          isSelf: true,
        }]
      : [];
    const team = (subordinates || []).filter((u) => u.is_active !== false);
    return [...self, ...team];
  }, [userProfile?.id, userProfile?.full_name, userProfile?.email, userProfile?.role, subordinates]);

  // A person belongs to ONE division at a time: sales_division_id is a single
  // column and groupByDivision() (utils/salesDivisionMetrics.js) buckets each
  // user into exactly one division, everything else "Unassigned". So choosing a
  // division replaces the previous one, and "Unassigned" clears it to null.
  const assignDivision = async (userId, divisionId) => {
    if (!userId) return;
    setSavingDivisionFor(userId);
    setDivisionError("");
    const nextId = divisionId === "unassigned" || !divisionId ? null : divisionId;
    try {
      const { error: updateError } = await supabase
        .from("users")
        .update({ sales_division_id: nextId, updated_at: new Date().toISOString() })
        .eq("id", userId);
      if (updateError) throw updateError;
      // Reflect it locally so the filter above and this list agree immediately;
      // a reload reads the same value back from the database.
      setDivisionByUser((prev) => ({ ...prev, [userId]: nextId }));
      setPendingDivision((prev) => { const next = { ...prev }; delete next[userId]; return next; });
      // Visible confirmation that the write landed, not just a silent change.
      setSavedDivisionFor(userId);
      setTimeout(() => setSavedDivisionFor((cur) => (cur === userId ? null : cur)), 2500);
    } catch (err) {
      console.error("assignDivision:", err);
      setDivisionError(
        err?.message || "Could not save the division. Please try again.",
      );
    } finally {
      setSavingDivisionFor(null);
    }
  };

  // Tick or untick one ADDITIONAL division. Each tick is written immediately —
  // a checkbox that needs a separate Save reads as already applied, and this
  // control exists to set several at once, so batching behind one button would
  // make three ticks look like one undoable action.
  const toggleExtraDivision = async (userId, divisionId) => {
    const divisionCompanyId = companyId || userProfile?.company_id;
    if (!divisionCompanyId || savingExtraFor) return;
    const held = extraDivisions[userId] || [];
    const isOn = held.includes(divisionId);
    setSavingExtraFor(`${userId}:${divisionId}`);
    setDivisionError("");
    try {
      if (isOn) {
        const { error } = await supabase
          .from("user_sales_divisions")
          .delete()
          .eq("user_id", userId)
          .eq("division_id", divisionId);
        if (error) throw error;
        setExtraDivisions((p) => ({ ...p, [userId]: held.filter((id) => id !== divisionId) }));
      } else {
        const { error } = await supabase
          .from("user_sales_divisions")
          .upsert(
            { user_id: userId, division_id: divisionId, company_id: divisionCompanyId },
            { onConflict: "user_id,division_id", ignoreDuplicates: true },
          );
        if (error) throw error;
        setExtraDivisions((p) => ({ ...p, [userId]: [...held, divisionId] }));
      }
    } catch (err) {
      console.error("toggleExtraDivision:", err);
      setDivisionError(err?.message || "Could not save the additional divisions.");
    } finally {
      setSavingExtraFor(null);
    }
  };

  // The manager can target HIMSELF, but only once he is a division member —
  // the same condition as anyone else in this list. Without a division he does
  // not appear at all, so nothing changes for a manager who never uses this.
  // (He was previously absent because loadSubordinates only ever returns his
  // supervisors and salesmen. That was the exclusion, not a filtering bug.)
  const selfAsAssignee = useMemo(() => {
    // A manager who belongs to a division only through user_sales_divisions
    // (not as his primary) must still be able to assign himself inside it.
    const inAnyDivision = !!divisionByUser[userProfile?.id]
      || (extraDivisions[userProfile?.id] || []).length > 0;
    if (!userProfile?.id || !inAnyDivision) return null;
    return {
      id: userProfile.id,
      full_name: userProfile.full_name || userProfile.email,
      email: userProfile.email,
      role: userProfile.role,
      isSelf: true,
    };
  }, [userProfile?.id, userProfile?.full_name, userProfile?.email, userProfile?.role, divisionByUser]);

  const assignableTargetPeople = useMemo(
    () => (selfAsAssignee ? [...subordinates, selfAsAssignee] : subordinates),
    [subordinates, selfAsAssignee],
  );

  const visibleSubordinates = useMemo(
    () =>
      !showDivisionFilter || selectedDivision === "all"
        ? assignableTargetPeople
        : assignableTargetPeople.filter(
          (u) => divisionByUser[u.id] === selectedDivision
            || (extraDivisions[u.id] || []).includes(selectedDivision),
        ),
    [showDivisionFilter, selectedDivision, assignableTargetPeople, divisionByUser, extraDivisions]
  );

  const divisionIsEmpty =
    showDivisionFilter &&
    selectedDivision !== "all" &&
    !loadingSubordinates &&
    visibleSubordinates.length === 0;

  const handleDivisionChange = (value) => {
    const next = value || "all"; // Select passes null when cleared
    setSelectedDivision(next);
    if (
      next !== "all" &&
      selectedSubordinate &&
      divisionByUser[selectedSubordinate] !== next
    ) {
      setSelectedSubordinate("");
    }
  };

  // Load subordinate's clients
  useEffect(() => {
    const loadSubordinateClients = async () => {
      if (!selectedSubordinate) {
        setSubordinateClients([]);
        setClientTargets([]);
        return;
      }

      setLoadingClients(true);
      try {
        const { data, error } = await supabase
          .from("contacts")
          .select("*")
          .eq("owner_id", selectedSubordinate)
          .order("company_name", { ascending: true });

        if (error) throw error;

        setSubordinateClients(data || []);

        const initialClientTargets = (data || []).map((client) => ({
          contact_id: client.id,
          contact: client,
          target_amount: "",
          enabled: false,
        }));
        setClientTargets(initialClientTargets);
      } catch (error) {
        console.error("Error loading clients:", error);
        setError("Failed to load customers");
      } finally {
        setLoadingClients(false);
      }
    };

    loadSubordinateClients();
  }, [selectedSubordinate]);

  // Calculate period start and end date when month is selected
  useEffect(() => {
    if (selectedMonth) {
      // Parse year-month format (e.g., "2026-01")
      const [year, month] = selectedMonth.split('-');
      
      // Set start date to first day of the month
      const startDate = new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1);
      const periodStart = formatLocalDateYMD(startDate);

      // Set end date to last day of the month
      const endDate = new Date(parseInt(year, 10), parseInt(month, 10), 0); // Day 0 = last day of previous month
      const periodEnd = formatLocalDateYMD(endDate);

      setFormData((prev) => ({
        ...prev,
        periodStart,
        periodEnd,
      }));
    }
  }, [selectedMonth]);

  const handleInputChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setError("");
  };

  const handleClientTargetChange = (contactId, field, value) => {
    setClientTargets((prev) =>
      prev.map((ct) =>
        ct.contact_id === contactId ? { ...ct, [field]: value } : ct
      )
    );
  };

  const handleCreateClient = async () => {
    if (!newClient.first_name || !newClient.last_name) {
      setError("First name and last name are required");
      return;
    }

    setLoading(true);
    try {
      const { data, error } = await supabase
        .from("contacts")
        .insert({
          ...newClient,
          owner_id: selectedSubordinate,
          status: "active",
        })
        .select()
        .single();

      if (error) throw error;

      setSubordinateClients((prev) => [...prev, data]);
      setClientTargets((prev) => [
        ...prev,
        {
          contact_id: data.id,
          contact: data,
          target_amount: "",
          enabled: true,
        },
      ]);

      setNewClient({
        first_name: "",
        last_name: "",
        email: "",
        phone: "",
        company_name: "",
      });
      setShowCreateClient(false);
      setSuccess("Customer created successfully!");
      setTimeout(() => setSuccess(""), 3000);
    } catch (error) {
      console.error("Error creating client:", error);
      setError("Failed to create customer: " + error.message);
    } finally {
      setLoading(false);
    }
  };

  const calculateTotalClientTarget = () => {
    return clientTargets
      .filter((ct) => ct.enabled && parseFloat(ct.target_amount) > 0)
      .reduce((sum, ct) => sum + parseFloat(ct.target_amount || 0), 0);
  };

  const validateForm = () => {
    if (!selectedSubordinate) {
      setError("Please select a team member to assign the target to");
      return false;
    }

    // Export and local customers in one target, or the export lookup not
    // finished yet (session 50a).
    if (exportLock.blockMessage) {
      setError(exportLock.blockMessage);
      return false;
    }

    if (!formData.periodStart) {
      setError("Please select a start date");
      return false;
    }

    let totalTarget = 0;
    if (targetType === "total_value") {
      if (!formData.targetAmount || parseFloat(formData.targetAmount) <= 0) {
        setError("Please enter a valid target amount");
        return false;
      }
      totalTarget = parseFloat(formData.targetAmount);
    } else if (targetType === "by_clients") {
      const enabledTargets = clientTargets.filter(
        (ct) => ct.enabled && parseFloat(ct.target_amount) > 0
      );
      if (enabledTargets.length === 0) {
        setError("Please assign a target to at least one customer");
        return false;
      }
      totalTarget = calculateTotalClientTarget();
    } else if (targetType === PRODUCT_TARGET_TYPE) {
      const productTargetError = validateProductTargets(productTargets);
      if (productTargetError) {
        setError(productTargetError);
        return false;
      }
      totalTarget = calculateProductTargetValue(productTargets);
    }

    const availableBudget = calculateAvailableBudget();
    if (totalTarget > availableBudget) {
      setError(
        `Target amount (${formatCurrency(
          totalTarget
        )}) exceeds available budget (${formatCurrency(availableBudget)})`
      );
      return false;
    }

    return true;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!validateForm()) return;

    setLoading(true);
    setError("");

    try {
      let totalTarget = 0;
      if (targetType === "total_value") {
        totalTarget = parseFloat(formData.targetAmount);
      } else if (targetType === "by_clients") {
        totalTarget = calculateTotalClientTarget();
      } else if (targetType === PRODUCT_TARGET_TYPE) {
        totalTarget = calculateProductTargetValue(productTargets);
      }
      // All-export customers: Export, whatever the picker last reported.
      const divisionToSave = exportLock.locked?.id || divisionId;

      // If editing, update the existing target
      if (isEditing) {
        const { error: updateError } = await salesTargetService.updateTarget(
          editingTarget.id,
          {
            targetAmount: totalTarget,
            currency: preferredCurrency,
            periodType: formData.periodType,
            periodStart: formData.periodStart,
            periodEnd: formData.periodEnd,
            notes: formData.notes,
            divisionId: divisionToSave,
          }
        );

        if (updateError) throw updateError;

        setSuccess("Sales target updated successfully!");
        setAllocRefresh((n) => n + 1);

        if (onTargetCreated) {
          onTargetCreated();
        }

        if (onCancelEdit) {
          onCancelEdit();
        }
        return;
      }

      const targetData = {
        assignedTo: selectedSubordinate,
        companyId: companyId,
        divisionId: divisionToSave,
        targetAmount: totalTarget,
        currency: preferredCurrency,
        periodType: formData.periodType,
        periodStart: formData.periodStart,
        periodEnd: formData.periodEnd,
        notes: formData.notes,
        targetType: targetType,
      };

      const { data: salesTarget, error: targetError } =
        await salesTargetService.createTarget(targetData);

      if (targetError) throw targetError;

      // Create client targets if applicable
      if (targetType === "by_clients" && salesTarget?.id) {
        const clientTargetsToInsert = clientTargets
          .filter((ct) => ct.enabled && parseFloat(ct.target_amount) > 0)
          .map((ct) => ({
            sales_target_id: salesTarget.id,
            contact_id: ct.contact_id,
            target_amount: parseFloat(ct.target_amount),
            currency: preferredCurrency,
          }));

        if (clientTargetsToInsert.length > 0) {
          await supabase.from("client_targets").insert(clientTargetsToInsert);
        }
      }

      // Create product targets if applicable
      if (targetType === PRODUCT_TARGET_TYPE && salesTarget?.id) {
        const { error: productTargetError } =
          await salesTargetService.createProductTargets(
            salesTarget.id,
            toProductTargetRows(productTargets),
            preferredCurrency
          );

        if (productTargetError) throw productTargetError;
      }

      setSuccess("Sales target assigned successfully!");
      setAllocRefresh((n) => n + 1);

      // Log activity for target assignment
      const assignedUser = subordinates.find(s => s.id === salesTarget.assigned_to);
      await activityService.createActivity({
        type: 'note',
        title: `Sales target assigned to ${assignedUser?.full_name || 'team member'}`,
        description: `${salesTarget.target_amount} ${salesTarget.currency} - ${targetType.replace('_', ' ')} target for ${formData.periodType} period`,
        company_id: companyId,
        owner_id: userProfile?.id,
      }).catch(err => console.error('Error logging target assignment activity:', err));

      if (onTargetCreated) {
        onTargetCreated(salesTarget);
      }

      // Reset form
      setSelectedSubordinate("");
      setTargetType("total_value");
      setFormData({
        targetAmount: "",
        periodType: "monthly",
        periodStart: "",
        periodEnd: "",
        notes: "",
      });
      setClientTargets([]);
      setProductTargets([]);
    } catch (error) {
      console.error(
        isEditing ? "Error updating target:" : "Error creating target:",
        error
      );
      setError(
        error.message ||
          (isEditing
            ? "Failed to update sales target"
            : "Failed to create sales target")
      );
    } finally {
      setLoading(false);
    }
  };

  const availableBudget = calculateAvailableBudget();

  return (
    <div className="bg-card border border-border rounded-lg p-6">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <div
            className={`p-2 rounded-lg ${
              isEditing
                ? "bg-amber-100 dark:bg-amber-900"
                : "bg-blue-100 dark:bg-blue-900"
            }`}
          >
            <Icon
              name={isEditing ? "Pencil" : "Target"}
              size={24}
              className={
                isEditing
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-blue-600 dark:text-blue-400"
              }
            />
          </div>
          <div>
            <h3 className="text-lg font-semibold text-card-foreground">
              {isEditing ? "Edit Sales Target" : "Assign Sales Target"}
            </h3>
            <p className="text-sm text-muted-foreground">
              {isEditing
                ? "Modify the target details below. Target type cannot be changed."
                : "Assign targets to your supervisors and salesmen"}
            </p>
          </div>
        </div>
        {(onClose || (isEditing && onCancelEdit)) && (
          <Button
            variant="ghost"
            size="icon"
            onClick={isEditing ? onCancelEdit : onClose}
          >
            <Icon name="X" size={20} />
          </Button>
        )}
      </div>

      {/* Available Budget Info */}
      <div className="mb-6 p-4 bg-muted rounded-lg">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-card-foreground">
              Available Budget
            </p>
            <p className="text-xs text-muted-foreground">
              From your allocated targets
            </p>
          </div>
          <div
            className={`text-xl font-bold ${
              availableBudget > 0 ? "text-green-600" : "text-red-600"
            }`}
          >
            {formatCurrency(availableBudget)}
          </div>
        </div>
        {availableBudget <= 0 && (
          <p className="mt-2 text-xs text-red-600">
            ⚠️ You have no remaining budget. Request more from your director.
          </p>
        )}
      </div>

      {/* Success Message */}
      {success && (
        <div className="mb-4 p-3 bg-green-50 dark:bg-green-950 border border-green-200 dark:border-green-800 rounded-lg">
          <div className="flex items-center gap-2 text-green-700 dark:text-green-300">
            <Icon name="CheckCircle" size={16} />
            <span className="text-sm">{success}</span>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* The year's allocation, above the form that spends it. Renders
            nothing unless this manager holds a yearly row for the year. */}
        <AnnualAllocationBanner
          companyId={companyId || userProfile?.company_id}
          managerId={userProfile?.id}
          year={allocYear}
          pendingMonth={pendingMonth}
          pendingAmount={pendingAmount}
          refreshKey={allocRefresh}
        />
        {/* Sales Division filter */}
        {showDivisionFilter && (
          <div className="space-y-2">
            <label className="text-sm font-medium text-card-foreground">
              Sales Division
            </label>
            <Select
              value={selectedDivision}
              onChange={handleDivisionChange}
              options={[
                { value: "all", label: "All Divisions" },
                ...divisions.map((d) => ({ value: d.id, label: d.name })),
              ]}
            />

            {/* The other half of the filter above: put people IN a division.
                Manual by design — a new joiner is assigned here when they
                arrive, nothing happens automatically. */}
            <button
              type="button"
              onClick={() => setShowDivisionManager((v) => !v)}
              className="mt-2 flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700"
            >
              <Icon name={showDivisionManager ? "ChevronUp" : "Users"} size={13} />
              {showDivisionManager ? "Hide division members" : "Manage division members"}
            </button>

            {showDivisionManager && (
              <div className="mt-2 rounded-xl border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground mb-2">
                  Your team and yourself. Pick a division, then press <strong>Save</strong> on that
                  row. Each person is in one division at a time — saving a new one replaces the old.
                </p>
                {divisionError && (
                  <p className="text-xs text-destructive flex items-center gap-1 mb-2">
                    <Icon name="AlertCircle" size={12} />
                    {divisionError}
                  </p>
                )}
                {assignableMembers.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {loadingSubordinates ? "Loading team…" : "No team members to assign."}
                  </p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {assignableMembers.map((member) => {
                      const current = divisionByUser[member.id] || "unassigned";
                      const chosen = pendingDivision[member.id] ?? current;
                      const isDirty = chosen !== current;
                      const isSaving = savingDivisionFor === member.id;
                      const extras = extraDivisions[member.id] || [];
                      const primaryCount = current === "unassigned" ? 0 : 1;
                      const atCap = primaryCount + extras.length >= MAX_DIVISIONS_PER_USER;
                      return (
                        <div
                          key={member.id}
                          className="bg-card rounded-lg border border-border px-3 py-2"
                        >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <span className="text-xs font-medium text-card-foreground truncate block">
                              {member.full_name || member.email}
                              {member.isSelf && (
                                <span className="ml-1 text-[10px] font-semibold text-blue-600">(you)</span>
                              )}
                            </span>
                            <span className="text-[11px] text-muted-foreground">
                              {capitalize(member.role || "")}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <div className="w-40">
                              <Select
                                value={chosen}
                                onChange={(value) =>
                                  setPendingDivision((prev) => ({
                                    ...prev,
                                    [member.id]: value || "unassigned",
                                  }))
                                }
                                disabled={isSaving}
                                options={[
                                  { value: "unassigned", label: "— Unassigned —" },
                                  ...divisions.map((d) => ({ value: d.id, label: d.name })),
                                ]}
                              />
                            </div>
                            {savedDivisionFor === member.id && !isDirty ? (
                              <span className="w-16 text-[11px] font-semibold text-green-600 flex items-center gap-1">
                                <Icon name="Check" size={12} /> Saved
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={!isDirty || isSaving}
                                onClick={() => assignDivision(member.id, chosen)}
                                className={`w-16 px-2 py-1 rounded-lg border text-[11px] font-medium ${
                                  isDirty && !isSaving
                                    ? "border-green-300 text-green-700 hover:bg-green-50"
                                    : "border-border text-muted-foreground opacity-50 cursor-not-allowed"
                                }`}
                              >
                                {isSaving ? "Saving…" : "Save"}
                              </button>
                            )}
                          </div>
                        </div>

                        {/* ADDITIONAL divisions — one dropdown with a checkbox
                            per division, so 2, 3 or 4 can be ticked in one
                            place rather than one toggle per division. The
                            primary above is unchanged and still single-select. */}
                        {divisions.length > 1 && (
                          <div className="relative mt-1.5">
                            <button
                              type="button"
                              onClick={() => setExtraOpenFor((cur) => (cur === member.id ? null : member.id))}
                              className="flex items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                            >
                              <Icon name={extraOpenFor === member.id ? "ChevronDown" : "ChevronRight"} size={12} />
                              {extras.length > 0
                                ? `Also in ${extras.length} more division${extras.length === 1 ? "" : "s"}`
                                : "Add more divisions"}
                            </button>

                            {extraOpenFor === member.id && (
                              <div className="absolute z-20 mt-1 w-64 bg-popover border border-border rounded-lg shadow-enterprise-md p-1">
                                <p className="px-2 py-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                                  Additional divisions ({primaryCount + extras.length} of {MAX_DIVISIONS_PER_USER})
                                </p>
                                {divisions.map((d) => {
                                  const isPrimary = d.id === current;
                                  const checked = extras.includes(d.id);
                                  const busy = savingExtraFor === `${member.id}:${d.id}`;
                                  // The primary is shown ticked and disabled:
                                  // it IS a division they belong to, and
                                  // hiding it would look like it was missing.
                                  const disabled = isPrimary || busy || (!checked && atCap);
                                  return (
                                    <label
                                      key={d.id}
                                      className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-xs ${
                                        disabled ? "opacity-60" : "hover:bg-muted cursor-pointer"
                                      }`}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={isPrimary || checked}
                                        disabled={disabled}
                                        onChange={() => toggleExtraDivision(member.id, d.id)}
                                        className="w-3.5 h-3.5"
                                      />
                                      <span className="flex-1 truncate">{d.name}</span>
                                      {isPrimary && (
                                        <span className="text-[10px] text-muted-foreground">primary</span>
                                      )}
                                      {busy && <span className="text-[10px] text-muted-foreground">saving…</span>}
                                    </label>
                                  );
                                })}
                                {atCap && (
                                  <p className="px-2 py-1 text-[10px] text-amber-700">
                                    {MAX_DIVISIONS_PER_USER} divisions is the limit — untick one to add another.
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Select Team Member */}
        <div className="space-y-2">
          <label className="text-sm font-medium text-card-foreground">
            Assign To
          </label>
          {divisionIsEmpty ? (
            <div className="flex items-center gap-2 p-4 rounded-lg border border-dashed border-border text-sm text-muted-foreground">
              <Icon name="Users" size={16} className="flex-shrink-0" />
              No team members assigned to this division yet
            </div>
          ) : (
            <Select
              value={selectedSubordinate}
              onChange={setSelectedSubordinate}
              placeholder={
                loadingSubordinates ? "Loading..." : "Select team member"
              }
              disabled={isEditing || loadingSubordinates || availableBudget <= 0}
              options={visibleSubordinates.map((user) => ({
                value: user.id,
                label: `${user.full_name || user.email} (${capitalize(
                  user.role
                )})${user.isSelf ? " — yourself" : ""}`,
              }))}
            />
          )}
          {isEditing && (
            <p className="text-xs text-muted-foreground">
              Team member cannot be changed when editing
            </p>
          )}
        </div>

        {/* Division — ONLY for someone who belongs to more than one, or locked
            to Export for an export customer's by-customer target. Kept mounted
            while no one is chosen (it renders nothing then), so the choice
            survives the form clearing after a save (session 50a). */}
        <DivisionPicker
          companyId={companyId}
          userId={selectedSubordinate || null}
          value={divisionId}
          onChange={setDivisionId}
          locked={exportLock.locked}
        />
        {/* Target Type Selection */}
        {selectedSubordinate && (
          <div className="space-y-3">
            <label className="text-sm font-medium text-card-foreground">
              Target Type
              {isEditing && (
                <span className="ml-2 text-xs text-amber-600 font-normal">
                  (Cannot be changed)
                </span>
              )}
            </label>
            <div
              className={`grid grid-cols-3 gap-3 ${
                isEditing ? "opacity-60 pointer-events-none" : ""
              }`}
            >
              <button
                type="button"
                onClick={() => !isEditing && setTargetType("total_value")}
                disabled={isEditing}
                className={`p-4 rounded-lg border-2 transition-all text-left ${
                  targetType === "total_value"
                    ? "border-blue-500 bg-blue-50 dark:bg-blue-950"
                    : "border-border hover:border-blue-300"
                } ${isEditing ? "cursor-not-allowed" : ""}`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <Icon
                    name="DollarSign"
                    size={20}
                    className={
                      targetType === "total_value"
                        ? "text-blue-600"
                        : "text-muted-foreground"
                    }
                  />
                  <span
                    className={`font-medium ${
                      targetType === "total_value"
                        ? "text-blue-600"
                        : "text-card-foreground"
                    }`}
                  >
                    Total Value
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Set a single target amount
                </p>
              </button>

              <button
                type="button"
                onClick={() => !isEditing && setTargetType("by_clients")}
                disabled={isEditing}
                className={`p-4 rounded-lg border-2 transition-all text-left ${
                  targetType === "by_clients"
                    ? "border-blue-500 bg-blue-50 dark:bg-blue-950"
                    : "border-border hover:border-blue-300"
                } ${isEditing ? "cursor-not-allowed" : ""}`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <Icon
                    name="Users"
                    size={20}
                    className={
                      targetType === "by_clients"
                        ? "text-blue-600"
                        : "text-muted-foreground"
                    }
                  />
                  <span
                    className={`font-medium ${
                      targetType === "by_clients"
                        ? "text-blue-600"
                        : "text-card-foreground"
                    }`}
                  >
                    By Customers
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Assign targets per customer
                </p>
              </button>

              <button
                type="button"
                onClick={() => !isEditing && setTargetType(PRODUCT_TARGET_TYPE)}
                disabled={isEditing}
                className={`p-4 rounded-lg border-2 transition-all text-left ${
                  targetType === PRODUCT_TARGET_TYPE
                    ? "border-blue-500 bg-blue-50 dark:bg-blue-950"
                    : "border-border hover:border-blue-300"
                } ${isEditing ? "cursor-not-allowed" : ""}`}
              >
                <div className="flex items-center gap-2 mb-2">
                  <Icon
                    name="Package"
                    size={20}
                    className={
                      targetType === PRODUCT_TARGET_TYPE
                        ? "text-blue-600"
                        : "text-muted-foreground"
                    }
                  />
                  <span
                    className={`font-medium ${
                      targetType === PRODUCT_TARGET_TYPE
                        ? "text-blue-600"
                        : "text-card-foreground"
                    }`}
                  >
                    By Product
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Assign quantity or value targets per product
                </p>
              </button>
            </div>
          </div>
        )}

        {/* Month Selection */}
        {selectedSubordinate && (
          <div className="space-y-2">
            <label className="text-sm font-medium text-card-foreground">
              Select Month
            </label>
            <Select
              value={selectedMonth}
              onChange={(value) => setSelectedMonth(value)}
              options={monthOptions}
              placeholder="Select a month"
            />
          </div>
        )}

        {/* Total Value Target */}
        {selectedSubordinate && targetType === "total_value" && (
          <div className="space-y-2">
            <label className="text-sm font-medium text-card-foreground">
              Target Amount ({preferredCurrency})
            </label>
            <Input
              type="number"
              value={formData.targetAmount}
              onChange={(e) =>
                handleInputChange("targetAmount", e.target.value)
              }
              placeholder="Enter target amount"
              step="0.01"
              min="0"
              max={availableBudget}
            />
            <p className="text-xs text-muted-foreground">
              Maximum: {formatCurrency(availableBudget)}
            </p>
          </div>
        )}

        {/* Client-Based Targets */}
        {selectedSubordinate && targetType === "by_clients" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-card-foreground">
                Customer Targets
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowCreateClient(true)}
              >
                <Icon name="Plus" size={14} className="mr-1" />
                Add Customer
              </Button>
            </div>

            {loadingClients ? (
              <div className="flex items-center justify-center py-8">
                <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
              </div>
            ) : subordinateClients.length === 0 ? (
              <div className="text-center py-8 bg-muted/50 rounded-lg border border-dashed border-border">
                <Icon
                  name="Users"
                  size={32}
                  className="mx-auto text-muted-foreground mb-2"
                />
                <p className="text-sm text-muted-foreground">
                  No customers found.
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={() => setShowCreateClient(true)}
                >
                  <Icon name="Plus" size={14} className="mr-1" />
                  Create First Customer
                </Button>
              </div>
            ) : (
              <div className="space-y-2 max-h-60 overflow-y-auto border border-border rounded-lg">
                {clientTargets.map((ct) => (
                  <div
                    key={ct.contact_id}
                    className={`flex items-center gap-4 p-3 hover:bg-muted/50 transition-colors ${
                      ct.enabled ? "bg-blue-50 dark:bg-blue-950" : ""
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={ct.enabled}
                      onChange={(e) =>
                        handleClientTargetChange(
                          ct.contact_id,
                          "enabled",
                          e.target.checked
                        )
                      }
                      className="w-4 h-4 rounded border-border text-blue-600 focus:ring-blue-500"
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-card-foreground truncate">
                        {ct.contact.first_name} {ct.contact.last_name}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {ct.contact.company_name ||
                          ct.contact.email ||
                          "No company"}
                      </p>
                    </div>
                    <div className="w-28">
                      <Input
                        type="number"
                        value={ct.target_amount}
                        onChange={(e) =>
                          handleClientTargetChange(
                            ct.contact_id,
                            "target_amount",
                            e.target.value
                          )
                        }
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                        disabled={!ct.enabled}
                        className="text-sm"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {clientTargets.some((ct) => ct.enabled) && (
              <div className="flex items-center justify-between p-3 bg-muted rounded-lg">
                <span className="text-sm font-medium text-card-foreground">
                  Total:
                </span>
                <span
                  className={`text-lg font-bold ${
                    calculateTotalClientTarget() > availableBudget
                      ? "text-red-600"
                      : "text-blue-600"
                  }`}
                >
                  {formatCurrency(calculateTotalClientTarget())}
                </span>
              </div>
            )}
            <TargetExportNotice lock={exportLock} />
          </div>
        )}

        <ProductTargetSelector
          active={selectedSubordinate && targetType === PRODUCT_TARGET_TYPE}
          productTargets={productTargets}
          setProductTargets={setProductTargets}
          formatCurrency={formatCurrency}
          accentClass="text-blue-600"
          selectedBgClass="bg-blue-50 dark:bg-blue-950"
        />

        {/* Create Client Modal */}
        {showCreateClient && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
            <div className="bg-card border border-border rounded-lg p-6 w-full max-w-md mx-4 max-h-[90vh] flex flex-col" {...createClientGuard.armProps}>
              <div className="flex items-center justify-between mb-4 flex-shrink-0">
                <h4 className="text-lg font-semibold text-card-foreground">
                  Create New Customer
                </h4>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={createClientGuard.requestClose}
                >
                  <Icon name="X" size={16} />
                </Button>
              </div>

              <div className="space-y-4 flex-1 overflow-y-auto min-h-0">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="text-sm font-medium text-card-foreground mb-1 block">
                      First Name *
                    </label>
                    <Input
                      value={newClient.first_name}
                      onChange={(e) =>
                        setNewClient((prev) => ({
                          ...prev,
                          first_name: e.target.value,
                        }))
                      }
                      placeholder="First name"
                    />
                  </div>
                  <div>
                    <label className="text-sm font-medium text-card-foreground mb-1 block">
                      Last Name *
                    </label>
                    <Input
                      value={newClient.last_name}
                      onChange={(e) =>
                        setNewClient((prev) => ({
                          ...prev,
                          last_name: e.target.value,
                        }))
                      }
                      placeholder="Last name"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-sm font-medium text-card-foreground mb-1 block">
                    Company Name
                  </label>
                  <Input
                    value={newClient.company_name}
                    onChange={(e) =>
                      setNewClient((prev) => ({
                        ...prev,
                        company_name: e.target.value,
                      }))
                    }
                    placeholder="Company name"
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-card-foreground mb-1 block">
                    Email
                  </label>
                  <Input
                    type="email"
                    value={newClient.email}
                    onChange={(e) =>
                      setNewClient((prev) => ({
                        ...prev,
                        email: e.target.value,
                      }))
                    }
                    placeholder="email@example.com"
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-card-foreground mb-1 block">
                    Phone
                  </label>
                  <Input
                    value={newClient.phone}
                    onChange={(e) =>
                      setNewClient((prev) => ({
                        ...prev,
                        phone: e.target.value,
                      }))
                    }
                    placeholder="+1 (555) 000-0000"
                  />
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={createClientGuard.requestClose}
                    className="flex-1"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleCreateClient}
                    disabled={loading}
                    className="flex-1"
                  >
                    {loading ? "Creating..." : "Create Customer"}
                  </Button>
                </div>
              </div>
            </div>
            {createClientGuard.dialog}
          </div>
        )}

        {/* Notes */}
        {selectedSubordinate && (
          <div className="space-y-2">
            <label className="text-sm font-medium text-card-foreground">
              Notes (Optional)
            </label>
            <textarea
              value={formData.notes}
              onChange={(e) => handleInputChange("notes", e.target.value)}
              placeholder="Add any additional notes..."
              rows={3}
              className="w-full px-3 py-2 bg-background border border-input rounded-md text-card-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:border-transparent resize-none"
            />
          </div>
        )}

        {/* Error Display */}
        {error && (
          <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-md">
            <div className="flex items-center text-sm text-destructive">
              <Icon name="AlertCircle" size={16} className="mr-2" />
              {error}
            </div>
          </div>
        )}

        {/* Submit Button */}
        {selectedSubordinate && (
          <div className="flex items-center justify-between pt-4 border-t border-border">
            {/* Delete Button (only in edit mode) */}
            <div>
              {isEditing && onDeleteTarget && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={onDeleteTarget}
                  disabled={loading}
                  className="text-red-600 hover:text-red-700 hover:bg-red-50 border-red-200"
                >
                  <Icon name="Trash2" size={16} className="mr-2" />
                  Delete Target
                </Button>
              )}
            </div>

            <div className="flex items-center gap-3">
              {(onClose || (isEditing && onCancelEdit)) && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={isEditing ? onCancelEdit : onClose}
                  disabled={loading}
                >
                  Cancel
                </Button>
              )}
              <Button
                type="submit"
                disabled={
                  loading ||
                  loadingSubordinates ||
                  (!isEditing && availableBudget <= 0)
                }
              >
                {loading ? (
                  <div className="flex items-center">
                    <div className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin mr-2" />
                    {isEditing ? "Saving..." : "Assigning..."}
                  </div>
                ) : (
                  <div className="flex items-center">
                    <Icon
                      name={isEditing ? "Save" : "Target"}
                      size={16}
                      className="mr-2"
                    />
                    {isEditing ? "Save Changes" : "Assign Target"}
                  </div>
                )}
              </Button>
            </div>
          </div>
        )}
      </form>
    </div>
  );
};

export default ManagerSalesTargetAssignment;
