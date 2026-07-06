import { useState, useEffect, useRef } from "react";
import QRCode from "qrcode";
import { supabase, ensureFamily } from "./supabaseClient.js";
import * as cloud from "./cloud.js";

// ── "Familiar" ──────────────────────────────────────────────────────────────
// USER SIDE: grid → one-at-a-time.   FAMILY SIDE: people · tree · invite.
// Tree is a true family tree: couples joined by a marriage line, descending
// from each couple down to their children and on to the next generation.

const SEED = [
  { id: "dad",    name: "Dad",    relation: "Your husband",         note: "Married 52 years.",            shape: "square", c1: "#7C90A8", c2: "#566B86", photos: [], spouseId: "mom",   parentId: null },
  { id: "brian",  name: "Brian",  relation: "Your son",             note: "Comes to see you on Sundays.", shape: "square", c1: "#6E9080", c2: "#48695B", photos: [], spouseId: "maria", parentId: "mom" },
  { id: "maria",  name: "Maria",  relation: "Your daughter-in-law", note: "Brian's wife. Loves to read.", shape: "square", c1: "#C28C82", c2: "#9C6258", photos: [], spouseId: "brian", parentId: null },
  { id: "hannah", name: "Hannah", relation: "Your granddaughter",   note: "A writer. Calls often.",        shape: "square", c1: "#D9AE6B", c2: "#B07F38", photos: [], spouseId: null,    parentId: "brian" },
  { id: "luke",   name: "Luke",   relation: "Your grandson",        note: "A counselor. Very gentle.",    shape: "square", c1: "#83A8A0", c2: "#557A72", photos: [], spouseId: null,    parentId: "brian" },
];

const initials = (n) => ((n || "?").trim().split(/\s+/).map((w) => w[0] || "").slice(0, 2).join("").toUpperCase()) || "?";
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FRAME_ASPECT = 3 / 4; // width / height, matches the CSS aspectRatio used everywhere

function resizeImage(file, max = 720, quality = 0.74) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > height && width > max) { height = (height * max) / width; width = max; }
        else if (height > max) { width = (width * max) / height; height = max; }
        const c = document.createElement("canvas");
        c.width = width; c.height = height;
        c.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve({ src: c.toDataURL("image/jpeg", quality), width, height });
      };
      img.onerror = reject; img.src = reader.result;
    };
    reader.onerror = reject; reader.readAsDataURL(file);
  });
}

// How far (as a translate %, relative to the frame's own size) a photo can be
// panned at a given zoom level. object-fit:cover always leaves the frame fully
// covered with zero slack in one axis and some overflow in the other; zooming
// multiplies both, which is what unlocks panning in the axis that had none.
function panRange(imgW, imgH, zoom) {
  if (!imgW || !imgH) return { maxX: 0, maxY: 0 };
  const coverScale = Math.max(FRAME_ASPECT / imgW, 1 / imgH);
  const excessW = (imgW * coverScale) / FRAME_ASPECT;
  const excessH = (imgH * coverScale) / 1;
  return {
    maxX: Math.max(0, ((excessW * zoom - 1) / 2) * 100),
    maxY: Math.max(0, ((excessH * zoom - 1) / 2) * 100),
  };
}


function Frame({ person, photo, size, draggable, onDrag }) {
  const drag = useRef(null);
  const common = { width: size, aspectRatio: "3 / 4", borderRadius: "14%" };
  if (!photo) {
    return (
      <div className="frame ph" style={{ ...common, background: `radial-gradient(120% 120% at 30% 25%, ${(person&&person.c1)||"#9aa"}, ${(person&&person.c2)||"#677"})` }}>
        <span style={{ fontSize: typeof size === "number" ? size * 0.3 : "2.6rem" }}>{initials(person && person.name)}</span>
      </div>
    );
  }
  const zoom = photo.zoom ?? 1;
  const ox = photo.ox ?? 50, oy = photo.oy ?? 50;
  const known = photo.imgW && photo.imgH;
  const { maxX, maxY } = known ? panRange(photo.imgW, photo.imgH, zoom) : { maxX: 0, maxY: 0 };
  const imgStyle = known
    ? { width: "100%", height: "100%", objectFit: "cover", objectPosition: "50% 50%",
        transform: `translate(${((ox - 50) / 50) * maxX}%, ${((oy - 50) / 50) * maxY}%) scale(${zoom})` }
    : { width: "100%", height: "100%", objectFit: "cover", objectPosition: `${ox}% ${oy}%`, transform: `scale(${zoom})` };
  const dragProps = draggable ? {
    style: { ...common, touchAction: "none", cursor: "grab" },
    onPointerDown: (e) => { drag.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); },
    onPointerMove: (e) => {
      if (!drag.current) return;
      const dx = e.clientX - drag.current.x, dy = e.clientY - drag.current.y;
      drag.current = { x: e.clientX, y: e.clientY };
      if (known) {
        const boxPx = typeof size === "number" ? size : 250;
        const dOx = maxX > 0 ? -(dx * 5000) / (maxX * boxPx) : 0;
        const dOy = maxY > 0 ? -(dy * 5000) / (maxY * boxPx) : 0;
        onDrag(dOx, dOy);
      } else {
        onDrag(-dx * 0.3, -dy * 0.3); // legacy fallback for photos saved before natural size was tracked
      }
    },
    onPointerUp: () => { drag.current = null; },
  } : { style: common };
  return (
    <div className="frame" {...dragProps}>
      <img src={photo.src} draggable={false} alt={(person && person.name) || ""} style={imgStyle} />
    </div>
  );
}

function Uploader({ onPick, className, children }) {
  return (
    <label className={className} style={{ cursor: "pointer" }}>
      {children}
      <input type="file" accept="image/*" style={{ display: "none" }}
        onChange={async (e) => { const f = e.target.files && e.target.files[0]; if (f) { try { onPick(await resizeImage(f)); } catch {} } e.target.value = ""; }} />
    </label>
  );
}

