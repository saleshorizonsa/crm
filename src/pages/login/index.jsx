import React, { useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";

import LoginForm from "./components/LoginForm";
import MFAVerification from "./components/MFAVerification";
import DailyQuote from "../../components/DailyQuote";
import Icon from "../../components/AppIcon";
import { useAuth } from "../../contexts/AuthContext";
import { useLanguage } from "../../i18n";
import { postLoginPath } from "../../utils/landingPath";
import { loginCopy, riyadhGreeting } from "./loginCopy";

// Login page — navy and gold, digital look. The brand panel shows a data
// network with gold packets moving along its links over a rising trend line;
// it all stands still for anyone who asks the OS for reduced motion.

const NAVY = "#0A1B33";

const PANEL_CSS = `
@keyframes jl-rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
@keyframes jl-flow { to { stroke-dashoffset: -600; } }
@keyframes jl-pulse { 0% { transform: scale(1); opacity: .8; } 100% { transform: scale(3.4); opacity: 0; } }
@keyframes jl-scan { from { transform: translateY(0); } to { transform: translateY(1040px); } }
.jl-flow { animation: jl-flow 4s linear infinite; }
.jl-flow-slow { animation: jl-flow 40s linear infinite; }
.jl-pulse { transform-box: fill-box; transform-origin: center; animation: jl-pulse 3.2s ease-out infinite; }
.jl-scan { animation: jl-scan 9s linear infinite; }
.jl-rise { animation: jl-rise .7s cubic-bezier(.2,.7,.2,1) both; }
.jl-noscroll { scrollbar-width: none; }
.jl-noscroll::-webkit-scrollbar { display: none; }
@media (prefers-reduced-motion: reduce) {
  .jl-flow, .jl-flow-slow, .jl-pulse, .jl-scan, .jl-rise { animation: none !important; }
  .jl-scan { display: none; }
}
`;

// Decorative background for the brand panel: a data network. Nodes are placed
// by a fixed-seed generator (same picture on every load), denser toward the
// bottom end corner so the headline side stays calm. Gold "packets" travel
// along some links and a few gold nodes pulse. aria-hidden: it says nothing.
const NETWORK = (() => {
  let seed = 20261220;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const nodes = [];
  while (nodes.length < 46) {
    const x = rnd() * 800;
    const y = rnd() * 800;
    // keep most nodes toward the right and bottom (the text sits top-left)
    if (x + y < 620 && rnd() > 0.18) continue;
    if (nodes.some((n) => Math.hypot(n.x - x, n.y - y) < 58)) continue;
    nodes.push({ x: Math.round(x), y: Math.round(y) });
  }
  const links = [];
  const seen = new Set();
  nodes.forEach((a, i) => {
    nodes
      .map((b, j) => ({ j, d: Math.hypot(a.x - b.x, a.y - b.y) }))
      .filter((o) => o.j !== i)
      .sort((p, q) => p.d - q.d)
      .slice(0, 3)
      .forEach(({ j, d }) => {
        const key = i < j ? `${i}-${j}` : `${j}-${i}`;
        if (d < 190 && !seen.has(key)) {
          seen.add(key);
          links.push({ a: nodes[i], b: nodes[j] });
        }
      });
  });
  return { nodes, links };
})();

const BrandArt = () => (
  <svg
    aria-hidden="true"
    className="pointer-events-none absolute inset-0 h-full w-full rtl:-scale-x-100"
    preserveAspectRatio="xMaxYMax slice"
    viewBox="0 0 800 800"
  >
    <defs>
      <radialGradient id="jl-glow" cx="80%" cy="78%" r="62%">
        <stop offset="0%" stopColor="#C9A84C" stopOpacity="0.20" />
        <stop offset="45%" stopColor="#1C3A66" stopOpacity="0.40" />
        <stop offset="100%" stopColor={NAVY} stopOpacity="0" />
      </radialGradient>
      <pattern id="jl-grid" width="32" height="32" patternUnits="userSpaceOnUse">
        <path d="M32 0H0V32" fill="none" stroke="#FFFFFF" strokeOpacity="0.035" strokeWidth="1" />
      </pattern>
      <pattern id="jl-dots" width="32" height="32" patternUnits="userSpaceOnUse">
        <circle cx="0" cy="0" r="1.1" fill="#FFFFFF" fillOpacity="0.10" />
      </pattern>
      <linearGradient id="jl-trend" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#C9A84C" stopOpacity="0.20" />
        <stop offset="100%" stopColor="#C9A84C" stopOpacity="0" />
      </linearGradient>
      <linearGradient id="jl-calm" x1="0" y1="0" x2="1" y2="0.35">
        <stop offset="0%" stopColor={NAVY} stopOpacity="0.92" />
        <stop offset="40%" stopColor={NAVY} stopOpacity="0.7" />
        <stop offset="72%" stopColor={NAVY} stopOpacity="0" />
      </linearGradient>
      <linearGradient id="jl-scan" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#E6C77A" stopOpacity="0" />
        <stop offset="50%" stopColor="#E6C77A" stopOpacity="0.07" />
        <stop offset="100%" stopColor="#E6C77A" stopOpacity="0" />
      </linearGradient>
    </defs>

    <rect width="800" height="800" fill="url(#jl-grid)" />
    <rect width="800" height="800" fill="url(#jl-dots)" />
    <rect width="800" height="800" fill="url(#jl-glow)" />

    {/* a rising sales trend along the bottom */}
    <path
      d="M0 760 L90 742 L170 750 L250 716 L330 724 L410 684 L490 690 L570 640 L650 652 L730 598 L800 560 L800 800 L0 800 Z"
      fill="url(#jl-trend)"
    />
    <path
      className="jl-flow-slow"
      d="M0 760 L90 742 L170 750 L250 716 L330 724 L410 684 L490 690 L570 640 L650 652 L730 598 L800 560"
      fill="none"
      stroke="#C9A84C"
      strokeOpacity="0.55"
      strokeWidth="1.5"
      strokeDasharray="5 7"
    />

    {/* network links, with gold packets travelling along every third one */}
    <g fill="none">
      {NETWORK.links.map(({ a, b }, i) => (
        <line key={`l${i}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#FFFFFF" strokeOpacity="0.09" strokeWidth="1" />
      ))}
      {NETWORK.links.map(({ a, b }, i) =>
        i % 3 === 0 ? (
          <line
            key={`p${i}`}
            className="jl-flow"
            x1={a.x}
            y1={a.y}
            x2={b.x}
            y2={b.y}
            stroke="#E6C77A"
            strokeOpacity="0.85"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeDasharray="10 590"
            style={{ animationDuration: `${(3 + (i % 5) * 0.9).toFixed(1)}s`, animationDelay: `${-(i % 7)}s` }}
          />
        ) : null
      )}
    </g>

    {/* nodes; every seventh is a gold hub with a pulse */}
    {NETWORK.nodes.map((n, i) =>
      i % 7 === 0 ? (
        <g key={`n${i}`}>
          <circle className="jl-pulse" cx={n.x} cy={n.y} r="5" fill="none" stroke="#E6C77A" strokeOpacity="0.7" style={{ animationDelay: `${-(i % 4) * 0.8}s` }} />
          <circle cx={n.x} cy={n.y} r="3.6" fill="#E6C77A" />
          <circle cx={n.x} cy={n.y} r="9" fill="#E6C77A" fillOpacity="0.12" />
        </g>
      ) : (
        <circle key={`n${i}`} cx={n.x} cy={n.y} r={i % 2 ? 2 : 2.6} fill="#FFFFFF" fillOpacity={i % 2 ? 0.35 : 0.55} />
      )
    )}

    {/* calm the side where the headline sits */}
    <rect width="800" height="800" fill="url(#jl-calm)" />

    {/* a soft scan line moving down the panel */}
    <rect className="jl-scan" x="0" y="-120" width="800" height="120" fill="url(#jl-scan)" />
  </svg>
);

// JASCO wordmark: a gold rhombus monogram beside the name.
const Wordmark = ({ copy }) => (
  <div className="flex items-center gap-3">
    <div className="relative grid h-11 w-11 place-items-center">
      <div className="absolute inset-0 rotate-45 rounded-[10px] bg-gradient-to-br from-[#E6C77A] to-[#B8923A] shadow-lg shadow-black/30" />
      <span className="relative text-lg font-bold text-[#0A1B33]" style={{ fontFamily: "Inter, sans-serif" }}>
        J
      </span>
    </div>
    <div className="leading-tight">
      <div className="text-[15px] font-semibold tracking-wide text-white">{copy.brand}</div>
      <div className="text-[11px] uppercase tracking-[0.22em] text-[#C9A84C]">{copy.product}</div>
    </div>
  </div>
);

const Login = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { signIn, user, userProfile, loading } = useAuth();
  const { language, setLanguage, isRTL } = useLanguage();
  const copy = loginCopy(language);
  const { greeting, date } = riyadhGreeting(copy);

  const [currentStep, setCurrentStep] = useState("login");
  const [isLoading, setIsLoading] = useState(false);
  const [loginData, setLoginData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (user && !loading && userProfile) {
      // A DEEP LINK WINS over the default landing page: ProtectedRoute parks
      // the attempted location in state.from when it bounces a signed-out user
      // here, so a notification link or a refreshed page reopens itself.
      //
      // postLoginPath holds the rule — including which paths do NOT count as a
      // deep link ("/" and "/company-dashboard", the two front doors a browser
      // arrives at on its own). Nothing checks whether their role may open the
      // remembered path: if it cannot, they get the same answer they would have
      // got clicking the link while signed in, which is the honest one.
      navigate(postLoginPath({ from: location.state?.from, role: userProfile.role }), {
        replace: true,
      });
    }
  }, [user, userProfile, loading, navigate, location.state]);

  const handleLogin = async (formData) => {
    setIsLoading(true);
    setError("");

    try {
      const { error } = await signIn(formData.email, formData.password);

      if (error) {
        setError(error.message || "Authentication failed");
        return;
      }

      setLoginData(formData);

      if (formData.company) {
        localStorage.setItem("selectedCompany", formData.company);
      }
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setIsLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: NAVY }}>
        <Icon name="LoaderCircle" size={28} className="animate-spin text-[#C9A84C]" />
      </div>
    );
  }

  const languageSwitch = (
    <button
      type="button"
      onClick={() => setLanguage(isRTL ? "en" : "ar")}
      aria-label={copy.switchLabel}
      lang={isRTL ? "en" : "ar"}
      className="inline-flex h-9 items-center gap-2 rounded-full border px-3.5 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A84C] border-white/20 bg-white/10 text-white hover:bg-white/15 lg:border-slate-200 lg:bg-white lg:text-slate-700 lg:shadow-sm lg:hover:border-[#C9A84C] lg:hover:text-[#0E2A4F]"
    >
      <Icon name="Languages" size={16} className="text-[#C9A84C]" />
      <span className={isRTL ? "" : "font-arabic"}>{copy.switchTo}</span>
    </button>
  );

  return (
    <div className="relative min-h-screen bg-[#F5F3EE] lg:grid lg:h-screen lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:overflow-hidden">
      <style>{PANEL_CSS}</style>

      {/* Language switch on phones — top end corner, over the navy band (desktop has its own in the form column) */}
      <div className="absolute top-5 end-5 z-20 lg:hidden">{languageSwitch}</div>

      {/* BRAND PANEL */}
      <aside className="relative overflow-hidden text-white lg:h-screen" style={{ background: NAVY }}>
        <BrandArt />
        <div className="relative z-10 flex flex-col px-6 pt-6 pb-28 sm:px-10 jl-noscroll lg:h-full lg:overflow-y-auto lg:px-14 lg:py-10 xl:px-20 [@media(max-height:719px)]:lg:py-7">
          <Wordmark copy={copy} />

          <div className="mt-10 lg:my-auto lg:py-6 max-w-xl">
            <p className="jl-rise text-[12px] uppercase tracking-[0.2em] text-[#C9A84C]" style={{ animationDelay: "60ms" }}>
              {greeting} <span className="text-white/35">·</span>{" "}
              <span className="text-white/60 normal-case tracking-normal">{date}</span>
            </p>
            <h2
              className="jl-rise mt-4 text-[30px] font-semibold leading-[1.15] tracking-tight sm:text-4xl lg:text-[40px] lg:leading-[1.1] xl:text-[46px]"
              style={{ animationDelay: "140ms" }}
            >
              {copy.headline[0]}
              <br />
              <span className="bg-gradient-to-r from-[#E6C77A] via-[#D4B062] to-[#B8923A] bg-clip-text text-transparent">
                {copy.headline[1]}
              </span>
            </h2>
            <p className="jl-rise mt-4 text-[15px] text-white/60" style={{ animationDelay: "220ms" }}>
              {copy.eyebrow}
            </p>

            {/* Highlights — desktop only, so phones reach the form quickly */}
            <ul className="hidden lg:grid mt-8 gap-2.5 [@media(max-height:659px)]:lg:hidden">
              {copy.highlights.map((h, i) => (
                <li
                  key={h.title}
                  className="jl-rise group flex items-start gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.035] px-4 py-3 backdrop-blur-sm transition-colors hover:border-[#C9A84C]/40 hover:bg-white/[0.06]"
                  style={{ animationDelay: `${320 + i * 90}ms` }}
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#C9A84C]/15 text-[#E6C77A] ring-1 ring-[#C9A84C]/30">
                    <Icon name={h.icon} size={19} />
                  </span>
                  <span>
                    <span className="block text-[15px] font-semibold text-white">{h.title}</span>
                    <span className="mt-0.5 block text-sm text-white/55">{h.text}</span>
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Bottom: daily quote (English only; hidden on short screens so the page never scrolls) */}
          <div className="hidden lg:block [@media(max-height:719px)]:lg:hidden">
            {!isRTL && <DailyQuote />}
          </div>
        </div>
      </aside>

      {/* SIGN-IN SIDE */}
      <main className="relative z-10 -mt-20 flex flex-col px-4 pb-8 sm:px-8 lg:mt-0 lg:h-screen lg:overflow-y-auto lg:px-12 lg:py-6 jl-noscroll [@media(max-height:719px)]:lg:py-4">
        {/* Desktop language switch: its own row, so it never sits on the card */}
        <div className="hidden lg:flex shrink-0 justify-end">{languageSwitch}</div>
        <div className="my-auto w-full lg:py-4">
          <div className="jl-rise relative mx-auto w-full max-w-[440px] overflow-hidden rounded-3xl bg-white p-7 shadow-[0_30px_80px_-30px_rgba(10,27,51,0.45)] ring-1 ring-slate-900/5 sm:p-10 [@media(max-height:719px)]:lg:px-10 [@media(max-height:719px)]:lg:py-7">
            <div aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-[#B8923A] via-[#E6C77A] to-[#B8923A]" />

            {currentStep === "login" ? (
              <div className="space-y-7">
                <div>
                  <h1 className="text-[26px] font-semibold tracking-tight text-[#0A1B33]">{copy.welcome}</h1>
                  <p className="mt-1.5 text-[15px] text-slate-500">{copy.subtitle}</p>
                </div>

                {error && (
                  <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                    {error}
                  </div>
                )}

                <LoginForm onLogin={handleLogin} isLoading={isLoading} />
              </div>
            ) : (
              <MFAVerification />
            )}
          </div>

          <div className="mx-auto mt-6 [@media(max-height:719px)]:lg:mt-4 flex max-w-[440px] flex-col items-center gap-2 text-center text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <Icon name="ShieldCheck" size={14} className="text-[#B8923A]" />
              {copy.staffOnly}
            </span>
            <span className="text-slate-400">
              © {new Date().getFullYear()} {copy.rights}
            </span>
          </div>
        </div>
      </main>
    </div>
  );
};

export default Login;
