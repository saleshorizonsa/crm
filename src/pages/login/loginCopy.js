// Words on the login page, in both languages. Kept here rather than in
// i18n/translations.js because nothing else in the app shows them.
const LOGIN_COPY = {
  en: {
    brand: "JASCO Group",
    product: "Sales CRM",
    eyebrow: "The sales platform of JASCO Group",
    headline: ["Every customer, plan and deal", "in one view."],
    highlights: [
      { icon: "Funnel", title: "Funnel", text: "Follow every deal from the first visit to the order." },
      { icon: "TrendingUp", title: "Forecast", text: "See what each customer is likely to buy next." },
      { icon: "Activity", title: "Monitor", text: "Know who planned, visited and followed up." },
    ],
    divisions: ["PVC", "Steels", "IMDADAT", "JAECO"],
    greeting: { morning: "Good morning", afternoon: "Good afternoon", evening: "Good evening" },
    welcome: "Welcome back",
    subtitle: "Sign in to continue to your workspace.",
    email: "Email address",
    emailPlaceholder: "name@company.com",
    password: "Password",
    passwordPlaceholder: "Enter your password",
    showPassword: "Show password",
    hidePassword: "Hide password",
    rememberMe: "Remember me",
    forgotPassword: "Forgot password?",
    signIn: "Sign In",
    emailRequired: "Email is required",
    emailInvalid: "Please enter a valid email address",
    passwordRequired: "Password is required",
    invalidCredentials: "Invalid login credentials. Please try again.",
    unexpected: "An unexpected error occurred. Please try again.",
    staffOnly: "Secure access for JASCO staff only",
    rights: "JASCO Group",
    switchTo: "العربية",
    switchLabel: "التبديل إلى العربية",
    locale: "en-GB",
  },
  ar: {
    brand: "مجموعة جاسكو",
    product: "نظام المبيعات",
    eyebrow: "منصة المبيعات لمجموعة جاسكو",
    headline: ["كل عميل وكل خطة وكل صفقة", "في مكان واحد."],
    highlights: [
      { icon: "Funnel", title: "قمع المبيعات", text: "تابع كل صفقة من أول زيارة حتى الطلب." },
      { icon: "TrendingUp", title: "التوقعات", text: "اعرف ما يُتوقع أن يشتريه كل عميل لاحقاً." },
      { icon: "Activity", title: "المتابعة", text: "اعرف من خطط ومن زار ومن تابع." },
    ],
    divisions: ["PVC", "Steels", "IMDADAT", "JAECO"],
    greeting: { morning: "صباح الخير", afternoon: "مساء الخير", evening: "مساء الخير" },
    welcome: "مرحباً بعودتك",
    subtitle: "سجّل الدخول للمتابعة إلى مساحة عملك.",
    email: "البريد الإلكتروني",
    emailPlaceholder: "name@company.com",
    password: "كلمة المرور",
    passwordPlaceholder: "أدخل كلمة المرور",
    showPassword: "إظهار كلمة المرور",
    hidePassword: "إخفاء كلمة المرور",
    rememberMe: "تذكرني",
    forgotPassword: "نسيت كلمة المرور؟",
    signIn: "تسجيل الدخول",
    emailRequired: "البريد الإلكتروني مطلوب",
    emailInvalid: "يرجى إدخال بريد إلكتروني صحيح",
    passwordRequired: "كلمة المرور مطلوبة",
    invalidCredentials: "بيانات الدخول غير صحيحة. يرجى المحاولة مرة أخرى.",
    unexpected: "حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.",
    staffOnly: "دخول آمن لموظفي جاسكو فقط",
    rights: "مجموعة جاسكو",
    switchTo: "English",
    switchLabel: "Switch to English",
    locale: "ar-u-ca-gregory-nu-latn",
  },
};

export const loginCopy = (language) => LOGIN_COPY[language] || LOGIN_COPY.en;

// Greeting and date by Riyadh time, whatever the device's clock zone is.
export const riyadhGreeting = (copy, now = new Date()) => {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Riyadh" }).format(now)
  );
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  const date = now.toLocaleDateString(copy.locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "Asia/Riyadh",
  });
  return { greeting: copy.greeting[part], date };
};
