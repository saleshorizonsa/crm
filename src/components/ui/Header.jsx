import React, { useState, useRef, useEffect } from "react";
import Icon from "../AppIcon";
import Button from "./Button";
import { useAuth } from "contexts/AuthContext";
import { notificationService } from "services/supabaseService";
import CompanySwitcher from "../CompanySwitcher";
import { capitalize } from "utils/helper";
import { useLanguage } from "../../i18n";
import { useLocation, useNavigate } from "react-router-dom";
// The menu itself is components/ui/SideMenu, mounted once in Routes.jsx. This
// bar names the current page from the same list.
import { usePageAccess } from "contexts/PageAccessContext";
import { isCurrent, menuGroups, MENU_TOGGLE } from "utils/menu";

const Header = ({
  isCollapsed = false,
  onToggleSidebar,
  onCompanyChange,
}) => {
  const { user, userProfile, company, signOut } = useAuth();
  const { t, language, setLanguage, isRTL } = useLanguage();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const access = usePageAccess();
  const [isUserMenuOpen, setIsUserMenuOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const userMenuRef = useRef(null);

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

  const pageName = menuGroups({
    role: userProfile?.role,
    isReadOnly: !!userProfile?.is_read_only,
    t,
    canSeePath: access.canSeePath,
  }).flatMap((g) => g.items).find((i) => isCurrent(i.path, pathname))?.label
    || (pathname === "/account-settings" ? t("nav.accountSettings") : "");

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (
        userMenuRef?.current &&
        !userMenuRef?.current?.contains(event?.target)
      ) {
        setIsUserMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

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
  return (
    <>
      <header className="print:hidden sticky top-0 z-100 w-full border-b border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex h-16 items-center px-4 lg:px-6">
          {/* Mobile Menu Toggle */}
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden mr-2"
            data-drawer-toggle
            aria-label={t("nav.mainMenu")}
            onClick={() => window.dispatchEvent(new Event(MENU_TOGGLE))}
          >
            <Icon name="Menu" size={20} />
          </Button>

          {/* Logo — the home link, on a phone (the side menu has it otherwise). Goes to "/" rather than "/insights" so
              HomeRedirect decides per role from utils/landingPath.js: Insights
              for everyone who can open it, /pipeline-view for a viewer. Hard-
              wiring /insights here would send a viewer to an Access Denied. */}
          <button
            type="button"
            onClick={() => navigate("/")}
            title="Home"
            aria-label="Home"
            className="lg:hidden flex items-center gap-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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

          <p data-testid="page-name" className="hidden lg:block text-lg font-semibold text-foreground truncate">{pageName}</p>

          {userProfile?.is_read_only && (
            <span data-testid="view-only-label" title={viewOnlyLabel}
              className="flex items-center gap-1 px-2 py-1 mx-2 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-xs font-medium whitespace-nowrap">
              <Icon name="Eye" size={13} />
              <span className="hidden sm:inline">{viewOnlyLabel}</span>
            </span>
          )}

          <div className="flex-1" />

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
    </>
  );
};

export default Header;
