import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../lib/supabase";
import { settingsService } from "../services/supabaseService";
import { checkExpiredLeads } from "../utils/leadExpiryCheck";
import { checkPlanDeadlines } from "../utils/deadlineCheck";
import { checkForecastVariance } from "../utils/forecastVarianceCheck";
import { clearSavedRanges } from "../utils/dateRangeStorage";
import { keepIfSame, needsProfile } from "../utils/authIdentity";
import useIdleRefresh from "../hooks/useIdleRefresh";
import { isViewOnlyUser, setViewOnly } from "../utils/viewOnly";

const AuthContext = createContext({});

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider");
  }
  return context;
};

export const AuthProvider = ({ children }) => {
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const [userProfile, setUserProfile] = useState(null);
  const [company, setCompany] = useState(null);
  const [loading, setLoading] = useState(true);
  const [availableCompanies, setAvailableCompanies] = useState([]);
  // Whose profile is loaded / being loaded. Refs, because the auth listener
  // below is registered once and would only ever see the first render's state.
  const profileOf = useRef(null);
  const profileLoading = useRef(null);
  const ensureProfile = async (userId) => {
    if (!needsProfile(userId, profileOf.current, profileLoading.current)) return;
    profileLoading.current = userId;
    try { await loadUserProfile(userId); } finally { if (profileLoading.current === userId) profileLoading.current = null; }
  };

  // On login / company load, move any lead that has sat 3+ days with no contact
  // out of the Funnel and into Future Orders. Throttled to once per 6h per
  // browser so it doesn't run on every navigation, and fire-and-forget so it
  // never blocks auth.
  //
  // The throttle stamp is written only after a run that actually completed: if
  // the sweep throws or leaves work behind, the next navigation retries instead
  // of burning the whole 6h window on a failed run. Failures are logged loudly
  // — this sweep silently no-op'd for months because its errors were swallowed.
  //
  // Never for a view-only user (all three sweeps below): they save.
  useEffect(() => {
    if (!user?.id || !company?.id || !userProfile || isViewOnlyUser(userProfile)) return;
    const key = `leadExpiryLastRun_${company.id}`;
    const last = Number(localStorage.getItem(key) || 0);
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    (async () => {
      try {
        const res = await checkExpiredLeads(company.id, user.id);
        if (res?.failed) {
          console.error("🔴 checkExpiredLeads left work behind:", res);
        } else {
          localStorage.setItem(key, String(Date.now()));
        }
      } catch (err) {
        console.error("🔴 checkExpiredLeads FAILED:", err);
      }
    })();
  }, [user?.id, company?.id, Boolean(userProfile)]);

  // After the 25th, flag any team member who hasn't submitted their monthly plan
  // and notify them + their manager. Managers/directors run the sweep (it covers
  // the whole company). Throttled to once per 6h per browser; fire-and-forget.
  useEffect(() => {
    if (!user?.id || !company?.id || !userProfile?.role || isViewOnlyUser(userProfile)) return;
    if (!["manager", "supervisor", "director", "head", "admin"].includes(userProfile.role)) return;
    const key = `planDeadlineLastRun_${company.id}`;
    const last = Number(localStorage.getItem(key) || 0);
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    localStorage.setItem(key, String(Date.now()));
    checkPlanDeadlines(company.id, user.id, userProfile.role).catch(() => {});
  }, [user?.id, company?.id, userProfile?.role]);

  // In the last days of the month, compare each contributor's forecast for the
  // month against what they actually invoiced and record the ones outside
  // tolerance. Informational only — it writes forecast_flags and notifies
  // nobody. Same 6h browser throttle and fire-and-forget shape as above.
  useEffect(() => {
    if (!user?.id || !company?.id || !userProfile?.role || isViewOnlyUser(userProfile)) return;
    if (!["manager", "supervisor", "director", "head", "admin"].includes(userProfile.role)) return;
    const key = `forecastVarianceLastRun_${company.id}`;
    const last = Number(localStorage.getItem(key) || 0);
    if (Date.now() - last < 6 * 60 * 60 * 1000) return;
    (async () => {
      try {
        await checkForecastVariance(company.id);
        localStorage.setItem(key, String(Date.now()));
      } catch (err) {
        console.error("🔴 checkForecastVariance FAILED:", err);
      }
    })();
  }, [user?.id, company?.id, userProfile?.role]);

  // Load all companies this user can switch to (admin = all, director = linked)
  const loadAvailableCompanies = async (role, userId) => {
    if (role === "admin") {
      const { data } = await supabase
        .from("companies")
        .select("id, name, logo_url, is_active, currency")
        .eq("is_active", true)
        .order("name");
      setAvailableCompanies(data || []);
    } else if (role === "director") {
      // Try director_companies link table; fall back to all companies if missing
      try {
        const { data, error } = await supabase
          .from("director_companies")
          .select("company:companies(id, name, logo_url, is_active, currency)")
          .eq("user_id", userId);
        if (!error && data?.length > 0) {
          setAvailableCompanies(data.map((d) => d.company).filter(Boolean));
        } else {
          const { data: all } = await supabase
            .from("companies")
            .select("id, name, logo_url, is_active, currency")
            .eq("is_active", true)
            .order("name");
          setAvailableCompanies(all || []);
        }
      } catch {
        const { data: all } = await supabase
          .from("companies")
          .select("id, name, logo_url, is_active, currency")
          .eq("is_active", true)
          .order("name");
        setAvailableCompanies(all || []);
      }
    } else {
      setAvailableCompanies([]);
    }
  };

  // Switch the active company (admin/director only). Caller reloads the page.
  const switchCompany = async (companyId) => {
    if (!companyId || companyId === company?.id) return;
    const { data } = await supabase
      .from("companies")
      .select("*")
      .eq("id", companyId)
      .single();
    if (data) {
      setCompany(data);
      localStorage.setItem("selectedCompanyId", data.id);
    }
  };

  // Load user profile and currency settings
  const loadUserProfile = async (userId, retryCount = 0) => {
    if (!userId) {
      setLoading(false);
      return;
    }

    const MAX_RETRIES = 3;
    const RETRY_DELAY = 1000; // 1 second

    try {
      // Fetch profile first - this is required
      const { data: profile, error: profileError } = await supabase
        .from("users")
        .select(
          `
          *,
          company:companies(*)
        `
        )
        .eq("id", userId)
        .single();

      if (profileError) {
        // Handle network errors with retry
        if (
          profileError.message?.includes("Load failed") ||
          profileError.message?.includes("NetworkError") ||
          profileError.message?.includes("Failed to fetch")
        ) {
          if (retryCount < MAX_RETRIES) {
            console.warn(
              `Network error, retrying (${retryCount + 1}/${MAX_RETRIES})...`
            );
            await new Promise((resolve) =>
              setTimeout(resolve, RETRY_DELAY * (retryCount + 1))
            );
            return loadUserProfile(userId, retryCount + 1);
          }
          console.error("Profile error after retries:", profileError);
          setLoading(false);
          return;
        }

        console.error("Profile error:", profileError);
        // If user doesn't exist in database, sign them out
        if (
          profileError.code === "PGRST116" ||
          profileError.message?.includes("no rows")
        ) {
          console.warn("User profile not found, signing out...");
          await supabase.auth.signOut();
          setUser(null);
          setUserProfile(null);
          setCompany(null);
          setLoading(false);
          return;
        }
        throw profileError;
      }

      if (!profile) {
        console.warn("No profile returned, signing out...");
        await supabase.auth.signOut();
        setUser(null);
        setUserProfile(null);
        setCompany(null);
        setLoading(false);
        return;
      }

      profileOf.current = userId;
      setViewOnly(profile);
      setUserProfile((prev) => keepIfSame(prev, profile));

      // Load company list for switcher (admin/director only — background, non-blocking)
      loadAvailableCompanies(profile.role, profile.id);

      // For admin and director roles, they can work across all companies
      // For other roles, they must have a company assigned
      if (profile.role === "admin" || profile.role === "director") {
        // Check if there's a saved company selection in localStorage
        const savedCompanyId = localStorage.getItem("selectedCompanyId");

        if (savedCompanyId && savedCompanyId !== profile.company?.id) {
          // Load the saved company in parallel with settings
          const [companyResult, settingsResult] = await Promise.all([
            supabase
              .from("companies")
              .select("*")
              .eq("id", savedCompanyId)
              .single(),
            settingsService.getUserSettings(userId),
          ]);

          if (companyResult.data) {
            setCompany((prev) => keepIfSame(prev, companyResult.data));
          } else if (profile.company) {
            setCompany((prev) => keepIfSame(prev, profile.company));
          } else {
            // Load first available company
            const { data: companies } = await supabase
              .from("companies")
              .select("*")
              .order("name")
              .limit(1);
            if (companies?.[0]) setCompany(companies[0]);
          }

          // Handle settings
          if (
            !settingsResult.error &&
            settingsResult.data?.preferred_currency
          ) {
            localStorage.setItem(
              "preferredCurrency",
              settingsResult.data.preferred_currency
            );
          }
        } else if (profile.company) {
          setCompany((prev) => keepIfSame(prev, profile.company));
          // Load settings in background
          settingsService.getUserSettings(userId).then(({ data: settings }) => {
            if (settings?.preferred_currency) {
              localStorage.setItem(
                "preferredCurrency",
                settings.preferred_currency
              );
            }
          });
        } else {
          // Load first available company and settings in parallel
          const [companiesResult, settingsResult] = await Promise.all([
            supabase.from("companies").select("*").order("name").limit(1),
            settingsService.getUserSettings(userId),
          ]);

          if (companiesResult.data?.[0]) {
            setCompany((prev) => keepIfSame(prev, companiesResult.data[0]));
          }
          if (
            !settingsResult.error &&
            settingsResult.data?.preferred_currency
          ) {
            localStorage.setItem(
              "preferredCurrency",
              settingsResult.data.preferred_currency
            );
          }
        }
      } else {
        // Regular users - company is from profile, just load settings in background
        setCompany((prev) => keepIfSame(prev, profile.company));
        settingsService.getUserSettings(userId).then(({ data: settings }) => {
          if (settings?.preferred_currency) {
            localStorage.setItem(
              "preferredCurrency",
              settings.preferred_currency
            );
          }
        });
      }

      setLoading(false);
    } catch (error) {
      // Handle network errors - don't clear user state, just log and stop loading
      if (
        error?.message?.includes("Load failed") ||
        error?.message?.includes("NetworkError") ||
        error?.message?.includes("Failed to fetch") ||
        error instanceof TypeError
      ) {
        console.warn(
          "Network error loading profile, will retry on next action:",
          error?.message
        );
        setLoading(false);
        return;
      }

      console.error("Error loading user profile:", error);
      // If there's any other error loading profile, clear the state
      // The user might need to re-authenticate
      profileOf.current = null;
      setUserProfile(null);
      setCompany(null);
      setLoading(false);
    }
  };

  useEffect(() => {
    // Check initial session
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser((prev) => keepIfSame(prev, session?.user ?? null));
      if (session?.user) {
        ensureProfile(session.user.id);
      } else {
        setLoading(false);
      }
    });

    // Listen for auth changes
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      // Events that should NOT trigger profile reload:
      // - TOKEN_REFRESHED: happens on browser refocus
      // - INITIAL_SESSION: handled by getSession() above
      // - USER_UPDATED: minor user updates
      if (
        event === "TOKEN_REFRESHED" ||
        event === "INITIAL_SESSION" ||
        event === "USER_UPDATED"
      ) {
        // Just update user without reloading profile
        if (session?.user) {
          setUser((prev) => keepIfSame(prev, session.user));
        }
        return;
      }

      // Only handle SIGNED_IN and SIGNED_OUT events
      if (event === "SIGNED_OUT") {
        // Every sign-out lands here, including the ones signOut() below never
        // sees: the forced sign-out when a profile is missing, password reset,
        // an expired session, and a sign-out in another tab (Supabase broadcasts
        // it). Clearing here is what guarantees a saved period never outlives
        // the session it was chosen in.
        clearSavedRanges();
        profileOf.current = null;
        setViewOnly(null);
        setUser(null);
        setUserProfile(null);
        setCompany(null);
        setLoading(false);
        return;
      }

      // For SIGNED_IN, load the profile — once per person. Supabase sends
      // SIGNED_IN every time the browser tab comes back into view, not only at
      // sign-in. This used to test `userProfile` from the first render, which is
      // always null here, so every tab switch reloaded the profile and rebuilt
      // the page, closing open forms (fixed 27 Dec 2026).
      if (event === "SIGNED_IN" && session?.user) {
        setUser((prev) => keepIfSame(prev, session.user));
        ensureProfile(session.user.id);
      }
    });

    return () => subscription.unsubscribe();
  }, []); // No dependencies - only run once

  // A changed role, company or deactivation still arrives without a reload:
  // re-read after 15 minutes without activity, never over an open form.
  useIdleRefresh(() => { if (user?.id) loadUserProfile(user.id); });

  const signIn = async (email, password) => {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) throw error;
      return { data, error: null };
    } catch (error) {
      console.error("Sign in error:", error);
      return { data: null, error };
    }
  };

  const signOut = async () => {
    try {
      // Try to sign out from Supabase, but don't throw if it fails
      // (session might already be expired/missing)
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) {
        console.warn("Supabase sign out warning:", error.message);
        // Continue with local cleanup even if Supabase signOut fails
      }
    } catch (error) {
      console.warn("Sign out warning:", error.message);
      // Continue with local cleanup even if there's an error
    }

    // Always clear local state regardless of Supabase signOut result
    profileOf.current = null;
    setViewOnly(null);
    setUser(null);
    setUserProfile(null);
    setCompany(null);
    setAvailableCompanies([]);

    // A selected period lives for the session only. Clear it explicitly — the
    // SIGNED_OUT listener also does, but this path must not depend on that event
    // firing — so logging back in starts from the default period, and nothing of
    // this user's is left on a tab someone else may sign into next.
    clearSavedRanges();

    // Clear localStorage - including Supabase auth keys
    localStorage.removeItem("preferredCurrency");
    localStorage.removeItem("selectedCompany");
    localStorage.removeItem("selectedCompanyId");

    // Clear all Supabase auth related keys from localStorage
    // This ensures session is fully cleared even if signOut API fails
    const keysToRemove = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (key.startsWith("sb-") || key.includes("supabase"))) {
        keysToRemove.push(key);
      }
    }
    keysToRemove.forEach((key) => localStorage.removeItem(key));

    navigate("/login");

    return { error: null };
  };

  // Allow admin/director to change company context
  const changeCompany = (newCompany) => {
    if (userProfile?.role === "admin" || userProfile?.role === "director") {
      setCompany(newCompany);
      // Optionally save to localStorage for persistence
      if (newCompany) {
        localStorage.setItem("selectedCompanyId", newCompany.id);
      }
    }
  };

  const value = {
    user,
    userProfile,
    company,
    loading,
    signIn,
    signOut,
    changeCompany,
    switchCompany,
    availableCompanies,
    refetchProfile: () => user?.id && loadUserProfile(user.id),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
