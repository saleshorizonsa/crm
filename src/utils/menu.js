// The app's menu: which pages it offers a user, and in which group.
//
// Every role list is the constant the page's own route guard uses, so the menu
// can never offer a page the route then refuses. canSeePath applies the
// admin's per-user page visibility on top: the role is the ceiling, the
// setting only hides.
import { NUMBERS_CHECK_ROLES } from "utils/numbersCheck";
import { SALES_MONITOR_ROLES } from "utils/salesMonitor";
import {
  DIVISION_PAGE_ROLES,
  COVERAGE_CONSOLE_ROLES,
  DASHBOARD_ROLES,
  TARGETS_PAGE_ROLES,
} from "utils/salesDivisionMetrics";

const REASSIGN_MENU_ROLES = ["manager", "director", "head", "admin"];

export function menuGroups({ role, isReadOnly = false, t, canSeePath = () => true }) {
  const has = (roles) => roles.includes(role);
  const groups = [
    {
      key: "overview",
      label: t("nav.groupOverview"),
      items: [
        // First: it is where every role that can open it lands (utils/landingPath.js).
        has(DIVISION_PAGE_ROLES) && { label: "Insights", path: "/insights", icon: "Layers" },
        has(DASHBOARD_ROLES) && { label: t("nav.dashboard"), path: "/company-dashboard", icon: "LayoutDashboard" },
        has(COVERAGE_CONSOLE_ROLES) && { label: t("nav.console"), path: "/coverage-console", icon: "LayoutGrid" },
        has(SALES_MONITOR_ROLES) && { label: "Sales Monitor", path: "/sales-monitor", icon: "Gauge" },
      ],
    },
    {
      key: "sales",
      label: t("nav.groupSales"),
      items: [
        { label: t("nav.pipeline"), path: "/sales-pipeline", icon: "TrendingUp" },
        { label: t("nav.leads"), path: "/lead-management", icon: "UserPlus" },
        { label: t("nav.clients"), path: "/contact-management", icon: "Users" },
      ],
    },
    {
      key: "planning",
      label: t("nav.groupPlanning"),
      items: [
        { label: t("nav.planning"), path: "/planning", icon: "ClipboardList" },
        { label: t("nav.calendar"), path: "/calendar", icon: "CalendarDays" },
        { label: t("nav.tasks"), path: "/task-management", icon: "ListTodo" },
        has(TARGETS_PAGE_ROLES) && { label: "Targets", path: "/targets", icon: "Target" },
        { label: t("nav.forecast"), path: "/forecast", icon: "LineChart" },
      ],
    },
    {
      key: "more",
      label: t("nav.groupMore"),
      items: [
        { label: t("nav.reports"), path: "/reports", icon: "FileBarChart" },
        has(NUMBERS_CHECK_ROLES) && { label: "Numbers check", path: "/numbers-check", icon: "CheckCheck" },
        has(REASSIGN_MENU_ROLES) && !isReadOnly && { label: "Reassign Records", path: "/reassign-records", icon: "ArrowLeftRight" },
        { label: t("nav.settings"), path: "/settings", icon: "Settings" },
        // The label equals the page title (the Dictionary); the route stays /help.
        { label: t("dictionary.title"), path: "/help", icon: "Info" },
        role === "admin" && { label: t("nav.adminDashboard"), path: "/admin-dashboard", icon: "Shield" },
      ],
    },
  ];
  return groups
    .map((g) => ({ ...g, items: g.items.filter((i) => i && canSeePath(i.path)) }))
    .filter((g) => g.items.length > 0);
}

/** Is this menu entry the page we are on? /sales-monitor/visits belongs to Sales Monitor. */
export const isCurrent = (itemPath, pathname) =>
  pathname === itemPath || String(pathname || "").startsWith(`${itemPath}/`);

// Pages with no menu: before sign-in, and the Funnel Viewer's own page.
const NO_MENU = ["/login", "/forgot-password", "/reset-password", "/accept-invitation", "/pipeline-view"];
export const hasMenu = (pathname) => !NO_MENU.some((p) => isCurrent(p, pathname));

export const MENU_KEY = "crm_side_menu";
export const MENU_TOGGLE = "crm:menu-toggle";
/** "open" or "slim": the user's own choice, else slim on a narrow window. */
export const menuMode = (saved, wide) => (saved === "open" || saved === "slim" ? saved : wide ? "open" : "slim");
