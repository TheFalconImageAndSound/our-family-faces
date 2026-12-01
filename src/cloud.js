import { supabase, randomInviteCode } from "./supabaseClient.js";

const BUCKET = "photos";
const SIGNED_TTL = 60 * 60 * 24 * 7; // 7 days

function dataURLtoBlob(dataURL) {
  const [head, b64] = dataURL.split(",");
  const mime = (head.match(/data:(.*?);/) || [])[1] || "image/jpeg";
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

export async function getFamily() {
  const { data, error } = await supabase.from("families").select("*").limit(1);
  if (error) throw error;
  return data && data.length ? data[0] : null;
}

export async function loadCircle() {
  const family = await getFamily();
  if (!family) return { familyId: null, people: [], family: null };
  const familyId = family.id;

  const { data: members, error: mErr } = await supabase
    .from("members").select("*").eq("family_id", familyId).order("sort_order");
  if (mErr) throw mErr;
  const { data: photos, error: pErr } = await supabase
    .from("photos").select("*").eq("family_id", familyId).order("sort_order");
  if (pErr) throw pErr;

  const paths = (photos || []).map((p) => p.storage_path);
  const urlMap = {};
  if (paths.length) {
    const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrls(paths, SIGNED_TTL);
    (signed || []).forEach((sg) => { if (sg && sg.path && sg.signedUrl) urlMap[sg.path] = sg.signedUrl; });
  }

  const byMember = {};
  const now = Date.now();
  (photos || []).forEach((ph) => {
    const src = urlMap[ph.storage_path] || "";
    (byMember[ph.member_id] = byMember[ph.member_id] || []).push({
      id: ph.id, src, srcAt: src ? now : 0, storage_path: ph.storage_path,
      zoom: Number(ph.zoom), ox: Number(ph.ox), oy: Number(ph.oy), note: ph.note || "",
      imgW: ph.img_w || null, imgH: ph.img_h || null, taggedIds: ph.tagged_member_ids || [],
      is_main: ph.is_main, sort_order: ph.sort_order,
    });
  });
  Object.keys(byMember).forEach((k) =>
    byMember[k].sort((a, b) => (b.is_main ? 1 : 0) - (a.is_main ? 1 : 0) || a.sort_order - b.sort_order));

  const people = (members || []).map((m) => ({
    id: m.id, name: m.name, relation: m.relation || "", note: m.note || "",
    shape: m.shape || "square", c1: m.color1, c2: m.color2,
    spouseId: m.spouse_id, parentId: m.parent_id, is_subject: m.is_subject,
    photos: byMember[m.id] || [],
  }));
  return { familyId, people, family };
}

export async function createMember(familyId, f) {
  const { data, error } = await supabase.from("members").insert({
    family_id: familyId, name: f.name, relation: f.relation || "", note: f.note || "",
    shape: f.shape || "square", color1: f.c1, color2: f.c2, sort_order: f.sort_order || 0,
  }).select().single();
  if (error) throw error;
  return data;
}

export async function updateMember(memberId, patch) {
  const { error } = await supabase.from("members").update(patch).eq("id", memberId);
  if (error) throw error;
}

export async function updateFamilySubjectName(familyId, name) {
  const { error } = await supabase.from("families").update({ subject_name: name }).eq("id", familyId);
  if (error) throw error;
}

export async function deleteMember(familyId, memberId) {
  try {
    const prefix = familyId + "/" + memberId;
    const { data: list } = await supabase.storage.from(BUCKET).list(prefix);
    if (list && list.length) await supabase.storage.from(BUCKET).remove(list.map((o) => prefix + "/" + o.name));
  } catch (e) { console.error(e); }
  const { error } = await supabase.from("members").delete().eq("id", memberId);
  if (error) throw error;
}

export async function setSpouse(familyId, aId, bId) {
  const { data: a } = await supabase.from("members").select("spouse_id").eq("id", aId).single();
  if (a && a.spouse_id) await supabase.from("members").update({ spouse_id: null }).eq("id", a.spouse_id);
  if (bId) {
    const { data: b } = await supabase.from("members").select("spouse_id").eq("id", bId).single();
    if (b && b.spouse_id) await supabase.from("members").update({ spouse_id: null }).eq("id", b.spouse_id);
    await supabase.from("members").update({ spouse_id: aId }).eq("id", bId);
  }
  await supabase.from("members").update({ spouse_id: bId || null }).eq("id", aId);
}

export async function addPhoto(familyId, memberId, dataURL, crop) {
  const id = (crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now());
  const path = familyId + "/" + memberId + "/" + id + ".jpg";
  const blob = dataURLtoBlob(dataURL);
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg", upsert: true });
  if (upErr) throw upErr;
  const { count } = await supabase.from("photos").select("id", { count: "exact", head: true }).eq("member_id", memberId);
  const isMain = !count || count === 0;
  const { data, error } = await supabase.from("photos").insert({
    id, family_id: familyId, member_id: memberId, storage_path: path,
    zoom: crop.zoom, ox: crop.ox, oy: crop.oy, note: crop.note || "",
    img_w: crop.imgW || null, img_h: crop.imgH || null, tagged_member_ids: crop.taggedIds || [],
    is_main: isMain, sort_order: count || 0,
  }).select().single();
  if (error) throw error;
  return data;
}

export async function updatePhoto(photoId, crop) {
  const { error } = await supabase.from("photos")
    .update({
      zoom: crop.zoom, ox: crop.ox, oy: crop.oy, note: crop.note || "",
      img_w: crop.imgW || null, img_h: crop.imgH || null, tagged_member_ids: crop.taggedIds || [],
    })
    .eq("id", photoId);
  if (error) throw error;
}

export async function deletePhoto(photo) {
  if (photo.storage_path) { try { await supabase.storage.from(BUCKET).remove([photo.storage_path]); } catch (e) { console.error(e); } }
  const { error } = await supabase.from("photos").delete().eq("id", photo.id);
  if (error) throw error;
}

export async function setMainPhoto(memberId, photoId) {
  await supabase.from("photos").update({ is_main: false }).eq("member_id", memberId);
  await supabase.from("photos").update({ is_main: true, sort_order: 0 }).eq("id", photoId);
}

// ── Invite / access requests / contributors ────────────────────────────────

export async function getInviteFamilyName(code) {
  const { data, error } = await supabase.rpc("get_invite_family_name", { p_invite_code: code });
  if (error) throw error;
  return data || null;
}

export async function requestAccess(code, email, name, relation) {
  const { data, error } = await supabase.rpc("request_access", {
    p_invite_code: code, p_email: email, p_name: name, p_relation: relation || "",
  });
  if (error) throw error;
  return data;
}

export async function regenerateInviteCode(familyId) {
  const code = randomInviteCode();
  const { error } = await supabase.from("families").update({ invite_code: code }).eq("id", familyId);
  if (error) throw error;
  return code;
}

export async function loadAccessRequests(familyId) {
  const { data, error } = await supabase.from("access_requests")
    .select("*").eq("family_id", familyId).eq("status", "pending").order("created_at");
  if (error) throw error;
  return data || [];
}

export async function approveAccessRequest(familyId, request, sortOrder) {
  const pal = [["#B58AB0","#8A5E86"],["#C9A24B","#A07A2E"],["#7C90A8","#566B86"],["#6E9080","#48695B"]];
  const c = pal[sortOrder % pal.length];
  const { data: member, error: mErr } = await supabase.from("members").insert({
    family_id: familyId, name: request.name, relation: request.relation || "",
    shape: "square", color1: c[0], color2: c[1], sort_order: sortOrder,
  }).select().single();
  if (mErr) throw mErr;

  const { error: cErr } = await supabase.from("family_contributors").insert({
    family_id: familyId, email: request.email, member_id: member.id,
  });
  if (cErr) throw cErr;

  const { error: rErr } = await supabase.from("access_requests")
    .update({ status: "approved", decided_at: new Date().toISOString() }).eq("id", request.id);
  if (rErr) throw rErr;

  return member;
}

export async function denyAccessRequest(requestId) {
  const { error } = await supabase.from("access_requests")
    .update({ status: "denied", decided_at: new Date().toISOString() }).eq("id", requestId);
  if (error) throw error;
}

export async function loadContributors(familyId) {
  const { data, error } = await supabase.from("family_contributors")
    .select("*, members(name)").eq("family_id", familyId).order("created_at");
  if (error) throw error;
  return data || [];
}

export async function revokeContributor(id) {
  const { error } = await supabase.from("family_contributors").delete().eq("id", id);
  if (error) throw error;
}

export async function getMyContributorMemberId() {
  const { data, error } = await supabase.from("family_contributors").select("member_id").limit(1);
  if (error) throw error;
  return data && data.length ? data[0].member_id : null;
}
