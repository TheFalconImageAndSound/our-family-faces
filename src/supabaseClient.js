import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = "https://aemtphdnnejcikeeovmt.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_cm27ntOCnnFFZVCZ_lfV_Q_Pht9uF2q";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

export function randomInviteCode() {
  return (crypto && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()))
    .replace(/-/g, "").slice(0, 10).toUpperCase();
}

// On sign-in: make sure this admin has a family, and a "subject" member (Mom)
// to anchor the family tree. Idempotent. For an approved contributor signing
// in, this just finds the family they were linked to (via RLS) and leaves it alone.
export async function ensureFamily(userId) {
  try {
    let { data: fams, error } = await supabase.from("families").select("*").limit(1);
    if (error) { console.error("families:", error.message); return null; }
    let family = fams && fams.length ? fams[0] : null;
    if (!family) {
      const { data: created, error: e2 } = await supabase.from("families")
        .insert({ owner_id: userId, name: "Our family", subject_name: "Mom", invite_code: randomInviteCode() })
        .select().single();
      if (e2) { console.error("family insert:", e2.message); return null; }
      family = created;
    }
    const { data: subj } = await supabase.from("members")
      .select("id").eq("family_id", family.id).eq("is_subject", true).limit(1);
    if (!subj || !subj.length) {
      await supabase.from("members").insert({
        family_id: family.id, name: family.subject_name || "Mom", is_subject: true,
        relation: "", shape: "square", color1: "#C9A24B", color2: "#A07A2E",
      });
    }
    return family;
  } catch (e) { console.error(e); return null; }
}
