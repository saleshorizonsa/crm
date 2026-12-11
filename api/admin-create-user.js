// Vercel serverless function: an administrator or director creates a user
// (login + profile) from the app's "Create New User" form.
//
// Why this is server-side: the form used to create the login with the public
// sign-up endpoint, which only works while Supabase's public sign-ups are ON
// — and while they are on, anyone holding the app's public key can create a
// login. Creating the login with the admin API instead (SERVICE ROLE key,
// never sent to the browser; see admin-update-user.js) lets public sign-ups
// be switched off.
//
// Nothing the browser says about who is calling is trusted:
//   1. the caller's Supabase access token is verified with Supabase itself;
//   2. the caller must be an ACTIVE admin or director in public.users (the
//      same two roles the users INSERT policy allows);
//   3. the request is validated: role from a fixed list (never admin), an
//      active company, a "reports to" user who is active.
// The login is created already confirmed (no email is sent, as before), then
// the profile row; if the profile cannot be written the login is removed
// again, so no half-created user is left behind. Passwords are never logged.
import { createClient } from "@supabase/supabase-js";

const MIN_PASSWORD_LENGTH = 8;   // keep in sync with src/services/adminUserService.js
const MAX_PASSWORD_LENGTH = 72;  // bcrypt only uses the first 72 bytes
const MAX_NAME_LENGTH = 120;
const MAX_EMAIL_LENGTH = 254;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Roles this form may create. Never 'admin'. Must exist in the user_role enum.
export const CREATABLE_ROLES = ["salesman", "supervisor", "manager", "director", "viewer"];
const CALLER_ROLES = ["admin", "director"];

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    console.error("[admin-create-user] SUPABASE_SERVICE_ROLE_KEY or the Supabase URL is not set");
    return res.status(500).json({ error: "User administration is not configured on this deployment." });
  }

  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return res.status(401).json({ error: "You are not signed in." });
  }

  const admin = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. Who is really calling?
  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const callerId = authData?.user?.id;
  if (authError || !callerId) {
    return res.status(401).json({ error: "Your session has expired. Please sign in again." });
  }

  // 2. Are they an active administrator or director?
  const { data: caller, error: callerError } = await admin
    .from("users")
    .select("id, role, is_active")
    .eq("id", callerId)
    .maybeSingle();
  if (callerError) {
    console.error("[admin-create-user] caller lookup failed:", callerError.message);
    return res.status(500).json({ error: "Could not verify your permissions." });
  }
  if (!caller || caller.is_active !== true || !CALLER_ROLES.includes(caller.role)) {
    console.warn(`[admin-create-user] refused: caller ${callerId} is not an active admin or director`);
    return res.status(403).json({ error: "Only an administrator or director can create users." });
  }

  // 3. Validate the request.
  const { fullName, email, password, role, companyId, supervisorId } = req.body || {};

  const name = typeof fullName === "string" ? fullName.trim().replace(/\s+/g, " ") : "";
  if (!name) return res.status(400).json({ error: "Full name is required." });
  if (name.length > MAX_NAME_LENGTH) {
    return res.status(400).json({ error: `Name must be ${MAX_NAME_LENGTH} characters or fewer.` });
  }

  const cleanEmail = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!cleanEmail || cleanEmail.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(cleanEmail)) {
    return res.status(400).json({ error: "A valid email is required." });
  }

  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.` });
  }

  if (!CREATABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: "Please choose a valid role." });
  }

  if (typeof companyId !== "string" || !UUID_RE.test(companyId)) {
    return res.status(400).json({ error: "Please select a company." });
  }
  const { data: companyRow, error: companyError } = await admin
    .from("companies")
    .select("id, is_active")
    .eq("id", companyId)
    .maybeSingle();
  if (companyError) {
    console.error("[admin-create-user] company lookup failed:", companyError.message);
    return res.status(500).json({ error: "Could not load that company." });
  }
  if (!companyRow || companyRow.is_active === false) {
    return res.status(400).json({ error: "That company does not exist or is inactive." });
  }

  let reportsTo = null;
  if (supervisorId !== undefined && supervisorId !== null && supervisorId !== "") {
    if (typeof supervisorId !== "string" || !UUID_RE.test(supervisorId)) {
      return res.status(400).json({ error: "The 'reports to' user is not valid." });
    }
    const { data: sup, error: supError } = await admin
      .from("users")
      .select("id, is_active")
      .eq("id", supervisorId)
      .maybeSingle();
    if (supError) {
      console.error("[admin-create-user] supervisor lookup failed:", supError.message);
      return res.status(500).json({ error: "Could not load the 'reports to' user." });
    }
    if (!sup || sup.is_active !== true) {
      return res.status(400).json({ error: "The 'reports to' user does not exist or is inactive." });
    }
    reportsTo = supervisorId;
  }

  // 4. Refuse a duplicate email up front (the login API would too).
  const { data: existing, error: existingError } = await admin
    .from("users")
    .select("id")
    .eq("email", cleanEmail)
    .maybeSingle();
  if (existingError) {
    console.error("[admin-create-user] duplicate check failed:", existingError.message);
    return res.status(500).json({ error: "Could not check that email." });
  }
  if (existing) {
    return res.status(409).json({ error: "A user with this email already exists." });
  }

  // 5. Create the login (already confirmed; no email is sent).
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: cleanEmail,
    password,
    email_confirm: true,
    user_metadata: { full_name: name },
  });
  if (createError || !created?.user?.id) {
    const msg = createError?.message || "no user returned";
    if (/already (been )?registered|already exists/i.test(msg)) {
      return res.status(409).json({ error: "This email is already registered. Use a different email address." });
    }
    console.error("[admin-create-user] login creation failed:", msg);
    return res.status(400).json({ error: `The login could not be created: ${msg}` });
  }
  const newId = created.user.id;

  // 6. Create the profile; undo the login if that fails.
  const now = new Date().toISOString();
  const { error: profileError } = await admin.from("users").insert({
    id: newId,
    email: cleanEmail,
    full_name: name,
    role,
    company_id: companyId,
    supervisor_id: reportsTo,
    is_active: true,
    created_at: now,
    updated_at: now,
  });
  if (profileError) {
    console.error("[admin-create-user] profile insert failed:", profileError.message);
    const { error: undoError } = await admin.auth.admin.deleteUser(newId);
    if (undoError) {
      console.error("[admin-create-user] could not remove the login", newId, "-", undoError.message);
    }
    return res.status(400).json({ error: `The user profile could not be saved: ${profileError.message}` });
  }

  console.log(`[admin-create-user] ${caller.role} ${callerId} created user ${newId} (${role})`);
  return res.status(200).json({ success: true, userId: newId });
}
