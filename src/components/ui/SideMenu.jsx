import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import Icon from "../AppIcon";
import { useAuth } from "contexts/AuthContext";
import { usePageAccess } from "contexts/PageAccessContext";
import { useLanguage } from "../../i18n";
import { hasMenu, isCurrent, menuGroups, menuMode, MENU_KEY, MENU_TOGGLE } from "utils/menu";

const WIDE = "(min-width: 1280px)";
const readSaved = () => {
  try { return localStorage.getItem(MENU_KEY); } catch { return null; }
};

const FOCUS = "focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E6C77A]";

function Brand({ slim, company, onGo, homeLabel }) {
  return (
    // "/" and not "/insights": HomeRedirect picks the landing page per role.
    <Link to="/" onClick={onGo} title={homeLabel} aria-label={homeLabel}
      className={`flex items-center gap-3 min-w-0 rounded-lg ${FOCUS}`}>
      <span className="w-9 h-9 flex-shrink-0 rounded-lg overflow-hidden bg-white flex items-center justify-center">
        {company?.logo_url
          ? <img src={company.logo_url} alt="" className="w-full h-full object-contain p-0.5" />
          : <Icon name="Building2" size={20} color="#0A1B33" />}
      </span>
      {!slim && (
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-white truncate">{company?.name || "JASCO CRM"}</span>
          <span className="block text-[11px] text-[#8FA3BD]">JASCO CRM</span>
        </span>
      )}
    </Link>
  );
}

