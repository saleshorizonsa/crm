import { supabase } from "../lib/supabase";
import { stageLabel } from "utils/stageLabels";
import { calculateLeadScore } from "../utils/leadScoring";
import { handleTargetChange } from "../utils/targetChangeHandler";
import { forecastFieldsFor } from "../utils/forecastCalc";
// A deal's plan item must never be left orphaned by a delete — one rule, in
// one place, called by both delete paths below.
import {
  releasePlanItemsForDeal,
  restorePlanItems,
  fetchPlanItemsForDeal,
  RELEASE_STATUS,
} from "../utils/planItemRelease";
// The shared definitions of Target and Achieved. getMonthlyTarget and
// getScopeMonthlyTotals below are consumers of these, not second copies.
import {
  fetchMonthlyTargets,
  targetPerPerson,
  fetchAchieved,
  fetchContributors,
  fetchAchievedOnlyUsers,
  wonNotInvoicedList,
  summarizeWonNotInvoiced,
  computeAnnualTarget,
} from "../utils/planningCalculations";
// Whose revenue and target count. The Forecast service resolves it the same
// way every other screen does rather than taking whatever assignees a
// sales_targets query happens to return.
import { fetchAchieverIds, totalsScopeOpts } from "../utils/achieverScope";
import { wholePeriodOf } from "../utils/dashboardDateUtils";
import { fetchAllRows } from "../utils/fetchAllRows";
// The returns importer's own matcher, so correcting an invoice number re-matches
// returns by exactly the rule that matched them on import.
import { indexDealsByInvoice, dealsForInvoice } from "../utils/salesReturnsImport";

// ========================================
// AUTH SERVICES
// ========================================

