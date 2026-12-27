import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, "Content-Type": "application/json" },
});

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!;
    const anon = Deno.env.get("SUPABASE_ANON_KEY")!;
    const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const authHeader = req.headers.get("Authorization") || "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Sign in as an administrator." }, 401);
    const caller = createClient(url, anon, { global: { headers: { Authorization: authHeader } } });
    const { data: userData, error: userError } = await caller.auth.getUser();
    if (userError || !userData.user) return json({ error: "Invalid login session." }, 401);
    const { data: profile, error: profileError } = await caller.from("profiles")
      .select("role").eq("id", userData.user.id).single();
    if (profileError || profile?.role !== "admin") return json({ error: "Only an administrator can manage teacher accounts." }, 403);

    const admin = createClient(url, service, { auth: { autoRefreshToken: false, persistSession: false } });
    const body = await req.json();
    const action = String(body.action || "");
    if (action === "create") {
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const full_name = String(body.full_name || "").trim();
      if (!email || !full_name || password.length < 8) return json({ error: "Enter the teacher's name, email and a temporary password of at least 8 characters." }, 400);
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email, password, email_confirm: true, user_metadata: { full_name, role: "teacher" }
      });
      if (createError) return json({ error: createError.message }, 400);
      const { error: saveProfileError } = await admin.from("profiles").upsert({
        id: created.user.id, full_name, role: "teacher"
      }, { onConflict: "id" });
      if (saveProfileError) {
        await admin.auth.admin.deleteUser(created.user.id);
        return json({ error: "Teacher account was created but the profile could not be saved: " + saveProfileError.message }, 500);
      }
      return json({ success: true, teacher: { id: created.user.id, email, full_name, role: "teacher" } });
    }
    if (action === "set_active") {
      const userId = String(body.user_id || "");
      const active = !!body.active;
      if (!userId) return json({ error: "Teacher account ID is required." }, 400);
      const { data: target, error: targetError } = await admin.from("profiles").select("role").eq("id", userId).single();
      if (targetError || target?.role !== "teacher") return json({ error: "Teacher account not found." }, 404);
      const { error } = await admin.auth.admin.updateUserById(userId, { ban_duration: active ? "none" : "876000h" });
      if (error) return json({ error: error.message }, 400);
      return json({ success: true, active });
    }
    return json({ error: "Unsupported action." }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unexpected server error." }, 500);
  }
});
