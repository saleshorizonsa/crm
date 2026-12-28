import React, { useState, useRef, useEffect } from "react";
import Icon from "../AppIcon";
import Button from "./Button";
import { useAuth } from "contexts/AuthContext";
import { notificationService } from "services/supabaseService";
import CompanySwitcher from "../CompanySwitcher";
import { capitalize } from "utils/helper";
import { useLanguage } from "../../i18n";
import { useNavigate } from "react-router-dom";
// The same list the route guard uses, so hiding the entry and refusing the
// route can never disagree.
import { NUMBERS_CHECK_ROLES } from "utils/numbersCheck";
// The Sales Monitor's roles, shared with its route guard.
import { SALES_MONITOR_ROLES } from "utils/salesMonitor";
// Per-user page visibility (session 35): the same access ProtectedRoute uses.
import { usePageAccess } from "contexts/PageAccessContext";
// One list of who may open Insights, and one of who may open the Coverage
// Console — both shared with Routes.jsx.
import {
  DIVISION_PAGE_ROLES,
  COVERAGE_CONSOLE_ROLES,
  DASHBOARD_ROLES,
  TARGETS_PAGE_ROLES,
} from "utils/salesDivisionMetrics";

const Header = ({
  isCollapsed = false,
  onToggleSidebar,
  onCompanyChange,
}) => {
  const { user, userProfile, company, signOut } = useAuth();
  const { t, language, setLanguage, isRTL } = useLanguage();
  const navigate = useNavigate();
  // A page the admin hid for this user is not offered, here or in the mobile
  // drawer (both render the two lists below). The role conditions inside the
  // lists are unchanged: the role is the ceiling, the setting only hides.
  const access = usePageAccess();
  const showInMenu = (item) => access.canSeePath(item?.path);
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  // Two separate UIs, two separate flags. They shared one boolean until a
  // mobile-navigation bug traced back to exactly that: the click-outside guard
  // was checking the desktop dropdown's ref while the mobile drawer was open.
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);      // mobile drawer
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);  // desktop "More"
  const [unreadCount, setUnreadCount] = useState(0);

  const userMenuRef = useRef(null);
  const moreMenuRef = useRef(null);   // desktop "More" dropdown
  const drawerRef = useRef(null);     // mobile drawer panel

  // Load unread notification count and refresh immediately when notifications are read
  useEffect(() => {
    if (user?.id) {
      loadUnreadCount();
      const interval = setInterval(loadUnreadCount, 30000);
      window.addEventListener("notifications:read", loadUnreadCount);
      return () => {
        clearInterval(interval);
        window.removeEventListener("notifications:read", loadUnreadCount);
      };
    }
  }, [user?.id]);

  const loadUnreadCount = async () => {
    try {
      const { count } = await notificationService.getUnreadCount(user?.id);
      setUnreadCount(count || 0);
    } catch (error) {
      console.error("Error loading unread count:", error);
    }
  };

  const navigationItems = [
    // INSIGHTS FIRST. It is where every role that can open it now lands
    // (utils/landingPath.js), and the first menu item should be the page you
    // are looking at. DIVISION_PAGE_ROLES, not a second copy of the list: the
    // route enforces the same constant, and the two drifting apart is how a
    // role gets a nav link to a page that then refuses it.
    ...(DIVISION_PAGE_ROLES.includes(userProfile?.role)
      ? [{ label: "Insights", path: "/insights", icon: "Layers" }]
      : []),
    // DASHBOARD — manager and above (CEO decision 2026-10-07). It was briefly
    // shown to everyone, directors included, so that nobody landing on Insights
    // lost the figures only the Dashboard had. For a salesman and a supervisor
    // those figures moved onto Insights instead — the banners, the hot leads,
    // the activity feed and the target tables — so the entry goes with the
    // page. The route reads the same constant, and the mobile drawer renders
    // this same array.
    ...(DASHBOARD_ROLES.includes(userProfile?.role)
      ? [{
          label: t("nav.dashboard"),
          path: "/company-dashboard",
          icon: "LayoutDashboard",
        }]
      : []),
    // TARGETS — where a supervisor assigns to his salesmen now that he has no
    // Dashboard to do it from.
    ...(TARGETS_PAGE_ROLES.includes(userProfile?.role)
      ? [{ label: "Targets", path: "/targets", icon: "Target" }]
      : []),
    // THE CONSOLE: manager and above (CEO decision 2026-10-07). Insights
    // answers the same coverage question for a supervisor or a salesman,
    // narrowed to their own scope, and it is where they land.
    //
    // This was the inverse: a hand-written list hid the Console from directors
    // and managers, the two roles that now keep it, and showed it to
    // supervisors, salesmen's bosses, admin, head AND viewer — who was bounced
    // straight back to /pipeline-view by ProtectedRoute on arrival. The route
    // reads the same constant, so the menu cannot offer a page the route then
    // refuses.
    ...(COVERAGE_CONSOLE_ROLES.includes(userProfile?.role)
      ? [{
          label: t("nav.console"),
          path: "/coverage-console",
          icon: "LayoutGrid",
        }]
      : []),
    // SALES MONITOR (session 34): target → plan → visits → result for the
    // people who manage salesmen. The route reads the same constant.
    ...(SALES_MONITOR_ROLES.includes(userProfile?.role)
      ? [{ label: "Sales Monitor", path: "/sales-monitor", icon: "Gauge" }]
      : []),
    { label: t("nav.pipeline"), path: "/sales-pipeline", icon: "TrendingUp" },
    { label: t("nav.leads"),    path: "/lead-management", icon: "UserPlus"   },
    { label: t("nav.calendar"), path: "/calendar",        icon: "CalendarDays"},
    { label: t("nav.forecast"), path: "/forecast",        icon: "LineChart"   },
    { label: t("nav.reports"),  path: "/reports",  icon: "FileBarChart" },
    { label: t("nav.clients"), path: "/contact-management", icon: "Users" },
    { label: t("nav.planning"), path: "/planning", icon: "ClipboardList" },
  ].filter(showInMenu);

  // Add user management for admins and managers only
  const adminItems = [];

  const secondaryItems = [
    ...adminItems,
    // A read-only audit page: every figure the app shows for one scope beside
    // one reference figure. Admin and director only, and /numbers-check
    // enforces the same list — hiding the entry is not a permission.
    ...(NUMBERS_CHECK_ROLES.includes(userProfile?.role)
      ? [{ label: "Numbers check", path: "/numbers-check", icon: "CheckCheck" }]
      : []),
    // A standalone page rather than an Admin Dashboard tab: /admin-dashboard is
    // admin-only, and the people who reassign records are Sales Managers.
    ...(["manager", "director", "head", "admin"].includes(userProfile?.role) && !userProfile?.is_read_only
      ? [{ label: "Reassign Records", path: "/reassign-records", icon: "ArrowLeftRight" }]
      : []),
    { label: t("nav.tasks"), path: "/task-management", icon: "ListTodo" },
    { label: t("nav.settings"), path: "/settings", icon: "Settings" },
    // Session 47: the menu label equals the page title (the Dictionary); the route stays /help.
    { label: t("dictionary.title"), path: "/help", icon: "Info" },
    ...(userProfile?.role === "admin"
      ? [
          {
            label: t("nav.adminDashboard"),
            path: "/admin-dashboard",
            icon: "Shield",
          },
        ]
      : []),
  ].filter(showInMenu);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        userMenuRef?.current &&
        !userMenuRef?.current?.contains(event?.target)
      ) {
        setIsUserMenuOpen(false);
      }
      if (
        moreMenuRef?.current &&
        !moreMenuRef?.current?.contains(event?.target)
      ) {
        setIsMoreMenuOpen(false);
      }
      // The drawer must not close on mousedown over its OWN buttons: mousedown
      // fires before click, so unmounting here would remove the button before
      // its onClick could run -- which is exactly why tapping a nav item did
      // nothing on mobile. The hamburger is excluded too, otherwise it would
      // close and immediately reopen the drawer on the same tap.
      if (
        drawerRef?.current &&
        !drawerRef?.current?.contains(event?.target) &&
        !event?.target?.closest?.("[data-drawer-toggle]")
      ) {
        setIsDrawerOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  // In-app navigation (23 Dec 2026). This was window.location.href = path,
  // which reloaded the whole app on every menu click: sign-in check, profile,
  // company and every page from scratch. navigate() only swaps the page.
  const handleNavigation = (path) => {
    if (path) navigate(path);
    setIsDrawerOpen(false);
  };

  const handleAccountSettings = () => {
    navigate("/account-settings");
    setIsUserMenuOpen(false);
  };

  const handleSignOut = async () => {
    try {
      await signOut();
    } catch (error) {
      console.error("Error signing out:", error);
    }
  };

  const viewOnlyLabel = language === "ar" ? "للعرض فقط" : "View only";
  const currentPath = window.location?.pathname;
  // Highlight "More" when the current page lives inside its dropdown (e.g. Tasks)
  const moreIsActive = secondaryItems?.some((item) => currentPath === item?.path);

  return (
    <>
      <header className="sticky top-0 z-100 w-full border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex h-16 items-center px-4 lg:px-6">
          {/* Mobile Menu Toggle */}
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden mr-2"
            data-drawer-toggle
            onClick={() => setIsDrawerOpen((v) => !v)}
          >
            <Icon name="Menu" size={20} />
          </Button>

          {/* Logo — the home link. Goes to "/" rather than "/insights" so
              HomeRedirect decides per role from utils/landingPath.js: Insights
              for everyone who can open it, /pipeline-view for a viewer. Hard-
              wiring /insights here would send a viewer to an Access Denied. */}
          <button
            type="button"
            onClick={() => navigate("/")}
            title="Home"
            aria-label="Home"
            className="flex items-center space-x-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {company?.logo_url ? (
              <div className="flex items-center justify-center w-8 h-8 rounded-lg overflow-hidden bg-white border border-border">
                <img
                  src={company.logo_url}
                  alt={company?.name || "Company logo"}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="flex items-center justify-center w-8 h-8 bg-primary rounded-lg">
                <Icon name="Building2" size={20} color="white" />
              </div>
            )}
            <div className="hidden sm:block">
              <h1 className="text-lg font-semibold text-foreground">
                {company?.name || "JASCO CRM"}
              </h1>
            </div>
          </button>

          {/* Desktop Navigation */}
          <nav className={`hidden lg:flex items-center space-x-1 ${isRTL ? "mr-8" : "ml-8"}`}>
            {navigationItems?.map((item) => (
              <Button
                key={item?.path}
                variant={currentPath === item?.path ? "default" : "ghost"}
                size="sm"
                onClick={() => handleNavigation(item?.path)}
                className="transition-enterprise"
              >
                <Icon name={item?.icon} size={16} className={isRTL ? "ml-2" : "mr-2"} />
                {item?.label}
              </Button>
            ))}

            {/* More Menu */}
            <div className="relative" ref={moreMenuRef}>
              <Button
                variant={moreIsActive ? "default" : "ghost"}
                size="sm"
                onClick={() => setIsMoreMenuOpen((v) => !v)}
                className="transition-enterprise"
              >
                <Icon name="CircleEllipsis" size={16} className={isRTL ? "ml-2" : "mr-2"} />
                {t("common.more") || "More"}
              </Button>

              {isMoreMenuOpen && (
                <div className={`absolute top-full mt-1 w-48 bg-popover border border-border rounded-md shadow-enterprise-md animate-slide-down z-200 ${isRTL ? "right-0" : "left-0"}`}>
                  <div className="py-1">
                    {secondaryItems?.map((item) => (
                      <button
                        key={item?.path}
                        onClick={() => handleNavigation(item?.path)}
                        aria-current={currentPath === item?.path ? "page" : undefined}
                        className={`flex items-center w-full px-3 py-2 text-sm transition-enterprise ${
                          currentPath === item?.path
                            ? "bg-primary text-primary-foreground"
                            : "text-popover-foreground hover:bg-muted"
                        }`}
                      >
                        <Icon name={item?.icon} size={16} className={isRTL ? "ml-3" : "mr-3"} />
                        {item?.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </nav>

          <div className="flex-1" />

          {userProfile?.is_read_only && (
            <span data-testid="view-only-label" title={viewOnlyLabel}
              className="flex items-center gap-1 px-2 py-1 mr-2 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium whitespace-nowrap">
              <Icon name="Eye" size={13} />
              <span className="hidden sm:inline">{viewOnlyLabel}</span>
            </span>
          )}

          {/* Company Switcher — dropdown for admin/director, static label for all other roles */}
          <div className="mr-2">
            <CompanySwitcher />
          </div>

          {/* Language Toggle */}
          <button
            onClick={() => setLanguage(language === "en" ? "ar" : "en")}
            className="flex items-center gap-1.5 px-3 py-1.5 mr-2 rounded-lg border border-border text-xs font-medium hover:bg-muted transition-colors"
            title={language === "en" ? "Switch to Arabic" : "Switch to English"}
          >
            {language === "en" ? (
              <>
                <span className="font-arabic">العربية</span>
                <span className="text-muted-foreground">AR</span>
              </>
            ) : (
              <>
                <span>English</span>
                <span className="text-muted-foreground">EN</span>
              </>
            )}
          </button>

          {/* Notifications Icon */}
          <div className="relative mr-2">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => navigate("/notifications")}
              className="transition-enterprise relative"
            >
              <Icon name="Bell" size={20} />
              {unreadCount > 0 && (
                <span className="absolute top-0 right-0 w-5 h-5 bg-red-500 text-white text-xs font-bold rounded-full flex items-center justify-center">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              )}
            </Button>
          </div>

          {/* User Account Menu */}
          <div className="relative" ref={userMenuRef}>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsUserMenuOpen(!isUserMenuOpen)}
              className="transition-enterprise"
            >
              <div className="w-8 h-8 bg-primary/10 rounded-full flex items-center justify-center">
                <Icon name="User" size={16} color="var(--color-primary)" />
              </div>
            </Button>

            {isUserMenuOpen && (
              <div className={`absolute top-full mt-1 w-56 bg-popover border border-border rounded-md shadow-enterprise-md animate-slide-down z-200 ${isRTL ? "left-0" : "right-0"}`}>
                <div className="px-3 py-2 border-b border-border">
                  <p className="text-sm font-medium text-popover-foreground">
                    {userProfile?.full_name || "Loading..."}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {userProfile?.is_read_only
                      ? viewOnlyLabel
                      : userProfile?.role
                      ? capitalize(userProfile.role)
                      : "Loading..."}
                  </p>
                </div>
                <div className="py-1">
                  {/* <button className="flex items-center w-full px-3 py-2 text-sm text-popover-foreground hover:bg-muted transition-enterprise">
                    <Icon name="User" size={16} className="mr-3" />
                    Profile
                  </button> */}
                  <button
                    onClick={handleAccountSettings}
                    className="flex items-center w-full px-3 py-2 text-sm text-popover-foreground hover:bg-muted transition-enterprise"
                  >
                    <Icon name="Settings" size={16} className={isRTL ? "ml-3" : "mr-3"} />
                    {t("nav.settings") || "Account Settings"}
                  </button>
                  <div className="border-t border-border my-1"></div>
                  <button
                    onClick={handleSignOut}
                    className="flex items-center w-full px-3 py-2 text-sm text-popover-foreground hover:bg-muted transition-enterprise"
                  >
                    <Icon name="LogOut" size={16} className={isRTL ? "ml-3" : "mr-3"} />
                    {t("auth.signOut") || "Sign Out"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>
      {/* Mobile Navigation Overlay */}
      {isDrawerOpen && (
        <div className="fixed inset-0 z-300 lg:hidden">
          <div
            className="fixed inset-0 bg-background/80 backdrop-blur-sm"
            onClick={() => setIsDrawerOpen(false)}
          />
          <div
            ref={drawerRef}
            className="fixed top-16 left-0 right-0 bg-background border-b border-border shadow-enterprise-lg animate-slide-down"
          >
            <nav className={`px-4 py-4 space-y-2 ${isRTL ? "text-right" : "text-left"}`}>
              {navigationItems?.map((item) => (
                <button
                  key={item?.path}
                  onClick={() => handleNavigation(item?.path)}
                  className={`flex items-center w-full px-3 py-2 text-sm rounded-md transition-enterprise ${isRTL ? "flex-row-reverse" : ""} ${
                    currentPath === item?.path
                      ? "bg-primary text-primary-foreground"
                      : "text-foreground hover:bg-muted"
                  }`}
                >
                  <Icon name={item?.icon} size={16} className={isRTL ? "ml-3" : "mr-3"} />
                  {item?.label}
                </button>
              ))}

              <div className="border-t border-border my-2 pt-2">
                {secondaryItems?.map((item) => (
                  <button
                    key={item?.path}
                    onClick={() => handleNavigation(item?.path)}
                    aria-current={currentPath === item?.path ? "page" : undefined}
                    className={`flex items-center w-full px-3 py-2 text-sm rounded-md transition-enterprise ${isRTL ? "flex-row-reverse" : ""} ${
                      currentPath === item?.path
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <Icon name={item?.icon} size={16} className={isRTL ? "ml-3" : "mr-3"} />
                    {item?.label}
                  </button>
                ))}
              </div>
            </nav>
          </div>
        </div>
      )}
    </>
  );
};

export default Header;
