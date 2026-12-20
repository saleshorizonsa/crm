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

// Login page — navy and gold. The brand panel's line art is a pipe
// cross-section (rings), a nod to the PVC and steel the group makes; it drifts
// slowly and stands still for anyone who asks the OS for reduced motion.

const NAVY = "#0A1B33";

const PANEL_CSS = `
@keyframes jl-spin { to { transform: rotate(360deg); } }
@keyframes jl-rise { from { opacity: 0; transform: translateY(14px); } to { opacity: 1; transform: none; } }
@keyframes jl-dash { to { stroke-dashoffset: -400; } }
.jl-rings { transform-origin: 620px 620px; animation: jl-spin 240s linear infinite; }
.jl-dash { animation: jl-dash 30s linear infinite; }
.jl-rise { animation: jl-rise .7s cubic-bezier(.2,.7,.2,1) both; }
@media (prefers-reduced-motion: reduce) {
  .jl-rings, .jl-dash, .jl-rise { animation: none !important; }
}
`;

// Decorative background for the brand panel. aria-hidden: it says nothing.
const BrandArt = () => (
  <svg
    aria-hidden="true"
    className="pointer-events-none absolute inset-0 h-full w-full rtl:-scale-x-100"
    preserveAspectRatio="xMaxYMax slice"
    viewBox="0 0 800 800"
  >
    <defs>
      <radialGradient id="jl-glow" cx="78%" cy="80%" r="60%">
        <stop offset="0%" stopColor="#C9A84C" stopOpacity="0.22" />
        <stop offset="45%" stopColor="#1C3A66" stopOpacity="0.35" />
        <stop offset="100%" stopColor={NAVY} stopOpacity="0" />
      </radialGradient>
      <pattern id="jl-grid" width="40" height="40" patternUnits="userSpaceOnUse">
        <path d="M40 0H0V40" fill="none" stroke="#FFFFFF" strokeOpacity="0.035" strokeWidth="1" />
      </pattern>
      <linearGradient id="jl-gold" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#E6C77A" />
        <stop offset="100%" stopColor="#B8923A" />
      </linearGradient>
    </defs>
    <rect width="800" height="800" fill="url(#jl-grid)" />
    <rect width="800" height="800" fill="url(#jl-glow)" />
    <g className="jl-rings" fill="none">
      {[90, 150, 205, 255, 300, 340, 375, 405, 430].map((r, i) => (
        <circle
          key={r}
          cx="620"
          cy="620"
          r={r}
          stroke={i % 3 === 0 ? "url(#jl-gold)" : "#FFFFFF"}
          strokeOpacity={i % 3 === 0 ? 0.55 - i * 0.04 : 0.07}
          strokeWidth={i % 3 === 0 ? 1.4 : 1}
          strokeDasharray={i % 3 === 1 ? "2 10" : undefined}
        />
      ))}
      <circle
        className="jl-dash"
        cx="620"
        cy="620"
        r="480"
        stroke="url(#jl-gold)"
        strokeOpacity="0.35"
        strokeWidth="1.2"
        strokeDasharray="120 280"
      />
    </g>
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
    <div className="relative min-h-screen bg-[#F5F3EE] lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <style>{PANEL_CSS}</style>

      {/* Language switch — top end corner (over navy on phones, over the form side on desktop) */}
      <div className="absolute top-5 end-5 z-20 lg:top-7 lg:end-8">{languageSwitch}</div>

      {/* BRAND PANEL */}
      <aside className="relative overflow-hidden text-white" style={{ background: NAVY }}>
        <BrandArt />
        <div className="relative z-10 flex flex-col px-6 pt-6 pb-28 sm:px-10 lg:min-h-screen lg:px-14 lg:py-12 xl:px-20">
          <Wordmark copy={copy} />

          <div className="mt-10 lg:my-auto lg:py-12 max-w-xl">
            <p className="jl-rise text-[12px] uppercase tracking-[0.2em] text-[#C9A84C]" style={{ animationDelay: "60ms" }}>
              {greeting} <span className="text-white/35">·</span>{" "}
              <span className="text-white/60 normal-case tracking-normal">{date}</span>
            </p>
            <h2
              className="jl-rise mt-4 text-[30px] font-semibold leading-[1.15] tracking-tight sm:text-4xl lg:text-[46px] lg:leading-[1.1]"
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
            <ul className="hidden lg:grid mt-10 gap-3">
              {copy.highlights.map((h, i) => (
                <li
                  key={h.title}
                  className="jl-rise group flex items-start gap-4 rounded-2xl border border-white/[0.08] bg-white/[0.035] p-4 backdrop-blur-sm transition-colors hover:border-[#C9A84C]/40 hover:bg-white/[0.06]"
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

          {/* Bottom: daily quote (English) and the divisions */}
          <div className="hidden lg:flex flex-col gap-8">
            {!isRTL && <DailyQuote />}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] uppercase tracking-[0.25em] text-white/40" dir="ltr">
              {copy.divisions.map((d, i) => (
                <React.Fragment key={d}>
                  {i > 0 && <span className="h-1 w-1 rounded-full bg-[#C9A84C]/60" />}
                  <span>{d}</span>
                </React.Fragment>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* SIGN-IN SIDE */}
      <main className="relative z-10 -mt-20 flex flex-col px-4 pb-8 sm:px-8 lg:mt-0 lg:min-h-screen lg:px-12 lg:py-10">
        <div className="my-auto w-full pt-0 lg:pt-12">
          <div className="jl-rise relative mx-auto w-full max-w-[440px] overflow-hidden rounded-3xl bg-white p-7 shadow-[0_30px_80px_-30px_rgba(10,27,51,0.45)] ring-1 ring-slate-900/5 sm:p-10">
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

          <div className="mx-auto mt-6 flex max-w-[440px] flex-col items-center gap-2 text-center text-xs text-slate-500">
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