function Groups({ groups, pathname, slim, onGo, onTip }) {
  return groups.map((g, n) => (
    <div key={g.key} className={n ? "mt-3" : ""}>
      {slim
        ? n > 0 && <div className="mx-2 mb-3 border-t border-white/10" />
        : <p className="px-3 mb-1 text-[11px] font-medium text-[#8FA3BD]">{g.label}</p>}
      <ul className="space-y-0.5 list-none p-0">
        {g.items.map((item) => {
          const on = isCurrent(item.path, pathname);
          return (
            <li key={item.path}>
              <Link to={item.path} onClick={onGo}
                aria-current={on ? "page" : undefined}
                aria-label={slim ? item.label : undefined}
                onMouseEnter={slim ? (e) => onTip(e, item.label) : undefined}
                onMouseLeave={slim ? () => onTip(null) : undefined}
                onFocus={slim ? (e) => onTip(e, item.label) : undefined}
                onBlur={slim ? () => onTip(null) : undefined}
                className={`relative flex items-center gap-3 h-8 rounded-md text-sm transition-colors ${FOCUS} ${slim ? "justify-center" : "px-3"} ${
                  on ? "bg-white/10 text-white font-medium" : "text-[#C3CFDF] hover:bg-white/5 hover:text-white"}`}>
                {on && <span aria-hidden="true" className="absolute top-1.5 bottom-1.5 w-[3px] rounded-full bg-[#E6C77A]" style={{ insetInlineStart: 0 }} />}
                <Icon name={item.icon} size={17} className="flex-shrink-0" color={on ? "#E6C77A" : "currentColor"} />
                {!slim && <span className="truncate">{item.label}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  ));
}

/**
 * The app's menu: a navy bar at the side (right in Arabic), and a drawer on a
 * phone. Mounted once in Routes.jsx, so it stays in place while pages change.
 * The page makes room for it through html[data-side-menu] (styles/index.css).
 */
export default function SideMenu() {
  const { user, userProfile, company } = useAuth();
  const { t, language, isRTL } = useLanguage();
  const access = usePageAccess();
  const { pathname } = useLocation();
  const [saved, setSaved] = useState(readSaved);
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE)?.matches ?? true);
  const [drawer, setDrawer] = useState(false);
  const [tip, setTip] = useState(null);
  const closeRef = useRef(null);

  const shown = !!user && !!userProfile && hasMenu(pathname);
  const mode = menuMode(saved, wide);
  const slim = mode === "slim";

  const groups = useMemo(
    () => menuGroups({ role: userProfile?.role, isReadOnly: !!userProfile?.is_read_only, t, canSeePath: access.canSeePath }),
    // t is a new function on every render; the language is what changes its words.
    [userProfile?.role, userProfile?.is_read_only, language, access.canSeePath] // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    const mq = window.matchMedia?.(WIDE);
    if (!mq) return undefined;
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  useLayoutEffect(() => {
    const el = document.documentElement;
    if (shown) el.setAttribute("data-side-menu", mode);
    else el.removeAttribute("data-side-menu");
    return () => el.removeAttribute("data-side-menu");
  }, [shown, mode]);

  // The phone's menu button lives in the page's top bar.
  useEffect(() => {
    const on = () => setDrawer((v) => !v);
    window.addEventListener(MENU_TOGGLE, on);
    return () => window.removeEventListener(MENU_TOGGLE, on);
  }, []);
  useEffect(() => { setDrawer(false); setTip(null); }, [pathname]);
  useEffect(() => {
    if (!drawer) return undefined;
    closeRef.current?.focus();
    const on = (e) => { if (e.key === "Escape") setDrawer(false); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [drawer]);

  const toggle = () => {
    const next = slim ? "open" : "slim";
    try { localStorage.setItem(MENU_KEY, next); } catch { /* kept for this visit only */ }
    setTip(null);
    setSaved(next);
  };
  const showTip = useCallback((e, label) => {
    if (!e) { setTip(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2 });
  }, []);

  if (!shown) return null;
  const side = isRTL ? "right" : "left";
  const toggleLabel = t(slim ? "nav.openMenu" : "nav.closeMenu");
  const pointsLeft = slim === isRTL;

  return (
    <>
      <aside data-testid="side-menu" data-mode={mode}
        className="hidden lg:flex print:hidden fixed top-0 bottom-0 z-30 flex-col bg-[#0A1B33]"
        style={{ [side]: 0, width: "var(--side-w)" }}>
        <div className={`flex-shrink-0 flex items-center ${slim ? "flex-col gap-2 pt-3.5 pb-2" : "h-16 justify-between gap-2 px-3"}`}>
          <Brand slim={slim} company={company} homeLabel={t("nav.home")} />
          <button type="button" onClick={toggle} title={toggleLabel} aria-label={toggleLabel} aria-expanded={!slim}
            data-testid="side-menu-toggle"
            className={`w-7 h-7 flex-shrink-0 rounded-md flex items-center justify-center text-[#8FA3BD] hover:bg-white/10 hover:text-white transition-colors ${FOCUS}`}>
            <Icon name={pointsLeft ? "ChevronsLeft" : "ChevronsRight"} size={17} />
          </button>
        </div>
        <nav aria-label={t("nav.mainMenu")} onScroll={() => setTip(null)}
          className="side-menu-scroll flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2.5 pt-2 pb-16">
          <Groups groups={groups} pathname={pathname} slim={slim} onTip={showTip} />
        </nav>
      </aside>

      {slim && tip && (
        <div role="tooltip" className="hidden lg:block fixed z-[60] -translate-y-1/2 pointer-events-none rounded-md bg-gray-900 text-white text-xs font-medium px-2.5 py-1.5 shadow-lg whitespace-nowrap"
          style={{ top: tip.top, [side]: "calc(var(--side-w) + 8px)" }}>
          {tip.label}
        </div>
      )}

      {drawer && (
        <div className="lg:hidden fixed inset-0 z-300" data-testid="menu-drawer">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} aria-hidden="true" />
          <div role="dialog" aria-modal="true" aria-label={t("nav.mainMenu")}
            className="absolute top-0 bottom-0 w-72 max-w-[85vw] flex flex-col bg-[#0A1B33] shadow-2xl animate-fade-in" style={{ [side]: 0 }}>
            <div className="h-16 flex-shrink-0 flex items-center justify-between gap-2 px-3">
              <Brand company={company} homeLabel={t("nav.home")} onGo={() => setDrawer(false)} />
              <button type="button" ref={closeRef} onClick={() => setDrawer(false)} aria-label={t("common.close")}
                className={`w-10 h-10 flex-shrink-0 rounded-md flex items-center justify-center text-[#C3CFDF] hover:bg-white/10 ${FOCUS}`}>
                <Icon name="X" size={20} />
              </button>
            </div>
            <nav aria-label={t("nav.mainMenu")} className="side-menu-scroll menu-drawer-list flex-1 min-h-0 overflow-y-auto px-2.5 pt-2 pb-16">
              <Groups groups={groups} pathname={pathname} onGo={() => setDrawer(false)} />
            </nav>
          </div>
        </div>
      )}
    </>
  );
}
