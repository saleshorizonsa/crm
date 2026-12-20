import React, { useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../../../components/AppIcon";
import { useAuth } from "../../../contexts/AuthContext";
import { useLanguage } from "../../../i18n";
import { loginCopy } from "../loginCopy";

// The sign-in form. Behaviour is unchanged from before the redesign: the same
// validation, the same signIn call and messages, the same Remember me state
// (kept but not read by anything) and the same Forgot password link. Only the
// look changed, the words now follow the language switch, and the show-password
// eye uses real icon names (it showed a "?" before).

const fieldBase =
  "peer block w-full h-12 rounded-xl border bg-white ps-11 pe-4 text-[15px] text-slate-900 " +
  "placeholder:text-slate-400 transition-[border-color,box-shadow] duration-200 " +
  "focus:outline-none focus:ring-4";
const fieldOk = "border-slate-200 hover:border-slate-300 focus:border-[#B8923A] focus:ring-[#C9A84C]/20";
const fieldBad = "border-red-300 focus:border-red-400 focus:ring-red-100";

const LoginForm = () => {
  const { signIn } = useAuth();
  const { language } = useLanguage();
  const copy = loginCopy(language);

  const [formData, setFormData] = useState({
    email: "",
    password: "",
    rememberMe: false,
  });
  const [errors, setErrors] = useState({});
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [authError, setAuthError] = useState("");

  const validateForm = () => {
    const newErrors = {};

    if (!formData.email) {
      newErrors.email = "emailRequired";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
      newErrors.email = "emailInvalid";
    }

    if (!formData.password) {
      newErrors.password = "passwordRequired";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setAuthError("");

    if (validateForm()) {
      setIsLoading(true);
      try {
        const { error } = await signIn(formData.email, formData.password);

        if (error) {
          setAuthError("invalidCredentials");
          return;
        }
        // The login page redirects once the auth context has the user profile.
      } catch {
        setAuthError("unexpected");
      } finally {
        setIsLoading(false);
      }
    }
  };

  const handleChange = (e) => {
    const { name, value, checked } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: name === "rememberMe" ? checked : value,
    }));
    // Clear error when user starts typing
    if (errors[name]) {
      setErrors((prev) => ({ ...prev, [name]: "" }));
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {authError && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <Icon name="CircleAlert" size={18} className="mt-0.5 shrink-0" />
          <span>{copy[authError]}</span>
        </div>
      )}

      {/* Email */}
      <div>
        <label htmlFor="login-email" className="mb-2 block text-sm font-medium text-slate-700">
          {copy.email}
        </label>
        <div className="relative">
          <Icon
            name="Mail"
            size={18}
            className={`pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 ${
              errors.email ? "text-red-400" : "text-slate-400"
            }`}
          />
          <input
            id="login-email"
            type="email"
            name="email"
            autoComplete="username"
            placeholder={copy.emailPlaceholder}
            value={formData.email}
            onChange={handleChange}
            required
            aria-invalid={!!errors.email}
            className={`${fieldBase} ${errors.email ? fieldBad : fieldOk}`}
          />
        </div>
        {errors.email && <p className="mt-1.5 text-sm text-red-600">{copy[errors.email]}</p>}
      </div>

      {/* Password */}
      <div>
        <label htmlFor="login-password" className="mb-2 block text-sm font-medium text-slate-700">
          {copy.password}
        </label>
        <div className="relative">
          <Icon
            name="LockKeyhole"
            size={18}
            className={`pointer-events-none absolute start-4 top-1/2 -translate-y-1/2 ${
              errors.password ? "text-red-400" : "text-slate-400"
            }`}
          />
          <input
            id="login-password"
            type={showPassword ? "text" : "password"}
            name="password"
            autoComplete="current-password"
            placeholder={copy.passwordPlaceholder}
            value={formData.password}
            onChange={handleChange}
            required
            aria-invalid={!!errors.password}
            className={`${fieldBase} ${errors.password ? fieldBad : fieldOk} pe-12`}
          />
          <button
            type="button"
            onClick={() => setShowPassword(!showPassword)}
            aria-label={showPassword ? copy.hidePassword : copy.showPassword}
            title={showPassword ? copy.hidePassword : copy.showPassword}
            className="absolute end-2 top-1/2 -translate-y-1/2 rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#C9A84C]"
          >
            <Icon name={showPassword ? "EyeOff" : "Eye"} size={18} />
          </button>
        </div>
        {errors.password && <p className="mt-1.5 text-sm text-red-600">{copy[errors.password]}</p>}
      </div>

      <div className="flex items-center justify-between gap-4 pt-1">
        <label htmlFor="rememberMe" className="inline-flex cursor-pointer select-none items-center gap-2.5 text-sm text-slate-600">
          <input
            id="rememberMe"
            name="rememberMe"
            type="checkbox"
            checked={formData.rememberMe}
            onChange={handleChange}
            className="h-4 w-4 rounded border-slate-300 accent-[#0E2A4F] focus:ring-[#C9A84C]"
          />
          {copy.rememberMe}
        </label>

        <Link
          to="/forgot-password"
          className="text-sm font-medium text-[#0E2A4F] underline-offset-4 hover:text-[#B8923A] hover:underline"
        >
          {copy.forgotPassword}
        </Link>
      </div>

      <button
        type="submit"
        disabled={isLoading}
        className="group relative mt-2 flex h-12 w-full items-center justify-center gap-2 overflow-hidden rounded-xl bg-[#0E2A4F] text-[15px] font-semibold text-white shadow-lg shadow-[#0E2A4F]/20 transition-all duration-200 hover:bg-[#0A2140] hover:shadow-xl hover:shadow-[#0E2A4F]/25 focus:outline-none focus-visible:ring-4 focus-visible:ring-[#C9A84C]/40 disabled:cursor-not-allowed disabled:opacity-80"
      >
        {/* gold sheen that sweeps across on hover */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 -left-1/2 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-[#E6C77A]/25 to-transparent transition-transform duration-700 group-hover:translate-x-[400%]"
        />
        {isLoading ? (
          <Icon name="LoaderCircle" size={18} className="animate-spin" />
        ) : null}
        <span>{copy.signIn}</span>
        {!isLoading && (
          <Icon
            name="ArrowRight"
            size={18}
            className="text-[#E6C77A] transition-transform duration-200 group-hover:translate-x-1 rtl:rotate-180 rtl:group-hover:-translate-x-1"
          />
        )}
      </button>
    </form>
  );
};

export default LoginForm;
