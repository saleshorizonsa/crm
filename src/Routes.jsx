import React from "react";
import NextStepPanel from "./components/NextStepPanel";
import ReturnsReadNotice from "./components/ReturnsReadNotice";
import {
  BrowserRouter,
  Routes as RouterRoutes,
  Route,
  Navigate,
  useLocation,
} from "react-router-dom";
import ScrollToTop from "./components/ScrollToTop";
import ErrorBoundary from "./components/ErrorBoundary";
import NewVersionNotice from "./components/NewVersionNotice";
import ViewOnlyNotice from "./components/ViewOnlyNotice";
import AIAssistant from "./components/AIAssistant";
import SideMenu from "./components/ui/SideMenu";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { HomeRedirect } from "./components/HomeRedirect";
import { AuthProvider } from "./contexts/AuthContext";
import { CurrencyProvider } from "./contexts/CurrencyContext";
import { DateRangeProvider } from "./contexts/DateRangeContext";
// Per-user page visibility (session 35), read once at sign-in.
import { PageAccessProvider } from "./contexts/PageAccessContext";
import { LanguageProvider } from "./i18n";
import NotFound from "./pages/NotFound";
import CompanyDashboard from "./pages/company-dashboard";
import Login from "./pages/login";
import ForgotPassword from "./pages/forgot-password";
import ResetPassword from "./pages/reset-password";
import AcceptInvitation from "./pages/accept-invitation";
import SalesPipeline from "./pages/sales-pipeline";
import ContactManagement from "./pages/contact-management";
import LeadManagement from "./pages/lead-management";
import TaskManagement from "./pages/task-management";
import { useAuth } from "./contexts/AuthContext";
import Settings from "./pages/settings";
import AccountSettings from "./pages/AccountSettings";
import AdminDashboard from "./pages/admin-dashboard";
import Notifications from "./pages/notifications";
import ForecastPage from "./pages/forecast";
import ReportsPage from "./pages/reports";
import CalendarPage from "./pages/calendar";
import PipelineView from "./pages/pipeline-view";
import PlanningPage from "./pages/planning";
import CoverageConsole from "./pages/coverage-console";
import SalesDivisions from "./pages/sales-divisions";
import {
  DIVISION_PAGE_ROLES,
  COVERAGE_CONSOLE_ROLES,
  DASHBOARD_ROLES,
  TARGETS_PAGE_ROLES,
} from "./utils/salesDivisionMetrics";
import TargetsPage from "./pages/targets";
import ReassignRecords from "./pages/reassign-records";
import NumbersCheck from "./pages/numbers-check";
import DictionaryPage from "./pages/help";
import SalesMonitor from "./pages/sales-monitor";
import SalesMonitorStage from "./pages/sales-monitor/StagePage";
// Who may open the Sales Monitor: one list, shared with the menu entry.
import { SALES_MONITOR_ROLES } from "./utils/salesMonitor";
// The roles the numbers check is for, imported from the page's own util so the
// route guard and the nav entry cannot drift from each other.
import { NUMBERS_CHECK_ROLES } from "./utils/numbersCheck";
import { REASSIGN_ROLES } from "./services/reassignmentService";

// G7: one crashed page shows a message in its own place instead of blanking
// the whole app, and clears itself as soon as the user moves to another page.
const PageErrorBoundary = ({ children }) => {
  const location = useLocation();
  return (
    <ErrorBoundary variant="page" name="page" resetKey={location.pathname}>
      {children}
    </ErrorBoundary>
  );
};

// Who manages users, and where (see the /user-management route below).
const USER_ADMIN_ROLES = ["admin", "director", "head"];
function UserManagementMoved() {
  const { userProfile } = useAuth();
  const admin = userProfile?.role === "admin";
  return (
    <Navigate
      to={admin ? "/admin-dashboard" : "/company-dashboard"}
      replace
      state={{ notice: admin ? "Users are managed here, on the Admin dashboard." : "Users are managed on the Dashboard, under User Management." }}
    />
  );
}