export const authService = {
  // Get current session
  async getSession() {
    try {
      const {
        data: { session },
        error,
      } = await supabase.auth.getSession();
      return { session, error };
    } catch (error) {
      return { session: null, error };
    }
  },

  // Sign in with email
  async signInWithEmail(email, password) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Sign out
  async signOut() {
    try {
      const { error } = await supabase.auth.signOut();
      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Get current user
  async getCurrentUser() {
    try {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();
      console.log("user", user);
      return { user, error };
    } catch (error) {
      return { user: null, error };
    }
  },
};

// ========================================
// COMPANY SERVICES
// ========================================

export const companyService = {
  // Get user's company
  async getUserCompany() {
    console.log("Hello");
    try {
      const { user, error: userError } = await authService.getCurrentUser();
      if (userError || !user) return { data: null, error: userError };

      const { data, error } = await supabase
        .from("users")
        .select("company:companies(*)")
        .eq("id", user.id)
        .single();

      console.log("User", user.id);
      console.log("Company", data);
      return { data: data?.company, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get company metrics
  async getCompanyMetrics(companyId) {
    try {
      const metricsPromises = [
        // Get total contacts (filter by owner's company)
        supabase
          .from("contacts")
          .select(
            `
            id,
            owner:users!owner_id(company_id)
          `,
          )
          .then(({ data, error }) => {
            if (error) return { count: 0, error };
            const filtered =
              data?.filter(
                (contact) => contact.owner?.company_id === companyId,
              ) || [];
            return { count: filtered.length, error: null };
          }),
        // Get deals metrics and pipeline stages
        supabase
          .from("deals")
          .select("stage, amount, currency")
          .eq("company_id", companyId),
        // Get active tasks count
        supabase
          .from("tasks")
          .select("id", { count: "exact" })
          .eq("company_id", companyId)
          .neq("status", "completed"),
      ];

      const [
        { count: totalContacts, error: contactsError },
        { data: dealsData, error: pipelineError },
        { count: activeTasks, error: tasksError },
      ] = await Promise.all(metricsPromises);

      if (contactsError || pipelineError || tasksError) {
        return {
          data: null,
          error: contactsError || pipelineError || tasksError,
        };
      }

      // Calculate pipeline value and stages from deals data
      const pipelineValue =
        dealsData?.reduce((acc, deal) => acc + (deal.amount || 0), 0) || 0;

      // Group deals by stage
      const stageGroups = dealsData?.reduce((acc, deal) => {
        const stage = deal.stage || "lead";
        acc[stage] = acc[stage] || { stage, count: 0, total_value: 0 };
        acc[stage].count += 1;
        acc[stage].total_value += deal.amount || 0;
        return acc;
      }, {});

      const pipelineStages = Object.values(stageGroups || {});

      const metrics = {
        totalContacts: totalContacts || 0,
        pipelineValue,
        activeTasks: activeTasks || 0,
        pipelineStages,
        totalDeals: dealsData?.length || 0,
      };

      return { data: metrics, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get sales data for charts (generate from deals data)
  async getSalesData(companyId, periodType = "monthly") {
    try {
      // Get deals data and generate sales chart data
      const { data: deals, error } = await fetchAllRows(() => supabase
        .from("deals")
        .select("stage, amount, created_at, closed_at", { count: "exact" })
        .eq("company_id", companyId)
        .order("created_at"));

      if (error) return { data: [], error };

      // Group deals by pipeline stage for chart
      const pipelineData =
        deals?.reduce((acc, deal) => {
          const stage = deal.stage || "unknown";
          const existingStage = acc.find((item) => item.name === stage);

          if (existingStage) {
            existingStage.value += deal.amount || 0;
            existingStage.count += 1;
          } else {
            acc.push({
              name: stage,
              value: deal.amount || 0,
              count: 1,
            });
          }
          return acc;
        }, []) || [];

      return { data: pipelineData, error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get all companies (for directors)
  async getAllCompanies(activeOnly = true) {
    try {
      let query = supabase.from("companies").select("*");

      // Filter by active status unless explicitly requesting all
      if (activeOnly) {
        query = query.eq("is_active", true);
      }

      query = query.order("name", { ascending: true });

      const { data, error } = await query;

      return { data, error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Update company active status (admin only)
  async updateCompanyStatus(companyId, isActive) {
    try {
      const { data, error } = await supabase
        .from("companies")
        .update({ is_active: isActive, updated_at: new Date().toISOString() })
        .eq("id", companyId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update company fields (name, tagline, branding) — admin only
  async updateCompany(companyId, updates) {
    try {
      const { data, error } = await supabase
        .from("companies")
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq("id", companyId)
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get per-company record counts for the admin company cards
  async getCompanyStats(companyId) {
    try {
      const [
        { count: userCount },
        { count: dealCount },
        { count: contactCount },
        { count: productCount },
      ] = await Promise.all([
        supabase.from("users")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId)
          .eq("is_active", true),
        supabase.from("deals")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId),
        supabase.from("contacts")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId),
        supabase.from("products")
          .select("id", { count: "exact", head: true })
          .eq("company_id", companyId)
          .eq("is_active", true),
      ]);

      return {
        users:    userCount    || 0,
        deals:    dealCount    || 0,
        contacts: contactCount || 0,
        products: productCount || 0,
      };
    } catch {
      return { users: 0, deals: 0, contacts: 0, products: 0 };
    }
  },

  // Get team metrics for specific user IDs
  async getTeamMetrics(companyId, userIds = []) {
    try {
      const results = await Promise.all([
        // Team deals (paged, G6)
        fetchAllRows(() => supabase
          .from("deals")
          .select("amount, final_amount, stage", { count: "exact" })
          .eq("company_id", companyId)
          .in("owner_id", userIds)),
        // Team contacts
        supabase
          .from("contacts")
          .select("id, owner_id")
          .in("owner_id", userIds),
        // Team tasks
        supabase
          .from("tasks")
          .select("id")
          .eq("company_id", companyId)
          .or(
            `assigned_to.in.(${userIds.join(
              ",",
            )}),created_by.in.(${userIds.join(",")})`,
          ),
      ]);

      const [dealsResult, contactsResult, tasksResult] = results;

      const deals = dealsResult.data || [];
      const contacts = contactsResult.data || [];
      const tasks = tasksResult.data || [];

      const wonDeals = deals.filter((deal) => deal.stage === "won");
      const teamRevenue = wonDeals.reduce(
        (sum, deal) => sum + (parseFloat(deal.final_amount || deal.amount) || 0),
        0,
      );

      return {
        data: {
          teamRevenue,
          teamDeals: deals.length,
          teamContacts: contacts.length,
          teamTasks: tasks.length,
        },
        error: null,
      };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get team sales data for chart
  async getTeamSalesData(companyId, userIds = []) {
    try {
      const { data, error } = await fetchAllRows(() => supabase
        .from("deals")
        .select("amount, created_at, stage", { count: "exact" })
        .eq("company_id", companyId)
        .in("owner_id", userIds)
        .order("created_at", { ascending: true }));

      if (error) return { data: [], error };

      // Group by month for chart data
      const salesData = (data || []).reduce((acc, deal) => {
        const date = new Date(deal.created_at);
        const monthKey = `${date.getFullYear()}-${date.getMonth() + 1}`;

        if (!acc[monthKey]) {
          acc[monthKey] = { period: monthKey, revenue: 0, deals: 0 };
        }

        if (deal.stage === "won") {
          acc[monthKey].revenue += parseFloat(deal.amount) || 0;
        }
        acc[monthKey].deals += 1;

        return acc;
      }, {});

      return { data: Object.values(salesData), error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get user-specific metrics
  async getUserMetrics(companyId, userId) {
    try {
      const results = await Promise.all([
        // User deals
        supabase
          .from("deals")
          .select("amount, final_amount, stage")
          .eq("company_id", companyId)
          .eq("owner_id", userId),
        // User contacts
        supabase.from("contacts").select("id").eq("owner_id", userId),
        // User tasks
        supabase
          .from("tasks")
          .select("id")
          .eq("company_id", companyId)
          .or(`assigned_to.eq.${userId},created_by.eq.${userId}`),
      ]);

      const [dealsResult, contactsResult, tasksResult] = results;

      const deals = dealsResult.data || [];
      const contacts = contactsResult.data || [];
      const tasks = tasksResult.data || [];

      const wonDeals = deals.filter((deal) => deal.stage === "won");
      const myRevenue = wonDeals.reduce(
        (sum, deal) => sum + (parseFloat(deal.final_amount || deal.amount) || 0),
        0,
      );

      return {
        data: {
          myRevenue,
          myDeals: deals.length,
          myContacts: contacts.length,
          myTasks: tasks.length,
        },
        error: null,
      };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get user sales data for chart
  async getUserSalesData(companyId, userId) {
    try {
      const { data, error } = await supabase
        .from("deals")
        .select("amount, created_at, stage")
        .eq("company_id", companyId)
        .eq("owner_id", userId)
        .order("created_at", { ascending: true });

      if (error) return { data: [], error };

      // Group by month for chart data
      const salesData = (data || []).reduce((acc, deal) => {
        const date = new Date(deal.created_at);
        const monthKey = `${date.getFullYear()}-${date.getMonth() + 1}`;

        if (!acc[monthKey]) {
          acc[monthKey] = { period: monthKey, revenue: 0, deals: 0 };
        }

        if (deal.stage === "won") {
          acc[monthKey].revenue += parseFloat(deal.amount) || 0;
        }
        acc[monthKey].deals += 1;

        return acc;
      }, {});

      return { data: Object.values(salesData), error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Calculate percentage change between current and previous period
  async calculateTrendChange(
    companyId,
    userId,
    metric = "revenue",
    periodDays = 30,
    viewAll = false,
  ) {
    try {
      // Guard: Return early if companyId is not provided
      if (!companyId) {
        return { change: 0, currentValue: 0, previousValue: 0, error: null };
      }

      const now = new Date();
      const currentPeriodStart = new Date(
        now.getTime() - periodDays * 24 * 60 * 60 * 1000,
      );
      const previousPeriodStart = new Date(
        currentPeriodStart.getTime() - periodDays * 24 * 60 * 60 * 1000,
      );

      let query = supabase
        .from("deals")
        .select("amount, final_amount, created_at, stage, closed_at")
        .eq("company_id", companyId);

      // Owner-level visibility unless viewAll is explicitly true
      if (userId && !viewAll) {
        query = query.eq("owner_id", userId);
      }

      const { data, error } = await query;
      if (error) return { change: 0, error };

      const currentPeriodData =
        data?.filter((deal) => {
          const dealDate = new Date(deal.created_at);
          return dealDate >= currentPeriodStart && dealDate <= now;
        }) || [];

      const previousPeriodData =
        data?.filter((deal) => {
          const dealDate = new Date(deal.created_at);
          return (
            dealDate >= previousPeriodStart && dealDate < currentPeriodStart
          );
        }) || [];

      let currentValue = 0;
      let previousValue = 0;

      if (metric === "revenue") {
        currentValue = currentPeriodData
          .filter((d) => d.stage === "won")
          .reduce((sum, d) => sum + parseFloat(d.final_amount || d.amount || 0), 0);
        previousValue = previousPeriodData
          .filter((d) => d.stage === "won")
          .reduce((sum, d) => sum + parseFloat(d.final_amount || d.amount || 0), 0);
      } else if (metric === "deals") {
        currentValue = currentPeriodData.filter(
          (d) => d.stage === "won",
        ).length;
        previousValue = previousPeriodData.filter(
          (d) => d.stage === "won",
        ).length;
      } else if (metric === "winRate") {
        const currentWon = currentPeriodData.filter(
          (d) => d.stage === "won",
        ).length;
        const currentTotal =
          currentPeriodData.filter((d) => d.closed_at).length || 1;
        const previousWon = previousPeriodData.filter(
          (d) => d.stage === "won",
        ).length;
        const previousTotal =
          previousPeriodData.filter((d) => d.closed_at).length || 1;
        currentValue = (currentWon / currentTotal) * 100;
        previousValue = (previousWon / previousTotal) * 100;
      }

      const change =
        previousValue === 0
          ? currentValue > 0
            ? 100
            : 0
          : ((currentValue - previousValue) / previousValue) * 100;

      return {
        change: parseFloat(change.toFixed(1)),
        currentValue,
        previousValue,
        error: null,
      };
    } catch (error) {
      return { change: 0, currentValue: 0, previousValue: 0, error };
    }
  },

  // Calculate sales velocity (average days to close)
  async calculateSalesVelocity(companyId, userId = null) {
    try {
      // Guard: Return early if companyId is not provided
      if (!companyId) {
        return { velocityDays: 0, error: null };
      }

      let query = supabase
        .from("deals")
        .select("created_at, closed_at, stage")
        .eq("company_id", companyId)
        .in("stage", ["won", "lost"])
        .not("closed_at", "is", null);

      if (userId) {
        query = query.eq("owner_id", userId);
      }

      const { data, error } = await query;
      if (error || !data || data.length === 0) {
        return { velocityDays: 0, error };
      }

      const totalDays = data.reduce((sum, deal) => {
        const created = new Date(deal.created_at);
        const closed = new Date(deal.closed_at);
        const days = Math.floor((closed - created) / (1000 * 60 * 60 * 24));
        return sum + days;
      }, 0);

      const velocityDays = Math.floor(totalDays / data.length);
      return { velocityDays, error: null };
    } catch (error) {
      return { velocityDays: 0, error };
    }
  },

  // Calculate forecast data based on historical trends
  async calculateForecast(
    companyId,
    userId = null,
    monthsAhead = 6,
    viewAll = false,
  ) {
    try {
      let query = supabase
        .from("deals")
        .select("amount, final_amount, created_at, closed_at, stage")
        .eq("company_id", companyId)
        .eq("stage", "won");

      // Owner-level visibility unless viewAll is explicitly true
      if (userId && !viewAll) {
        query = query.eq("owner_id", userId);
      }

      const { data, error } = await query;
      if (error) return { data: [], error };

      // Group by month
      const monthlyData = {};
      data?.forEach((deal) => {
        const date = new Date(deal.closed_at || deal.created_at);
        const monthKey = `${date.getFullYear()}-${String(
          date.getMonth() + 1,
        ).padStart(2, "0")}`;
        if (!monthlyData[monthKey]) {
          monthlyData[monthKey] = 0;
        }
        monthlyData[monthKey] += parseFloat(deal.final_amount || deal.amount || 0);
      });

      // Calculate average growth rate
      const sortedMonths = Object.keys(monthlyData).sort();
      let growthRates = [];
      for (let i = 1; i < sortedMonths.length; i++) {
        const current = monthlyData[sortedMonths[i]];
        const previous = monthlyData[sortedMonths[i - 1]];
        if (previous > 0) {
          growthRates.push((current - previous) / previous);
        }
      }

      const avgGrowthRate =
        growthRates.length > 0
          ? growthRates.reduce((sum, rate) => sum + rate, 0) /
            growthRates.length
          : 0.05; // Default 5% growth if no historical data

      // Generate forecast
      const now = new Date();
      const forecastData = [];
      const lastActualMonth = sortedMonths[sortedMonths.length - 1];
      let lastValue = monthlyData[lastActualMonth] || 50000;

      for (let i = 0; i < monthsAhead; i++) {
        const forecastDate = new Date(now.getFullYear(), now.getMonth() + i, 1);
        const monthKey = `${forecastDate.getFullYear()}-${String(
          forecastDate.getMonth() + 1,
        ).padStart(2, "0")}`;
        const monthName = forecastDate.toLocaleString("default", {
          month: "short",
        });

        const actual = monthlyData[monthKey] || 0;
        const forecast = actual || lastValue * (1 + avgGrowthRate);

        forecastData.push({
          month: monthName,
          actual: actual,
          forecast: Math.round(forecast),
        });

        if (forecast > 0) lastValue = forecast;
      }

      return { data: forecastData, error: null };
    } catch (error) {
      return { data: [], error };
    }
  },
};

// ========================================
// DEALS SERVICES
// ========================================

/**
 * The opening stage row for a brand-new deal.
 *
 * Fire-and-forget, like the transition write in updateDeal: deal_stage_history
 * does not exist in this database (migrations/add_deal_stage_history.sql was
 * never applied), and a missing table must not fail a deal save. Once the table
 * exists these rows are what forecastEngine.calculateHistoricalWinRates counts.
 */
function recordInitialStage(deal) {
  if (!deal?.id) return;
  supabase
    .from("deal_stage_history")
    .insert({
      deal_id: deal.id,
      company_id: deal.company_id,
      stage: deal.stage || "lead",
      entered_at: deal.created_at || new Date().toISOString(),
      created_by: deal.owner_id,
    })
    .then(() => {})
    .catch(() => {});
}

export const dealService = {
  // Get all deals for a company
  async getDeals(companyId, filters = {}, userId = null) {
    try {
      // Paged (G6): every deal in the company, which passes the 1,000 rows
      // one request returns.
      const { data, error } = await fetchAllRows(() => {
      let query = supabase
        .from("deals")
        .select(
          `
          *,
          contact:contacts!contact_id(id, first_name, last_name, email, phone, company_name),
          owner:users!owner_id(id, full_name, email, avatar_url),
          deal_products(
            *,
            product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price)
          )
        `,
          { count: "exact" },
        )
        .order("created_at", { ascending: false });

      // Only filter by company if companyId is provided
      if (companyId) {
        query = query.eq("company_id", companyId);
      }

      // Owner-level visibility: Only show deals owned by the user
      // Unless explicitly requesting all deals (userId = null and filters.viewAll = true)
      if (userId && filters.viewAll !== true) {
        query = query.eq("owner_id", userId);
      }

      // Apply filters
      if (filters.stage) {
        query = query.eq("stage", filters.stage);
      }
      if (filters.search) {
        query = query.ilike("title", `%${filters.search}%`);
      }

      // Date range filter: won deals use closed_at, all others use created_at.
      // Only applied when at least one date boundary is supplied.
      const df = filters.dateFrom;
      const dt = filters.dateTo;
      if (df || dt) {
        const wonCond = ["stage.eq.won", df && `closed_at.gte.${df}`, dt && `closed_at.lte.${dt}`]
          .filter(Boolean).join(",");
        const otherCond = ["stage.neq.won", df && `created_at.gte.${df}`, dt && `created_at.lte.${dt}`]
          .filter(Boolean).join(",");
        query = query.or(`and(${wonCond}),and(${otherCond})`);
      }

      return query;
      });

      if (error) throw error;
      return { data, error: null };
    } catch (error) {
      console.error("Error in getDeals:", error);
      return { data: null, error };
    }
  },

  // Create new deal
  async createDeal(dealData) {
    try {
      const payload = { ...dealData };
      // Optional date columns reject "" — normalise blank strings to null.
      if (payload.expected_close_date === "") payload.expected_close_date = null;
      if (!payload.initial_amount && payload.amount) payload.initial_amount = payload.amount;
      // Lock the original amount at creation — it never changes afterwards and is
      // the baseline for "planned vs negotiated" comparisons.
      if (payload.original_amount == null && payload.amount != null) {
        payload.original_amount = payload.amount;
      }
      // Baseline the stage-change timer at creation so it's never null.
      if (!payload.stage_changed_at) payload.stage_changed_at = new Date().toISOString();
      // Weighted forecast at creation. Previously only backfillForecasts() set
      // these, and that runs on DirectorDashboard mount for director/admin/head,
      // so a deal created by a salesman kept forecast_amount = null until a
      // director next logged in and was missing from every forecast total.
      const fc = await forecastFieldsFor({
        companyId: payload.company_id,
        stage: payload.stage || "lead",
        amount: payload.amount,
      });
      if (fc) Object.assign(payload, fc);
      const { data, error } = await supabase
        ?.from("deals")
        ?.insert(payload)
        ?.select(
          `
          *,
          owner:owner_id(id, full_name, email)
        `,
        )
        ?.single();
      recordInitialStage(data);
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update deal
  async updateDeal(dealId, updates) {
    try {
      // Get the deal before update to check stage changes
      const { data: oldDeal } = await supabase
        .from("deals")
        .select("stage, owner_id, company_id, title, amount, currency")
        .eq("id", dealId)
        .single();

      const now = new Date().toISOString();
      const isWinningOrLosing =
        updates.stage &&
        (updates.stage === "won" || updates.stage === "lost") &&
        oldDeal &&
        updates.stage !== oldDeal.stage;
      const isReopeningDeal =
        updates.stage &&
        updates.stage !== "won" &&
        updates.stage !== "lost" &&
        oldDeal &&
        (oldDeal.stage === "won" || oldDeal.stage === "lost");

      // Never allow initial_amount or original_amount to be overwritten after creation
      const { initial_amount: _ia, original_amount: _oa, ...safeUpdates } = updates;
      const updatePayload = {
        ...safeUpdates,
        updated_at: now,
      };
      // Optional date columns reject "" — normalise blank strings to null.
      if (updatePayload.expected_close_date === "") updatePayload.expected_close_date = null;
      if (isWinningOrLosing) {
        updatePayload.closed_at = now;
      } else if (isReopeningDeal) {
        updatePayload.closed_at = null;
      }
      // Stamp the stage-change time whenever the stage actually changes (drives
      // the 3-day lead-expiry timer) and reset the lead warning so a lead that
      // moves — or returns to 'lead' later — starts a fresh cycle.
      if (updates.stage && oldDeal && updates.stage !== oldDeal.stage) {
        updatePayload.stage_changed_at = now;
        updatePayload.lead_warning_sent = false;
      }

      // Recompute the weighted forecast whenever the stage or the amount moves —
      // both feed amount x probability / 100. Skipped when neither changed, so an
      // unrelated edit never rewrites the forecast.
      if (updates.stage !== undefined || updates.amount !== undefined) {
        const fcU = await forecastFieldsFor({
          companyId: oldDeal?.company_id,
          stage: updates.stage ?? oldDeal?.stage,
          amount: updates.amount ?? oldDeal?.amount,
        });
        if (fcU) Object.assign(updatePayload, fcU);
      }

      const { data, error } = await supabase
        .from("deals")
        .update(updatePayload)
        .eq("id", dealId)
        .select(
          `
          *,
          contact:contacts!contact_id(id, first_name, last_name, email, phone, company_name),
          owner:users!owner_id(id, full_name, email, avatar_url)
        `,
        )
        .single();

      if (error) return { data: null, error };

      // Create notifications for pipeline updates
      if (data && oldDeal) {
        const ownerId = data.owner_id || oldDeal.owner_id;
        const companyId = data.company_id || oldDeal.company_id;
        const ownerName = data.owner?.full_name || data.owner?.email || "User";
        const dealTitle = data.title || oldDeal.title || "Deal";
        const dealAmount = parseFloat(data.amount || oldDeal.amount || 0);
        const currency = data.currency || oldDeal.currency || "SAR";

        // Format currency
        const formattedAmount = new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        }).format(dealAmount);

        // Check if stage changed
        if (updates.stage && updates.stage !== oldDeal.stage) {
          let eventType = "pipeline_update";
          let title = "Deal Stage Updated";
          let message = `${ownerName} moved "${dealTitle}" to ${stageLabel(updates.stage)} stage.`;

          if (updates.stage === "won") {
            eventType = "deal_won";
            title = "Deal Won! 🎉";
            message = `${ownerName} won the deal "${dealTitle}" worth ${formattedAmount}.`;
          } else if (updates.stage === "lost") {
            eventType = "deal_lost";
            title = "Deal Lost";
            message = `${ownerName} lost the deal "${dealTitle}" worth ${formattedAmount}.`;
          }

          // Notify supervisors/managers/directors
          await notificationService.notifyRoleBasedEvent(eventType, {
            userId: ownerId,
            companyId,
            title,
            message,
            metadata: {
              deal_id: dealId,
              deal_title: dealTitle,
              deal_amount: dealAmount,
              currency: currency,
              old_stage: oldDeal.stage,
              new_stage: updates.stage,
            },
          });
        }
      }

      if (data?.contact_id) {
        contactService._refreshScoreForContact(data.contact_id).catch(() => {});
      }

      // Track stage transition in deal_stage_history (fire-and-forget)
      if (updates.stage && oldDeal && updates.stage !== oldDeal.stage) {
        const now = new Date().toISOString();
        const cid = data?.company_id || oldDeal.company_id;
        Promise.all([
          supabase
            .from("deal_stage_history")
            .update({ exited_at: now })
            .eq("deal_id", dealId)
            .eq("stage", oldDeal.stage)
            .is("exited_at", null),
          supabase
            .from("deal_stage_history")
            .insert({
              deal_id:    dealId,
              company_id: cid,
              stage:      updates.stage,
              entered_at: now,
              created_by: data?.owner_id || oldDeal.owner_id,
            }),
        ]).catch(() => {});
      }

      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Check deal references before deletion
  async checkDealReferences(dealId) {
    try {
      const references = {
        tasks: 0,
        activities: 0,
        deal_products: 0,
        // THE ONE THAT WAS MISSING. A plan item pointing at this deal is the
        // reference that matters most to the figures, and it was not counted,
        // so the confirm dialog told the user a converted deal had no
        // references at all. 28 of production's 35 orphaned plan items were
        // created through that dialog.
        opportunities: 0,
      };

      // Check tasks
      const { count: tasksCount } = await supabase
        ?.from("tasks")
        ?.select("*", { count: "exact", head: true })
        ?.eq("deal_id", dealId);
      references.tasks = tasksCount || 0;

      // Check activities
      const { count: activitiesCount } = await supabase
        ?.from("activities")
        ?.select("*", { count: "exact", head: true })
        ?.eq("deal_id", dealId);
      references.activities = activitiesCount || 0;

      // Check deal_products
      const { count: productsCount } = await supabase
        ?.from("deal_products")
        ?.select("*", { count: "exact", head: true })
        ?.eq("deal_id", dealId);
      references.deal_products = productsCount || 0;

      // The plan items themselves, not just a count: the dialog has to name
      // the customer, amount and month so the user knows what returns to the
      // plan.
      const { data: planItems } = await fetchPlanItemsForDeal(dealId);
      references.opportunities = (planItems || []).length;

      // `totalReferences` DECIDES WHICH DELETE PATH RUNS, so it stays what it
      // has always been: the child rows that have to be removed or unlinked
      // first. A plan item needs neither — it is released by
      // releasePlanItemsForDeal, which both delete paths call — and counting
      // it here would quietly send every converted deal down the cascade.
      const totalReferences =
        references.tasks + references.activities + references.deal_products;

      return {
        data: {
          references,
          totalReferences,
          // Named, so the confirm dialog can say what returns to the plan.
          planItems: planItems || [],
        },
        error: null,
      };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Delete deal with cascade (deletes related records first)
  //
  // `planItemStatus` is where a plan item that was converted into this deal
  // goes back to - RELEASE_STATUS.deleted ('open') by default, because a
  // deleted deal leaves the work still due. The release happens BEFORE
  // anything is deleted and a failure abandons the delete: see
  // utils/planItemRelease.js.
  async deleteDealWithCascade(dealId, { planItemStatus = RELEASE_STATUS.deleted } = {}) {
    // Declared out here so the catch below can put the item back too: a throw
    // leaves the plan released just as surely as a returned error does.
    let released = { released: 0, items: [], error: null };
    try {
      // THE PLAN ITEM FIRST, BEFORE ANYTHING IS DESTROYED. Once the deal row
      // is gone the FK has nulled deal_id and there is no way left to find
      // which item this was.
      released = await releasePlanItemsForDeal(dealId, planItemStatus);
      if (released.error) return { error: released.error };

      // Delete deal_products first
      await supabase?.from("deal_products")?.delete()?.eq("deal_id", dealId);

      // Delete activities related to deal
      await supabase?.from("activities")?.delete()?.eq("deal_id", dealId);

      // Update tasks to remove deal reference (don't delete tasks, just unlink)
      await supabase
        ?.from("tasks")
        ?.update({ deal_id: null })
        ?.eq("deal_id", dealId);

      // Now delete the deal
      const { error } = await supabase
        ?.from("deals")
        ?.delete()
        ?.eq("id", dealId);
      // THE OTHER ORDER OF FAILURE: the item was released and the delete then
      // refused, so the deal is still here with an item that reads unplanned
      // beside it. Put the item back exactly as it was.
      //
      // The child rows deleted above are NOT recoverable, and this does not
      // pretend otherwise — it restores the plan item, which is the record
      // that drives every figure.
      if (error) await restorePlanItems(released.items);
      return { error };
    } catch (error) {
      await restorePlanItems(released.items);
      return { error };
    }
  },

  // Delete deal
  //
  // Same rule as the cascade version: the plan item goes back first, and if
  // that fails the deal stays.
  async deleteDeal(dealId, { planItemStatus = RELEASE_STATUS.deleted } = {}) {
    let released = { released: 0, items: [], error: null };
    try {
      released = await releasePlanItemsForDeal(dealId, planItemStatus);
      if (released.error) return { error: released.error };

      const { error } = await supabase
        ?.from("deals")
        ?.delete()
        ?.eq("id", dealId);
      // Released, then refused: hand the item back to the plan it came from.
      if (error) await restorePlanItems(released.items);
      return { error };
    } catch (error) {
      await restorePlanItems(released.items);
      return { error };
    }
  },

  // Get deal totals
  async getDealTotals(companyId) {
    try {
      const { data, error } = await supabase?.rpc("calculate_deal_totals", {
        comp_id: companyId,
      });
      return { data: data?.[0] || {}, error };
    } catch (error) {
      return { data: {}, error };
    }
  },

  // Upsert deal (create or update)
  async upsertDeal(dealData) {
    try {
      const payload = {
        ...dealData,
        updated_at: new Date().toISOString(),
      };

      // If it's a new deal (no id), set created_at + baseline the stage timer.
      // (Existing-deal stage changes go through updateDeal, which stamps
      // stage_changed_at only when the stage actually changes.)
      if (!dealData.id) {
        payload.created_at = new Date().toISOString();
        if (!payload.stage_changed_at) payload.stage_changed_at = payload.created_at;
        // The weighted forecast, at creation. This is the live creation path for
        // both the pipeline's New Deal modal and QuickActions, and it never
        // computed these fields: a new deal kept forecast_amount null — ALSEHLY
        // PLASTIC FACTORY, 155,000 at stage lead, read null instead of 15,500 —
        // and was missing from every forecast total until a director's dashboard
        // next ran backfillForecasts(). Same call createDeal makes, so both
        // creation paths now agree. Null means "not determinable" (no company,
        // unknown stage, probabilities not configured) and leaves the fields
        // unset rather than writing a figure that was not computed.
        const fc = await forecastFieldsFor({
          companyId: payload.company_id,
          stage: payload.stage || "lead",
          amount: payload.amount,
        });
        if (fc) Object.assign(payload, fc);
      }

      // If stage is won or lost, set closed_at timestamp
      if (dealData.stage === "won" || dealData.stage === "lost") {
        payload.closed_at = new Date().toISOString();
      } else {
        // If moving from won/lost to another stage, clear closed_at
        payload.closed_at = null;
      }

      const { data, error } = await supabase
        .from("deals")
        .upsert(payload, { onConflict: "id" })
        .select(
          `
          *,
          contact:contacts!contact_id(id, first_name, last_name, email, phone, company_name),
          owner:users!owner_id(id, full_name, email, avatar_url),
          deal_products(
            *,
            product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price)
          )
        `,
        )
        .single();

      if (error) throw error;

      // The opening stage row, for a new deal only — an update's transition is
      // written by updateDeal, which is the path existing deals take.
      if (data && !dealData.id) recordInitialStage(data);

      // Create notification for new deal creation (pipeline update)
      if (data && !dealData.id) {
        // New deal created
        const ownerId = data.owner_id;
        const companyId = data.company_id;
        const ownerName = data.owner?.full_name || data.owner?.email || "User";
        const dealTitle = data.title || "New Deal";
        const dealAmount = parseFloat(data.amount || 0);
        const currency = data.currency || "SAR";

        const formattedAmount = new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        }).format(dealAmount);

        await notificationService.notifyRoleBasedEvent("pipeline_update", {
          userId: ownerId,
          companyId,
          title: "New Deal Created",
          message: `${ownerName} created a new deal "${dealTitle}" worth ${formattedAmount} in ${data.stage || "lead"} stage.`,
          metadata: {
            deal_id: data.id,
            deal_title: dealTitle,
            deal_amount: dealAmount,
            currency: currency,
            stage: data.stage,
          },
        });
      } else if (data && dealData.id && dealData.stage) {
        // Deal updated - check if stage changed
        const ownerId = data.owner_id;
        const companyId = data.company_id;
        const ownerName = data.owner?.full_name || data.owner?.email || "User";
        const dealTitle = data.title || "Deal";
        const dealAmount = parseFloat(data.amount || 0);
        const currency = data.currency || "SAR";

        const formattedAmount = new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        }).format(dealAmount);

        let eventType = "pipeline_update";
        let title = "Deal Updated";
        let message = `${ownerName} updated the deal "${dealTitle}".`;

        if (data.stage === "won") {
          eventType = "deal_won";
          title = "Deal Won! 🎉";
          message = `${ownerName} won the deal "${dealTitle}" worth ${formattedAmount}.`;
        } else if (data.stage === "lost") {
          eventType = "deal_lost";
          title = "Deal Lost";
          message = `${ownerName} lost the deal "${dealTitle}" worth ${formattedAmount}.`;
        }

        await notificationService.notifyRoleBasedEvent(eventType, {
          userId: ownerId,
          companyId,
          title,
          message,
          metadata: {
            deal_id: data.id,
            deal_title: dealTitle,
            deal_amount: dealAmount,
            currency: currency,
            stage: data.stage,
          },
        });
      }

      return { data, error: null };
    } catch (error) {
      console.error("Error in upsertDeal:", error);
      return { data: null, error };
    }
  },

  // Get team deals for specific users
  async getTeamDeals(companyId, userIds = []) {
    try {
      const { data, error } = await fetchAllRows(() => supabase
        .from("deals")
        .select(
          `
          *,
          contact:contacts!contact_id(id, first_name, last_name, email, phone, company_name),
          owner:users!owner_id(id, full_name, email, avatar_url),
          deal_products(
            *,
            product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price)
          )
        `,
          { count: "exact" },
        )
        .eq("company_id", companyId)
        .in("owner_id", userIds)
        .order("created_at", { ascending: false }));

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get user-specific deals
  async getUserDeals(companyId, userId) {
    try {
      const { data, error } = await supabase
        .from("deals")
        .select(
          `
          *,
          contact:contacts!contact_id(id, first_name, last_name, email, phone, company_name),
          owner:users!owner_id(id, full_name, email, avatar_url),
          deal_products(
            *,
            product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price)
          )
        `,
        )
        .eq("company_id", companyId)
        .eq("owner_id", userId)
        .order("created_at", { ascending: false });

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get active lost reason options for a company, grouped by category
  async getLostReasons(companyId) {
    try {
      const { data, error } = await supabase
        .from("lost_reason_options")
        .select("*")
        .eq("company_id", companyId)
        .eq("is_active", true)
        .order("category")
        .order("sort_order");

      if (error) return { grouped: {}, flat: [], error };

      const flat = data || [];
      const grouped = flat.reduce((acc, item) => {
        if (!acc[item.category]) acc[item.category] = [];
        acc[item.category].push(item);
        return acc;
      }, {});

      return { grouped, flat, error: null };
    } catch (error) {
      return { grouped: {}, flat: [], error };
    }
  },

  // Mark a deal as lost with a structured reason code + optional notes
  async updateDealLost(dealId, { lost_reason_code, lost_reason_notes, company_id }) {
    try {
      const now = new Date().toISOString();

      // The forecast has to follow the stage. This path writes `lost` directly
      // rather than through updateDeal, and it left the old weighted figure
      // behind: 7 lost deals in this database still carry 297,407 SAR of
      // forecast_amount between them, and forecastVarianceCheck sums
      // forecast_amount by expected_close_date with NO stage filter, so every
      // one of them is still being forecast for its month.
      //
      // The probability comes from stage_probabilities like everywhere else, so
      // 'lost' configured at 0 gives forecast_amount 0. If the company has no
      // 'lost' row at all, forecastFieldsFor returns null and the existing
      // values are left alone rather than a zero being invented — the same
      // contract it keeps on every other write path.
      const { data: before } = await supabase
        .from("deals")
        .select("company_id, amount")
        .eq("id", dealId)
        .single();
      const fcLost = await forecastFieldsFor({
        companyId: company_id || before?.company_id,
        stage: "lost",
        amount: before?.amount,
      });

      const { data, error } = await supabase
        .from("deals")
        .update({
          stage:             "lost",
          stage_changed_at:  now,
          lost_reason_code,
          lost_reason_notes: lost_reason_notes || null,
          lost_reason:       lost_reason_code, // backward compat
          lost_at:           now,
          closed_at:         now,
          updated_at:        now,
          ...(fcLost || {}),
        })
        .eq("id", dealId)
        .select()
        .single();

      if (!error && data) {
        const { data: { user } } = await supabase.auth.getUser();
        const { flat } = company_id
          ? await this.getLostReasons(company_id)
          : { flat: [] };
        const option = flat.find((r) => r.code === lost_reason_code);
        const label  = option?.label || lost_reason_code || "Unknown reason";

        await supabase.from("activities").insert({
          type:        "note",
          title:       "Deal marked as lost",
          description: `Deal lost — ${label}${lost_reason_notes ? `: ${lost_reason_notes}` : ""}`,
          deal_id:     dealId,
          company_id:  company_id || data.company_id,
          user_id:     user?.id,
          created_at:  now,
        });
      }

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  /**
   * Re-match UNMATCHED sales returns against one deal's invoice numbers.
   *
   * Why this exists: a credit note can only find a deal BY its invoice number.
   * When a deal was invoiced under "11" or "INVOICE: 93002807", every return
   * against it landed in deal_returns with deal_id NULL and reduced nobody's
   * Achieved. Once the number is corrected, those rows can be attributed — but
   * only by re-running the match, because a re-import will not do it: the
   * importer upserts with ignoreDuplicates on (company, credit note, invoice,
   * item), so an already-stored row is skipped, deal_id and all.
   *
   * THE RULE IS THE IMPORTER'S, not a second copy: indexDealsByInvoice and
   * dealsForInvoice are the same two functions buildReturnRows matches with.
   * A return is linked only when it resolves to EXACTLY this deal. If another
   * invoiced deal carries the same number the row is left alone and counted as
   * ambiguous — attributing it would charge the credit note to an arbitrary
   * owner, which is the one thing the importer refuses to do.
   *
   * Never re-points a return that is already matched: only deal_id IS NULL rows
   * are considered.
   *
   * PERMISSION: in PRODUCTION the deal_returns UPDATE policy allows
   * role = 'admin' ONLY — not director, not head, whatever
   * migrations/create_deal_returns.sql proposed. For everyone else the UPDATE
   * matches no rows and reports no error, so the rows actually written are read
   * back and the difference is returned as `blocked` rather than reported as
   * success. The RPC closes that gap SECURITY DEFINER-side once applied; until
   * then `blocked` is the honest answer and the UI says so.
   *
   * @returns {{data: {candidates, linked, blocked, ambiguous, via}, error}}
   */
  async relinkReturnsForDeal({ companyId, dealId }) {
    if (!companyId || !dealId) {
      return { data: { candidates: 0, linked: 0, blocked: 0, ambiguous: 0, via: "none" }, error: null };
    }

    // Preferred path: the same match, run server-side, so the deal's owner and
    // his supervisor can link their own returns too.
    // migrations/relink_returns_on_invoice_correction.sql — NOT APPLIED yet.
    try {
      const { data: rpcData, error: rpcError } = await supabase.rpc(
        "relink_returns_for_deal",
        { p_deal_id: dealId },
      );
      if (!rpcError) {
        const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
        const linked = Number(row?.linked ?? 0);
        const ambiguous = Number(row?.ambiguous ?? 0);
        return {
          data: { candidates: linked, linked, blocked: 0, ambiguous, via: "rpc" },
          error: null,
        };
      }
      // Only a MISSING function falls through to the client path. A function
      // that exists and failed is a real error, and silently doing the work
      // another way would hide it.
      const missing =
        rpcError.code === "PGRST202" ||
        /could not find the function|does not exist/i.test(rpcError.message || "");
      if (!missing) return { data: null, error: rpcError };
    } catch {
      /* fall through to the client path */
    }

    try {
      const [{ data: orphans, error: rErr }, { data: invoiced, error: dErr }] = await Promise.all([
        supabase
          .from("deal_returns")
          .select("id, invoice_no")
          .eq("company_id", companyId)
          .is("deal_id", null),
        // Every invoiced deal in the company, because the ambiguity check needs
        // to see the OTHER deals that might carry the same number.
        fetchAllRows(() => supabase
          .from("deals")
          .select("id, invoice_number", { count: "exact" })
          .eq("company_id", companyId)
          .eq("stage", "won")
          .eq("is_invoiced", true)),
      ]);
      if (rErr) return { data: null, error: rErr };
      if (dErr) return { data: null, error: dErr };

      const byInvoice = indexDealsByInvoice(invoiced || []);
      const toLink = [];
      let ambiguous = 0;
      (orphans || []).forEach((r) => {
        const hits = dealsForInvoice(byInvoice, r.invoice_no);
        if (hits.length === 1 && hits[0].id === dealId) toLink.push(r.id);
        else if (hits.length > 1 && hits.some((h) => h.id === dealId)) ambiguous += 1;
      });

      if (!toLink.length) {
        return {
          data: { candidates: 0, linked: 0, blocked: 0, ambiguous, via: "client" },
          error: null,
        };
      }

      const { data: written, error: upErr } = await supabase
        .from("deal_returns")
        .update({ deal_id: dealId })
        .in("id", toLink)
        .select("id");
      if (upErr) return { data: null, error: upErr };

      const linked = (written || []).length;
      return {
        data: {
          candidates: toLink.length,
          linked,
          blocked: toLink.length - linked,
          ambiguous,
          via: "client",
        },
        error: null,
      };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Aggregate lost deal analytics by reason code
  async getLostReasonsAnalytics(companyId, dateFrom, dateTo) {
    try {
      let query = supabase
        .from("deals")
        .select("lost_reason_code, amount")
        .eq("company_id", companyId)
        .eq("stage", "lost")
        .not("lost_reason_code", "is", null);

      if (dateFrom) query = query.gte("lost_at", dateFrom);
      if (dateTo)   query = query.lte("lost_at", dateTo);

      const { data, error } = await query;
      if (error) return { data: [], error };

      const { flat } = await this.getLostReasons(companyId);
      const labelMap  = Object.fromEntries(flat.map((r) => [r.code, r]));

      const agg = {};
      let totalDeals = 0;
      (data || []).forEach(({ lost_reason_code, amount }) => {
        if (!agg[lost_reason_code]) agg[lost_reason_code] = { count: 0, totalValue: 0 };
        agg[lost_reason_code].count      += 1;
        agg[lost_reason_code].totalValue += parseFloat(amount || 0);
        totalDeals += 1;
      });

      const result = Object.entries(agg)
        .map(([code, { count, totalValue }]) => ({
          code,
          label:      labelMap[code]?.label    || code,
          category:   labelMap[code]?.category || "Other",
          count,
          totalValue,
          percentage: totalDeals > 0 ? (count / totalDeals) * 100 : 0,
        }))
        .sort((a, b) => b.count - a.count);

      return { data: result, error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  async getAtRiskDeals(companyId) {
    try {
      const { data: deals, error } = await supabase
        .from("deals")
        .select(`
          id, title, amount, currency, stage, expected_close_date, updated_at, created_at,
          owner:users!owner_id(id, full_name, email, avatar_url),
          contact:contacts!contact_id(id, first_name, last_name, company_name)
        `)
        .eq("company_id", companyId)
        .not("stage", "in", '("won","lost")')
        .order("amount", { ascending: false });

      if (error) throw error;
      if (!deals?.length) return { data: [], error: null };

      const dealIds = deals.map((d) => d.id);
      const { data: activities } = await supabase
        .from("activities")
        .select("deal_id, created_at")
        .in("deal_id", dealIds)
        .order("created_at", { ascending: false });

      const lastActivityMap = {};
      (activities || []).forEach((a) => {
        if (!lastActivityMap[a.deal_id]) lastActivityMap[a.deal_id] = a.created_at;
      });

      const now = new Date();
      const MS_PER_DAY = 86400000;

      const result = deals
        .map((deal) => {
          const daysSinceActivity = lastActivityMap[deal.id]
            ? Math.floor((now - new Date(lastActivityMap[deal.id])) / MS_PER_DAY)
            : null;
          const daysSinceUpdate = Math.floor((now - new Date(deal.updated_at)) / MS_PER_DAY);
          const daysOverdue = deal.expected_close_date
            ? Math.floor((now - new Date(deal.expected_close_date)) / MS_PER_DAY)
            : null;

          const flags = [];
          if (daysOverdue > 0) flags.push({ type: "overdue", days: daysOverdue });
          if (daysSinceActivity === null || daysSinceActivity >= 14)
            flags.push({ type: "no_activity", days: daysSinceActivity });
          else if (daysSinceActivity >= 7)
            flags.push({ type: "no_activity_soon", days: daysSinceActivity });
          if (daysSinceUpdate >= 21) flags.push({ type: "stalled", days: daysSinceUpdate });
          else if (daysSinceUpdate >= 14) flags.push({ type: "stalling", days: daysSinceUpdate });

          if (flags.length === 0) return null;

          const isCritical =
            flags.some((f) => f.type === "overdue") &&
            flags.some((f) => f.type === "no_activity" || f.type === "stalled");
          const isWarning =
            !isCritical &&
            flags.some((f) => ["overdue", "no_activity", "stalled"].includes(f.type));

          return {
            ...deal,
            risk_flags: flags,
            risk_level: isCritical ? "critical" : isWarning ? "warning" : "watch",
            last_activity_at: lastActivityMap[deal.id] || null,
            days_since_activity: daysSinceActivity,
            days_overdue: daysOverdue,
          };
        })
        .filter(Boolean);

      const order = { critical: 0, warning: 1, watch: 2 };
      result.sort(
        (a, b) => order[a.risk_level] - order[b.risk_level] || b.amount - a.amount
      );

      return { data: result, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },
};

// ========================================
// CONTACTS SERVICES
// ========================================

export const contactService = {
  // Get all contacts for current user (owner-only visibility)
  async getContacts(companyId, filters = {}, userId = null) {
    try {
      // Get current user if not provided
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const currentUserId = userId || user?.id;

      if (!currentUserId) {
        return { data: [], error: new Error("User not authenticated") };
      }

      // Build query with owner_id filter for security
      let query = supabase
        .from("contacts")
        .select(
          `
          *,
          owner:users!owner_id(id, full_name, email, avatar_url, company_id)
        `,
        )
        .eq("owner_id", currentUserId) // Owner-only visibility
        .order("created_at", { ascending: false });

      // Apply additional filters to query
      if (filters?.status) {
        query = query.eq("status", filters.status);
      }
      if (filters?.search) {
        query = query.or(
          `first_name.ilike.%${filters.search}%,last_name.ilike.%${filters.search}%,email.ilike.%${filters.search}%,company_name.ilike.%${filters.search}%`,
        );
      }

      const { data, error: queryError } = await query;

      if (queryError) return { data: [], error: queryError };

      return { data: data || [], error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Create new contact
  async createContact(contactData) {
    try {
      const { data, error } = await supabase
        ?.from("contacts")
        ?.insert(contactData)
        ?.select(
          `
          *,
          owner:owner_id(id, full_name, email)
        `,
        )
        ?.single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update contact
  async updateContact(contactId, updates) {
    try {
      const { data, error } = await supabase
        ?.from("contacts")
        ?.update(updates)
        ?.eq("id", contactId)
        ?.select(
          `
          *,
          owner:owner_id(id, full_name, email)
        `,
        )
        ?.single();
      if (!error && data) {
        this._refreshScoreForContact(contactId).catch(() => {});
      }
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Check contact references before deletion
  async checkContactReferences(contactId) {
    try {
      const references = {
        deals: 0,
        tasks: 0,
        activities: 0,
        contact_tags: 0,
      };

      // Check deals
      const { count: dealsCount } = await supabase
        ?.from("deals")
        ?.select("*", { count: "exact", head: true })
        ?.eq("contact_id", contactId);
      references.deals = dealsCount || 0;

      // Check tasks
      const { count: tasksCount } = await supabase
        ?.from("tasks")
        ?.select("*", { count: "exact", head: true })
        ?.eq("contact_id", contactId);
      references.tasks = tasksCount || 0;

      // Check activities
      const { count: activitiesCount } = await supabase
        ?.from("activities")
        ?.select("*", { count: "exact", head: true })
        ?.eq("contact_id", contactId);
      references.activities = activitiesCount || 0;

      // Check contact_tags
      const { count: tagsCount } = await supabase
        ?.from("contact_tags")
        ?.select("*", { count: "exact", head: true })
        ?.eq("contact_id", contactId);
      references.contact_tags = tagsCount || 0;

      const totalReferences =
        references.deals +
        references.tasks +
        references.activities +
        references.contact_tags;

      return { data: { references, totalReferences }, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Delete contact with cascade (deletes/updates related records first)
  async deleteContactWithCascade(contactId) {
    try {
      // Delete contact_tags first
      await supabase
        ?.from("contact_tags")
        ?.delete()
        ?.eq("contact_id", contactId);

      // Delete activities related to contact
      await supabase?.from("activities")?.delete()?.eq("contact_id", contactId);

      // Update tasks to remove contact reference (don't delete tasks, just unlink)
      await supabase
        ?.from("tasks")
        ?.update({ contact_id: null })
        ?.eq("contact_id", contactId);

      // Update deals to remove contact reference (don't delete deals, just unlink)
      await supabase
        ?.from("deals")
        ?.update({ contact_id: null })
        ?.eq("contact_id", contactId);

      // Now delete the contact
      const { error } = await supabase
        ?.from("contacts")
        ?.delete()
        ?.eq("id", contactId);
      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Delete contact
  async deleteContact(contactId) {
    try {
      const { error } = await supabase
        ?.from("contacts")
        ?.delete()
        ?.eq("id", contactId);
      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Delete multiple contacts
  async deleteContacts(contactIds) {
    try {
      const { error } = await supabase
        ?.from("contacts")
        ?.delete()
        ?.in("id", contactIds);
      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Upsert contact (create or update)
  async upsertContact(contactData) {
    try {
      let result;
      if (contactData.id) {
        // Update existing contact
        result = await this.updateContact(contactData.id, contactData);
      } else {
        // Create new contact
        result = await this.createContact(contactData);
      }

      // Create notification for client updates
      if (result.data && !result.error) {
        const contact = result.data;
        const ownerId = contact.owner_id || contactData.owner_id;
        const companyId = contact.company_id || contactData.company_id;
        const ownerName =
          contact.owner?.full_name || contact.owner?.email || "User";
        const contactName =
          `${contact.first_name || ""} ${contact.last_name || ""}`.trim() ||
          "Contact";

        await notificationService.notifyRoleBasedEvent(
          contactData.id ? "client_update" : "contact_created",
          {
            userId: ownerId,
            companyId,
            title: contactData.id ? "Customer Updated" : "New Customer Added",
            message: contactData.id
              ? `${ownerName} updated customer "${contactName}".`
              : `${ownerName} added a new customer "${contactName}".`,
            metadata: {
              contact_id: contact.id,
              contact_name: contactName,
              company_name: contact.company_name,
            },
          },
        );
      }

      return result;
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get contact statistics
  async getContactStats(companyId) {
    console.log(companyId);
    try {
      const { data: contacts, error } = await this.getContacts(companyId);

      if (error) return { data: null, error };

      const stats = {
        total: contacts.length,
        byStatus: {},
        recentActivity: 0,
      };

      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

      contacts.forEach((contact) => {
        // Count by status
        const status = contact.status || "active";
        stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;

        // Count recent activity
        if (contact.last_contacted_at) {
          const lastContact = new Date(contact.last_contacted_at);
          if (lastContact >= sevenDaysAgo) {
            stats.recentActivity++;
          }
        }
      });

      return { data: stats, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get activities for a specific contact
  async getContactActivities(contactId, limit = 10) {
    try {
      const { data, error } = await supabase
        .from("activities")
        .select(
          `
          *,
          owner:users!owner_id(id, full_name, email, avatar_url)
        `,
        )
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false })
        .limit(limit);

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get deals for a specific contact
  async getContactDeals(contactId) {
    try {
      const { data, error } = await supabase
        .from("deals")
        .select(
          `
          *,
          owner:users!owner_id(id, full_name, email, avatar_url)
        `,
        )
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false });

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get tasks for a specific contact
  async getContactTasks(contactId) {
    try {
      const { data, error } = await supabase
        .from("tasks")
        .select(
          `
          *,
          assigned_to:users!assigned_to(id, full_name, email, avatar_url),
          created_by:users!created_by(id, full_name, email, avatar_url)
        `,
        )
        .eq("contact_id", contactId)
        .order("created_at", { ascending: false });

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Bulk update contacts
  async bulkUpdateContacts(contactIds, updates) {
    try {
      const { data, error } = await supabase
        .from("contacts")
        .update(updates)
        .in("id", contactIds)
        .select();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get user-specific contacts
  async getUserContacts(companyId, userId) {
    try {
      const { data: rawData, error: queryError } = await supabase
        .from("contacts")
        .select(
          `
          *,
          owner:users!owner_id(id, full_name, email, avatar_url, company_id)
        `,
        )
        .eq("owner_id", userId)
        .order("created_at", { ascending: false });

      if (queryError) return { data: [], error: queryError };

      // Filter by company - contacts belong to users who belong to companies
      const filteredData =
        rawData?.filter((contact) => contact.owner?.company_id === companyId) ||
        [];

      return { data: filteredData, error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Update lead_score, lead_grade, score_updated_at for a single contact
  async updateLeadScore(contactId, { score, grade }) {
    try {
      const { data, error } = await supabase
        .from("contacts")
        .update({
          lead_score: score,
          lead_grade: grade,
          score_updated_at: new Date().toISOString(),
        })
        .eq("id", contactId)
        .select("id, lead_score, lead_grade, score_updated_at")
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Fetch deals + activities for one contact, score it, persist the result.
  // Called fire-and-forget from mutation methods — never surfaces errors to callers.
  async _refreshScoreForContact(contactId) {
    const [{ data: contact }, { data: deals }, { data: activities }] =
      await Promise.all([
        supabase.from("contacts").select("*").eq("id", contactId).single(),
        supabase.from("deals").select("*").eq("contact_id", contactId),
        supabase.from("activities").select("*").eq("contact_id", contactId),
      ]);
    if (!contact) return;
    const { score, grade } = calculateLeadScore(
      contact,
      deals || [],
      activities || [],
    );
    await this.updateLeadScore(contactId, { score, grade });
  },

  // Recalculate and persist lead scores for every contact belonging to a company.
  // Fetches deals and activities in two bulk queries to avoid N+1.
  async recalculateAllScores(companyId) {
    try {
      // contacts has no company_id column — scope via owner_id.
      // Fetch all user IDs visible to the current session (RLS already scopes this).
      const { data: allUsers, error: usersError } = await supabase
        .from("users")
        .select("id");
      if (usersError) return { data: null, error: usersError };

      const userIds = (allUsers || []).map((u) => u.id);
      if (userIds.length === 0) return { data: { updated: 0, failed: 0 }, error: null };

      const { data: contacts, error: contactsError } = await supabase
        .from("contacts")
        .select("*")
        .in("owner_id", userIds);
      if (contactsError) return { data: null, error: contactsError };

      const companyContacts = contacts || [];
      if (companyContacts.length === 0) return { data: { updated: 0, failed: 0 }, error: null };

      const contactIds = companyContacts.map((c) => c.id);

      const [{ data: allDeals }, { data: allActivities }] = await Promise.all([
        supabase.from("deals").select("*").in("contact_id", contactIds),
        supabase.from("activities").select("*").in("contact_id", contactIds),
      ]);

      const dealsByContact = (allDeals || []).reduce((acc, d) => {
        if (d.contact_id) {
          (acc[d.contact_id] ??= []).push(d);
        }
        return acc;
      }, {});

      const activitiesByContact = (allActivities || []).reduce((acc, a) => {
        if (a.contact_id) {
          (acc[a.contact_id] ??= []).push(a);
        }
        return acc;
      }, {});

      const results = await Promise.all(
        companyContacts.map((contact) => {
          const { score, grade } = calculateLeadScore(
            contact,
            dealsByContact[contact.id] || [],
            activitiesByContact[contact.id] || [],
          );
          return this.updateLeadScore(contact.id, { score, grade });
        }),
      );

      const failed = results.filter((r) => r.error).length;
      return {
        data: { updated: results.length - failed, failed },
        error: failed ? results.find((r) => r.error).error : null,
      };
    } catch (error) {
      return { data: null, error };
    }
  },
};

// ========================================
// TAGS SERVICES
// ========================================

export const tagService = {
  // Get all tags
  async getTags() {
    try {
      const { data, error } = await supabase
        .from("tags")
        .select("*")
        .order("name");

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Create new tag
  async createTag(tagData) {
    try {
      const { data, error } = await supabase
        .from("tags")
        .insert(tagData)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },
};

// ========================================
// USER SETTINGS SERVICES
// ========================================

export const settingsService = {
  // Get user settings
  async getUserSettings(userId) {
    if (!userId) return { data: null, error: null };

    try {
      const { data, error } = await supabase
        .from("user_settings")
        .select("*")
        .eq("user_id", userId)
        .maybeSingle();

      if (error) return { data: null, error };

      // If no settings exist, create default settings
      if (!data) {
        return await this.createDefaultSettings(userId);
      }

      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Create default settings for a user
  async createDefaultSettings(userId) {
    try {
      const { data: userData, error: userError } = await supabase
        .from("users")
        .select("company_id")
        .eq("id", userId)
        .single();

      if (userError) throw userError;

      const defaultSettings = {
        user_id: userId,
        company_id: userData.company_id,
        preferred_currency: "SAR",
        date_format: "MM/DD/YYYY",
        timezone: "UTC",
        language: "en",
        notifications_enabled: true,
        email_notifications: true,
      };

      const { data, error } = await supabase
        .from("user_settings")
        .insert(defaultSettings)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update user settings
  async updateUserSettings(userId, updates) {
    try {
      const { data, error } = await supabase
        .from("user_settings")
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .eq("user_id", userId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update user profile
  async updateUserProfile(userId, updates) {
    try {
      const { data, error } = await supabase
        .from("users")
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },
};

// ========================================
// CURRENCY SERVICES
// ========================================

export const currencyService = {
  // Common currencies with their symbols
  currencies: [
    { code: "USD", symbol: "$", name: "US Dollar" },
    { code: "EUR", symbol: "€", name: "Euro" },
    { code: "GBP", symbol: "£", name: "British Pound" },
    { code: "SAR", symbol: "﷼", name: "Saudi Riyal" },
    { code: "AED", symbol: "د.إ", name: "Emirati Dirham" },
  ],

  // Exchange rates relative to USD (updated periodically)
  exchangeRates: {
    USD: 1,
    EUR: 0.92,
    GBP: 0.79,
    SAR: 3.75,
    AED: 3.67,
  },

  // Get currency symbol by code
  getSymbol(currencyCode) {
    const currency = this.currencies.find((c) => c.code === currencyCode);
    return currency?.symbol || currencyCode;
  },

  // Get currency name by code
  getName(currencyCode) {
    const currency = this.currencies.find((c) => c.code === currencyCode);
    return currency?.name || currencyCode;
  },

  // Format amount with currency (NO conversion, just formatting)
  format(amount, currencyCode = "SAR", showSymbol = true) {
    const symbol = this.getSymbol(currencyCode);
    const formatted = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount || 0);

    return showSymbol ? `${symbol}${formatted}` : formatted;
  },

  // Convert amount from one currency to another (SYNCHRONOUS)
  convert(amount, fromCurrency = "USD", toCurrency = "USD") {
    if (!amount) return 0;
    if (fromCurrency === toCurrency) return amount;

    const fromRate = this.exchangeRates[fromCurrency] || 1;
    const toRate = this.exchangeRates[toCurrency] || 1;

    // Convert to USD first, then to target currency
    const usdAmount = amount / fromRate;
    return usdAmount * toRate;
  },

  // Format AND convert in one step
  formatAndConvert(amount, fromCurrency = "USD", toCurrency = "USD") {
    const convertedAmount = this.convert(amount, fromCurrency, toCurrency);
    return this.format(convertedAmount, toCurrency);
  },
};

// ========================================
// USER SERVICES
// ========================================

export const userService = {
  // Get all users for a company (with filtering options)
  async getCompanyUsers(companyId, options = {}) {
    try {
      let query = supabase
        .from("users")
        .select(
          "id, full_name, email, avatar_url, role, is_active, is_contributor, supervisor_id, created_at, updated_at",
        )
        .eq("company_id", companyId)
        .order("full_name");

      // Apply status filter if provided
      if (options.status !== undefined) {
        query = query.eq("is_active", options.status === "active");
      }

      // Apply role filter if provided
      if (options.role) {
        query = query.eq("role", options.role);
      }

      // Apply search filter if provided
      if (options.search) {
        query = query.or(
          `full_name.ilike.%${options.search}%,email.ilike.%${options.search}%`,
        );
      }

      // Apply pagination if provided
      if (options.page && options.limit) {
        const from = (options.page - 1) * options.limit;
        const to = from + options.limit - 1;
        query = query.range(from, to);
      }

      const { data, error, count } = await query;

      return { data: data || [], error, count };
    } catch (error) {
      return { data: [], error, count: 0 };
    }
  },

  // Get user profile
  async getUserProfile(userId) {
    try {
      const { data, error } = await supabase
        .from("users")
        .select(
          `
          *,
          company:companies(*)
        `,
        )
        .eq("id", userId)
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Create new user with Supabase Auth invitation
  async createUser(userData, sendInvitation = true) {
    try {
      console.log(
        "Creating user:",
        userData,
        "Send invitation:",
        sendInvitation,
      );

      let authUser = null;
      let authError = null;

      // Create user in Supabase Auth if sending invitation
      if (sendInvitation) {
        console.log(userData);
        const { data: authData, error: inviteError } =
          await supabase.auth.admin.inviteUserByEmail(userData.email, {
            data: {
              full_name: userData.full_name,
            },
          });

        if (inviteError) {
          console.error("Error sending invitation:", inviteError);
          return { data: null, error: inviteError };
        }

        authUser = authData.user;
      } else {
        // Create user without invitation (they'll need to sign up manually)
        const { data: authData, error: createError } =
          await supabase.auth.admin.createUser({
            email: userData.email,
            email_confirm: true,
            user_metadata: {
              full_name: userData.full_name,
              role: userData.role,
            },
          });

        if (createError) {
          console.error("Error creating auth user:", createError);
          return { data: null, error: createError };
        }

        authUser = authData.user;
      }

      // Insert user into our users table
      const { data, error } = await supabase
        .from("users")
        .insert({
          id: authUser.id,
          email: userData.email,
          full_name: userData.full_name,
          role: userData.role,
          is_active:
            userData.is_active !== undefined ? userData.is_active : true,
          company_id: userData.company_id,
          avatar_url: null,
        })
        .select()
        .single();

      if (error) {
        console.error("Error inserting user into database:", error);
        // If database insert fails, we should clean up the auth user
        try {
          await supabase.auth.admin.deleteUser(authUser.id);
        } catch (cleanupError) {
          console.error("Error cleaning up auth user:", cleanupError);
        }
        return { data: null, error };
      }

      return { data, error: null };
    } catch (error) {
      console.error("Error in createUser:", error);
      return { data: null, error };
    }
  },

  // Update user
  async updateUser(userId, userData) {
    try {
      console.log("Updating user:", userId, userData);

      // Update user in our database
      const { data, error } = await supabase
        .from("users")
        .update({
          full_name: userData.full_name,
          role: userData.role,
          is_active: userData.is_active,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId)
        .select()
        .single();

      if (error) {
        console.error("Error updating user in database:", error);
        return { data: null, error };
      }

      // Update user metadata in Supabase Auth if needed
      try {
        await supabase.auth.admin.updateUserById(userId, {
          user_metadata: {
            full_name: userData.full_name,
            role: userData.role,
          },
        });
      } catch (authError) {
        console.warn("Error updating auth metadata:", authError);
        // Continue even if auth update fails since database update succeeded
      }

      return { data, error: null };
    } catch (error) {
      console.error("Error in updateUser:", error);
      return { data: null, error };
    }
  },

  // Update user status (activate/deactivate)
  async updateUserStatus(userId, isActive) {
    try {
      console.log("Updating user status:", userId, isActive);

      const { data, error } = await supabase
        .from("users")
        .update({
          is_active: isActive,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      console.error("Error updating user status:", error);
      return { data: null, error };
    }
  },

  // Delete user
  async deleteUser(userId) {
    try {
      console.log("Deleting user:", userId);

      // Step 1 — delete the profile row from our database
      const { error } = await supabase.from("users").delete().eq("id", userId);
      if (error) {
        console.error("Error deleting user profile:", error);
        return { error };
      }

      // Step 2 — delete the auth user via the service-role edge function.
      // The browser anon client cannot call supabase.auth.admin.deleteUser,
      // so this must go through the delete-user edge function. Best-effort:
      // the profile is already gone (user can no longer log in) even if this fails.
      try {
        const { data, error: fnError } = await supabase.functions.invoke(
          "delete-user",
          { body: { userId } }
        );
        if (fnError || data?.error) {
          console.warn(
            "Auth user not deleted:",
            data?.error || fnError?.message
          );
        }
      } catch (e) {
        console.warn("Auth user not deleted (profile already removed):", e);
      }

      return { error: null };
    } catch (error) {
      console.error("Error in deleteUser:", error);
      return { error };
    }
  },

  // Get user statistics
  async getUserStats(companyId) {
    try {
      console.log("Getting user stats for company:", companyId);

      const [totalUsersResult, activeUsersResult, roleStatsResult] =
        await Promise.all([
          // Total users
          supabase
            .from("users")
            .select("id", { count: "exact" })
            .eq("company_id", companyId),

          // Active users
          supabase
            .from("users")
            .select("id", { count: "exact" })
            .eq("company_id", companyId)
            .eq("is_active", true),

          // Role distribution
          supabase.from("users").select("role").eq("company_id", companyId),
        ]);

      const totalUsers = totalUsersResult.count || 0;
      const activeUsers = activeUsersResult.count || 0;
      const inactiveUsers = totalUsers - activeUsers;

      // Count by role
      const roleData = roleStatsResult.data || [];
      const roleCounts = roleData.reduce((acc, user) => {
        acc[user.role] = (acc[user.role] || 0) + 1;
        return acc;
      }, {});

      const stats = {
        totalUsers,
        activeUsers,
        inactiveUsers,
        adminUsers: roleCounts.admin || 0,
        managerUsers: roleCounts.manager || 0,
        agentUsers: roleCounts.agent || 0,
      };

      console.log("User stats:", stats);
      return { data: stats, error: null };
    } catch (error) {
      console.error("Error getting user stats:", error);
      return { data: null, error };
    }
  },

  // Check if user has permission to manage other user
  canManageUser(currentUser, targetUser) {
    if (currentUser.role === "admin") {
      return true; // Admins can manage all users
    }

    if (currentUser.role === "manager") {
      // Managers can only manage agents
      return targetUser.role === "agent";
    }

    return false; // Agents cannot manage other users
  },

  // Get available roles for current user
  getAvailableRoles(currentUserRole) {
    const allRoles = [
      { value: "agent", label: "Agent" },
      { value: "manager", label: "Manager" },
      { value: "admin", label: "Admin" },
    ];

    if (currentUserRole === "admin") {
      return allRoles; // Admins can assign any role
    }

    if (currentUserRole === "manager") {
      return allRoles.filter((role) => role.value === "agent"); // Managers can only create agents
    }

    return []; // Agents cannot create users
  },

  // Get user subordinates (recursive hierarchy)
  async getUserSubordinates(userId) {
    try {
      console.log("getUserSubordinates - Manager ID:", userId);

      // First, let's see what users exist in the table
      const { data: allUsers, error: allUsersError } = await supabase
        .from("users")
        .select(
          "id, full_name, email, role, is_active, is_contributor, supervisor_id, company_id",
        )
        .eq("is_active", true)
        .limit(10);

      console.log("Sample users in database:", allUsers);

      // Use direct query instead of RPC for better reliability
      const { data: directSubordinates, error: directError } = await supabase
        .from("users")
        .select(
          "id, full_name, email, role, is_active, is_contributor, supervisor_id, company_id",
        )
        .eq("supervisor_id", userId)
        .eq("is_active", true);

      if (directError) {
        console.log("Direct subordinates query failed:", directError);
        return { data: [], error: directError };
      }

      console.log("Direct subordinates found:", directSubordinates);

      // Also get second level subordinates (subordinates of subordinates)
      if (directSubordinates && directSubordinates.length > 0) {
        const subordinateIds = directSubordinates.map((s) => s.id);
        const { data: secondLevelSubs, error: secondLevelError } =
          await supabase
            .from("users")
            .select(
              "id, full_name, email, role, is_active, is_contributor, supervisor_id, company_id",
            )
            .in("supervisor_id", subordinateIds)
            .eq("is_active", true);

        if (!secondLevelError && secondLevelSubs) {
          console.log("Second level subordinates found:", secondLevelSubs);
          const allSubordinates = [...directSubordinates, ...secondLevelSubs];
          return { data: allSubordinates, error: null };
        }
      }

      return { data: directSubordinates || [], error: null };
    } catch (error) {
      console.log("getUserSubordinates error:", error);
      return { data: [], error };
    }
  },

  // Update user hierarchy
  async updateUserHierarchy(userId, supervisorId) {
    try {
      const { data, error } = await supabase
        .from("users")
        .update({
          supervisor_id: supervisorId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", userId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get user's accessible companies (for directors)
  async getUserAccessibleCompanies(userId) {
    try {
      const { data, error } = await supabase.rpc("get_accessible_companies", {
        user_id: userId,
      });

      if (error) {
        // Fallback: check if user is director
        const { data: userData } = await supabase
          .from("users")
          .select("role, company_id")
          .eq("id", userId)
          .single();

        if (userData?.role === "director") {
          const { data: allCompanies } = await supabase
            .from("companies")
            .select("*")
            .eq("is_active", true);
          return { data: allCompanies || [], error: null };
        } else {
          const { data: userCompany } = await supabase
            .from("companies")
            .select("*")
            .eq("id", userData?.company_id)
            .eq("is_active", true)
            .single();
          return { data: userCompany ? [userCompany] : [], error: null };
        }
      }

      return { data: data || [], error: null };
    } catch (error) {
      return { data: [], error };
    }
  },
};

// ========================================
// ACTIVITIES SERVICES
// ========================================

export const activityService = {
  // Get activities for a company
  async getActivities(companyId, limit = 10) {
    try {
      const { data, error } = await supabase
        ?.from("activities")
        ?.select(
          `
          *,
          user:owner_id(id, full_name, email)
        `,
        )
        ?.eq("company_id", companyId)
        ?.order("created_at", { ascending: false })
        ?.limit(limit);
      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Create new activity
  async createActivity(activityData) {
    try {
      // Map user_id to owner_id for database compatibility
      const dbData = {
        ...activityData,
        owner_id: activityData.user_id || activityData.owner_id,
      };
      delete dbData.user_id; // Remove user_id as it's not in the table

      const { data, error } = await supabase
        ?.from("activities")
        ?.insert(dbData)
        ?.select(
          `
          *,
          user:owner_id(id, full_name, email)
        `,
        )
        ?.single();
      if (!error && data?.contact_id) {
        contactService._refreshScoreForContact(data.contact_id).catch(() => {});
      }
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get team activities for specific users
  async getTeamActivities(companyId, userIds = [], limit = 15) {
    try {
      const { data, error } = await supabase
        .from("activities")
        .select(
          `
          *,
          contact:contacts(id, first_name, last_name, company_name),
          deal:deals(id, title),
          owner:users!owner_id(id, full_name, email),
          user:users!user_id(id, full_name, email)
        `,
        )
        .eq("company_id", companyId)
        .or(
          `owner_id.in.(${userIds.join(",")}),user_id.in.(${userIds.join(",")})`,
        )
        .order("created_at", { ascending: false })
        .limit(limit);

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get user-specific activities
  async getUserActivities(companyId, userId, limit = 10) {
    try {
      const { data, error } = await supabase
        .from("activities")
        .select(
          `
          *,
          contact:contacts(id, first_name, last_name, company_name),
          deal:deals(id, title),
          owner:users!owner_id(id, full_name, email),
          user:users!user_id(id, full_name, email)
        `,
        )
        .eq("company_id", companyId)
        .or(`owner_id.eq.${userId},user_id.eq.${userId}`)
        .order("created_at", { ascending: false })
        .limit(limit);

      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get all activities with filters and pagination
  async getAllActivities(companyId, options = {}) {
    try {
      const {
        type = null,
        userId = null,
        dateFrom = null,
        dateTo = null,
        searchQuery = null,
        page = 1,
        pageSize = 20,
      } = options;

      let query = supabase
        .from("activities")
        .select(
          `
          *,
          contact:contacts(id, first_name, last_name, company_name),
          deal:deals(id, title),
          owner:users!activities_owner_id_fkey(id, full_name, email)
        `,
          { count: "exact" },
        )
        .eq("company_id", companyId);

      // Apply filters
      if (type) {
        query = query.eq("type", type);
      }

      if (userId) {
        query = query.or(`owner_id.eq.${userId},user_id.eq.${userId}`);
      }

      if (dateFrom) {
        query = query.gte("created_at", dateFrom);
      }

      if (dateTo) {
        // Add 1 day to include the entire end date
        const endDate = new Date(dateTo);
        endDate.setDate(endDate.getDate() + 1);
        query = query.lt("created_at", endDate.toISOString());
      }

      if (searchQuery) {
        query = query.ilike("description", `%${searchQuery}%`);
      }

      // Apply pagination
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      query = query.order("created_at", { ascending: false }).range(from, to);

      const { data, error, count } = await query;

      return {
        data: data || [],
        count: count || 0,
        totalPages: Math.ceil((count || 0) / pageSize),
        error,
      };
    } catch (error) {
      return { data: [], count: 0, totalPages: 0, error };
    }
  },

  // ── Visit-Log / Activity-Tracking helpers ──────────────────────────────────

  TYPES: [
    { value: 'visit',    label: 'Customer Visit',       icon: 'MapPin'        },
    { value: 'call',     label: 'Phone Call',          icon: 'Phone'         },
    { value: 'whatsapp', label: 'WhatsApp',            icon: 'MessageCircle' },
    { value: 'email',    label: 'Email',               icon: 'Mail'          },
    { value: 'meeting',  label: 'Meeting',             icon: 'Users'         },
    { value: 'demo',     label: 'Demo / Presentation', icon: 'Monitor'       },
    { value: 'followup', label: 'Follow-up',           icon: 'RefreshCw'     },
    { value: 'note',     label: 'Note',                icon: 'FileText'      },
  ],

  OUTCOMES: [
    { value: 'positive',      label: 'Positive',        color: 'green' },
    { value: 'neutral',       label: 'Neutral',         color: 'gray'  },
    { value: 'followup',      label: 'Needs Follow-up', color: 'amber' },
    { value: 'not_interested',label: 'Not Interested',  color: 'red'   },
  ],

  getTypeConfig(type) {
    return this.TYPES.find(t => t.value === type) || this.TYPES[7];
  },

  getOutcomeConfig(outcome) {
    return this.OUTCOMES.find(o => o.value === outcome) || null;
  },

  // completedAt is optional: a visit logged for a past day carries that day, so
  // utils/visits.js (completed_at, else due_date, else created_at) dates it
  // right. Omitted, the row is exactly what it always was.
  // purpose (session 40): { visit_purpose } from
  // utils/visitPurpose.purposeFields (no amount since 40a) — empty until the columns exist. If the
  // database still refuses them, the activity is saved without them.
  async logActivity({ companyId, userId, contactId, dealId, activityType, description, outcome, nextAction, nextActionDate, durationMinutes, completedAt, purpose = {} }) {
    const insertWith = (extra) => supabase
      .from('activities')
      .insert({
        company_id:       companyId,
        owner_id:         userId,
        contact_id:       contactId        || null,
        deal_id:          dealId           || null,
        type:             activityType     || 'note',
        description:      description      || '',
        outcome:          outcome          || null,
        next_action:      nextAction       || null,
        next_action_date: nextActionDate   || null,
        duration_minutes: durationMinutes  || null,
        ...(completedAt ? { completed_at: completedAt } : {}),
        ...extra,
        created_at:       new Date().toISOString(),
      })
      .select(`id, type, description, outcome, next_action, next_action_date, duration_minutes, created_at,
               owner:users!owner_id(id, full_name, avatar_url),
               contact:contacts!contact_id(id, first_name, last_name, company_name)`)
      .single();
    let { data, error } = await insertWith(purpose || {});
    const missing = error && (error.code === '42703' || error.code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(error.message || ''));
    if (missing && purpose && Object.keys(purpose).length) ({ data, error } = await insertWith({}));
    return { data, error };
  },

  async getActivitiesForDeal(dealId) {
    const { data, error } = await supabase
      .from('activities')
      .select(`id, type, description, outcome, next_action, next_action_date, duration_minutes, created_at,
               owner:users!owner_id(id, full_name, avatar_url)`)
      .eq('deal_id', dealId)
      .order('created_at', { ascending: false });
    return { data: data || [], error };
  },

  async getActivitiesForContact(contactId) {
    const { data, error } = await supabase
      .from('activities')
      .select(`id, type, description, outcome, next_action, next_action_date, duration_minutes, created_at, deal_id,
               owner:users!owner_id(id, full_name, avatar_url)`)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: false });
    return { data: data || [], error };
  },

  async getTeamActivitySummary({ companyId, ownerIds, dateFrom, dateTo }) {
    const { data, error } = await supabase
      .from('activities')
      .select(`id, type, outcome, created_at, owner_id,
               owner:users!owner_id(id, full_name, avatar_url)`)
      .eq('company_id', companyId)
      .in('owner_id', ownerIds)
      .gte('created_at', dateFrom)
      .lte('created_at', dateTo)
      .order('created_at', { ascending: false });

    if (error) return { data: [], error };

    const byOwner = {};
    (data || []).forEach(a => {
      const id = a.owner_id;
      if (!byOwner[id]) byOwner[id] = { owner: a.owner, total: 0, byType: {}, byOutcome: {}, lastActivity: null, activities: [] };
      byOwner[id].total++;
      byOwner[id].byType[a.type] = (byOwner[id].byType[a.type] || 0) + 1;
      if (a.outcome) byOwner[id].byOutcome[a.outcome] = (byOwner[id].byOutcome[a.outcome] || 0) + 1;
      if (!byOwner[id].lastActivity) byOwner[id].lastActivity = a.created_at;
      byOwner[id].activities.push(a);
    });

    return { data: Object.values(byOwner).sort((a, b) => b.total - a.total), error: null };
  },

  async getMyActivities({ userId, companyId, dateFrom, dateTo }) {
    const { data, error } = await supabase
      .from('activities')
      .select(`id, type, description, outcome, next_action, next_action_date, duration_minutes, created_at, deal_id,
               contact:contacts!contact_id(id, first_name, last_name, company_name)`)
      .eq('owner_id', userId)
      .eq('company_id', companyId)
      .gte('created_at', dateFrom)
      .lte('created_at', dateTo)
      .order('created_at', { ascending: false });
    return { data: data || [], error };
  },

  async deleteActivity(activityId) {
    const { error } = await supabase.from('activities').delete().eq('id', activityId);
    return { error };
  },
};

// ========================================
// TASKS SERVICES
// ========================================

export const taskService = {
  // Get tasks for the current user or company
  async getMyTasks(userId, companyId, filters = {}) {
    try {
      // Guard: Return early if companyId is not provided
      if (!companyId) {
        return { data: [], error: null };
      }

      let query = supabase
        .from("tasks")
        .select(
          `
          *,
          contact:contacts(id, first_name, last_name),
          deal:deals(id, title),
          assigned_user:users!tasks_assigned_to_fkey(id, full_name, email),
          created_user:users!tasks_created_by_fkey(id, full_name, email)
        `,
        )
        .eq("company_id", companyId)
        .order("created_at", { ascending: false });

      // If userId is provided, filter by user, otherwise get all company tasks
      // For security: show tasks assigned to the user OR created by the user
      if (userId && filters.userOnly !== false) {
        query = query.or(`assigned_to.eq.${userId},created_by.eq.${userId}`);
      }

      // Apply filters
      if (filters.search) {
        query = query.or(
          `title.ilike.%${filters.search}%,description.ilike.%${filters.search}%`,
        );
      }

      if (filters.priority) {
        query = query.eq("priority", filters.priority);
      }

      if (filters.status) {
        query = query.eq("status", filters.status);
      }

      if (filters.assignedTo) {
        query = query.eq("assigned_to", filters.assignedTo);
      }

      const { data, error } = await query;

      if (error) throw error;

      // Transform data to flatten relationships
      const transformedData = data?.map((task) => ({
        ...task,
        contact_name: task.contact
          ? `${task.contact.first_name} ${task.contact.last_name}`
          : null,
        deal_title: task.deal?.title || null,
        assigned_to_name:
          task.assigned_user?.full_name || task.assigned_user?.email || null,
        created_by_name:
          task.created_user?.full_name || task.created_user?.email || null,
      }));

      return { data: transformedData, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get tasks linked to a specific deal (used inside the Deal modal)
  async getTasksForDeal(dealId) {
    try {
      if (!dealId) return { data: [], error: null };
      const { data, error } = await supabase
        .from("tasks")
        .select(
          `id, title, description, due_date, priority, status, created_at, deal_id, contact_id,
           assigned_user:users!tasks_assigned_to_fkey(id, full_name)`,
        )
        .eq("deal_id", dealId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return { data: data || [], error: null };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Get task statistics
  async getTaskStats(companyId, userId = null) {
    try {
      let query = supabase
        .from("tasks")
        .select("status")
        .eq("company_id", companyId);

      // For security: show tasks assigned to the user OR created by the user
      if (userId) {
        query = query.or(`assigned_to.eq.${userId},created_by.eq.${userId}`);
      }

      const { data, error } = await query;

      if (error) throw error;

      const stats = {
        total: data?.length || 0,
        byStatus: {
          pending: data?.filter((t) => t.status === "pending").length || 0,
          in_progress:
            data?.filter((t) => t.status === "in_progress").length || 0,
          completed: data?.filter((t) => t.status === "completed").length || 0,
        },
      };

      return { data: stats, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Create or update task
  async upsertTask(taskData, userId, companyId) {
    try {
      // Remove computed fields that don't exist in the database
      const {
        contact_name,
        deal_title,
        assigned_to_name,
        created_by_name,
        contact,
        deal,
        assigned_user,
        created_user,
        ...dbFields
      } = taskData;

      const payload = {
        ...dbFields,
        company_id: companyId,
        created_by: dbFields.id ? undefined : userId, // Only set on create
        updated_at: new Date().toISOString(),
      };

      const { data, error } = await supabase
        .from("tasks")
        .upsert(payload)
        .select()
        .single();

      if (error) throw error;

      // Create notification for task assignment
      if (data) {
        const taskTitle = data.title || "Task";
        const assignedTo = data.assigned_to;
        const createdBy = userId;

        // Get user info
        const { data: assignedUser } = assignedTo
          ? await supabase
              .from("users")
              .select("id, full_name, email")
              .eq("id", assignedTo)
              .single()
          : { data: null };
        const { data: creatorUser } = createdBy
          ? await supabase
              .from("users")
              .select("id, full_name, email")
              .eq("id", createdBy)
              .single()
          : { data: null };

        const creatorName =
          creatorUser?.full_name || creatorUser?.email || "User";

        // Notify assigned user if task is assigned to someone else
        if (assignedTo && assignedTo !== createdBy) {
          await notificationService.createNotification({
            user_id: assignedTo,
            company_id: companyId,
            type: "task_assigned",
            title: "New Task Assigned",
            message: `${creatorName} assigned you a task: "${taskTitle}".`,
            metadata: {
              task_id: data.id,
              task_title: taskTitle,
              priority: data.priority,
              created_by: createdBy,
            },
            is_read: false,
          });
        }

        // Notify supervisors/managers about task creation
        if (assignedTo) {
          await notificationService.notifyRoleBasedEvent("task_assigned", {
            userId: assignedTo,
            companyId,
            title: "Task Created",
            message: `${creatorName} created a new task "${taskTitle}".`,
            metadata: {
              task_id: data.id,
              task_title: taskTitle,
              priority: data.priority,
              assigned_to: assignedTo,
            },
          });
        }
      }

      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update task
  async updateTask(taskId, updates) {
    try {
      // Get the task before update to check status changes
      const { data: oldTask } = await supabase
        .from("tasks")
        .select("status, priority, assigned_to, created_by, company_id, title")
        .eq("id", taskId)
        .single();

      const { data, error } = await supabase
        .from("tasks")
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .eq("id", taskId)
        .select()
        .single();

      if (error) throw error;

      // Create notifications for task updates
      if (data && oldTask) {
        const companyId = data.company_id || oldTask.company_id;
        const taskTitle = data.title || oldTask.title || "Task";
        const assignedTo = data.assigned_to || oldTask.assigned_to;
        const createdBy = data.created_by || oldTask.created_by;

        // Get user info
        const { data: assignedUser } = assignedTo
          ? await supabase
              .from("users")
              .select("id, full_name, email, role")
              .eq("id", assignedTo)
              .single()
          : { data: null };
        const assignedUserName =
          assignedUser?.full_name || assignedUser?.email || "User";

        // Check if status changed to completed
        if (updates.status === "completed" && oldTask.status !== "completed") {
          await notificationService.notifyRoleBasedEvent("task_completed", {
            userId: assignedTo || createdBy,
            companyId,
            title: "Task Completed ✅",
            message: `${assignedUserName} completed the task "${taskTitle}".`,
            metadata: {
              task_id: taskId,
              task_title: taskTitle,
              priority: data.priority || oldTask.priority,
            },
          });
        }

        // Check if task is critical (high priority)
        if (data.priority === "high" && updates.priority === "high") {
          await notificationService.notifyRoleBasedEvent("task_critical", {
            userId: assignedTo || createdBy,
            companyId,
            title: "Critical Task Alert",
            message: `High priority task "${taskTitle}" requires attention.`,
            metadata: {
              task_id: taskId,
              task_title: taskTitle,
              priority: "high",
            },
          });
        }
      }

      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Delete task
  async deleteTask(taskId) {
    try {
      const { error } = await supabase.from("tasks").delete().eq("id", taskId);

      if (error) throw error;

      return { error: null };
    } catch (error) {
      return { error };
    }
  },

  // Delete multiple tasks
  async deleteTasks(taskIds) {
    try {
      const { error } = await supabase.from("tasks").delete().in("id", taskIds);

      if (error) throw error;

      return { error: null };
    } catch (error) {
      return { error };
    }
  },

  // Bulk update tasks
  async bulkUpdateTasks(taskIds, updates) {
    try {
      const { data, error } = await supabase
        .from("tasks")
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .in("id", taskIds)
        .select();

      if (error) throw error;

      return { data, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get team tasks for specific users
  async getTeamTasks(companyId, userIds = [], filters = {}) {
    try {
      let query = supabase
        .from("tasks")
        .select(
          `
          *,
          contact:contacts(id, first_name, last_name),
          deal:deals(id, title),
          assigned_user:users!tasks_assigned_to_fkey(id, full_name, email),
          created_user:users!tasks_created_by_fkey(id, full_name, email)
        `,
        )
        .eq("company_id", companyId)
        .in("created_by", userIds)
        .order("created_at", { ascending: false });

      // Apply filters
      if (filters.status) {
        query = query.eq("status", filters.status);
      }

      if (filters.priority) {
        query = query.eq("priority", filters.priority);
      }

      const { data, error } = await query;

      if (error) throw error;

      // Transform data to flatten relationships
      const transformedData = data?.map((task) => ({
        ...task,
        contact_name: task.contact
          ? `${task.contact.first_name} ${task.contact.last_name}`
          : null,
        deal_title: task.deal?.title || null,
        assigned_to_name:
          task.assigned_user?.full_name || task.assigned_user?.email || null,
        created_by_name:
          task.created_user?.full_name || task.created_user?.email || null,
      }));

      return { data: transformedData || [], error: null };
    } catch (error) {
      return { data: [], error };
    }
  },
};

// ========================================
// TEAM PERFORMANCE SERVICES
// ========================================

export const teamService = {
  // Get team performance data
  async getTeamPerformance(companyId) {
    try {
      const { data, error } = await supabase
        ?.from("team_performance")
        ?.select(
          `
          *,
          user:user_id(id, full_name, email, avatar_url)
        `,
        )
        ?.eq("company_id", companyId)
        ?.order("performance_score", { ascending: false });
      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },
};

// ========================================
// EXCHANGE RATES SERVICES
// ========================================

export const exchangeService = {
  // Get all exchange rates
  async getExchangeRates() {
    try {
      const { data, error } = await supabase
        ?.from("exchange_rates")
        ?.select("*")
        ?.order("currency_code");

      // Convert to object for easier access
      const rates = {};
      data?.forEach((rate) => {
        rates[rate?.currency_code] = rate?.rate_to_usd;
      });

      return { data: rates, error };
    } catch (error) {
      return { data: {}, error };
    }
  },

  // Convert currency
  convertCurrency(
    amount,
    fromCurrency = "USD",
    toCurrency = "USD",
    exchangeRates = {},
  ) {
    if (fromCurrency === toCurrency) return amount;

    const fromRate = exchangeRates?.[fromCurrency] || 1;
    const toRate = exchangeRates?.[toCurrency] || 1;

    // Convert to USD first, then to target currency
    const usdAmount = amount / fromRate;
    return usdAmount * toRate;
  },

  // Format currency
  formatCurrency(amount, currency = "USD") {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: currency,
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })?.format(amount);
  },
};

// ========================================
// SALES TARGETS SERVICES
// ========================================

export const salesTargetService = {
  // Get all targets assigned by the current user
  async getAssignedTargets(companyId = null) {
    try {
      let query = supabase
        .from("sales_targets")
        .select(
          `
          *,
          assignee:assigned_to(id, email, full_name, role),
          assigner:assigned_by(id, email, full_name, role),
          company:companies(id, name),
          client_targets(target_amount)
        `,
        )
        .order("created_at", { ascending: false });

      if (companyId) {
        query = query.eq("company_id", companyId);
      }

      const { data, error } = await query;
      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching assigned targets:", error);
      return { data: [], error };
    }
  },

  // Get all targets assigned to the current user
  async getMyTargets(companyId = null, userId = null) {
    try {
      let currentUserId = userId;

      // If userId not provided, get from auth
      if (!currentUserId) {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();
        if (userError || !user) throw new Error("User not authenticated");
        currentUserId = user.id;
      }

      console.log("getMyTargets - Current user ID:", currentUserId);
      console.log("getMyTargets - Company ID:", companyId);

      let query = supabase
        .from("sales_targets")
        .select(
          `
          *,
          assigner:assigned_by(id, email, full_name, role),
          company:companies(id, name),
          client_targets(target_amount)
        `,
        )
        .eq("assigned_to", currentUserId)
        .order("period_start", { ascending: false });

      if (companyId) {
        query = query.eq("company_id", companyId);
      }

      const { data, error } = await query;
      console.log("getMyTargets - Query result:", { data, error });
      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching my targets:", error);
      return { data: [], error };
    }
  },

  // Get targets for subordinates (team overview)
  async getTeamTargets(companyId = null) {
    try {
      let query = supabase
        .from("sales_targets")
        .select(
          `
          *,
          assignee:assigned_to(id, email, full_name, role, department, territory),
          assigner:assigned_by(id, email, full_name, role),
          company:companies(id, name)
        `,
        )
        .order("period_start", { ascending: false });

      if (companyId) {
        query = query.eq("company_id", companyId);
      }

      const { data, error } = await query;
      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching team targets:", error);
      return { data: [], error };
    }
  },

  // Create a new sales target
  async createTarget(targetData) {
    try {
      console.log("createTarget called with:", targetData);

      // Always get current authenticated user - RLS policies require auth.uid() to match assigned_by
      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();

      if (userError || !user) {
        console.error("Authentication error:", userError);
        throw new Error("User not authenticated");
      }

      console.log("=== AUTHENTICATION DEBUG ===");
      console.log("Authenticated user ID:", user.id);
      console.log("Authenticated user email:", user.email);
      console.log("Requested assignedBy:", targetData.assignedBy);

      // Get user profile to cross-check
      const { data: profile } = await supabase
        .from("users")
        .select("id, full_name, email, role")
        .eq("id", user.id)
        .single();

      console.log("User profile from database:", profile);

      // Verify the authenticated user matches the intended assigner
      if (targetData.assignedBy && targetData.assignedBy !== user.id) {
        console.error("=== AUTHENTICATION MISMATCH ===");
        console.error("Authenticated user:", user.id, user.email);
        console.error("Requested assignedBy:", targetData.assignedBy);

        // Try to get the requested user's details for debugging
        const { data: requestedUser } = await supabase
          .from("users")
          .select("id, full_name, email, role")
          .eq("id", targetData.assignedBy)
          .single();

        console.error("Requested user profile:", requestedUser);

        throw new Error(
          `Authentication mismatch: You are logged in as ${user.email} (${
            user.id
          }) but trying to assign as ${requestedUser?.email || "unknown"} (${
            targetData.assignedBy
          })`,
        );
      }

      // Guard against duplicate: one target per (assigned_to, period_start, period_end, company_id, target_type)
      // A salesman can have separate By Value, By Clients, and By Product targets for the same period
      const resolvedTargetType = targetData.targetType || targetData.target_type || "total_value";
      const { data: existingTarget } = await supabase
        .from("sales_targets")
        .select("id")
        .eq("assigned_to", targetData.assignedTo)
        .eq("period_start", targetData.periodStart)
        .eq("period_end", targetData.periodEnd)
        .eq("company_id", targetData.companyId)
        .eq("target_type", resolvedTargetType)
        .maybeSingle();

      if (existingTarget) {
        const typeLabel =
          resolvedTargetType === "total_value" ? "By Value"
          : resolvedTargetType === "by_clients" ? "By Customers"
          : resolvedTargetType === "by_products" ? "By Product"
          : resolvedTargetType;
        return {
          data: null,
          error: {
            message: `A "${typeLabel}" target already exists for this team member in the selected period. Please edit the existing target instead.`,
          },
        };
      }

      const insertData = {
        assigned_by: user.id, // Always use the authenticated user ID
        assigned_to: targetData.assignedTo,
        company_id: targetData.companyId,
        target_amount: targetData.targetAmount,
        currency: targetData.currency || "USD",
        period_type: targetData.periodType,
        period_start: targetData.periodStart,
        period_end: targetData.periodEnd,
        target_type: targetData.targetType || targetData.target_type || "total_value",
        notes: targetData.notes || "",
        status: targetData.status || "active",
        progress_amount: 0,
        // The division this target belongs to (SESSION 6: a person in two
        // divisions no longer has their whole target counted in both).
        //
        // OMITTED, not null, when the form did not offer a choice — the key is
        // absent from the insert, so the BEFORE INSERT trigger in
        // migrations/division_attribution.sql fills it from the assignee's
        // primary division. An explicit null would defeat that trigger and
        // leave the row attributed to nobody.
        ...(targetData.divisionId ? { division_id: targetData.divisionId } : {}),
      };

      console.log("Inserting sales target:", insertData);

      const { data, error } = await supabase
        .from("sales_targets")
        .insert([insertData])
        .select(
          `
          *,
          assignee:assigned_to(id, email, full_name, role),
          company:companies(id, name)
        `,
        )
        .single();

      if (error) {
        console.error("Database error creating target:", error);
        console.error("Error details:", JSON.stringify(error, null, 2));
        return { data: null, error };
      }

      console.log("Target created successfully:", data);

      // Create notification for the assignee
      try {
        const { data: assignerProfile } = await supabase
          .from("users")
          .select("full_name, email")
          .eq("id", user.id)
          .single();

        const assignerName =
          assignerProfile?.full_name ||
          assignerProfile?.email ||
          "Your superior";
        const targetAmount = parseFloat(targetData.targetAmount || 0);
        const currency = targetData.currency || "USD";

        // Format currency for notification
        const formattedAmount = new Intl.NumberFormat("en-US", {
          style: "currency",
          currency: currency,
          minimumFractionDigits: 0,
          maximumFractionDigits: 0,
        }).format(targetAmount);

        // Create notification directly using supabase
        // (notificationService is defined later in this file, so we use supabase directly)
        await supabase.from("notifications").insert([
          {
            user_id: targetData.assignedTo,
            company_id: targetData.companyId,
            type: "target_assigned",
            title: "New Sales Target Assigned",
            message: `${assignerName} has assigned you a ${targetData.periodType} target of ${formattedAmount} for the period ${new Date(targetData.periodStart).toLocaleDateString()} - ${new Date(targetData.periodEnd).toLocaleDateString()}.`,
            metadata: {
              target_id: data.id,
              assigned_by: user.id,
              target_amount: targetAmount,
              currency: currency,
              period_type: targetData.periodType,
              period_start: targetData.periodStart,
              period_end: targetData.periodEnd,
            },
            is_read: false,
          },
        ]);
      } catch (notifError) {
        console.error("Error creating notification:", notifError);
        // Don't fail the target creation if notification fails
      }

      return { data, error: null };
    } catch (error) {
      console.error("Error creating target:", error);
      return { data: null, error };
    }
  },

  // Update an existing sales target
  async updateTarget(targetId, updateData) {
    try {
      // Capture the previous values first so a mid-month amount change can be
      // detected and the salesman's Required Plan recalculated / notified.
      const { data: prev } = await supabase
        .from("sales_targets")
        .select("assigned_to, target_amount, period_start, period_type, company_id")
        .eq("id", targetId)
        .single();

      const { error } = await supabase
        .from("sales_targets")
        .update({
          target_amount: updateData.targetAmount,
          currency: updateData.currency,
          period_start: updateData.periodStart,
          period_end: updateData.periodEnd,
          target_type: updateData.targetType || updateData.target_type,
          status: updateData.status,
          progress_amount: updateData.progressAmount,
          notes: updateData.notes,
          // Only when the caller actually chose one, so an edit form that does
          // not show the picker (a single-division assignee) cannot blank a
          // division that is already set.
          ...(updateData.divisionId ? { division_id: updateData.divisionId } : {}),
        })
        .eq("id", targetId);

      if (error) {
        return { data: null, error };
      }

      // Mid-month target change → recalc Required Plan + notify salesman & manager.
      // Best-effort and non-blocking: never let it fail the save.
      try {
        const oldAmount = parseFloat(prev?.target_amount) || 0;
        const newAmount = parseFloat(updateData.targetAmount) || 0;
        const isMonthly = (prev?.period_type || updateData.periodType) === "monthly";
        if (prev?.assigned_to && isMonthly && newAmount !== oldAmount) {
          const { data: auth } = await supabase.auth.getUser();
          await handleTargetChange({
            companyId: prev.company_id,
            salesmanId: prev.assigned_to,
            managerId: auth?.user?.id || null,
            oldAmount,
            newAmount,
            planMonth: updateData.periodStart || prev.period_start,
          });
        }
      } catch (notifyErr) {
        console.error("Target-change notification failed:", notifyErr);
      }

      return { data: { id: targetId }, error: null };
    } catch (error) {
      console.error("Error updating target:", error);
      return { data: null, error };
    }
  },

  // Delete a sales target
  async deleteTarget(targetId) {
    try {
      const { error } = await supabase
        .from("sales_targets")
        .delete()
        .eq("id", targetId);

      return { data: null, error };
    } catch (error) {
      console.error("Error deleting target:", error);
      return { data: null, error };
    }
  },

  // Get user's available target amount for assignment
  async getUserAvailableTarget(userId, companyId, periodStart, periodEnd) {
    try {
      const { data, error } = await supabase.rpc("get_user_allocated_target", {
        user_id: userId,
        company_id: companyId,
        period_start_date: periodStart,
        period_end_date: periodEnd,
      });

      if (error) throw error;

      const { data: assignedData, error: assignedError } = await supabase.rpc(
        "get_user_assigned_target",
        {
          user_id: userId,
          company_id: companyId,
          period_start_date: periodStart,
          period_end_date: periodEnd,
        },
      );

      if (assignedError) throw assignedError;

      const allocated = parseFloat(data || 0);
      const assigned = parseFloat(assignedData || 0);
      const available = allocated - assigned;

      return {
        data: {
          allocated: allocated,
          assigned: assigned,
          available: Math.max(0, available),
        },
        error: null,
      };
    } catch (error) {
      console.error("Error getting available target:", error);
      return {
        data: { allocated: 0, assigned: 0, available: 0 },
        error,
      };
    }
  },

  // Check if user can assign target to another user
  async canAssignTargetToUser(assigneeId) {
    try {
      const { data, error } = await supabase.rpc("can_assign_target_to_user", {
        assigner_id: (await supabase.auth.getUser()).data.user?.id,
        assignee_id: assigneeId,
      });

      return { data: data || false, error };
    } catch (error) {
      console.error("Error checking target assignment permission:", error);
      return { data: false, error };
    }
  },

  // Get target performance summary
  async getTargetPerformance(
    userId = null,
    companyId = null,
    periodStart = null,
    periodEnd = null,
  ) {
    try {
      let query = supabase.from("sales_targets").select(`
          *,
          assignee:assigned_to(id, email, full_name, role)
        `);

      if (userId) {
        query = query.eq("assigned_to", userId);
      }
      if (companyId) {
        query = query.eq("company_id", companyId);
      }
      if (periodStart) {
        query = query.gte("period_start", periodStart);
      }
      if (periodEnd) {
        query = query.lte("period_end", periodEnd);
      }

      const { data, error } = await query;

      if (error) throw error;

      // Calculate performance metrics
      const summary = {
        totalTargets: data?.length || 0,
        totalAmount:
          data?.reduce(
            (sum, target) => sum + parseFloat(target.target_amount || 0),
            0,
          ) || 0,
        totalProgress:
          data?.reduce(
            (sum, target) => sum + parseFloat(target.progress_amount || 0),
            0,
          ) || 0,
        activeTargets:
          data?.filter((target) => target.status === "active")?.length || 0,
        completedTargets:
          data?.filter((target) => target.status === "completed")?.length || 0,
        overduTargets:
          data?.filter((target) => target.status === "overdue")?.length || 0,
        avgProgress: 0,
      };

      if (summary.totalAmount > 0) {
        summary.avgProgress =
          (summary.totalProgress / summary.totalAmount) * 100;
      }

      return { data: summary, error: null };
    } catch (error) {
      console.error("Error getting target performance:", error);
      return { data: null, error };
    }
  },

  // Get targets by multiple assignees
  async getTargetsByAssignees(userIds) {
    try {
      const { data, error } = await supabase
        .from("sales_targets")
        .select(
          `
          *,
          assignee:assigned_to(id, email, full_name, role),
          assigner:assigned_by(id, email, full_name, role),
          company:companies(id, name)
        `,
        )
        .in("assigned_to", userIds)
        .order("period_start", { ascending: false });

      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching targets by assignees:", error);
      return { data: [], error };
    }
  },

  // Get targets by single assignee
  async getTargetsByAssignee(userId) {
    try {
      const { data, error } = await supabase
        .from("sales_targets")
        .select(
          `
          *,
          assignee:assigned_to(id, email, full_name, role),
          assigner:assigned_by(id, email, full_name, role),
          company:companies(id, name)
        `,
        )
        .eq("assigned_to", userId)
        .order("period_start", { ascending: false });

      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching targets by assignee:", error);
      return { data: [], error };
    }
  },

  // Create product-level target rows for a parent sales target
  async createProductTargets(salesTargetId, productTargets = [], currency = "USD") {
    try {
      const rows = productTargets
        .filter((target) => {
          const productId = target.product_id || target.productId || target.id;
          const quantity = parseFloat(target.target_quantity);
          const value = parseFloat(target.target_value);
          return productId && (quantity > 0 || value > 0);
        })
        .map((target) => ({
          sales_target_id: salesTargetId,
          product_id: target.product_id || target.productId || target.id,
          target_quantity:
            parseFloat(target.target_quantity) > 0
              ? parseFloat(target.target_quantity)
              : null,
          target_value:
            parseFloat(target.target_value) > 0
              ? parseFloat(target.target_value)
              : null,
          unit_price:
            parseFloat(target.unit_price) > 0 ? parseFloat(target.unit_price) : null,
          currency: target.currency || currency,
        }));

      if (rows.length === 0) {
        return { data: [], error: null };
      }

      const { data, error } = await supabase
        .from("product_targets")
        .insert(rows)
        .select(
          `
          *,
          product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price)
        `,
        );

      return { data: data || [], error };
    } catch (error) {
      console.error("Error creating product targets:", error);
      return { data: [], error };
    }
  },

  // Fetch product-level targets for one or more parent sales targets
  async getProductTargetsBySalesTargetIds(salesTargetIds = []) {
    try {
      const ids = Array.isArray(salesTargetIds)
        ? salesTargetIds.filter(Boolean)
        : [salesTargetIds].filter(Boolean);

      if (ids.length === 0) {
        return { data: [], error: null };
      }

      const { data, error } = await supabase
        .from("product_targets")
        .select(
          `
          *,
          product:products!product_id(id, material, description, material_group, base_unit_of_measure, unit_price),
          sales_target:sales_targets(id, assigned_to, assigned_by, company_id, period_start, period_end, target_type)
        `,
        )
        .in("sales_target_id", ids);

      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching product targets:", error);
      return { data: [], error };
    }
  },

  calculateProductTargetProgress(productTargets = [], deals = [], ownerIds = null) {
    const ownerSet = ownerIds?.length ? new Set(ownerIds) : null;

    const getDealDate = (deal) =>
      deal.closed_at || deal.expected_close_date || deal.updated_at || deal.created_at;

    return (productTargets || []).map((target) => {
      const parentTarget = target.sales_target || {};
      const periodStart = parentTarget.period_start
        ? new Date(parentTarget.period_start)
        : null;
      const periodEnd = parentTarget.period_end ? new Date(parentTarget.period_end) : null;
      if (periodEnd) {
        periodEnd.setHours(23, 59, 59, 999);
      }

      let achievedQuantity = 0;
      let achievedValue = 0;

      (deals || [])
        .filter((deal) => {
          if (deal.stage !== "won") return false;
          if (ownerSet && !ownerSet.has(deal.owner_id)) return false;

          const dealDateValue = getDealDate(deal);
          if (periodStart && periodEnd && dealDateValue) {
            const dealDate = new Date(dealDateValue);
            return dealDate >= periodStart && dealDate <= periodEnd;
          }

          return true;
        })
        .forEach((deal) => {
          (deal.deal_products || []).forEach((item) => {
            if (item.product_id !== target.product_id) return;

            const quantity = parseFloat(item.quantity || item.uom_value || 0);
            const lineValue =
              parseFloat(item.line_total) ||
              quantity * parseFloat(item.unit_price || target.unit_price || 0);

            achievedQuantity += quantity;
            achievedValue += lineValue;
          });
        });

      const targetQuantity = parseFloat(target.target_quantity || 0);
      const targetValue = parseFloat(target.target_value || 0);

      return {
        ...target,
        achieved_quantity: achievedQuantity,
        achieved_value: achievedValue,
        quantity_progress:
          targetQuantity > 0 ? (achievedQuantity / targetQuantity) * 100 : null,
        value_progress: targetValue > 0 ? (achievedValue / targetValue) * 100 : null,
      };
    });
  },
};

// ========================================
// MONTHLY TARGET SERVICE
// ========================================

/** Whole months touched by a yyyy-MM-dd range, counted from the date parts. */
function monthsSpanned(dateFrom, dateTo) {
  const a = String(dateFrom || '').slice(0, 7);
  const b = String(dateTo || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(a) || !/^\d{4}-\d{2}$/.test(b)) return 1;
  const [ay, am] = a.split('-').map(Number);
  const [by, bm] = b.split('-').map(Number);
  return Math.max(1, (by - ay) * 12 + (bm - am) + 1);
}

/** Won-but-uninvoiced total for a scope — a status, so never windowed. */
async function wonNotInvoicedFor({ companyId, ownerIds }) {
  if (!companyId || !ownerIds?.length) return { count: 0, total: 0 };
  const { data, error } = await fetchAllRows(() => supabase
    .from('deals')
    .select('id, owner_id, stage, is_invoiced, amount, final_amount, closed_at, stage_changed_at, created_at', { count: 'exact' })
    .eq('company_id', companyId)
    .eq('stage', 'won')
    .in('owner_id', ownerIds));
  if (error) {
    console.error('wonNotInvoicedFor:', error);
    return { count: 0, total: 0 };
  }
  const { count, total } = summarizeWonNotInvoiced(
    wonNotInvoicedList({ deals: data, ownerIds }),
  );
  return { count, total };
}

/**
 * ONE person's monthly target and what they have achieved against it — the
 * figure behind MonthlyTargetCard on all four role dashboards.
 *
 * Both halves are now the shared rules in utils/planningCalculations.js:
 *
 *   TARGET   = targetPerPerson over EVERY active monthly row assigned to them
 *              that overlaps the window. It used to be ONE row —
 *              `.order(created_at desc).limit(1)` — so a person holding a
 *              total_value and a by_clients commitment in the same month was
 *              measured against whichever was entered last: Mohamed Kamal's
 *              October card read 500,000 instead of 2,050,000. The row filter
 *              also ignored companyId entirely.
 *   ACHIEVED = fetchAchieved: won AND invoiced, by invoice_date in the window,
 *              at final_amount ?? amount, net of returns. It used to be won by
 *              closed_at at `amount`, counting deals that were never invoiced
 *              and ignoring returns, with a bare-date upper bound that dropped
 *              the window's last day.
 *
 * Always the person's OWN deals, whatever their role: this card is a self-view,
 * sitting beside the team tiles that cover everyone else. That is why it does
 * not go through achieverIdsFrom — a manager who is not flagged is_contributor
 * still has his own card, and his own invoices belong on it.
 *
 * Returns null only when there is nothing to show at all: no target rows AND
 * nothing achieved. A person with invoices but no target row still gets a card
 * (amount 0), because "you billed 1,029,299 against no target" is information,
 * not an empty state.
 */
export async function getMonthlyTarget({ userId, companyId, dateFrom, dateTo }) {
  if (!userId || !companyId) return null;

  const [targetRows, achievedResult, wni, meta] = await Promise.all([
    fetchMonthlyTargets({ companyId, contributorIds: [userId], start: dateFrom, end: dateTo }),
    fetchAchieved({ companyId, contributorIds: [userId], start: dateFrom, end: dateTo }),
    wonNotInvoicedFor({ companyId, ownerIds: [userId] }),
    // Labels only — who assigned it and which period it names. The AMOUNT never
    // comes from here; the most recent row is just the one whose caption is
    // shown when somebody holds several.
    supabase
      .from('sales_targets')
      .select('id, period_start, period_end, target_type, assigner:users!assigned_by(full_name)')
      .eq('company_id', companyId)
      .eq('assigned_to', userId)
      .eq('status', 'active')
      .eq('period_type', 'monthly')
      .lte('period_start', dateTo)
      .gte('period_end', dateFrom)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const amount = Object.values(targetPerPerson(targetRows)).reduce((sum, v) => sum + v, 0);
  const achieved = achievedResult.total;
  if (!targetRows?.length && achieved === 0) return null;

  const row = meta?.data || null;
  return {
    id:          row?.id || null,
    amount,
    achieved,
    remaining:   Math.max(0, amount - achieved),
    // Uncapped. Math.min(100, …) turned every over-performing month into a flat
    // 100%, which is the one number a target card must never round off.
    attainment:  amount > 0 ? Math.round((achieved / amount) * 100) : 0,
    periodStart: row?.period_start || dateFrom,
    periodEnd:   row?.period_end || dateTo,
    assignedBy:  row?.assigner?.full_name || 'Manager',
    targetType:  row?.target_type || null,
    // Visibility, not achievement: won deals still waiting to be invoiced.
    // Deliberately not windowed, exactly as the KPI strip treats it.
    wonNotInvoiced: wni,
    // So the card can stop calling itself "Monthly" when the selected range
    // covers several months, which the target above then sums.
    monthsInRange: monthsSpanned(dateFrom, dateTo),
    targetRowCount: targetRows?.length || 0,
  };
}

/**
 * The same two figures for a SCOPE rather than one person, for the "Team
 * Monthly" and "Company Monthly" tiles.
 *
 * Scope is the ACHIEVER set — active contributors plus anyone individually
 * flagged users.is_contributor — narrowed to `ownerIds` when one is given. That
 * is precisely the scope computeKpiStripData uses, so these tiles and the KPI
 * strip cannot disagree.
 *
 * Both tiles used to sum getMonthlyTarget over a hand-rolled list instead: the
 * Director's over MANAGERS ONLY (so the company target was whatever the two
 * managers happened to hold, and every salesman's invoices were missing), and
 * the Manager's over getUserSubordinates with no company or active filter.
 */
export async function getScopeMonthlyTotals({ companyId, ownerIds = null, start, end }) {
  const empty = { target: 0, achieved: 0, wonNotInvoiced: { count: 0, total: 0 } };
  if (!companyId) return empty;
  if (Array.isArray(ownerIds) && ownerIds.length === 0) return empty;

  // Target and Achieved are TOTALS: a company scope includes everyone, active
  // or not (CEO decision 2026-10-07). This tile read a September target of
  // 1,481,075 against 1,518,070 invoiced — 103% for a month that came in at
  // 50% — because the targets of departed staff were dropped and their revenue
  // was not. Both move together or neither does.
  const totalsOpts = totalsScopeOpts(ownerIds);
  const [contributors, flagged] = await Promise.all([
    fetchContributors({ companyId, ownerIds, ...totalsOpts }),
    fetchAchievedOnlyUsers({ companyId, ownerIds, ...totalsOpts }),
  ]);
  const scopeIds = [...contributors.map((c) => c.id), ...flagged.map((u) => u.id)];
  if (!scopeIds.length) return empty;

  const [targetRows, achievedResult, wni] = await Promise.all([
    fetchMonthlyTargets({ companyId, contributorIds: scopeIds, start, end }),
    fetchAchieved({ companyId, contributorIds: scopeIds, start, end }),
    wonNotInvoicedFor({ companyId, ownerIds: scopeIds }),
  ]);

  return {
    target: Object.values(targetPerPerson(targetRows)).reduce((sum, v) => sum + v, 0),
    achieved: achievedResult.total,
    wonNotInvoiced: wni,
  };
}

// ========================================
// PRODUCTS SERVICES
// ========================================

export const productService = {
  // Get all products
  async getProducts(companyId = null) {
    try {
      let query = supabase
        .from("products")
        .select("*")
        .eq("is_active", true)
        .order("material", { ascending: true });
      if (companyId) query = query.eq("company_id", companyId);

      const { data, error } = await query;
      if (error) throw error;
      return { data: data || [], error: null };
    } catch (error) {
      console.error("Error in getProducts:", error);
      return { data: [], error };
    }
  },

  // Get product by ID
  async getProduct(productId) {
    try {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("id", productId)
        .single();

      if (error) throw error;
      return { data, error: null };
    } catch (error) {
      console.error("Error in getProduct:", error);
      return { data: null, error };
    }
  },

  // Search products by material or description
  async searchProducts(searchTerm) {
    try {
      const { data, error } = await supabase
        .from("products")
        .select("*")
        .eq("is_active", true)
        .or(`material.ilike.%${searchTerm}%,description.ilike.%${searchTerm}%`)
        .order("material", { ascending: true });

      if (error) throw error;
      return { data: data || [], error: null };
    } catch (error) {
      console.error("Error in searchProducts:", error);
      return { data: [], error };
    }
  },
};

// ========================================
// DEAL PRODUCTS SERVICES
// ========================================

// Reported once per session, not once per saved product line. A deal with eight
// lines calls updateDealMargin eight times through add/update/delete/convert, and
// a missing column fails identically every time: the first report says everything
// the later ones would, and a repeating error teaches people to ignore the
// console. Anything that is NOT the missing-column case is logged every time,
// because that would be a new fault.
let marginColumnsMissingReported = false;
function reportMarginColumnsMissing(error) {
  // PostgREST reports an unknown column in the payload as PGRST204, and Postgres
  // itself as 42703 ("column ... does not exist").
  const code = String(error?.code || "");
  const message = String(error?.message || "");
  const isMissingColumn = code === "PGRST204" || code === "42703"
    || /total_cost|gross_margin|margin_pct/.test(message);

  if (!isMissingColumn) {
    console.error("Error in updateDealMargin:", error);
    return;
  }
  if (marginColumnsMissingReported) return;
  marginColumnsMissingReported = true;
  console.warn(
    "[margin] deals.total_cost / gross_margin / margin_pct are missing, so deal "
    + "margins are not being stored. Apply migrations/complete_gross_margin_deals_columns.sql. "
    + `Reported once per session; first error: ${message || code || "unknown"}`,
  );
}

export const dealProductService = {
  // Get all products for a deal
  async getDealProducts(dealId) {
    try {
      const { data, error } = await supabase
        .from("deal_products")
        .select(
          `
          *,
          product:products!product_id(*)
        `,
        )
        .eq("deal_id", dealId)
        .order("created_at", { ascending: false });

      if (error) throw error;
      return { data: data || [], error: null };
    } catch (error) {
      console.error("Error in getDealProducts:", error);
      return { data: [], error };
    }
  },

  // Recalculate and persist deal-level margin totals.
  //
  // deals.total_cost / gross_margin / margin_pct DO NOT EXIST in this database:
  // migrations/add_gross_margin.sql was applied to products and deal_products
  // only, so this update is rejected on every call. It used to be rejected
  // invisibly — the error was never read, since the update's result was awaited
  // without destructuring `error`, and PostgREST reports a missing column as an
  // error rather than throwing. Nothing in the console said margins were not
  // being written. It is now reported ONCE per session, with the migration that
  // fixes it: migrations/complete_gross_margin_deals_columns.sql (NOT APPLIED).
  async updateDealMargin(dealId) {
    try {
      const { data: rows } = await supabase
        .from("deal_products")
        .select("line_total, line_cost")
        .eq("deal_id", dealId);

      const totalRevenue = rows?.reduce((s, r) => s + (parseFloat(r.line_total) || 0), 0) || 0;
      const totalCost    = rows?.reduce((s, r) => s + (parseFloat(r.line_cost)  || 0), 0) || 0;
      const grossMargin  = totalRevenue - totalCost;
      const marginPct    = totalRevenue > 0 ? (grossMargin / totalRevenue) * 100 : null;

      const { error } = await supabase
        .from("deals")
        .update({ total_cost: totalCost, gross_margin: grossMargin, margin_pct: marginPct })
        .eq("id", dealId);

      if (error) reportMarginColumnsMissing(error);
    } catch (err) {
      reportMarginColumnsMissing(err);
    }
  },

  // Add product to deal
  async addProductToDeal(
    dealId,
    productId,
    quantity,
    sqm = null,
    ton = null,
    unitPrice = null,
    notes = null,
    uomType = null,
    uomValue = null,
    costPrice = null,
  ) {
    try {
      const effectiveQty    = uomValue || quantity || 0;
      const calculatedLineTotal = effectiveQty * (unitPrice || 0);
      const lineCost        = effectiveQty * (costPrice || 0);
      const lineMargin      = calculatedLineTotal - lineCost;
      const marginPct       = calculatedLineTotal > 0 ? (lineMargin / calculatedLineTotal) * 100 : null;

      const { data, error } = await supabase
        .from("deal_products")
        .insert({
          deal_id: dealId,
          product_id: productId,
          quantity,
          sqm,
          ton,
          unit_price: unitPrice,
          notes,
          uom_type: uomType,
          uom_value: uomValue,
          line_total: calculatedLineTotal,
          cost_price: costPrice,
          line_cost: lineCost,
          line_margin: lineMargin,
          margin_pct: marginPct,
        })
        .select("*, product:products!product_id(*)");

      if (error) throw error;

      // Update deal-level margin totals
      await this.updateDealMargin(dealId);

      return { data: data?.[0] || null, error: null };
    } catch (error) {
      console.error("❌ Error in addProductToDeal:", error);
      return { data: null, error };
    }
  },

  // Remove product from deal
  async removeProductFromDeal(dealProductId, dealId = null) {
    try {
      const { error } = await supabase
        .from("deal_products")
        .delete()
        .eq("id", dealProductId);

      if (error) throw error;

      if (dealId) await this.updateDealMargin(dealId);

      return { error: null };
    } catch (error) {
      console.error("Error in removeProductFromDeal:", error);
      return { error };
    }
  },

  // Update deal product (quantity, unit price, notes)
  async updateDealProduct(dealProductId, updates, dealId = null) {
    try {
      // Recalculate line_total and margin whenever a pricing or quantity field changes
      if (
        updates.quantity !== undefined ||
        updates.unit_price !== undefined ||
        updates.uom_value !== undefined ||
        updates.cost_price !== undefined
      ) {
        const { data: current } = await supabase
          .from("deal_products")
          .select("*")
          .eq("id", dealProductId)
          .single();

        const qty        = parseFloat(updates.uom_value ?? updates.quantity ?? current?.uom_value ?? current?.quantity ?? 0);
        const price      = parseFloat(updates.unit_price  ?? current?.unit_price  ?? 0);
        const costPr     = parseFloat(updates.cost_price  ?? current?.cost_price  ?? 0);
        const lineTotal  = qty * price;
        const lineCost   = qty * costPr;
        const lineMargin = lineTotal - lineCost;
        updates.line_total  = lineTotal;
        updates.line_cost   = lineCost;
        updates.line_margin = lineMargin;
        updates.margin_pct  = lineTotal > 0 ? (lineMargin / lineTotal) * 100 : null;
      }

      const { data, error } = await supabase
        .from("deal_products")
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .eq("id", dealProductId)
        .select("*, product:products!product_id(*)");

      if (error) throw error;

      if (dealId) await this.updateDealMargin(dealId);

      return { data: data?.[0] || null, error: null };
    } catch (error) {
      console.error("Error in updateDealProduct:", error);
      return { data: null, error };
    }
  },

  // Get total value of deal products
  async getDealProductsTotal(dealId) {
    try {
      const { data, error } = await supabase
        .from("deal_products")
        .select("line_total")
        .eq("deal_id", dealId);

      if (error) throw error;

      const total =
        data?.reduce(
          (sum, item) => sum + (parseFloat(item.line_total) || 0),
          0,
        ) || 0;
      return { data: total, error: null };
    } catch (error) {
      console.error("Error in getDealProductsTotal:", error);
      return { data: 0, error };
    }
  },

  // Repair incorrect line_total values and deal amount for a given deal
  async repairDealProductTotals(dealId) {
    try {
      const { data: products, error: fetchErr } = await supabase
        .from("deal_products")
        .select("id, quantity, uom_value, unit_price, line_total")
        .eq("deal_id", dealId);

      if (fetchErr) throw fetchErr;
      if (!products?.length) return { error: "No products found" };

      let dealTotal = 0;

      for (const p of products) {
        const qty = parseFloat(p.uom_value || p.quantity || 0);
        const price = parseFloat(p.unit_price || 0);
        const correctTotal = qty * price;
        dealTotal += correctTotal;

        if (correctTotal !== parseFloat(p.line_total || 0)) {
          await supabase
            .from("deal_products")
            .update({ line_total: correctTotal })
            .eq("id", p.id);
        }
      }

      await supabase
        .from("deals")
        .update({ amount: dealTotal })
        .eq("id", dealId);

      return { data: { dealTotal, productCount: products.length } };
    } catch (error) {
      console.error("Error in repairDealProductTotals:", error);
      return { data: null, error };
    }
  },
};

// ========================================
// ERROR HANDLING
// ========================================

export const handleSupabaseError = (
  error,
  defaultMessage = "An error occurred",
) => {
  if (!error) return null;

  // Network/Infrastructure errors - don't use console.error
  if (
    error?.message?.includes("Failed to fetch") ||
    error?.message?.includes("NetworkError") ||
    (error?.name === "TypeError" && error?.message?.includes("fetch"))
  ) {
    return "Cannot connect to database. Please check your internet connection and try again.";
  }

  // Supabase handled errors - show to user only
  if (error?.message) {
    return error?.message;
  }

  return defaultMessage;
};

// ========================================
// ADMIN SERVICES
// ========================================

export const adminService = {
  // Invite a new user via Edge Function
  async inviteUser(invitationData) {
    try {
      const { email, full_name, role, company_id, supervisor_id } =
        invitationData;

      // Get the current session for authentication
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session) {
        return { data: null, error: { message: "Not authenticated" } };
      }

      // Call the Edge Function to send invitation
      const { data, error } = await supabase.functions.invoke(
        "send-invitation-email",
        {
          body: {
            email,
            full_name,
            role,
            company_id,
            supervisor_id: supervisor_id || null,
          },
        },
      );

      if (error) {
        console.error("Error calling send-invitation-email:", error);
        return { data: null, error };
      }

      // Handle edge function response
      if (data?.error) {
        return { data: null, error: { message: data.error } };
      }

      console.log("📧 User Invitation Created:");
      console.log("Email:", email);
      console.log("Invitation URL:", data.invitation_url);
      console.log("Email sent:", data.email_sent);

      return {
        data: {
          ...data,
          invitation_url: data.invitation_url,
          email_sent: data.email_sent,
        },
        error: null,
      };
    } catch (error) {
      console.error("Invite user error:", error);
      return { data: null, error };
    }
  },

  // Get all users with hierarchy
  async getAllUsers() {
    try {
      // First, get all users with company data
      const { data, error } = await supabase
        .from("users")
        .select(
          `
          id,
          email,
          full_name,
          role,
          company_id,
          supervisor_id,
          is_active,
          department,
          territory,
          hire_date,
          created_at,
          company:companies!company_id (
            id,
            name,
            industry
          )
        `,
        )
        .order("created_at", { ascending: false });

      if (error) return { data: null, error };

      // Manually join supervisor data
      const usersMap = new Map(data.map((u) => [u.id, u]));
      const enrichedData = data.map((user) => ({
        ...user,
        supervisor:
          user.supervisor_id && usersMap.has(user.supervisor_id)
            ? {
                id: usersMap.get(user.supervisor_id).id,
                full_name: usersMap.get(user.supervisor_id).full_name,
                role: usersMap.get(user.supervisor_id).role,
              }
            : null,
      }));

      console.log("getAllUsers result:", enrichedData);
      return { data: enrichedData, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get user hierarchy tree
  async getUserHierarchy() {
    try {
      const { data, error } = await supabase
        .from("users")
        .select(
          `
          id,
          email,
          full_name,
          role,
          company_id,
          supervisor_id,
          is_active,
          department,
          company:companies!company_id (
            id,
            name
          )
        `,
        )
        .eq("is_active", true)
        .order("company_id", { ascending: true });

      if (error) return { data: null, error };

      // Manually add supervisor data
      const usersMap = new Map(data.map((u) => [u.id, u]));
      const enrichedData = data.map((user) => ({
        ...user,
        supervisor:
          user.supervisor_id && usersMap.has(user.supervisor_id)
            ? {
                id: usersMap.get(user.supervisor_id).id,
                full_name: usersMap.get(user.supervisor_id).full_name,
                role: usersMap.get(user.supervisor_id).role,
              }
            : null,
      }));

      console.log("getUserHierarchy result:", enrichedData);

      // Build hierarchy tree
      const buildTree = (users) => {
        const userMap = new Map();
        const rootUsers = [];

        // Create user nodes
        users.forEach((user) => {
          userMap.set(user.id, { ...user, subordinates: [] });
        });

        // Build relationships
        users.forEach((user) => {
          const node = userMap.get(user.id);
          if (user.supervisor_id && userMap.has(user.supervisor_id)) {
            const supervisor = userMap.get(user.supervisor_id);
            supervisor.subordinates.push(node);
          } else {
            rootUsers.push(node);
          }
        });

        return rootUsers;
      };

      const tree = buildTree(enrichedData);
      return { data: tree, error: null };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get pending invitations
  async getPendingInvitations() {
    try {
      const { data, error } = await supabase
        .from("user_invitations")
        .select(
          `
          id,
          email,
          full_name,
          role,
          status,
          created_at,
          expires_at,
          company_id,
          company:companies!company_id (
            id,
            name
          )
        `,
        )
        .eq("status", "pending")
        .order("created_at", { ascending: false });

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Cancel/delete invitation
  async cancelInvitation(invitationId) {
    try {
      const { error } = await supabase
        .from("user_invitations")
        .delete()
        .eq("id", invitationId);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Update user
  async updateUser(userId, updates) {
    try {
      const { data, error } = await supabase
        .from("users")
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq("id", userId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Deactivate user
  async deactivateUser(userId) {
    try {
      const { error } = await supabase
        .from("users")
        .update({ is_active: false, updated_at: new Date().toISOString() })
        .eq("id", userId);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Reactivate user
  async reactivateUser(userId) {
    try {
      const { error } = await supabase
        .from("users")
        .update({ is_active: true, updated_at: new Date().toISOString() })
        .eq("id", userId);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Get all products (for product master). Paged: a company can hold more
  // than the 1,000 rows one request returns (IMDADAT has 4,268).
  async getAllProducts(companyId = null) {
    try {
      const { data, error } = await fetchAllRows(() => {
        let query = supabase
          .from("products")
          .select("*", { count: "exact" })
          .order("material", { ascending: true });
        if (companyId) query = query.eq("company_id", companyId);
        return query;
      });
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Create product
  async createProduct(productData) {
    try {
      const { data, error } = await supabase
        .from("products")
        .insert(productData)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update product
  async updateProduct(productId, updates) {
    try {
      const { data, error } = await supabase
        .from("products")
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq("id", productId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Delete product
  async deleteProduct(productId) {
    try {
      const { error } = await supabase
        .from("products")
        .delete()
        .eq("id", productId);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Bulk upsert products (for CSV upload)
  async bulkUpsertProducts(products) {
    try {
      const { data, error } = await supabase
        .from("products")
        .upsert(products, {
          onConflict: "material,company_id",
          ignoreDuplicates: false,
        })
        .select();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Get users by company
  async getUsersByCompany(companyId) {
    try {
      const { data, error } = await supabase
        .from("users")
        .select(
          `
          id,
          full_name,
          role,
          supervisor_id
        `,
        )
        .eq("company_id", companyId)
        .eq("is_active", true)
        .order("full_name", { ascending: true });

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Seed default lost reason options for a company (idempotent — skips existing codes)
  async seedLostReasons(companyId) {
    const defaults = [
      { code: "PRICE_HIGH",        label: "Price too high",                        category: "Price",       sort_order: 1 },
      { code: "PRICE_COMPETITOR",  label: "Competitor offered lower price",         category: "Price",       sort_order: 2 },
      { code: "BUDGET_CUT",        label: "Customer budget cut or frozen",          category: "Price",       sort_order: 3 },
      { code: "CREDIT_TERMS",      label: "Better credit terms elsewhere",          category: "Price",       sort_order: 4 },
      { code: "LOCAL_COMPETITOR",  label: "Lost to local competitor",               category: "Competition", sort_order: 1 },
      { code: "IMPORT_COMPETITOR", label: "Lost to cheaper imported product",       category: "Competition", sort_order: 2 },
      { code: "EXISTING_SUPPLIER", label: "Customer stayed with existing supplier", category: "Competition", sort_order: 3 },
      { code: "SPEC_MISMATCH",     label: "Specification did not match",            category: "Product",     sort_order: 1 },
      { code: "STOCK_DELAY",       label: "Stock unavailable or lead time too long",category: "Product",     sort_order: 2 },
      { code: "MOQ_HIGH",          label: "Minimum order quantity too high",        category: "Product",     sort_order: 3 },
      { code: "QUALITY_CONCERN",   label: "Quality concern raised",                 category: "Product",     sort_order: 4 },
      { code: "PROJECT_CANCELLED", label: "Project cancelled or postponed",         category: "Customer",    sort_order: 1 },
      { code: "NO_RESPONSE",       label: "Customer went silent",                   category: "Customer",    sort_order: 2 },
      { code: "DECISION_CHANGE",   label: "Decision maker changed",                 category: "Customer",    sort_order: 3 },
      { code: "CUSTOMER_CLOSED",   label: "Customer closed or restructured",        category: "Customer",    sort_order: 4 },
      { code: "QUOTE_EXPIRED",     label: "Quote expired before decision",          category: "Commercial",  sort_order: 1 },
      { code: "LC_TERMS",          label: "LC payment terms not accepted",          category: "Commercial",  sort_order: 2 },
      { code: "MARGIN_LOW",        label: "Margin too low to proceed",              category: "Commercial",  sort_order: 3 },
      { code: "WITHDREW_OFFER",    label: "We withdrew the offer",                  category: "Internal",    sort_order: 1 },
      { code: "CAPACITY",          label: "Capacity not available",                 category: "Internal",    sort_order: 2 },
    ];

    try {
      // Check which codes already exist
      const { data: existing } = await supabase
        .from("lost_reason_options")
        .select("code")
        .eq("company_id", companyId);

      const existingCodes = new Set((existing || []).map((r) => r.code));
      const toInsert = defaults
        .filter((d) => !existingCodes.has(d.code))
        .map((d) => ({ ...d, company_id: companyId }));

      if (toInsert.length === 0) return { data: [], error: null };

      const { data, error } = await supabase
        .from("lost_reason_options")
        .insert(toInsert)
        .select();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Admin: toggle is_active on a lost reason
  async toggleLostReason(id, isActive) {
    try {
      const { data, error } = await supabase
        .from("lost_reason_options")
        .update({ is_active: isActive })
        .eq("id", id)
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Admin: get ALL lost reasons for a company (active + inactive)
  async getAllLostReasons(companyId) {
    try {
      const { data, error } = await supabase
        .from("lost_reason_options")
        .select("*")
        .eq("company_id", companyId)
        .order("category")
        .order("sort_order");
      return { data: data || [], error };
    } catch (error) {
      return { data: [], error };
    }
  },

  // Admin: create a custom lost reason
  async createLostReason(companyId, { code, label, category }) {
    try {
      const { data, error } = await supabase
        .from("lost_reason_options")
        .insert({ company_id: companyId, code, label, category, sort_order: 99 })
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // ── Material Groups ────────────────────────────────────────────────────────

  // Returns groups array directly (not wrapped in {data,error}).
  // Source 1: material_groups table. Source 2: products fallback.
  // NOTE: products table has no company_id column — never filter by it.
  async getMaterialGroups(companyId) {
    try {
      // ── Source 1: material_groups table ──────────────────────────────────
      let tableGroups = [];
      try {
        const { data, error } = await supabase
          .from("material_groups")
          .select(`
            id, name, sort_order, is_active,
            sub_groups:material_sub_groups(
              id, name, sort_order, is_active
            )
          `)
          .eq("company_id", companyId)
          .order("sort_order", { ascending: true })
          .order("name",       { ascending: true });
        if (!error && data && data.length > 0) tableGroups = data;
      } catch (_) {
        // table may not exist yet — fall through to products
      }

      // ── Source 2: products (no company_id filter — column doesn't exist) ──
      const { data: products } = await supabase
        .from("products")
        .select("id, material_group, material_subgroup, is_active");

      const countMap = {};
      (products || []).forEach((p) => {
        const name = (p.material_group || "").trim();
        if (name) countMap[name] = (countMap[name] || 0) + 1;
      });

      if (tableGroups.length > 0) {
        return tableGroups.map((g) => ({
          ...g,
          productCount: countMap[g.name] || 0,
          sub_groups: (g.sub_groups || []).sort(
            (a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name)
          ),
        }));
      }

      // ── Fallback: build from products ────────────────────────────────────
      const groupMap = {};
      (products || []).forEach((p) => {
        const name = (p.material_group || "").trim();
        if (!name) return;
        if (!groupMap[name]) {
          groupMap[name] = {
            id: name,
            name,
            sort_order: 0,
            is_active: true,
            productCount: 0,
            sub_groups: [],
            _subs: new Set(),
          };
        }
        groupMap[name].productCount++;
        const sub = (p.material_subgroup || "").trim();
        if (sub && !groupMap[name]._subs.has(sub)) {
          groupMap[name]._subs.add(sub);
          groupMap[name].sub_groups.push({ id: sub, name: sub, sort_order: 0, is_active: true });
        }
      });

      return Object.values(groupMap)
        .map(({ _subs, ...g }) => ({
          ...g,
          sub_groups: g.sub_groups.sort((a, b) => a.name.localeCompare(b.name)),
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    } catch (err) {
      console.error("getMaterialGroups error:", err);
      return [];
    }
  },

  // Seeds material_groups and material_sub_groups from products if the table is empty.
  // Safe to call repeatedly — exits immediately if data already exists.
  async seedMaterialGroupsFromProducts(companyId) {
    try {
      const { count } = await supabase
        .from("material_groups")
        .select("id", { count: "exact", head: true })
        .eq("company_id", companyId);

      if (count > 0) return { seeded: false }; // already populated

      // Products are not scoped by company_id — fetch all
      const { data: products } = await supabase
        .from("products")
        .select("material_group, material_subgroup");

      const uniqueGroupNames = [
        ...new Set(
          (products || []).map((p) => (p.material_group || "").trim()).filter(Boolean)
        ),
      ];
      if (uniqueGroupNames.length === 0) return { seeded: false };

      const { data: insertedGroups, error: gErr } = await supabase
        .from("material_groups")
        .upsert(
          uniqueGroupNames.map((name) => ({
            company_id: companyId,
            name,
            sort_order: 0,
            is_active: true,
          })),
          { onConflict: "company_id,name" }
        )
        .select("id, name");

      if (gErr || !insertedGroups?.length) return { seeded: false, error: gErr };

      // Build id map and seed sub groups
      const groupIdMap = {};
      insertedGroups.forEach((g) => { groupIdMap[g.name] = g.id; });

      const subInserts = [];
      const seen = new Set();
      (products || []).forEach((p) => {
        const groupName = (p.material_group || "").trim();
        const subName = (p.material_subgroup || "").trim();
        const groupId = groupIdMap[groupName];
        if (!subName || !groupId) return;
        const key = `${groupId}::${subName}`;
        if (seen.has(key)) return;
        seen.add(key);
        subInserts.push({
          company_id: companyId,
          material_group_id: groupId,
          name: subName,
          sort_order: 0,
          is_active: true,
        });
      });

      if (subInserts.length > 0) {
        await supabase
          .from("material_sub_groups")
          .upsert(subInserts, { onConflict: "material_group_id,name" });
      }

      return { seeded: true };
    } catch (error) {
      return { seeded: false, error };
    }
  },

  async createMaterialGroup(companyId, name) {
    try {
      const { data, error } = await supabase
        .from("material_groups")
        .insert([{ company_id: companyId, name: name.trim(), sort_order: 0, is_active: true }])
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async updateMaterialGroup(groupId, oldName, newName, companyId) {
    try {
      const trimNew = newName.trim();

      // 1. Update the group record
      const { error: gErr } = await supabase
        .from("material_groups")
        .update({ name: trimNew, updated_at: new Date().toISOString() })
        .eq("id", groupId);
      if (gErr) return { error: gErr };

      // 2. Propagate rename to all products in this group
      await supabase
        .from("products")
        .update({ material_group: trimNew, updated_at: new Date().toISOString() })
        .eq("material_group", oldName);

      return { error: null };
    } catch (error) {
      return { error };
    }
  },

  async deleteMaterialGroup(groupId, groupName, companyId) {
    try {
      // 1. Nullify group on products (do not delete products)
      await supabase
        .from("products")
        .update({ material_group: null, updated_at: new Date().toISOString() })
        .eq("material_group", groupName);

      // 2. Delete group (cascades to material_sub_groups)
      const { error } = await supabase
        .from("material_groups")
        .delete()
        .eq("id", groupId);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // ── Sub Groups ─────────────────────────────────────────────────────────────

  async createSubGroup(materialGroupId, companyId, name) {
    try {
      const { data, error } = await supabase
        .from("material_sub_groups")
        .insert([{
          material_group_id: materialGroupId,
          company_id: companyId,
          name: name.trim(),
          sort_order: 0,
          is_active: true,
        }])
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async updateSubGroup(subGroupId, oldName, newName, groupName, companyId) {
    try {
      const trimNew = newName.trim();

      // 1. Update sub group record
      const { error: sErr } = await supabase
        .from("material_sub_groups")
        .update({ name: trimNew, updated_at: new Date().toISOString() })
        .eq("id", subGroupId);
      if (sErr) return { error: sErr };

      // 2. Propagate rename to all products in this sub group
      await supabase
        .from("products")
        .update({ material_subgroup: trimNew, updated_at: new Date().toISOString() })
        .eq("material_subgroup", oldName)
        .eq("material_group", groupName);

      return { error: null };
    } catch (error) {
      return { error };
    }
  },

  async deleteSubGroup(subGroupId, subGroupName, groupName, companyId) {
    try {
      // Nullify material_subgroup on affected products
      await supabase
        .from("products")
        .update({ material_subgroup: null, updated_at: new Date().toISOString() })
        .eq("material_subgroup", subGroupName)
        .eq("material_group", groupName);

      // Delete the sub group record
      const { error } = await supabase
        .from("material_sub_groups")
        .delete()
        .eq("id", subGroupId);

      return { error };
    } catch (error) {
      return { error };
    }
  },
};

// ========================================
// UOM (Unit of Measure) SERVICES
// ========================================

export const uomService = {
  // Get all UOM types
  async getUomTypes(activeOnly = false) {
    try {
      let query = supabase
        .from("uom_types")
        .select("*")
        .order("sort_order", { ascending: true });

      if (activeOnly) {
        query = query.eq("is_active", true);
      }

      const { data, error } = await query;
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Create UOM type
  async createUomType(uomData) {
    try {
      const { data, error } = await supabase
        .from("uom_types")
        .insert([uomData])
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Update UOM type
  async updateUomType(id, updates) {
    try {
      const { data, error } = await supabase
        .from("uom_types")
        .update(updates)
        .eq("id", id)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Delete UOM type
  async deleteUomType(id) {
    try {
      const { error } = await supabase.from("uom_types").delete().eq("id", id);

      return { error };
    } catch (error) {
      return { error };
    }
  },

  // Check if UOM is in use
  async checkUomUsage(value) {
    try {
      const { count, error } = await supabase
        .from("deal_products")
        .select("*", { count: "exact", head: true })
        .eq("uom_type", value);

      return { count: count || 0, error };
    } catch (error) {
      return { count: 0, error };
    }
  },
};

// ========================================
// NOTIFICATIONS SERVICES
// ========================================

export const notificationService = {
  // Get all notifications for the current user
  async getNotifications(userId = null, options = {}) {
    try {
      let currentUserId = userId;

      // If userId not provided, get from auth
      if (!currentUserId) {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();
        if (userError || !user) throw new Error("User not authenticated");
        currentUserId = user.id;
      }

      const { limit = 50, unreadOnly = false, type = null } = options;

      let query = supabase
        .from("notifications")
        .select("*")
        .eq("user_id", currentUserId)
        .order("created_at", { ascending: false });

      if (unreadOnly) {
        query = query.eq("is_read", false);
      }

      if (type) {
        query = query.eq("type", type);
      }

      if (limit) {
        query = query.limit(limit);
      }

      const { data, error } = await query;
      return { data: data || [], error };
    } catch (error) {
      console.error("Error fetching notifications:", error);
      return { data: [], error };
    }
  },

  // Get unread notification count
  async getUnreadCount(userId = null) {
    try {
      let currentUserId = userId;

      if (!currentUserId) {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();
        if (userError || !user) throw new Error("User not authenticated");
        currentUserId = user.id;
      }

      const { count, error } = await supabase
        .from("notifications")
        .select("*", { count: "exact", head: true })
        .eq("user_id", currentUserId)
        .eq("is_read", false);

      return { count: count || 0, error };
    } catch (error) {
      console.error("Error fetching unread count:", error);
      return { count: 0, error };
    }
  },

  // Mark notification as read
  async markAsRead(notificationId) {
    try {
      const { data, error } = await supabase
        .from("notifications")
        .update({
          is_read: true,
          read_at: new Date().toISOString(),
        })
        .eq("id", notificationId)
        .select()
        .single();

      return { data, error };
    } catch (error) {
      console.error("Error marking notification as read:", error);
      return { data: null, error };
    }
  },

  // Mark all notifications as read
  async markAllAsRead(userId = null) {
    try {
      let currentUserId = userId;

      if (!currentUserId) {
        const {
          data: { user },
          error: userError,
        } = await supabase.auth.getUser();
        if (userError || !user) throw new Error("User not authenticated");
        currentUserId = user.id;
      }

      const { data, error } = await supabase
        .from("notifications")
        .update({
          is_read: true,
          read_at: new Date().toISOString(),
        })
        .eq("user_id", currentUserId)
        .eq("is_read", false)
        .select();

      return { data, error };
    } catch (error) {
      console.error("Error marking all notifications as read:", error);
      return { data: null, error };
    }
  },

  // Create a notification
  async createNotification(notificationData) {
    try {
      const { data, error } = await supabase
        .from("notifications")
        .insert([notificationData])
        .select()
        .single();

      return { data, error };
    } catch (error) {
      console.error("Error creating notification:", error);
      return { data: null, error };
    }
  },

  // Delete a notification
  async deleteNotification(notificationId) {
    try {
      const { error } = await supabase
        .from("notifications")
        .delete()
        .eq("id", notificationId);

      return { error };
    } catch (error) {
      console.error("Error deleting notification:", error);
      return { error };
    }
  },

  // Helper: Get user's supervisor chain (supervisor -> manager -> head -> director)
  async getUserSupervisorChain(userId) {
    try {
      const chain = {
        supervisor: null,
        manager: null,
        head: null,
        director: null,
      };

      // Get user's profile
      const { data: user } = await supabase
        .from("users")
        .select("id, role, supervisor_id, company_id")
        .eq("id", userId)
        .single();

      if (!user) return chain;

      // Get supervisor
      if (user.supervisor_id) {
        const { data: supervisor } = await supabase
          .from("users")
          .select("id, role, supervisor_id")
          .eq("id", user.supervisor_id)
          .single();

        if (supervisor) {
          if (supervisor.role === "supervisor") {
            chain.supervisor = supervisor;
          } else if (supervisor.role === "manager") {
            chain.manager = supervisor;
          } else if (supervisor.role === "head") {
            chain.head = supervisor;
          } else if (supervisor.role === "director") {
            chain.director = supervisor;
          }

          // Get manager/head/director (supervisor's supervisor)
          if (supervisor.supervisor_id) {
            const { data: manager } = await supabase
              .from("users")
              .select("id, role, supervisor_id")
              .eq("id", supervisor.supervisor_id)
              .single();

            if (manager) {
              if (manager.role === "manager") {
                chain.manager = manager;
              } else if (manager.role === "head") {
                chain.head = manager;
              } else if (manager.role === "director") {
                chain.director = manager;
              }

              // Get head/director (manager's supervisor)
              if (manager.supervisor_id) {
                const { data: head } = await supabase
                  .from("users")
                  .select("id, role, supervisor_id")
                  .eq("id", manager.supervisor_id)
                  .single();

                if (head) {
                  if (head.role === "head") {
                    chain.head = head;
                  } else if (head.role === "director") {
                    chain.director = head;
                  }

                  // Get director (head's supervisor)
                  if (head.supervisor_id) {
                    const { data: director } = await supabase
                      .from("users")
                      .select("id, role")
                      .eq("id", head.supervisor_id)
                      .single();

                    if (director && director.role === "director") {
                      chain.director = director;
                    }
                  }
                }
              }
            }
          }
        }
      }

      return chain;
    } catch (error) {
      console.error("Error getting supervisor chain:", error);
      return { supervisor: null, manager: null, head: null, director: null };
    }
  },

  // Helper: Get all users who should be notified based on role and event
  async getNotificationRecipients(userId, eventType, companyId) {
    try {
      const recipients = [];
      const chain = await this.getUserSupervisorChain(userId);

      // Get user's role
      const { data: user } = await supabase
        .from("users")
        .select("role")
        .eq("id", userId)
        .single();

      if (!user) return recipients;

      // Based on event type and user role, determine who should be notified
      switch (eventType) {
        case "pipeline_update":
        case "deal_won":
        case "deal_lost":
          // Notify: user's supervisor, manager, and director
          if (chain.supervisor) recipients.push(chain.supervisor.id);
          if (chain.manager) recipients.push(chain.manager.id);
          if (chain.director) recipients.push(chain.director.id);
          break;

        case "task_assigned":
        case "task_completed":
        case "task_critical":
          // Notify: assigned user, their supervisor, manager
          if (chain.supervisor) recipients.push(chain.supervisor.id);
          if (chain.manager) recipients.push(chain.manager.id);
          break;

        case "client_update":
        case "contact_created":
          // Notify: supervisor and manager
          if (chain.supervisor) recipients.push(chain.supervisor.id);
          if (chain.manager) recipients.push(chain.manager.id);
          break;

        case "performance_update":
          // Notify: supervisor, manager, director (based on level)
          if (chain.supervisor) recipients.push(chain.supervisor.id);
          if (chain.manager) recipients.push(chain.manager.id);
          if (chain.director) recipients.push(chain.director.id);
          break;

        case "target_achieved":
          // Notify: supervisor, manager, director
          if (chain.supervisor) recipients.push(chain.supervisor.id);
          if (chain.manager) recipients.push(chain.manager.id);
          if (chain.director) recipients.push(chain.director.id);
          break;
      }

      return [...new Set(recipients)]; // Remove duplicates
    } catch (error) {
      console.error("Error getting notification recipients:", error);
      return [];
    }
  },

  // Create notifications for role-based events
  async notifyRoleBasedEvent(eventType, eventData) {
    try {
      const {
        userId, // User who triggered the event
        companyId,
        title,
        message,
        metadata = {},
      } = eventData;

      // Get recipients based on role and event type
      const recipientIds = await this.getNotificationRecipients(
        userId,
        eventType,
        companyId,
      );

      // Also notify the user themselves for certain events
      const allRecipients = [...new Set([userId, ...recipientIds])];

      // Create notifications for all recipients
      const notifications = allRecipients.map((recipientId) => ({
        user_id: recipientId,
        company_id: companyId,
        type: eventType,
        title,
        message,
        metadata,
        is_read: false,
      }));

      if (notifications.length > 0) {
        const { error } = await supabase
          .from("notifications")
          .insert(notifications);

        if (error) {
          console.error("Error creating notifications:", error);
        }
      }

      return { success: true, recipients: allRecipients.length };
    } catch (error) {
      console.error("Error in notifyRoleBasedEvent:", error);
      return { success: false, error };
    }
  },
};

export const leadService = {
  async getLeads() {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return { data: [], error: null };

    const { data, error } = await supabase
      .from("contacts")
      .select("*")
      .eq("owner_id", user.id)
      .not("lead_status", "is", null)
      .order("lead_score", { ascending: false });

    return { data: data || [], error };
  },

  async createLead(leadData) {
    const { data, error } = await supabase
      .from("contacts")
      .insert({ ...leadData, lead_status: leadData.lead_status || "new" })
      .select()
      .single();
    return { data, error };
  },

  async updateLead(contactId, updates) {
    const { data, error } = await supabase
      .from("contacts")
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq("id", contactId)
      .select()
      .single();

    if (!error && data) {
      contactService._refreshScoreForContact(contactId).catch(() => {});
    }

    return { data, error };
  },

  async updateLeadStatus(contactId, status) {
    const updates = { lead_status: status };
    if (status === "converted") updates.status = "active";
    return this.updateLead(contactId, updates);
  },

  async deleteLead(contactId) {
    const { error } = await supabase
      .from("contacts")
      .delete()
      .eq("id", contactId);
    return { error };
  },
};

// Asia/Riyadh is UTC+3 all year — Saudi Arabia keeps no DST — so the offset is
// written into the literal rather than computed from the runtime's zone.
const RIYADH_UTC_OFFSET = "+03:00";

/**
 * A Riyadh calendar-day range as the two INSTANTS a timestamptz column should be
 * compared against: [startAt, endBefore).
 *
 * `closed_at` is a timestamptz and the forecast query used to bound it with the
 * bare dates 'yyyy-MM-dd'. PostgREST runs with the session time zone at UTC, so
 * `closed_at <= '2026-09-30'` meant "up to 2026-09-30 00:00 UTC" — 03:00 Riyadh
 * on the 30th — and the rest of that day was dropped. Measured over the deals in
 * this database it lost 7 won deals from June 2026, 3 from March and 2 from
 * August. The lower bound had the mirror-image flaw: a deal closed between 00:00
 * and 03:00 Riyadh on day 1 was after neither period's start nor before the
 * previous period's end, so it fell out of both.
 *
 * The end is EXCLUSIVE — pair it with `lt` — because that is the only form that
 * covers 23:59:59.999 of the last day without naming a time.
 */
function riyadhPeriodBounds(periodStart, periodEnd) {
  const startDay = String(periodStart).slice(0, 10);
  const endDay = String(periodEnd).slice(0, 10);
  // Advanced in UTC off a bare date, never through a local Date — in Riyadh the
  // latter would shift the day it lands on.
  const next = new Date(`${endDay}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return {
    startAt: `${startDay}T00:00:00${RIYADH_UTC_OFFSET}`,
    endBefore: `${next.toISOString().slice(0, 10)}T00:00:00${RIYADH_UTC_OFFSET}`,
  };
}

export const forecastService = {
  /**
   * getForecastData({ companyId, userId, role, periodStart, periodEnd })
   *
   * Role scoping:
   *   salesman   → own deals only          (owner_id = userId)
   *   supervisor → own + direct reports    (owner_id IN [userId, ...reportIds])
   *   manager / director / admin / head → all company deals (no owner filter)
   *
   * Deals returned: non-lost deals whose expected_close_date falls within
   * [periodStart, periodEnd], PLUS open (non-won) deals with no close date
   * so unscheduled pipeline is never silently dropped.
   *
   * Target returned: the single active sales_target assigned to userId
   * whose period overlaps [periodStart, periodEnd], or null when none exists.
   *
   * closedLost returned: how many deals were LOST in the same scope and the same
   * window — a count only, deliberately not rows. See section 2b.
   *
   * @returns {{ deals: Array, target: Object|null, closedLost: {count: number|null, from: string|null, to: string|null}, error: Error|null }}
   */
  async getForecastData({ companyId, userId, role, periodStart, periodEnd, ownerId = null }) {
    try {
      // ── 1. Resolve owner scope ─────────────────────────────────────────
      let ownerIds = null; // null → no owner filter (manager+ sees all company deals)

      if (role === "salesman") {
        ownerIds = [userId];
      } else if (role === "supervisor") {
        const { data: reports, error: reportsError } = await supabase
          .from("users")
          .select("id")
          .eq("supervisor_id", userId)
          .eq("is_active", true);

        if (reportsError) throw reportsError;

        ownerIds = [userId, ...(reports || []).map((u) => u.id)];
      }
      // manager, director, admin, head → ownerIds stays null

      // Explicit salesman filter (e.g. director drilling into one rep) overrides
      // the role-based scope for both deals AND targets.
      if (ownerId) {
        ownerIds = [ownerId];
      }

      // ── 2. Build deals query ───────────────────────────────────────────
      // A factory, paged by fetchAllRows (G6): with no period set this is every
      // non-lost deal, which passes the 1,000 rows one request returns.
      const buildDealsQuery = () => {
      let dealsQuery = supabase
        .from("deals")
        .select(
          `id, title, stage, amount, final_amount, is_invoiced, invoice_date, expected_close_date, closed_at, owner_id, company_id,
           contact:contacts!contact_id(id, first_name, last_name, company_name),
           owner:users!owner_id(id, full_name)`,
          { count: "exact" },
        )
        .neq("stage", "lost");

      // Scope to period when one is set:
      //   • Won deals  → only those whose closed_at falls within [periodStart, periodEnd].
      //                  We use closed_at (the actual close timestamp) rather than
      //                  expected_close_date because deals are often won without ever
      //                  setting an expected close date, or with a date in a different month.
      //   • Open deals → ALL of them regardless of close date (needed for the 12-week projection)
      // When isAllTime (no period), the outer .neq("stage","lost") already returns every non-lost deal.
      //
      // The window is a pair of instants from riyadhPeriodBounds(), with an
      // EXCLUSIVE end. It used to be the bare periodStart/periodEnd dates, which
      // cut the period off at 03:00 Riyadh on its last day.
      if (periodStart && periodEnd) {
        const { startAt, endBefore } = riyadhPeriodBounds(periodStart, periodEnd);
        dealsQuery = dealsQuery.or(
          `and(stage.eq.won,closed_at.gte.${startAt},closed_at.lt.${endBefore}),` +
            `stage.neq.won`,
        );
      }

      if (companyId) dealsQuery = dealsQuery.eq("company_id", companyId);
      if (ownerIds)  dealsQuery = dealsQuery.in("owner_id", ownerIds);
      return dealsQuery;
      };

      const { data: deals, error: dealsError } = await fetchAllRows(buildDealsQuery);
      if (dealsError) throw dealsError;

      // ── 2b. How many deals were LOST in the same scope and window ──────────
      //
      // For the win rate, which is won ÷ (won + lost) over the deals CLOSED in
      // the selected period. The page had no lost deals at all — the query above
      // excludes them — so the rate read 100% whenever anything had been won.
      //
      // A COUNT, not rows, and returned under its own key: `deals` feeds
      // buildForecast, the projection chart, ForecastDealTable, the salesman
      // breakdown and the AI widgets, and none of those should start seeing lost
      // deals. A number cannot be concatenated into that array by accident,
      // which rows sitting beside it could be.
      //
      // It lives inside getForecastData rather than in a second exported
      // function so that the two halves of the ratio can only ever be read over
      // the SAME owner scope and the SAME window. A separate function would have
      // had to re-resolve the role scope — including the supervisor's reports
      // lookup, a second round trip — and could then drift from this one, which
      // is how a win rate ends up dividing one population by another.
      let closedLost = { count: null, from: null, to: null };
      {
        let lostQuery = supabase
          .from("deals")
          .select("id", { count: "exact", head: true })
          .eq("stage", "lost");

        if (periodStart && periodEnd) {
          const { startAt, endBefore } = riyadhPeriodBounds(periodStart, periodEnd);
          // One of the lost deals in this database has no closed_at at all.
          // stage_changed_at is when it was moved to `lost`, so it stands in —
          // otherwise that deal would be lost from every period's denominator.
          lostQuery = lostQuery.or(
            `and(closed_at.gte.${startAt},closed_at.lt.${endBefore}),` +
              `and(closed_at.is.null,stage_changed_at.gte.${startAt},stage_changed_at.lt.${endBefore})`,
          );
          closedLost = { count: null, from: startAt, to: endBefore };
        }
        // No period (All Time) → every lost deal in scope, which mirrors the
        // won side above returning every won deal regardless of close date.

        if (companyId) lostQuery = lostQuery.eq("company_id", companyId);
        if (ownerIds)  lostQuery = lostQuery.in("owner_id", ownerIds);

        const { count: lostCount, error: lostError } = await lostQuery;
        if (lostError) {
          // NOT rethrown: this is one card's denominator, and the forecast page
          // must not go blank because of it. count stays null, which the win
          // rate reads as "unknown" and reports as such — never as zero, which
          // would put the 100% back.
          console.error("getForecastData (lost count):", lostError);
        } else {
          closedLost = { ...closedLost, count: lostCount || 0 };
        }
      }

      // ── 3. TARGET — the shared per-person rule, not a local query ──────
      //
      // utils/planningCalculations.js owns this: fetchMonthlyTargets selects the
      // ACTIVE MONTHLY rows overlapping the period for the ACHIEVERS, and
      // targetPerPerson sums them by the agreed rule (rows are additive across
      // target_types because each records a different commitment; a row and its
      // own client_targets breakdown collapse to the greater of the two).
      //
      // WHAT THIS REPLACED, and why it mattered. The local query here had three
      // defects and they compounded:
      //   1. no period_type filter, so a manager's YEARLY roll-up row was summed
      //      into a monthly target — Mohamed Kamal's 40,660,778.80;
      //   2. no achiever scope, so every assignee in the company counted;
      //   3. MAX per (person, period) instead of the additive per-person rule,
      //      and no client_targets embed, so a by_clients header row whose
      //      children exceed it was under-counted.
      // For JASCO PVC, October 2026, company-wide, it read 43,861,779 where the
      // KPI strip, Planning, the Coverage Console and Insights all read
      // 3,701,000. The Forecast page's DIRECTOR view already overrode it with
      // computeKpiStripData, which is why only managers, supervisors, salesmen
      // and the AI insight/prediction widgets ever saw the wrong figure.
      //
      // The ANNUAL view takes the yearly allocation instead (decision D3),
      // exactly as the KPI strip does.
      // Company scope includes everyone (CEO decision 2026-10-07). This drives
      // the Forecast page's Target AND its Won-not-yet-invoiced, both of which
      // are totals.
      const achieverIds = await fetchAchieverIds({
        companyId, ownerIds, ...totalsScopeOpts(ownerIds),
      });
      // No period means "All Time". Targets only exist per month, so the
      // all-time figure is the sum of every monthly row ever assigned — the
      // same thing the old query returned for that case, now by the shared rule.
      const tStart = periodStart || "2000-01-01";
      const tEnd = periodEnd || "2100-12-31";
      const monthlyRows = await fetchMonthlyTargets({
        companyId, contributorIds: achieverIds, start: tStart, end: tEnd,
      });
      const monthlyTotal = Object.values(targetPerPerson(monthlyRows))
        .reduce((sum, v) => sum + v, 0);

      const whole = (periodStart && periodEnd) ? wholePeriodOf(periodStart, periodEnd) : null;
      const totalTarget = whole?.kind === "year"
        ? await computeAnnualTarget({
          companyId, ownerIds: achieverIds, monthlyTotal, year: whole.year,
        })
        : monthlyTotal;

      // ── 4. ACHIEVED and WON-NOT-INVOICED — the shared rules ───────────
      //
      // The page's "Committed" card used to be every won deal at `amount`,
      // dated by closed_at. That is not what the rest of the app means by
      // revenue: Achieved is won AND is_invoiced, dated by INVOICE_DATE, valued
      // at final_amount ?? amount, net of credit notes, over the achievers.
      // Those are not small differences — for one month they were 802,823
      // against 0, because October's won deals are not invoiced yet.
      //
      // Won-but-not-yet-invoiced comes back as its OWN figure rather than being
      // folded in. It is real committed revenue that has not been billed, so a
      // forecast must account for it, but it is not achievement and must never
      // be added to Achieved. The page shows the two side by side and says
      // which is which.
      const achievedSplit = (periodStart && periodEnd)
        ? await fetchAchieved({
          companyId, contributorIds: achieverIds, start: periodStart, end: periodEnd,
        })
        : await fetchAchieved({ companyId, contributorIds: achieverIds });
      // Not windowed, exactly as the KPI strip treats it: a deal won in a past
      // month and still not invoiced is outstanding NOW, not then.
      //
      // Hence its OWN read — wonNotInvoicedFor, the same helper the monthly
      // target cards use — and not the `deals` array above. That array is
      // filtered to the selected period by closed_at, so deriving this from it
      // gave 0 for September while reading 818,399 for October, purely because
      // of which month the outstanding deals happened to be closed in. The
      // figure is a STATUS; a status cannot be windowed.
      const wni = await wonNotInvoicedFor({ companyId, ownerIds: achieverIds });

      return {
        deals:  deals || [],
        // Preserve the "no target" state (null) so cards fall back gracefully.
        target: totalTarget > 0 ? { target_amount: totalTarget } : null,
        // The shared Achieved for this scope and period, for the Committed card.
        achieved: achievedSplit.total,
        achievedGross: achievedSplit.grossTotal,
        returnsTotal: achievedSplit.returnsTotal,
        invoiceCount: achievedSplit.count,
        wonNotInvoiced: { total: wni.total, count: wni.count },
        // Who the figures are over, so the page can say so rather than imply
        // the whole company.
        achieverIds,
        closedLost,
        error:  null,
      };
    } catch (error) {
      console.error("Error in getForecastData:", error);
      // Every key the success path returns, so a failed load leaves the page
      // rendering zeros it can label rather than reading undefined off the
      // result — the shape of the bug that blanked Planning on 2026-10-05.
      return {
        deals: [], target: null,
        achieved: 0, achievedGross: 0, returnsTotal: 0, invoiceCount: 0,
        wonNotInvoiced: { total: 0, count: 0 },
        achieverIds: [],
        closedLost: { count: null, from: null, to: null },
        error,
      };
    }
  },

  /**
   * getForecastGroupBreakdown({ companyId, userId, role, ownerId })
   *
   * Weighted open-pipeline value grouped by product material group.
   * Scoping mirrors getForecastData (salesman → own, supervisor → team,
   * manager+ → all company). Only OPEN deals (not won/lost) are considered,
   * weighted by DEFAULT_STAGE_WEIGHTS. material_group lives on the related
   * product, so each deal_products line is attributed to its product's group.
   *
   * @returns {{ groups: Array<{name,dealCount,totalValue,weightedValue}>, error }}
   */
  async getForecastGroupBreakdown({ companyId, userId, role, ownerId = null }) {
    // Stage weights kept local to avoid a circular import from forecastEngine.
    const STAGE_WEIGHTS = {
      lead: 0.10, contact_made: 0.25, proposal_sent: 0.50, negotiation: 0.75,
    };
    try {
      // Resolve owner scope (same rules as getForecastData)
      let ownerIds = null;
      if (role === "salesman") {
        ownerIds = [userId];
      } else if (role === "supervisor") {
        const { data: reports } = await supabase
          .from("users")
          .select("id")
          .eq("supervisor_id", userId)
          .eq("is_active", true);
        ownerIds = [userId, ...(reports || []).map((u) => u.id)];
      }
      if (ownerId) ownerIds = [ownerId];

      let query = supabase
        .from("deals")
        .select(
          `id, stage, owner_id, company_id,
           deal_products(
             id, line_total, uom_value, unit_price,
             product:products(id, material_group)
           )`,
        )
        .not("stage", "in", '("won","lost")');

      if (companyId) query = query.eq("company_id", companyId);
      if (ownerIds)  query = query.in("owner_id", ownerIds);

      const { data: deals, error } = await query;
      if (error) throw error;

      // Aggregate line values by material group, weighted by deal stage.
      const groupMap = {};
      (deals || []).forEach((deal) => {
        const stagePct = STAGE_WEIGHTS[deal.stage] ?? 0.10;
        (deal.deal_products || []).forEach((dp) => {
          const group = dp.product?.material_group || "Uncategorized";
          const lineVal = parseFloat(dp.line_total || 0);
          if (!groupMap[group]) {
            groupMap[group] = {
              name: group,
              dealIds: new Set(),
              totalValue: 0,
              weightedValue: 0,
            };
          }
          groupMap[group].dealIds.add(deal.id);
          groupMap[group].totalValue    += lineVal;
          groupMap[group].weightedValue += lineVal * stagePct;
        });
      });

      const groups = Object.values(groupMap)
        .map((g) => ({
          name:          g.name,
          dealCount:     g.dealIds.size,
          totalValue:    Math.round(g.totalValue * 100) / 100,
          weightedValue: Math.round(g.weightedValue * 100) / 100,
        }))
        .sort((a, b) => b.weightedValue - a.weightedValue);

      return { groups, error: null };
    } catch (error) {
      console.error("Error in getForecastGroupBreakdown:", error);
      return { groups: [], error };
    }
  },
};

// ============================================================
// REPORT SERVICE
// ============================================================

export const reportService = {
  async getReportData({ companyId, userId, role, periodStart, periodEnd }) {
    try {
      // ── Owner scope ──────────────────────────────────────────────────────
      let ownerIds    = null;
      let teamMembers = [];

      if (role === "salesman") {
        ownerIds = [userId];
      } else if (role === "supervisor") {
        const { data: reports, error: re } = await supabase
          .from("users")
          .select("id, full_name, email")
          .eq("supervisor_id", userId)
          .eq("is_active", true);
        if (re) throw re;
        teamMembers = reports || [];
        ownerIds    = [userId, ...teamMembers.map((u) => u.id)];
      } else {
        const { data: members, error: me } = await supabase
          .from("users")
          .select("id, full_name, email")
          .eq("company_id", companyId)
          .eq("is_active", true);
        if (!me) teamMembers = members || [];
      }

      // ── Current period deals ─────────────────────────────────────────────
      let dealsQ = supabase
        .from("deals")
        .select(
          `id, title, stage, amount, priority, expected_close_date, created_at,
           owner_id, company_id,
           contact:contacts!contact_id(id, first_name, last_name, company_name, lead_source),
           owner:users!owner_id(id, full_name)`,
        );
      if (periodStart) dealsQ = dealsQ.gte("created_at", `${periodStart}T00:00:00`);
      if (periodEnd)   dealsQ = dealsQ.lte("created_at", `${periodEnd}T23:59:59`);

      if (companyId) dealsQ = dealsQ.eq("company_id", companyId);
      if (ownerIds)  dealsQ = dealsQ.in("owner_id", ownerIds);

      const { data: deals, error: dealsError } = await dealsQ;
      if (dealsError) throw dealsError;

      // ── Previous period deals (same length, shifted back) ────────────────
      let prevDeals = [];
      if (periodStart && periodEnd) {
        const start = new Date(periodStart);
        const end   = new Date(periodEnd);
        const days  = Math.round((end - start) / 86400000) + 1;
        const prevEnd   = new Date(start); prevEnd.setDate(prevEnd.getDate() - 1);
        const prevStart = new Date(prevEnd); prevStart.setDate(prevStart.getDate() - days + 1);
        const fmt = (d) => d.toISOString().split("T")[0];

        let prevQ = supabase
          .from("deals")
          .select("id, stage, amount, owner_id")
          .gte("created_at", `${fmt(prevStart)}T00:00:00`)
          .lte("created_at", `${fmt(prevEnd)}T23:59:59`);
        if (companyId) prevQ = prevQ.eq("company_id", companyId);
        if (ownerIds)  prevQ = prevQ.in("owner_id", ownerIds);
        const { data: pd } = await prevQ;
        prevDeals = pd || [];
      }

      // ── Contacts for lead source analysis ────────────────────────────────
      let contactsQ = supabase
        .from("contacts")
        .select("id, lead_source, created_at, owner_id");
      if (periodStart) contactsQ = contactsQ.gte("created_at", `${periodStart}T00:00:00`);
      if (periodEnd)   contactsQ = contactsQ.lte("created_at", `${periodEnd}T23:59:59`);
      if (companyId) contactsQ = contactsQ.eq("company_id", companyId);
      if (ownerIds)  contactsQ = contactsQ.in("owner_id", ownerIds);
      const { data: contacts } = await contactsQ;

      return {
        deals:       deals       || [],
        prevDeals:   prevDeals   || [],
        contacts:    contacts    || [],
        teamMembers,
        error: null,
      };
    } catch (error) {
      console.error("Error in getReportData:", error);
      return { deals: [], prevDeals: [], contacts: [], teamMembers: [], error };
    }
  },
};

// ========================================
// PERMISSIONS SERVICE
// ========================================
// Required Supabase table (run once in SQL editor):
//
//   CREATE TABLE user_page_permissions (
//     id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
//     user_id     UUID REFERENCES users(id) ON DELETE CASCADE,
//     company_id  UUID REFERENCES companies(id) ON DELETE CASCADE,
//     page        TEXT NOT NULL,
//     can_view    BOOLEAN NOT NULL DEFAULT TRUE,
//     can_create  BOOLEAN NOT NULL DEFAULT FALSE,
//     can_edit    BOOLEAN NOT NULL DEFAULT FALSE,
//     updated_at  TIMESTAMPTZ DEFAULT NOW(),
//     UNIQUE(user_id, company_id, page)
//   );
//   ALTER TABLE user_page_permissions ENABLE ROW LEVEL SECURITY;
//   CREATE POLICY "Admins manage permissions" ON user_page_permissions
//     USING (true) WITH CHECK (true);

export const permissionsService = {
  async getUserPermissions(userId, companyId) {
    try {
      const { data, error } = await supabase
        .from("user_page_permissions")
        .select("*")
        .eq("user_id", userId)
        .eq("company_id", companyId);
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async getCompanyPermissions(companyId) {
    try {
      const { data, error } = await supabase
        .from("user_page_permissions")
        .select("*, user:user_id(id, full_name, email, role)")
        .eq("company_id", companyId);
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  // Replaces all page permissions for a user in one atomic operation
  async saveUserPermissions(userId, companyId, permissions) {
    try {
      const { error: deleteError } = await supabase
        .from("user_page_permissions")
        .delete()
        .eq("user_id", userId)
        .eq("company_id", companyId);
      if (deleteError) return { error: deleteError };

      if (!permissions.length) return { data: [], error: null };

      const rows = permissions.map((p) => ({
        user_id: userId,
        company_id: companyId,
        page: p.page,
        can_view: p.can_view,
        can_create: p.can_create,
        can_edit: p.can_edit,
        updated_at: new Date().toISOString(),
      }));

      const { data, error } = await supabase
        .from("user_page_permissions")
        .insert(rows)
        .select();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },
};

// ========================================
// MATERIAL GROUP / SUBGROUP SERVICES
// ========================================

export const materialGroupService = {
  // ---- Groups ----
  async getGroups(companyId) {
    try {
      const { data, error } = await supabase
        .from("material_groups")
        .select("*")
        .eq("company_id", companyId)
        .order("sort_order", { ascending: true })
        .order("name",       { ascending: true });
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async createGroup(companyId, name) {
    try {
      const { data: existing } = await supabase
        .from("material_groups")
        .select("sort_order")
        .eq("company_id", companyId)
        .order("sort_order", { ascending: false })
        .limit(1)
        .single();
      const nextOrder = (existing?.sort_order ?? 0) + 1;

      const { data, error } = await supabase
        .from("material_groups")
        .insert([{ company_id: companyId, name: name.trim(), sort_order: nextOrder, is_active: true }])
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async updateGroup(id, updates) {
    try {
      const { data, error } = await supabase
        .from("material_groups")
        .update(updates)
        .eq("id", id)
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async deleteGroup(id) {
    try {
      const { error } = await supabase.from("material_groups").delete().eq("id", id);
      return { error };
    } catch (error) {
      return { error };
    }
  },

  async getGroupUsageCount(companyId, groupName) {
    try {
      let query = supabase
        .from("products")
        .select("*", { count: "exact", head: true })
        .eq("material_group", groupName);
      if (companyId) query = query.eq("company_id", companyId);
      const { count, error } = await query;
      return { count: count || 0, error };
    } catch (error) {
      return { count: 0, error };
    }
  },

  // ---- Subgroups ----
  async getSubgroups(groupId) {
    try {
      const { data, error } = await supabase
        .from("material_subgroups")
        .select("*")
        .eq("group_id", groupId)
        .order("sort_order", { ascending: true })
        .order("name",       { ascending: true });
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async getAllSubgroups(companyId) {
    try {
      const { data, error } = await supabase
        .from("material_subgroups")
        .select("*, group:material_groups!group_id(id, name)")
        .eq("company_id", companyId)
        .order("name", { ascending: true });
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async createSubgroup(groupId, companyId, name) {
    try {
      const { data: existing } = await supabase
        .from("material_subgroups")
        .select("sort_order")
        .eq("group_id", groupId)
        .order("sort_order", { ascending: false })
        .limit(1)
        .single();
      const nextOrder = (existing?.sort_order ?? 0) + 1;

      const { data, error } = await supabase
        .from("material_subgroups")
        .insert([{ group_id: groupId, company_id: companyId, name: name.trim(), sort_order: nextOrder, is_active: true }])
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async updateSubgroup(id, updates) {
    try {
      const { data, error } = await supabase
        .from("material_subgroups")
        .update(updates)
        .eq("id", id)
        .select()
        .single();
      return { data, error };
    } catch (error) {
      return { data: null, error };
    }
  },

  async deleteSubgroup(id) {
    try {
      const { error } = await supabase.from("material_subgroups").delete().eq("id", id);
      return { error };
    } catch (error) {
      return { error };
    }
  },
};

// ── Customer History Service ──────────────────────────────────────────────────
export const customerHistoryService = {

  async importBatch({ companyId, userId, filename, records }) {
    const { data: batch, error: batchErr } = await supabase
      .from('import_batches')
      .insert({ company_id: companyId, filename, imported_by: userId, record_count: records.length, status: 'processing' })
      .select('id')
      .single();

    if (batchErr) return { error: batchErr, imported: 0 };
    const batchId = batch.id;

    const { data: users } = await supabase.from('users').select('id, full_name').eq('company_id', companyId).eq('is_active', true);
    const userMap = {};
    (users || []).forEach(u => { userMap[u.full_name.toLowerCase().trim()] = u.id; });

    const { data: contacts } = await supabase.from('contacts').select('id, company_name').eq('company_id', companyId);
    const contactMap = {};
    (contacts || []).forEach(c => { if (c.company_name) contactMap[c.company_name.toLowerCase().trim()] = c.id; });

    const rows = records.map(r => {
      const salesmanKey = (r.salesman_name || '').toLowerCase().trim();
      const customerKey = (r.customer_name || '').toLowerCase().trim();
      return {
        company_id:       companyId,
        customer_name:    r.customer_name || '',
        contact_id:       contactMap[customerKey] || null,
        salesman_name:    r.salesman_name || '',
        owner_id:         userMap[salesmanKey] || null,
        invoice_number:   r.invoice_number || '',
        invoice_date:     r.invoice_date || null,
        amount_excl_vat:  parseFloat(r.amount_excl_vat || 0),
        item_description: r.item_description || '',
        product_group:    r.product_group || '',
        import_batch_id:  batchId,
      };
    });

    let imported = 0; let skipped = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const { data, error } = await supabase.from('customer_history').insert(chunk).select('id');
      if (!error) imported += data?.length || 0;
      else { skipped += chunk.length; console.error('Chunk error:', error); }
    }

    await supabase.from('import_batches').update({ status: 'completed', record_count: imported }).eq('id', batchId);

    return { batchId, imported, skipped, matched: rows.filter(r => r.contact_id).length, error: null };
  },

  async getCustomerAccounts({ companyId, userId, role }) {
    let query = supabase
      .from('customer_history')
      .select('customer_name, salesman_name, owner_id, amount_excl_vat, invoice_number, invoice_date, item_description, product_group, contact_id')
      .eq('company_id', companyId)
      .order('invoice_date', { ascending: false });

    if (role === 'salesman') query = query.eq('owner_id', userId);

    const { data, error } = await query;
    if (error) return { data: [], error };

    const accountMap = {};
    (data || []).forEach(row => {
      const key = (row.customer_name || '').toLowerCase().trim();
      if (!accountMap[key]) {
        accountMap[key] = { customer_name: row.customer_name, contact_id: row.contact_id, owner_id: row.owner_id, salesman_name: row.salesman_name, total_spend: 0, invoice_count: 0, product_groups: new Set(), last_invoice_date: null, invoices: [] };
      }
      const acct = accountMap[key];
      acct.total_spend += parseFloat(row.amount_excl_vat || 0);
      acct.invoice_count++;
      if (row.product_group) acct.product_groups.add(row.product_group);
      if (!acct.last_invoice_date || row.invoice_date > acct.last_invoice_date) acct.last_invoice_date = row.invoice_date;
      acct.invoices.push(row);
    });

    const accounts = Object.values(accountMap)
      .map(a => ({ ...a, product_groups: [...a.product_groups] }))
      .sort((a, b) => b.total_spend - a.total_spend);

    const total = accounts.length;
    accounts.forEach((a, i) => {
      a.abc_rank = i < total * 0.2 ? 'A' : i < total * 0.5 ? 'B' : 'C';
      if (a.last_invoice_date) {
        const daysSince = Math.floor((new Date() - new Date(a.last_invoice_date)) / 86400000);
        a.days_since_purchase = daysSince;
        a.is_dormant  = daysSince > 90;
        a.is_at_risk  = daysSince > 60 && daysSince <= 90;
      }
    });

    return { data: accounts, error: null };
  },

  async getImportBatches(companyId) {
    const { data, error } = await supabase
      .from('import_batches')
      .select('id, filename, record_count, status, imported_at, importer:users!imported_by(full_name)')
      .eq('company_id', companyId)
      .order('imported_at', { ascending: false });
    return { data: data || [], error };
  },

  async deleteBatch(batchId) {
    await supabase.from('customer_history').delete().eq('import_batch_id', batchId);
    const { error } = await supabase.from('import_batches').delete().eq('id', batchId);
    return { error };
  },

  async getTopCustomers({ companyId, userId, role, limit = 10 }) {
    let query = supabase.from('customer_history').select('customer_name, amount_excl_vat, product_group, owner_id').eq('company_id', companyId);
    if (role === 'salesman') query = query.eq('owner_id', userId);
    const { data } = await query;
    const map = {};
    (data || []).forEach(r => {
      const key = (r.customer_name || '').toLowerCase().trim();
      if (!map[key]) map[key] = { name: r.customer_name, total: 0, count: 0, groups: new Set() };
      map[key].total += parseFloat(r.amount_excl_vat || 0);
      map[key].count++;
      if (r.product_group) map[key].groups.add(r.product_group);
    });
    return Object.values(map).map(m => ({ ...m, groups: [...m.groups] })).sort((a, b) => b.total - a.total).slice(0, limit);
  },
};

// ── Company Logo / Branding Service ───────────────────────────────────────────
export const logoService = {

  async uploadCompanyLogo(companyId, file) {
    const maxSize = 2 * 1024 * 1024; // 2MB
    if (file.size > maxSize) {
      return { error: { message: 'File too large. Maximum size is 2MB.' } };
    }

    const validTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];
    if (!validTypes.includes(file.type)) {
      return { error: { message: 'Invalid file type. Use PNG, JPG, WebP, or SVG.' } };
    }

    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const filename = `${companyId}/logo.${ext}`;

    const { error: uploadErr } = await supabase.storage
      .from('company-logos')
      .upload(filename, file, { upsert: true, contentType: file.type });

    if (uploadErr) return { error: uploadErr };

    const { data: urlData } = supabase.storage
      .from('company-logos')
      .getPublicUrl(filename);

    const logoUrl = urlData.publicUrl + '?t=' + Date.now(); // cache bust

    const { error: updateErr } = await supabase
      .from('companies')
      .update({ logo_url: logoUrl })
      .eq('id', companyId);

    if (updateErr) return { error: updateErr };

    return { data: { logo_url: logoUrl }, error: null };
  },

  async removeCompanyLogo(companyId) {
    await supabase.storage
      .from('company-logos')
      .remove([
        `${companyId}/logo.png`,
        `${companyId}/logo.jpg`,
        `${companyId}/logo.jpeg`,
        `${companyId}/logo.webp`,
        `${companyId}/logo.svg`,
      ]);

    const { error } = await supabase
      .from('companies')
      .update({ logo_url: null })
      .eq('id', companyId);

    return { error };
  },

  async getCompanyLogos(companyIds) {
    const { data, error } = await supabase
      .from('companies')
      .select('id, name, logo_url, primary_color, tagline')
      .in('id', companyIds);
    return { data: data || [], error };
  },

  async updateCompanyBranding({ companyId, primaryColor, tagline }) {
    const { error } = await supabase
      .from('companies')
      .update({ primary_color: primaryColor, tagline })
      .eq('id', companyId);
    return { error };
  },
};