function CropEditor({ state, people, onChange, onSave, onCancel, onRemove }) {
  const person = { name: state.name, c1: state.c1, c2: state.c2 };
  const photo = { src: state.src, zoom: state.zoom, ox: state.ox, oy: state.oy, imgW: state.imgW, imgH: state.imgH };
  const taggedIds = state.taggedIds || [];
  const taggable = (people || []).filter((p) => p.id !== state.target);
  const toggleTag = (id) => onChange({ taggedIds: taggedIds.includes(id) ? taggedIds.filter((x) => x !== id) : [...taggedIds, id] });
  return (
    <div className="modalWrap">
      <div className="modal">
        <p className="addTitle">Adjust photo</p>
        <div className="cropStage">
          <Frame person={person} photo={photo} size={250} draggable
            onDrag={(dOx, dOy) => onChange({ ox: clamp(state.ox + dOx, 0, 100), oy: clamp(state.oy + dOy, 0, 100) })} />
        </div>
        <p className="cropHint">Drag the photo to reposition</p>
        <label className="sliderRow"><span>Zoom</span>
          <input type="range" min="1" max="3" step="0.01" value={state.zoom} onChange={(e) => onChange({ zoom: parseFloat(e.target.value) })} /></label>
        <label className="field"><span>Note for this photo (optional)</span>
          <input value={state.note || ""} onChange={(e) => onChange({ note: e.target.value })} placeholder="e.g. At the lake house, summer 2019" /></label>
        {taggable.length > 0 && (
          <div className="field"><span>Who else is in this photo? (optional)</span>
            <div className="tagChips">
              {taggable.map((p) => (
                <button key={p.id} type="button" className={"tagChip" + (taggedIds.includes(p.id) ? " on" : "")} onClick={() => toggleTag(p.id)}>{p.name}</button>
              ))}
            </div>
          </div>
        )}
        <button className="add" onClick={onSave}>Done</button>
        {onRemove && <button className="ghost" onClick={onRemove}>Remove this photo</button>}
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function PersonEditor({ person, all, onClose, onAddPhoto, onEditPhoto, onMakeMain, onField, onSetPartner, onSetParent, onRemovePerson }) {
  const photos = person.photos || [];
  const others = all.filter((p) => p.id !== person.id);
  return (
    <div className="sheetWrap">
      <div className="sheet">
        <button className="back" onClick={onClose}>‹ Done</button>
        <div className="editPreview"><Frame person={person} photo={photos[0]} size={170} /></div>
        <h3 className="contribH" style={{ textAlign: "center" }}>{person.name}</h3>
        <p className="thumbsLabel">Photos ({photos.length}/10)</p>
        <div className="thumbs">
          {photos.map((ph, i) => (
            <div key={ph.id} className="thumb">
              <button className="thumbBtn" onClick={() => onEditPhoto(ph)}><Frame person={person} photo={ph} size={64} /></button>
              {i === 0 ? <span className="mainTag">Main</span> : <button className="tlink" onClick={() => onMakeMain(ph.id)}>Make main</button>}
            </div>
          ))}
          {photos.length < 10 && (<Uploader className="addTile" onPick={onAddPhoto}><span>＋</span><small>Add</small></Uploader>)}
        </div>
        <label className="field"><span>Name</span><input value={person.name} onChange={(e) => onField("name", e.target.value)} /></label>
        <label className="field"><span>How they're related to Mom</span><input value={person.relation || ""} onChange={(e) => onField("relation", e.target.value)} /></label>
        <label className="field"><span>A little note (optional)</span><input value={person.note || ""} onChange={(e) => onField("note", e.target.value)} /></label>

        <p className="thumbsLabel">Family links</p>
        <label className="field"><span>Partner / spouse</span>
          <select className="select" value={person.spouseId || ""} onChange={(e) => onSetPartner(e.target.value)}>
            <option value="">No partner</option>
            {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select></label>
        <label className="field"><span>Child of</span>
          <select className="select" value={person.parentId || ""} onChange={(e) => onSetParent(e.target.value)}>
            <option value="">Top of the family</option>
            {others.map((o) => <option key={o.id} value={o.id}>{o.name + (o.spouseId && o.spouseId !== "mom" ? " & partner" : "")}</option>)}
          </select></label>

        <button className="ghost" onClick={() => { if (window.confirm("Remove " + person.name + " from the circle? This deletes all of their photos too, and can't be undone.")) onRemovePerson(); }}>Remove from circle</button>
      </div>
    </div>
  );
}

function SignIn() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState("");
  const send = async () => {
    if (!email.trim()) return;
    setErr("");
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { emailRedirectTo: window.location.origin } });
    if (error) setErr(error.message); else setSent(true);
  };
  return (
    <div className="signinWrap">
      <div className="signinCard">
        <p className="eyebrow">Our Family Faces</p>
        {!sent ? (
          <>
            <h2 className="header">Family sign-in</h2>
            <p className="sub">Enter your email and we'll send a one-tap sign-in link. This is the admin door — the people who use the app never see it.</p>
            <label className="field"><span>Your email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
            {err && <p className="signerr">{err}</p>}
            <button className="add" onClick={send}>Send me a sign-in link</button>
          </>
        ) : (
          <div className="thanks">
            <div className="check">✓</div>
            <p className="thanksH">Check your email</p>
            <p className="thanksP">Tap the link we sent to {email} to sign in. It can take a minute, and may land in spam.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function PublicRequestAccess({ code }) {
  const [status, setStatus] = useState("loading"); // loading | invalid | form | sent
  const [subjectName, setSubjectName] = useState("");
  const [form, setForm] = useState({ name: "", email: "", relation: "" });
  const [err, setErr] = useState("");

  useEffect(() => {
    let cancelled = false;
    cloud.getInviteFamilyName(code)
      .then((name) => { if (cancelled) return; if (name) { setSubjectName(name); setStatus("form"); } else setStatus("invalid"); })
      .catch(() => { if (!cancelled) setStatus("invalid"); });
    return () => { cancelled = true; };
  }, [code]);

  const submit = async () => {
    if (!form.name.trim() || !form.email.trim()) return;
    setErr("");
    try { await cloud.requestAccess(code, form.email.trim(), form.name.trim(), form.relation.trim()); setStatus("sent"); }
    catch (e) { setErr(e.message || "Something went wrong. Please try again."); }
  };

  return (
    <>
      <style>{CSS}</style>
      <div className="signinWrap">
        <div className="signinCard">
          <p className="eyebrow">Our Family Faces</p>
          {status === "loading" && <p className="sub">Loading…</p>}
          {status === "invalid" && (
            <>
              <h2 className="header">This link isn't valid</h2>
              <p className="sub">Double check the link, or ask whoever sent it to send a new one.</p>
            </>
          )}
          {status === "form" && (
            <>
              <h2 className="header">Request to join {subjectName}'s circle</h2>
              <p className="sub">Tell us a bit about yourself. Once approved, come back and sign in with your email to add your own photo.</p>
              <label className="field"><span>Your name</span>
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Hannah" /></label>
              <label className="field"><span>Your email</span>
                <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@example.com" /></label>
              <label className="field"><span>How you're related to {subjectName}</span>
                <input value={form.relation} onChange={(e) => setForm({ ...form, relation: e.target.value })} placeholder="e.g. Her granddaughter" /></label>
              {err && <p className="signerr">{err}</p>}
              <button className="add" onClick={submit}>Request access</button>
            </>
          )}
          {status === "sent" && (
            <div className="thanks">
              <div className="check">✓</div>
              <p className="thanksH">Request sent</p>
              <p className="thanksP">Once approved, come back to this page and sign in with {form.email} to add your photo.</p>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ContributorView({ me, subjectName, onField, onAddPhoto, onEditPhoto, onViewMom, onSignOut }) {
  if (!me) {
    return (
      <>
        <style>{CSS}</style>
        <div className="app"><div className="loader">Something isn't set up right — ask whoever invited you to check your access.</div></div>
      </>
    );
  }
  const photos = me.photos || [];
  return (
    <>
      <style>{CSS}</style>
      <div className="app">
        <div className="bar">
          <span className="barLabel">{subjectName}'s circle</span>
          <button className="signout" onClick={onSignOut}>Sign out</button>
        </div>
        <div className="scroll">
          <p className="eyebrow">Your entry</p>
          <h2 className="header">Keep your photo up to date</h2>
          <p className="sub">This is what {subjectName} sees for you. Update it anytime.</p>
          <div className="editPreview"><Frame person={me} photo={photos[0]} size={170} /></div>
          <p className="thumbsLabel">Photos ({photos.length}/10)</p>
          <div className="thumbs">
            {photos.map((ph) => (
              <div key={ph.id} className="thumb">
                <button className="thumbBtn" onClick={() => onEditPhoto(ph)}><Frame person={me} photo={ph} size={64} /></button>
              </div>
            ))}
            {photos.length < 10 && (<Uploader className="addTile" onPick={onAddPhoto}><span>＋</span><small>Add</small></Uploader>)}
          </div>
          <label className="field"><span>Your name</span><input value={me.name} onChange={(e) => onField("name", e.target.value)} /></label>
          <label className="field"><span>How you're related to {subjectName}</span><input value={me.relation || ""} onChange={(e) => onField("relation", e.target.value)} /></label>
          <label className="field"><span>A little note (optional)</span><input value={me.note || ""} onChange={(e) => onField("note", e.target.value)} /></label>
          <button className="ghost" onClick={onViewMom}>See what {subjectName} sees →</button>
        </div>
      </div>
    </>
  );
}

// Read-only mirror of Mom's own screen -- for an approved contributor to
// check what the whole circle looks like. No edit controls, no PIN/unlock
// path back into admin mode (there isn't one to guard here at all).
function MomScreen({ people, onBack }) {
  const [userView, setUserView] = useState("grid");
  const [idx, setIdx] = useState(0);
  const [focusPhoto, setFocusPhoto] = useState(0);
  const visible = people.filter((p) => !p.is_subject);
  const openPerson = (id) => { const i = visible.findIndex((x) => x.id === id); if (i >= 0) { setIdx(i); setFocusPhoto(0); setUserView("focus"); } };
  const person = visible[Math.min(idx, visible.length - 1)] || visible[0];
  const fp = person && person.photos && person.photos.length ? person.photos[Math.min(focusPhoto, person.photos.length - 1)] : null;

  return (
    <>
      <style>{CSS}</style>
      <div className="app">
        <div className="bar">
          <span className="barLabel">Viewing only · you can't edit here</span>
          <button className="back" onClick={onBack}>‹ Back</button>
        </div>
        <div className="stage">
          {userView === "grid" && (
            <div className="scroll">
              <p className="eyebrow">Our Family Faces</p>
              <h2 className="header">The people who love you</h2>
              <div className="grid">
                {visible.map((p) => (
                  <button key={p.id} className="card" onClick={() => openPerson(p.id)}>
                    <Frame person={p} photo={p.photos && p.photos[0]} size={132} />
                    <span className="cardName">{p.name}</span>
                    <span className="cardRel">{p.relation}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {userView === "focus" && person && (
            <div className="focus" key={person.id}>
              <div className="focusTop"><button className="back" onClick={() => setUserView("grid")}>‹ Everyone</button></div>
              <div className="focusBody">
                <p className="relation">{person.relation}</p>
                <div className="heroWrap">
                  {person.photos && person.photos.length > 1 && (
                    <button className="photoArrow left" aria-label="Previous photo" onClick={() => setFocusPhoto((focusPhoto - 1 + person.photos.length) % person.photos.length)}>‹</button>
                  )}
                  <div className="heroPhoto" onClick={() => person.photos && person.photos.length > 1 && setFocusPhoto((focusPhoto + 1) % person.photos.length)}>
                    <Frame person={person} photo={fp} size={"min(90vw, 62vh, 460px)"} />
                  </div>
                  {person.photos && person.photos.length > 1 && (
                    <button className="photoArrow right" aria-label="Next photo" onClick={() => setFocusPhoto((focusPhoto + 1) % person.photos.length)}>›</button>
                  )}
                </div>
                {fp && fp.note && <p className="photoNote">{fp.note}</p>}
                {fp && fp.taggedIds && fp.taggedIds.length > 0 && (
                  <p className="photoTags">With {fp.taggedIds.map((id) => { const t = people.find((x) => x.id === id); return t && t.name; }).filter(Boolean).join(", ")}</p>
                )}
                <h1 className="name">{person.name}</h1>
                {person.note && <p className="note">{person.note}</p>}
                {person.photos && person.photos.length > 1 && (
                  <div className="photoThumbs">
                    {person.photos.map((ph, i) => (
                      <button key={ph.id} className={"photoThumb" + (i === Math.min(focusPhoto, person.photos.length - 1) ? " on" : "")} onClick={() => setFocusPhoto(i)}>
                        <Frame person={person} photo={ph} size={54} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function FamiliarApp() {
  const [people, setPeople] = useState([]);
  const [loading, setLoading] = useState(true);
  const [side, setSide] = useState("user");
  const [userView, setUserView] = useState("grid");
  const [famView, setFamView] = useState("people");
  const [idx, setIdx] = useState(0);
  const [focusPhoto, setFocusPhoto] = useState(0);
  const [form, setForm] = useState({ name: "", relation: "", note: "", photos: [], shape: "square" });
  const [editingId, setEditingId] = useState(null);
  const [crop, setCrop] = useState(null);
  const [copied, setCopied] = useState(false);

  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [familyId, setFamilyId] = useState(null);
  const [family, setFamily] = useState(null);
  const [role, setRole] = useState(null);
  const [myMemberId, setMyMemberId] = useState(null);
  const [momPreview, setMomPreview] = useState(false);
  const [pending, setPending] = useState([]);
  const [contributors, setContributors] = useState([]);
  const [qrUrl, setQrUrl] = useState("");
  const [locked, setLocked] = useState(() => { try { return localStorage.getItem("off:locked") === "1"; } catch { return false; } });
  const [pinPad, setPinPad] = useState(false);
  const [pinEntry, setPinEntry] = useState("");
  const holdRef = useRef(null);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, sx) => setSession(sx));
    return () => sub.subscription.unsubscribe();
  }, []);

  const refresh = async () => {
    try { const r = await cloud.loadCircle(); setFamilyId(r.familyId); setPeople(r.people); setFamily(r.family); }
    catch (e) { console.error(e); }
  };

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        await ensureFamily(session.user.id);
        const r = await cloud.loadCircle();
        const isOwner = r.family && r.family.owner_id === session.user.id;
        let memberId = null;
        if (!isOwner) { try { memberId = await cloud.getMyContributorMemberId(); } catch (e) { console.error(e); } }
        if (!cancelled) {
          setFamilyId(r.familyId); setPeople(r.people); setFamily(r.family);
          setRole(isOwner ? "owner" : "contributor");
          setMyMemberId(memberId);
        }
      } catch (e) { console.error(e); }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [session]);

  useEffect(() => {
    if (famView !== "admin" || !familyId || role !== "owner") return;
    let cancelled = false;
    (async () => {
      try {
        const [reqs, contribs] = await Promise.all([cloud.loadAccessRequests(familyId), cloud.loadContributors(familyId)]);
        if (!cancelled) { setPending(reqs); setContributors(contribs); }
      } catch (e) { console.error(e); }
    })();
    return () => { cancelled = true; };
  }, [famView, familyId, role]);

  const visible = people.filter((p) => !p.is_subject);
  const subject = people.find((p) => p.is_subject);
  const subjectName = (subject && subject.name) || (family && family.subject_name) || "Mom";
  const inviteLink = family && family.invite_code ? window.location.origin + "/c/" + family.invite_code : "";

  useEffect(() => {
    if (!inviteLink) { setQrUrl(""); return; }
    let cancelled = false;
    QRCode.toDataURL(inviteLink, { margin: 1, width: 240 }).then((url) => { if (!cancelled) setQrUrl(url); }).catch(() => {});
    return () => { cancelled = true; };
  }, [inviteLink]);

  const openPerson = (id) => { const i = visible.findIndex((x) => x.id === id); if (i >= 0) { setIdx(i); setFocusPhoto(0); setSide("user"); setUserView("focus"); } };
  const move = (d) => { setIdx((i) => (i + d + visible.length) % visible.length); setFocusPhoto(0); };

  const updatePerson = async (id, patch) => {
    const target = people.find((p) => p.id === id);
    setPeople((ps) => ps.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    const db = {};
    if ("name" in patch) db.name = patch.name;
    if ("relation" in patch) db.relation = patch.relation;
    if ("note" in patch) db.note = patch.note;
    if ("shape" in patch) db.shape = patch.shape;
    if ("parentId" in patch) db.parent_id = patch.parentId;
    if (Object.keys(db).length) { try { await cloud.updateMember(id, db); } catch (e) { console.error(e); } }
    if ("name" in patch && target && target.is_subject && familyId) {
      try { await cloud.updateFamilySubjectName(familyId, patch.name); setFamily((f) => (f ? { ...f, subject_name: patch.name } : f)); }
      catch (e) { console.error(e); }
    }
  };

  const addPerson = async () => {
    if (!form.name.trim() || !familyId) return;
    const pal = [["#B58AB0","#8A5E86"],["#C9A24B","#A07A2E"],["#7C90A8","#566B86"],["#6E9080","#48695B"]];
    const c = pal[people.length % pal.length];
    try {
      const m = await cloud.createMember(familyId, { name: form.name.trim(), relation: form.relation.trim(), note: form.note.trim(), shape: "square", c1: c[0], c2: c[1], sort_order: people.length });
      if (form.photos && form.photos.length) await cloud.addPhoto(familyId, m.id, form.photos[0].src, form.photos[0]);
      await refresh();
    } catch (e) { console.error(e); alert("Could not add: " + (e.message || e)); }
    setForm({ name: "", relation: "", note: "", photos: [], shape: "square" });
  };

  const removePerson = async (id) => { try { await cloud.deleteMember(familyId, id); await refresh(); } catch (e) { console.error(e); } setEditingId(null); };
  const makeMain = async (id, photoId) => { try { await cloud.setMainPhoto(id, photoId); await refresh(); } catch (e) { console.error(e); } };
  const setPartner = async (id, value) => { try { await cloud.setSpouse(familyId, id, value || null); await refresh(); } catch (e) { console.error(e); } };

  const cropForPerson = (id, photo) => { const p = people.find((x) => x.id === id); setCrop({ target: id, photoId: null, isNew: true, src: photo.src, imgW: photo.width, imgH: photo.height, zoom: 1, ox: 50, oy: 50, note: "", taggedIds: [], shape: "square", name: p && p.name, c1: p && p.c1, c2: p && p.c2 }); };
  const cropEdit = (id, ph) => {
    const p = people.find((x) => x.id === id);
    setCrop({ target: id, photoId: ph.id, isNew: false, src: ph.src, imgW: ph.imgW, imgH: ph.imgH, zoom: ph.zoom, ox: ph.ox, oy: ph.oy, note: ph.note || "", taggedIds: ph.taggedIds || [], shape: "square", name: p && p.name, c1: p && p.c1, c2: p && p.c2 });
    if (!ph.imgW || !ph.imgH) {
      const probe = new Image();
      probe.onload = () => setCrop((c) => (c && c.photoId === ph.id ? { ...c, imgW: probe.naturalWidth, imgH: probe.naturalHeight } : c));
      probe.src = ph.src;
    }
  };
  const cropForForm = (photo) => setCrop({ target: "form", photoId: null, isNew: true, src: photo.src, imgW: photo.width, imgH: photo.height, zoom: 1, ox: 50, oy: 50, note: "", taggedIds: [], shape: "square", name: form.name || "New", c1: "#B7AE9E", c2: "#8C8475" });

  const saveCrop = async () => {
    const cs = crop;
    try {
      if (cs.target === "form") { setForm((f) => ({ ...f, photos: [{ id: "tmp", src: cs.src, zoom: cs.zoom, ox: cs.ox, oy: cs.oy, note: cs.note, imgW: cs.imgW, imgH: cs.imgH, taggedIds: cs.taggedIds }], shape: cs.shape })); }
      else {
        if (cs.isNew) await cloud.addPhoto(familyId, cs.target, cs.src, cs);
        else await cloud.updatePhoto(cs.photoId, cs);
        await cloud.updateMember(cs.target, { shape: cs.shape });
        await refresh();
      }
    } catch (e) { console.error(e); alert("Photo error: " + (e.message || e)); }
    setCrop(null);
  };

  const removeCrop = async () => {
    const cs = crop;
    if (cs.target !== "form") {
      const p = people.find((x) => x.id === cs.target);
      const ph = p && p.photos.find((x) => x.id === cs.photoId);
      try { if (ph) await cloud.deletePhoto(ph); await refresh(); } catch (e) { console.error(e); }
    }
    setCrop(null);
  };

  const copyLink = async () => { try { await navigator.clipboard.writeText(inviteLink); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch {} };

  const regenerateCode = async () => {
    if (!familyId) return;
    if (!window.confirm("This invalidates the current invite link and QR code — anyone with the old one won't be able to request access anymore. Continue?")) return;
    try { const code = await cloud.regenerateInviteCode(familyId); setFamily((f) => (f ? { ...f, invite_code: code } : f)); }
    catch (e) { console.error(e); alert("Could not regenerate: " + (e.message || e)); }
  };

  const approveRequest = async (req) => {
    try {
      await cloud.approveAccessRequest(familyId, req, people.length);
      setPending((p) => p.filter((r) => r.id !== req.id));
      await refresh();
      setContributors(await cloud.loadContributors(familyId));
    } catch (e) { console.error(e); alert("Could not approve: " + (e.message || e)); return; }

    const { error } = await supabase.auth.signInWithOtp({ email: req.email, options: { emailRedirectTo: window.location.origin } });
    if (error) {
      console.error(error);
      alert(req.name + " was approved, but their sign-in email couldn't be sent automatically (" + error.message + "). Let them know to sign in themselves at " + window.location.origin);
    }
  };
  const denyRequest = async (id) => {
    try { await cloud.denyAccessRequest(id); setPending((p) => p.filter((r) => r.id !== id)); }
    catch (e) { console.error(e); }
  };
  const revokeContrib = async (id) => {
    try { await cloud.revokeContributor(id); setContributors((c) => c.filter((x) => x.id !== id)); }
    catch (e) { console.error(e); }
  };

  const lockToMom = () => {
    let code = "";
    try { code = localStorage.getItem("off:pin") || ""; } catch {}
    if (!code) {
      const set = window.prompt("Set a 4-digit code so you can get back into Family later:");
      if (!set || !/^[0-9]{4}$/.test(set)) { alert("Please use exactly 4 digits."); return; }
      try { localStorage.setItem("off:pin", set); } catch {}
    }
    try { localStorage.setItem("off:locked", "1"); } catch {}
    setSide("user"); setUserView("grid"); setLocked(true);
  };
  const tryUnlock = () => {
    let code = "";
    try { code = localStorage.getItem("off:pin") || ""; } catch {}
    if (code && pinEntry === code) {
      try { localStorage.removeItem("off:locked"); } catch {}
      setLocked(false); setPinPad(false); setPinEntry(""); setSide("family");
    } else { setPinEntry(""); alert("That code didn't match."); }
  };

  if (!authReady) return (<><style>{CSS}</style><div className="app"><div className="loader">Loading…</div></div></>);
  if (!session) return (<><style>{CSS}</style><SignIn /></>);
  if (loading) return (<><style>{CSS}</style><div className="app"><div className="loader">Setting up…</div></div></>);

  if (role === "contributor") {
    const me = people.find((p) => p.id === myMemberId) || people[0];
    if (momPreview) return <MomScreen people={people} onBack={() => setMomPreview(false)} />;
    return (
      <>
        <ContributorView me={me} subjectName={subjectName}
          onField={(k, v) => me && updatePerson(me.id, { [k]: v })}
          onAddPhoto={(photo) => me && cropForPerson(me.id, photo)}
          onEditPhoto={(ph) => me && cropEdit(me.id, ph)}
          onViewMom={() => setMomPreview(true)}
          onSignOut={() => supabase.auth.signOut()} />
        {crop && <CropEditor state={crop} people={people} onChange={(patch) => setCrop((c) => ({ ...c, ...patch }))} onSave={saveCrop} onCancel={() => setCrop(null)} onRemove={!crop.isNew ? removeCrop : undefined} />}
      </>
    );
  }

  const person = visible[Math.min(idx, visible.length - 1)] || visible[0];
  const editingPerson = people.find((p) => p.id === editingId);
  const fp = person && person.photos && person.photos.length ? person.photos[Math.min(focusPhoto, person.photos.length - 1)] : null;

  return (
    <>
      <style>{CSS}</style>
      <div className="app">
        {!locked && <div className="bar">
          <span className="barLabel">Preview · she never sees this bar</span>
          <div className="seg">
            <button className={"segBtn" + (side === "user" ? " on" : "")} onClick={() => { setSide("user"); setUserView("grid"); }}>Her screen</button>
            <button className={"segBtn" + (side === "family" ? " on" : "")} onClick={() => setSide("family")}>Family</button>
          </div>
        </div>}

        <div className="stage">
          {side === "user" && userView === "grid" && (
            <div className="scroll">
              <p className="eyebrow">Our Family Faces</p>
              <h2 className="header">The people who love you</h2>
              <div className="grid">
                {visible.map((p) => (
                  <button key={p.id} className="card" onClick={() => openPerson(p.id)}>
                    <Frame person={p} photo={p.photos && p.photos[0]} size={132} />
                    <span className="cardName">{p.name}</span>
                    <span className="cardRel">{p.relation}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {side === "user" && userView === "focus" && person && (
            <div className="focus" key={person.id}>
              <div className="focusTop"><button className="back" onClick={() => setUserView("grid")}>‹ Everyone</button></div>
              <div className="focusBody">
                <p className="relation">{person.relation}</p>
                <div className="heroWrap">
                  {person.photos && person.photos.length > 1 && (
                    <button className="photoArrow left" aria-label="Previous photo" onClick={() => setFocusPhoto((focusPhoto - 1 + person.photos.length) % person.photos.length)}>‹</button>
                  )}
                  <div className="heroPhoto" onClick={() => person.photos && person.photos.length > 1 && setFocusPhoto((focusPhoto + 1) % person.photos.length)}>
                    <Frame person={person} photo={fp} size={"min(90vw, 62vh, 460px)"} />
                  </div>
                  {person.photos && person.photos.length > 1 && (
                    <button className="photoArrow right" aria-label="Next photo" onClick={() => setFocusPhoto((focusPhoto + 1) % person.photos.length)}>›</button>
                  )}
                </div>
                {fp && fp.note && <p className="photoNote">{fp.note}</p>}
                {fp && fp.taggedIds && fp.taggedIds.length > 0 && (
                  <p className="photoTags">With {fp.taggedIds.map((id) => { const t = people.find((x) => x.id === id); return t && t.name; }).filter(Boolean).join(", ")}</p>
                )}
                <h1 className="name">{person.name}</h1>
                {person.note && <p className="note">{person.note}</p>}
                {person.photos && person.photos.length > 1 && (
                  <div className="photoThumbs">
                    {person.photos.map((ph, i) => (
                      <button key={ph.id} className={"photoThumb" + (i === Math.min(focusPhoto, person.photos.length - 1) ? " on" : "")} onClick={() => setFocusPhoto(i)}>
                        <Frame person={person} photo={ph} size={54} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {side === "family" && (
            <div className="scroll">
              <p className="eyebrow">Family <button className="signout" onClick={() => supabase.auth.signOut()}>Sign out</button></p>
              <h2 className="header">Mom's circle</h2>
              <div className="seg famSeg">
                <button className={"segBtn" + (famView === "people" ? " on" : "")} onClick={() => setFamView("people")}>People</button>
                <button className={"segBtn" + (famView === "tree" ? " on" : "")} onClick={() => setFamView("tree")}>Tree</button>
                <button className={"segBtn" + (famView === "admin" ? " on" : "")} onClick={() => setFamView("admin")}>Admin</button>
              </div>
              <button className="handBtn" onClick={lockToMom}>Hand to Mom — lock to her screen</button>

              {famView === "people" && (
                <>
                  <p className="sub">Tap a person to open their photos and set their family links (partner, and whose child they are).</p>
                  <div className="adminList">
                    {people.map((p) => (
                      <div key={p.id} className="row" onClick={() => setEditingId(p.id)} style={{ cursor: "pointer" }}>
                        <Frame person={p} photo={p.photos && p.photos[0]} size={56} />
                        <div className="rowText"><span className="rowName">{p.name}</span><span className="rowRel">{p.is_subject ? "The person the app is for" : p.relation}{p.photos && p.photos.length ? " · " + p.photos.length + " photo" + (p.photos.length > 1 ? "s" : "") : ""}</span></div>
                        <span className="rowChev">›</span>
                      </div>
                    ))}
                  </div>
                  <div className="addCard">
                    <p className="addTitle">Add someone</p>
                    <div className="addPhotoRow">
                      <Frame person={{ name: form.name || "?", shape: form.shape, c1: "#B7AE9E", c2: "#8C8475" }} photo={form.photos && form.photos[0]} size={64} />
                      <Uploader className="choose" onPick={cropForForm}>{form.photos && form.photos.length ? "Change photo" : "Choose photo"}</Uploader>
                    </div>
                    <label className="field"><span>Their name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Father Pat" /></label>
                    <label className="field"><span>How they're related to Mom</span><input value={form.relation} onChange={(e) => setForm({ ...form, relation: e.target.value })} placeholder="e.g. Her priest" /></label>
                    <label className="field"><span>A little note (optional)</span><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. Visits every month" /></label>
                    <button className="add" onClick={addPerson}>Add to the circle</button>
                    <p className="soon">After adding, tap them to add photos and set who they're married to or a child of.</p>
                  </div>
                </>
              )}

              {famView === "tree" && (
                <>
                  <p className="sub">Couples sit together; lines descend to their children and on down the generations. Tap a face to preview how she'll see them.</p>
                  <Tree people={people} onPick={openPerson} />
                  <p className="treeHint">Set who's married and whose child is whose inside each person (People → tap a person → Family links).</p>
                </>
              )}

              {famView === "admin" && (
                <>
                  <p className="sub">Share this link or QR code. Family members request access, and you decide who gets in.</p>
                  <div className="inviteCard">
                    <div className="qrBox">
                      {qrUrl ? <img src={qrUrl} alt="Invite QR code" style={{ width: "100%", height: "100%", objectFit: "contain" }} /> : <span>QR code</span>}
                    </div>
                    <div className="linkRow"><code className="link">{inviteLink}</code><button className="copy" onClick={copyLink}>{copied ? "Copied" : "Copy"}</button></div>
                    <button className="ghost" onClick={regenerateCode}>Regenerate link — invalidates the old one</button>
                  </div>

                  <p className="thumbsLabel" style={{ marginTop: 24 }}>Pending requests ({pending.length})</p>
                  {pending.length === 0 && <p className="sub">No one's asked to join yet.</p>}
                  <div className="adminList">
                    {pending.map((r) => (
                      <div key={r.id} className="row">
                        <div className="rowText"><span className="rowName">{r.name}</span><span className="rowRel">{r.email}{r.relation ? " · " + r.relation : ""}</span></div>
                        <button className="copy" onClick={() => approveRequest(r)}>Approve</button>
                        <button className="ghost" style={{ width: "auto", marginTop: 0 }} onClick={() => denyRequest(r.id)}>Deny</button>
                      </div>
                    ))}
                  </div>

                  <p className="thumbsLabel" style={{ marginTop: 24 }}>Approved contributors ({contributors.length})</p>
                  {contributors.length === 0 && <p className="sub">No one's been approved yet.</p>}
                  <div className="adminList">
                    {contributors.map((c) => (
                      <div key={c.id} className="row">
                        <div className="rowText"><span className="rowName">{c.members ? c.members.name : "(removed)"}</span><span className="rowRel">{c.email}</span></div>
                        <button className="ghost" style={{ width: "auto", marginTop: 0 }} onClick={() => revokeContrib(c.id)}>Revoke</button>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {locked && (
        <>
          <button className="unlockHot" aria-label="Unlock"
            onPointerDown={() => { holdRef.current = setTimeout(() => setPinPad(true), 1200); }}
            onPointerUp={() => clearTimeout(holdRef.current)}
            onPointerLeave={() => clearTimeout(holdRef.current)} />
          {pinPad && (
            <div className="modalWrap" onClick={() => { setPinPad(false); setPinEntry(""); }}>
              <div className="modal" onClick={(e) => e.stopPropagation()}>
                <p className="addTitle">Enter your code</p>
                <input className="pinInput" inputMode="numeric" type="password" value={pinEntry}
                  onChange={(e) => setPinEntry(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))} placeholder="••••" />
                <button className="add" onClick={tryUnlock}>Unlock</button>
                <button className="ghost" onClick={() => { setPinPad(false); setPinEntry(""); }}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
      {editingPerson && (
        <PersonEditor person={editingPerson} all={people} onClose={() => setEditingId(null)}
          onAddPhoto={(photo) => cropForPerson(editingPerson.id, photo)}
          onEditPhoto={(ph) => cropEdit(editingPerson.id, ph)}
          onMakeMain={(pid) => makeMain(editingPerson.id, pid)}
          onField={(k, v) => updatePerson(editingPerson.id, { [k]: v })}
          onSetPartner={(v) => setPartner(editingPerson.id, v)}
          onSetParent={(v) => updatePerson(editingPerson.id, { parentId: v || null })}
          onRemovePerson={() => removePerson(editingPerson.id)} />
      )}
      {crop && <CropEditor state={crop} people={people} onChange={(patch) => setCrop((c) => ({ ...c, ...patch }))} onSave={saveCrop} onCancel={() => setCrop(null)} onRemove={!crop.isNew ? removeCrop : undefined} />}
    </>
  );
}

export default function Root() {
  const m = window.location.pathname.match(/^\/c\/([A-Za-z0-9]+)\/?$/);
  if (m) return <PublicRequestAccess code={m[1]} />;
  return <FamiliarApp />;
}

// ── True family tree: build couple/single "units", lay out by generation ──
function Tree({ people, onPick }) {
  const NR = 24, D = 48, CG = 16, HGAP = 30, VGAP = 98, TOP = 38, SIDE = 28;
  const all = people;
  const map = {}; all.forEach((p) => (map[p.id] = p));
  const assigned = new Set(), units = [], unitOf = {};
  all.forEach((p) => {
    if (assigned.has(p.id)) return;
    const sp = p.spouseId ? map[p.spouseId] : null;
    if (sp && !assigned.has(sp.id) && sp.id !== p.id) {
      const u = { id: "u_" + p.id, members: [p, sp], children: [] };
      units.push(u); assigned.add(p.id); assigned.add(sp.id); unitOf[p.id] = u; unitOf[sp.id] = u;
    } else { const u = { id: "u_" + p.id, members: [p], children: [] }; units.push(u); assigned.add(p.id); unitOf[p.id] = u; }
  });
  const childIds = new Set();
  all.forEach((p) => {
    if (!p.parentId) return;
    const pu = unitOf[p.parentId], cu = unitOf[p.id];
    if (pu && cu && pu !== cu && !pu.children.includes(cu)) { pu.children.push(cu); childIds.add(cu.id); }
  });
  const roots = units.filter((u) => !childIds.has(u.id));
  const uW = (u) => (u.members.length === 2 ? 2 * D + CG : D);

  let cursor = 0; const seen = new Set();
  const first = (u, depth) => {
    if (seen.has(u.id)) return; seen.add(u.id);
    u.depth = depth; u.cy = TOP + depth * VGAP + NR;
    if (!u.children.length) { u.x = cursor + uW(u) / 2; cursor += uW(u) + HGAP; }
    else { u.children.forEach((c) => first(c, depth + 1)); const xs = u.children.map((c) => c.x); u.x = (Math.min(...xs) + Math.max(...xs)) / 2; }
  };
  roots.forEach((r) => first(r, 0));

  // member node positions
  const nodes = []; const links = [];
  units.forEach((u) => {
    if (u.x == null) return;
    if (u.members.length === 2) {
      const lx = u.x - (D + CG) / 2, rx = u.x + (D + CG) / 2;
      nodes.push({ p: u.members[0], cx: lx, cy: u.cy }); nodes.push({ p: u.members[1], cx: rx, cy: u.cy });
      links.push({ type: "m", x1: lx, y1: u.cy, x2: rx, y2: u.cy });
    } else nodes.push({ p: u.members[0], cx: u.x, cy: u.cy });
    if (u.children.length) {
      const startY = u.members.length === 2 ? u.cy : u.cy + NR;
      const busY = u.cy + VGAP * 0.5;
      links.push({ type: "d", x1: u.x, y1: startY, x2: u.x, y2: busY });
      const cxs = u.children.map((c) => c.x);
      if (u.children.length > 1) links.push({ type: "d", x1: Math.min(...cxs), y1: busY, x2: Math.max(...cxs), y2: busY });
      u.children.forEach((c) => links.push({ type: "d", x1: c.x, y1: busY, x2: c.x, y2: c.cy - NR }));
    }
  });

  if (!nodes.length) return null;
  const minX = Math.min(...nodes.map((n) => n.cx)) - NR, maxX = Math.max(...nodes.map((n) => n.cx)) + NR;
  const maxY = Math.max(...nodes.map((n) => n.cy));
  const W = (maxX - minX) + 2 * SIDE, H = maxY + NR + 26 + 14;
  const tx = SIDE - minX;

  const NodeG = ({ n }) => {
    const p = n.p, photo = p.photos && p.photos[0], clip = "tc-" + p.id;
    const tap = !p.is_subject;
    return (
      <g onClick={() => tap && onPick(p.id)} style={{ cursor: tap ? "pointer" : "default" }}>
        <clipPath id={clip}><rect x={n.cx - NR} y={n.cy - NR} width={2 * NR} height={2 * NR} rx={NR * 0.32} /></clipPath>
        <rect x={n.cx - NR} y={n.cy - NR} width={2 * NR} height={2 * NR} rx={NR * 0.32} className="nodeC" fill={photo ? "#fff" : `url(#tg-${p.id})`} />
        {photo
          ? <image href={photo.src} x={n.cx - NR} y={n.cy - NR} width={2 * NR} height={2 * NR} clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />
          : <text x={n.cx} y={n.cy + NR * 0.18} className="nodeInit" fontSize={NR * 0.55} textAnchor="middle">{initials(p.name)}</text>}
        <text x={n.cx} y={n.cy + NR + 15} className="nodeLabel" fontSize="11" textAnchor="middle">{p.name}</text>
      </g>
    );
  };

  return (
    <div className="treeWrap">
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", maxWidth: W, height: "auto" }}>
        <defs>{nodes.map((n) => (
          <radialGradient key={n.p.id} id={"tg-" + n.p.id} cx="30%" cy="25%"><stop offset="0%" stopColor={n.p.c1} /><stop offset="100%" stopColor={n.p.c2} /></radialGradient>))}</defs>
        <g transform={`translate(${tx},0)`}>
          {links.map((l, i) => <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} className={l.type === "m" ? "mlink" : "link"} />)}
          {nodes.map((n) => <NodeG key={n.p.id} n={n} />)}
        </g>
      </svg>
    </div>
  );
}

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Nunito:wght@400;600;700;800&display=swap');
* { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
:root{ --paper:#F3EDE3; --card:#FCF9F3; --ink:#2C271F; --soft:#6B6358; --sage:#557A6C; --honey:#9E6B1E; --line:#E4DACB;
  font-family:'Nunito',system-ui,-apple-system,sans-serif; color:var(--ink); }
.app{ background:var(--paper); min-height:100vh; display:flex; flex-direction:column; }
.loader{ flex:1; display:grid; place-items:center; min-height:60vh; color:var(--soft); font-size:18px; }
@media (prefers-reduced-motion: no-preference){
  .card,.round,.add,.back,.copy{ transition:transform .18s ease, box-shadow .18s ease; }
  .focus,.contrib,.modal{ animation:fadeIn .26s ease both; }
  @keyframes fadeIn{ from{opacity:0; transform:translateY(6px);} to{opacity:1; transform:none;} } }
.bar{ display:flex; flex-wrap:wrap; gap:8px 14px; align-items:center; justify-content:space-between; padding:10px 16px; background:#EBE3D5; border-bottom:1px solid var(--line); }
.barLabel{ font-size:12px; letter-spacing:.04em; color:var(--soft); text-transform:uppercase; }
.seg{ display:flex; gap:4px; background:#DED4C3; padding:4px; border-radius:12px; }
.segBtn{ border:0; background:transparent; font:inherit; font-weight:700; font-size:13px; color:var(--soft); padding:7px 13px; border-radius:9px; cursor:pointer; }
.segBtn.on{ background:var(--card); color:var(--ink); box-shadow:0 1px 3px rgba(0,0,0,.08); }
.famSeg{ width:max-content; margin:2px 0 18px; }
.stage{ flex:1; display:flex; }
.scroll{ flex:1; overflow:auto; padding:28px 22px 48px; max-width:760px; margin:0 auto; width:100%; }
.eyebrow{ font-family:'Fraunces',serif; font-size:15px; color:var(--honey); margin:0 0 4px; font-style:italic; }
.saved{ font-style:normal; font-family:'Nunito'; font-size:12px; color:var(--sage); }
.header{ font-family:'Fraunces',serif; font-weight:600; font-size:30px; line-height:1.15; margin:0 0 6px; }
.sub{ color:var(--soft); font-size:16px; margin:4px 0 22px; }
.frame{ overflow:hidden; flex:none; position:relative; background:#ece6da; box-shadow:0 6px 20px rgba(60,45,25,.18), inset 0 0 0 4px rgba(255,255,255,.4); }
.frame.ph{ display:grid; place-items:center; color:#fff; font-weight:800; }
.grid{ display:grid; grid-template-columns:repeat(2,1fr); gap:16px; }
@media(min-width:620px){ .grid{ grid-template-columns:repeat(3,1fr); } }
.card{ background:var(--card); border:1px solid var(--line); border-radius:22px; padding:22px 14px 18px; display:flex; flex-direction:column; align-items:center; gap:10px; cursor:pointer; font:inherit; }
.card:active{ transform:scale(.98); }
.cardName{ font-family:'Fraunces',serif; font-weight:600; font-size:22px; }
.cardRel{ font-size:14px; color:var(--honey); }
.focus{ flex:1; display:flex; flex-direction:column; }
.focusTop{ padding:16px 16px 0; }
.back{ border:1px solid var(--line); background:var(--card); font:inherit; font-weight:700; font-size:18px; color:var(--ink); padding:12px 20px; border-radius:999px; cursor:pointer; box-shadow:0 2px 6px rgba(0,0,0,.06); }
.back:active{ transform:scale(.97); }
.focusBody{ flex:1; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; padding:10px 20px 44px; gap:14px; }
.relation{ font-family:'Fraunces',serif; font-style:italic; font-size:22px; color:var(--honey); margin:0; }
.name{ font-family:'Fraunces',serif; font-weight:600; font-size:46px; margin:6px 0 0; }
.note{ font-size:19px; color:var(--soft); margin:2px 0 0; max-width:420px; }
.photoCount{ color:var(--soft); font-size:14px; margin:0; }
.photoNote{ font-family:'Fraunces',serif; font-style:italic; color:var(--soft); font-size:17px; margin:2px 0 0; max-width:420px; }
.photoTags{ color:var(--honey); font-size:15px; margin:0; }
.tagChips{ display:flex; flex-wrap:wrap; gap:8px; margin-top:2px; }
.tagChip{ border:1px solid var(--line); background:#fff; color:var(--soft); font:inherit; font-weight:700; font-size:14px; padding:8px 14px; border-radius:999px; cursor:pointer; }
.tagChip.on{ background:var(--sage); border-color:var(--sage); color:#fff; }
.heroWrap{ position:relative; display:flex; align-items:center; justify-content:center; width:100%; margin:2px 0; }
.heroPhoto{ display:flex; align-items:center; justify-content:center; cursor:pointer; }
.photoArrow{ position:absolute; top:82%; transform:translateY(-50%); width:58px; height:58px; border-radius:50%; border:0; background:rgba(252,249,243,.92); color:var(--ink); font-size:32px; line-height:1; box-shadow:0 3px 12px rgba(0,0,0,.18); cursor:pointer; z-index:2; }
.photoArrow.left{ left:4px; } .photoArrow.right{ right:4px; }
.photoThumbs{ display:flex; justify-content:center; gap:12px; margin-top:8px; flex-wrap:wrap; }
.photoThumb{ border:0; background:none; padding:0; cursor:pointer; border-radius:50%; outline:3px solid transparent; outline-offset:3px; opacity:.72; }
.photoThumb.on{ outline-color:var(--sage); opacity:1; }
.dots{ display:flex; gap:8px; margin-top:6px; }
.dot{ width:9px; height:9px; border-radius:50%; background:#D6CAB7; } .dot.on{ background:var(--sage); }
.nav{ display:flex; gap:26px; margin-top:10px; }
.round{ width:74px; height:74px; border-radius:50%; border:1px solid var(--line); background:var(--card); font-size:34px; color:var(--ink); cursor:pointer; box-shadow:0 3px 10px rgba(0,0,0,.07); line-height:1; }
.round:active{ transform:scale(.94); }
.treeWrap{ display:flex; flex-direction:column; padding:4px 0 6px; overflow-x:auto; }
.link{ stroke:#CDBFA8; stroke-width:2; fill:none; }
.mlink{ stroke:var(--honey); stroke-width:3; fill:none; }
.nodeC{ stroke:#fff; stroke-width:3; }
.nodeInit{ fill:#fff; font-family:'Nunito'; font-weight:800; }
.nodeLabel{ fill:var(--ink); font-family:'Nunito'; font-weight:700; }
.treeHint{ color:var(--soft); font-size:14px; margin:10px 2px 0; line-height:1.5; }
.adminList{ display:flex; flex-direction:column; gap:10px; margin-bottom:26px; }
.row{ display:flex; align-items:center; gap:14px; background:var(--card); border:1px solid var(--line); border-radius:16px; padding:10px 14px; }
.rowText{ display:flex; flex-direction:column; flex:1; } .rowName{ font-weight:800; font-size:17px; } .rowRel{ font-size:14px; color:var(--honey); }
.rowChev{ color:var(--soft); font-size:24px; }
.addCard,.inviteCard,.contrib{ background:var(--card); border:1px solid var(--line); border-radius:20px; padding:20px; }
.addTitle{ font-family:'Fraunces',serif; font-size:20px; font-weight:600; margin:0 0 14px; }
.addPhotoRow{ display:flex; align-items:center; gap:16px; margin-bottom:16px; }
.choose{ border:1px solid var(--sage); color:var(--sage); font:inherit; font-weight:700; font-size:15px; padding:11px 16px; border-radius:12px; background:#fff; }
.field{ display:flex; flex-direction:column; gap:5px; margin-bottom:14px; }
.field span{ font-size:14px; font-weight:700; color:var(--soft); }
.field input,.select{ font:inherit; font-size:16px; padding:13px 14px; border:1px solid var(--line); border-radius:12px; background:#fff; color:var(--ink); }
.field input:focus,.select:focus{ outline:2px solid var(--sage); outline-offset:1px; }
.select{ appearance:none; -webkit-appearance:none; }
.add{ width:100%; border:0; background:var(--sage); color:#fff; font:inherit; font-weight:800; font-size:17px; padding:15px; border-radius:14px; cursor:pointer; margin-top:2px; }
.add:active{ transform:scale(.99); }
.ghost{ width:100%; border:0; background:transparent; color:var(--soft); font:inherit; font-weight:700; font-size:15px; padding:13px; cursor:pointer; margin-top:8px; }
.soon{ font-size:13px; color:var(--soft); margin:16px 0 0; line-height:1.5; }
.qrBox{ width:148px; height:148px; margin:0 auto 16px; border:2px dashed var(--line); border-radius:16px; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; color:var(--soft); text-align:center; }
.qrBox span{ font-weight:800; } .qrBox small{ font-size:11px; padding:0 10px; line-height:1.35; }
.linkRow{ display:flex; gap:8px; align-items:center; }
.link{} code.link{ flex:1; background:#fff; border:1px solid var(--line); border-radius:12px; padding:13px 14px; font-family:'Nunito'; font-size:15px; color:var(--ink); overflow:hidden; }
.copy{ border:0; background:var(--ink); color:#fff; font:inherit; font-weight:700; font-size:15px; padding:13px 18px; border-radius:12px; cursor:pointer; }
.contrib{ margin-top:16px; border-color:var(--sage); }
.contribH{ font-family:'Fraunces',serif; font-weight:600; font-size:22px; margin:2px 0 16px; }
.thanks{ text-align:center; padding:14px 0; }
.check{ width:60px; height:60px; border-radius:50%; background:var(--sage); color:#fff; font-size:30px; display:grid; place-items:center; margin:0 auto 12px; }
.thanksH{ font-family:'Fraunces',serif; font-size:22px; font-weight:600; margin:0 0 4px; }
.thanksP{ color:var(--soft); margin:0 0 6px; }
.modalWrap{ position:fixed; inset:0; background:rgba(36,30,22,.5); display:flex; align-items:center; justify-content:center; padding:18px; z-index:60; }
.modal{ background:var(--card); border-radius:22px; padding:22px; width:100%; max-width:360px; }
.cropStage{ display:flex; justify-content:center; padding:8px 0 4px; }
.cropHint{ text-align:center; color:var(--soft); font-size:14px; margin:8px 0 16px; }
.sliderRow{ display:flex; align-items:center; gap:12px; margin-bottom:16px; }
.sliderRow span{ font-weight:700; color:var(--soft); font-size:14px; width:46px; }
.sliderRow input[type=range]{ flex:1; accent-color:var(--sage); height:30px; }
.sheetWrap{ position:fixed; inset:0; background:var(--paper); z-index:55; overflow:auto; }
.sheet{ width:100%; max-width:620px; margin:0 auto; padding:16px 20px 48px; }
.editPreview{ display:flex; justify-content:center; padding:10px 0 4px; }
.thumbsLabel{ font-weight:800; font-size:14px; color:var(--soft); margin:8px 0 10px; }
.thumbs{ display:flex; flex-wrap:wrap; gap:14px; margin-bottom:22px; align-items:flex-start; }
.thumb{ display:flex; flex-direction:column; align-items:center; gap:6px; width:64px; }
.thumbBtn{ border:0; background:none; padding:0; cursor:pointer; }
.tlink{ border:0; background:none; color:var(--sage); font:inherit; font-size:12px; font-weight:700; cursor:pointer; text-decoration:underline; }
.mainTag{ font-size:12px; font-weight:700; color:var(--honey); }
.addTile{ width:64px; height:64px; border:2px dashed var(--line); border-radius:14px; display:flex; flex-direction:column; align-items:center; justify-content:center; color:var(--soft); font-size:22px; font-weight:800; }
.addTile small{ font-size:11px; font-weight:700; }
.signinWrap{ min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; background:var(--paper); }
.signinCard{ background:var(--card); border:1px solid var(--line); border-radius:22px; padding:28px 24px; width:100%; max-width:420px; }
.signinCard .header{ margin-top:4px; }
.signerr{ color:#9C3B2E; font-size:14px; margin:0 0 12px; }
.signout{ border:1px solid var(--line); background:var(--card); color:var(--soft); font:inherit; font-family:'Nunito'; font-style:normal; font-weight:700; font-size:12px; padding:4px 10px; border-radius:999px; cursor:pointer; margin-left:4px; }
.handBtn{ width:100%; border:1px solid var(--line); background:var(--card); color:var(--soft); font:inherit; font-weight:700; font-size:14px; padding:12px; border-radius:12px; cursor:pointer; margin:0 0 18px; }
.unlockHot{ position:fixed; top:0; left:0; width:56px; height:56px; background:transparent; border:0; padding:0; z-index:70; }
.pinInput{ width:100%; font:inherit; font-size:28px; letter-spacing:.4em; text-align:center; padding:14px; border:1px solid var(--line); border-radius:12px; background:#fff; color:var(--ink); margin-bottom:14px; }
`;