const Routes = () => {
  return (
    <BrowserRouter>
      <ErrorBoundary>
        <LanguageProvider>
          <AuthProvider>
            <PageAccessProvider>
            <CurrencyProvider>
              <DateRangeProvider>
              <ScrollToTop />
              <NewVersionNotice />
              <ViewOnlyNotice />
              <ErrorBoundary variant="silent" name="SideMenu">
                <SideMenu />
              </ErrorBoundary>
              <PageErrorBoundary>
              <RouterRoutes>
                {/* Public routes */}
                <Route path="/login" element={<Login />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/accept-invitation" element={<AcceptInvitation />} />

                {/* Protected routes - Smart home redirect based on role */}
                <Route
                  path="/"
                  element={
                    <ProtectedRoute>
                      <HomeRedirect />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/company-dashboard"
                  element={
                    // Manager and above. Everything a salesman or a supervisor
                    // worked from here now lives on Insights, which is where
                    // this sends them — with the same one-line notice the
                    // Console uses, because an old bookmark is not a trespass.
                    <ProtectedRoute page="company-dashboard"
                      allowedRoles={DASHBOARD_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <CompanyDashboard />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/targets"
                  element={
                    <ProtectedRoute page="targets"
                      allowedRoles={TARGETS_PAGE_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <TargetsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/sales-pipeline"
                  element={
                    <ProtectedRoute page="sales-pipeline">
                      <SalesPipeline />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/lead-management"
                  element={
                    <ProtectedRoute page="lead-management">
                      <LeadManagement />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/contact-management"
                  element={
                    <ProtectedRoute page="contact-management">
                      <ContactManagement />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/task-management"
                  element={
                    <ProtectedRoute page="task-management">
                      <TaskManagement />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/user-management"
                  element={
                    // RETIRED (22 Dec 2026, G11): the old page offered roles that no
                    // longer exist, created users from the browser (always failed) and
                    // had no role guard. Users are managed on the Admin dashboard
                    // (admin) and Dashboard → User Management (director, head); an old
                    // link lands there with a one-line notice, anyone else is turned away.
                    <ProtectedRoute
                      allowedRoles={USER_ADMIN_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <UserManagementMoved />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/settings"
                  element={
                    <ProtectedRoute>
                      <Settings />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/account-settings"
                  element={
                    <ProtectedRoute>
                      <AccountSettings />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/admin-dashboard"
                  element={
                    <ProtectedRoute requiredRole="admin">
                      <AdminDashboard />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/notifications"
                  element={
                    <ProtectedRoute>
                      <Notifications />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/calendar"
                  element={
                    <ProtectedRoute page="calendar">
                      <CalendarPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/forecast"
                  element={
                    <ProtectedRoute page="forecast">
                      <ForecastPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/reports"
                  element={
                    <ProtectedRoute page="reports">
                      <ReportsPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/pipeline-view"
                  element={
                    <ProtectedRoute>
                      <PipelineView />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/planning"
                  element={
                    <ProtectedRoute page="planning">
                      <PlanningPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/coverage-console"
                  element={
                    // Manager and above (CEO decision 2026-10-07): Insights
                    // answers the same question for a supervisor or a salesman,
                    // narrowed to their own scope. denyNotice sends anyone else
                    // to their landing page with one line of explanation rather
                    // than an Access Denied screen — an old bookmark is not a
                    // trespass. Same constant as the menu entry in Header.jsx.
                    <ProtectedRoute page="coverage-console"
                      allowedRoles={COVERAGE_CONSOLE_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <CoverageConsole />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/insights"
                  element={
                    <ProtectedRoute page="insights" allowedRoles={DIVISION_PAGE_ROLES}>
                      <SalesDivisions />
                    </ProtectedRoute>
                  }
                />
                {/* Sales Monitor (session 34): director, head, admin, manager and
                    supervisor. Salesmen do not get it (CEO, 2026-11-10). */}
                <Route
                  path="/sales-monitor"
                  element={
                    <ProtectedRoute page="sales-monitor"
                      allowedRoles={SALES_MONITOR_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <SalesMonitor />
                    </ProtectedRoute>
                  }
                />
                {/* One page per stage (session 39): target, planned, visits,
                    achieved, exceptions — same roles, same page permission. */}
                <Route
                  path="/sales-monitor/:stage"
                  element={
                    <ProtectedRoute page="sales-monitor"
                      allowedRoles={SALES_MONITOR_ROLES}
                      denyNotice="This page is not enabled for your account."
                    >
                      <SalesMonitorStage />
                    </ProtectedRoute>
                  }
                />
                {/* Admin/director only, enforced HERE as well as by hiding the
                    nav entry: a hidden link is not a permission. */}
                <Route
                  path="/numbers-check"
                  element={
                    <ProtectedRoute page="numbers-check" allowedRoles={NUMBERS_CHECK_ROLES}>
                      <NumbersCheck />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/reassign-records"
                  element={
                    <ProtectedRoute page="reassign-records" allowedRoles={REASSIGN_ROLES} noViewOnly>
                      <ReassignRecords />
                    </ProtectedRoute>
                  }
                />
                {/* Session 47: the Dictionary (the Help menu item). Every role; can be hidden per user like any page. */}
                <Route
                  path="/help"
                  element={
                    <ProtectedRoute page="help">
                      <DictionaryPage />
                    </ProtectedRoute>
                  }
                />
                <Route path="*" element={<NotFound />} />
              </RouterRoutes>
              </PageErrorBoundary>
              <ErrorBoundary variant="silent" name="AIAssistant">
                <AIAssistant />
              </ErrorBoundary>
              {/* Session 40: the next step after a save, for every page. */}
              <ErrorBoundary variant="silent" name="NextStepPanel">
                <NextStepPanel />
              </ErrorBoundary>
              {/* Says so when a sales-returns read failed on this page, so a
                  gross Achieved never passes for a net one. */}
              <ErrorBoundary variant="silent" name="ReturnsReadNotice">
                <ReturnsReadNotice />
              </ErrorBoundary>
              </DateRangeProvider>
            </CurrencyProvider>
            </PageAccessProvider>
          </AuthProvider>
        </LanguageProvider>
      </ErrorBoundary>
    </BrowserRouter>
  );
};

export default Routes;
