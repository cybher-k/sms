// SMS Admin website. Plain JavaScript, no build step.
// Talks to the same Supabase project as the member app (tables, RPCs, receipts bucket).
// PAYMENT_MODE in config.js picks Paystack (default) or direct MoMo, where members send to the institution's MoMo number and admins approve here.
"use strict";

(function () {
  const cfg = window.SMS_CONFIG || {};
  // "paystack" (default) or "manual" (direct MoMo). Must match paymentMode in the member app (lib/core/constants.dart).
  const MANUAL = String(cfg.PAYMENT_MODE || "paystack").toLowerCase() === "manual";
  const $app = document.getElementById("app");
  const configured = cfg.supabaseUrl && cfg.supabaseKey && !cfg.supabaseUrl.includes("YOUR-PROJECT-REF");
  if (!configured) {
    $app.innerHTML = `<div class="center"><div class="card auth"><div class="logo">SMS Admin</div>
      <p class="muted">Not connected yet. Open <b>config.js</b> and fill in your Supabase URL and publishable key (see README.md).</p></div></div>`;
    return;
  }
  const db = window.SMS_DB || supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

  // ------------------------------------------------------------------ helpers
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => Number(n || 0).toLocaleString("en-GH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const M = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const date = (iso) => { const d = new Date(iso); const h = d.getHours() % 12 || 12;
    return `${h}:${String(d.getMinutes()).padStart(2, "0")}${d.getHours() < 12 ? "AM" : "PM"} • ${d.getDate()} ${M[d.getMonth()]}, ${d.getFullYear()}`; };
  const STATUS = { awaiting_approval: "Awaiting approval", pending: "Pending", success: "Success", failed: "Failed", rejected: "Rejected" };
  const chip = (s) => `<span class="chip ${esc(s)}">● ${esc(STATUS[s] || s)}</span>`;
  const kindLabel = (t) => t.channel === "receipt" ? "Contribution (receipt)" : ({ pay: "Contribution", loan: t.status === "awaiting_approval" ? "Loan request" : "SMS Loan", repay: "Loan Repayment" }[t.kind] || t.kind) + (t.channel === "manual" && t.kind !== "loan" ? " (MoMo)" : "");
  const NETWORKS = { mtn: "MTN MoMo", telecel: "Telecel Cash", airteltigo: "AirtelTigo Money" };
  // "024 123 4567", "0241234567", "233241234567" or "+233241234567" -> "+233241234567" (null if empty, false if invalid)
  const normPhone = (s) => { const d = String(s || "").replace(/\D/g, ""); if (!d) return null;
    const local = d.startsWith("233") ? d.slice(3) : d.replace(/^0/, ""); return /^\d{9}$/.test(local) ? "+233" + local : false; };

  const ERR = {
    NOT_ADMIN: "You are not an admin of this institution.", NOT_AWAITING: "This was already decided.",
    NO_SUCH_USER: "No SMS account uses that email yet. Ask them to sign up first.", NOT_SIGNED_IN: "Please log in again.",
    USE_PAYOUT: "Use \"Mark as sent\" to approve a loan.", BAD_MOMO_REF: "Enter the MoMo transaction ID (at least 4 characters).",
    institutions_momo_number_check: "Enter a valid Ghana MoMo number, e.g. 0241234567.", institutions_momo_name_check: "Enter the MoMo account name.",
    institutions_momo_network_check: "Choose the MoMo network.",
    DUE_DATE_IN_PAST: "The due date can't be in the past.", NOT_A_LOAN: "Only approved or pending loans have a due date.",
  };
  async function errText(e) {
    if (!e) return "Something went wrong.";
    if (e.context && typeof e.context.json === "function") { // Edge Function error
      try { const j = await e.context.json(); if (j && j.error) return j.error; } catch (_) { /* ignore */ }
    }
    const m = e.message || String(e);
    for (const k in ERR) if (m.includes(k)) return ERR[k];
    return m.includes("Failed to fetch") ? "Network error. Check your connection." : m;
  }
  const must = ({ data, error }) => { if (error) throw error; return data; };

  let toastTimer;
  function toast(msg) {
    const t = document.getElementById("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
  }
  async function run(btn, fn) {
    const old = btn && btn.innerHTML; if (btn) { btn.disabled = true; btn.innerHTML = '<div class="spinner" style="width:18px;height:18px;border-width:2px"></div>'; }
    try { return await fn(); } catch (e) { toast(await errText(e)); } finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = old; } }
  }
  const dialog = document.getElementById("dialog");
  function confirmBox(title, body, okLabel, danger) {
    return new Promise((resolve) => {
      dialog.className = "";
      dialog.innerHTML = `<h3>${esc(title)}</h3><p class="muted">${esc(body)}</p>
        <input class="in" id="dlg-note" placeholder="Note to member (optional)" maxlength="500">
        <div class="row"><button class="btn ghost" value="cancel">Cancel</button><button class="btn ${danger ? "danger" : "dark"}" value="ok">${esc(okLabel)}</button></div>`;
      dialog.querySelectorAll("button").forEach((b) => b.onclick = () => { dialog.close(); resolve(b.value === "ok" ? dialog.querySelector("#dlg-note").value.trim() : null); });
      dialog.onclose = () => resolve(null);
      dialog.showModal();
    });
  }
  // ---- due dates. Dates are "YYYY-MM-DD" in the admin's local calendar (Ghana is UTC all year).
  const pad2 = (n) => String(n).padStart(2, "0");
  const isoDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const parseDay = (s) => { const [y, m, d] = String(s).split("-").map(Number); return new Date(y, m - 1, d); };
  const todayIso = () => isoDay(new Date());
  const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };
  const daysFromToday = (s) => Math.round((parseDay(s) - parseDay(todayIso())) / 86400000);
  const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayLabel = (s) => { if (!s) return ""; const d = parseDay(s); return `${WD[d.getDay()]} ${d.getDate()} ${MS[d.getMonth()]} ${d.getFullYear()}`; };
  const dueText = (s) => { if (!s) return "Choose a due date"; const n = daysFromToday(s);
    return n < 0 ? "That date is in the past" : `Due ${n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`}, ${dayLabel(s)}`; };
  // Calendar plus quick periods. Returns the markup; wireDue() makes it work and reports changes.
  const dueField = (value = "") => `<label class="field"><span>Due date</span>
      <input class="in" id="dlg-due" type="date" min="${todayIso()}" value="${esc(value)}" required></label>
      <div class="chips">${[7, 14, 30, 60, 90].map((n) => `<button type="button" class="chip-btn" data-days="${n}">${n} days</button>`).join("")}</div>
      <div class="due-label" id="dlg-due-label">${esc(dueText(value))}</div>`;
  function wireDue(onChange) {
    const inp = dialog.querySelector("#dlg-due"), lab = dialog.querySelector("#dlg-due-label");
    const upd = () => { lab.textContent = dueText(inp.value); lab.classList.toggle("bad", !!inp.value && inp.value < todayIso());
      dialog.querySelectorAll("[data-days]").forEach((c) => c.classList.toggle("on", inp.value === addDays(Number(c.dataset.days)))); onChange(); };
    dialog.querySelectorAll("[data-days]").forEach((c) => c.onclick = () => { inp.value = addDays(Number(c.dataset.days)); upd(); });
    inp.oninput = upd; inp.onchange = upd; upd();
    return () => (inp.value && inp.value >= todayIso() ? inp.value : null);
  }

  // Approving a loan: due date (required), plus the MoMo transaction ID in manual mode.
  // Resolves { due, ref, note } or null.
  function loanBox(t) {
    return new Promise((resolve) => {
      dialog.className = "";
      dialog.innerHTML = `<h3>${MANUAL ? "Mark loan as sent" : "Approve loan"} of GH₵${money(t.amount)}</h3>
        <p class="muted">${MANUAL
          ? `First send <b>GH₵${money(t.amount)}</b> to <b class="mono">${esc(t.phone)}</b> (${esc(t.network)}, ${esc(t.member?.name || t.account_name || "member")}) from your MoMo. Then enter the transaction ID from your MoMo confirmation message.`
          : `GH₵${money(t.amount)} will be sent from your Paystack balance to <b class="mono">${esc(t.phone)}</b> (${esc(t.network)}) right away.`}</p>
        ${dueField()}
        ${MANUAL ? `<label class="field"><span>MoMo transaction ID</span><input class="in mono" id="dlg-ref" maxlength="64" autocomplete="off" placeholder="e.g. 41234567890"></label>` : ""}
        <label class="field"><span>Note to member (optional)</span><input class="in" id="dlg-note" maxlength="500"></label>
        <div class="row"><button class="btn ghost" value="cancel">Cancel</button><button class="btn dark" value="ok" id="dlg-ok" disabled>${MANUAL ? "Mark as sent" : "Approve and send"}</button></div>`;
      const ref = dialog.querySelector("#dlg-ref"), ok = dialog.querySelector("#dlg-ok");
      let getDue = () => null;
      const check = () => { ok.disabled = !getDue() || (MANUAL && ref.value.trim().length < 4); };
      getDue = wireDue(check);
      if (ref) ref.oninput = check;
      dialog.querySelectorAll(".row button").forEach((b) => b.onclick = () => { dialog.close();
        resolve(b.value === "ok" ? { due: getDue(), ref: ref ? ref.value.trim() : null, note: dialog.querySelector("#dlg-note").value.trim() } : null); });
      dialog.onclose = () => resolve(null);
      dialog.showModal(); check();
    });
  }

  // Changing a loan's due date later. Resolves "YYYY-MM-DD" or null.
  function dueBox(t) {
    return new Promise((resolve) => {
      dialog.className = "";
      dialog.innerHTML = `<h3>${t.due_date ? "Change" : "Set"} due date</h3>
        <p class="muted">Loan of GH₵${money(t.amount)} to ${esc(t.member?.name || t.account_name || "member")}.${t.due_date ? ` Currently due ${esc(dayLabel(t.due_date))}.` : ""}</p>
        ${dueField(t.due_date && t.due_date >= todayIso() ? t.due_date : "")}
        <div class="row"><button class="btn ghost" value="cancel">Cancel</button><button class="btn dark" value="ok" id="dlg-ok" disabled>Save</button></div>`;
      const ok = dialog.querySelector("#dlg-ok");
      let getDue = () => null;
      getDue = wireDue(() => { ok.disabled = !getDue(); });
      ok.disabled = !getDue();
      dialog.querySelectorAll(".row button").forEach((b) => b.onclick = () => { dialog.close(); resolve(b.value === "ok" ? getDue() : null); });
      dialog.onclose = () => resolve(null);
      dialog.showModal();
    });
  }
  function showPhoto(url) {
    dialog.className = "photo"; dialog.innerHTML = `<img class="full" src="${esc(url)}" alt="Receipt"><div class="row"><button class="btn ghost">Close</button></div>`;
    dialog.querySelector("button").onclick = () => dialog.close(); dialog.onclose = null; dialog.showModal();
  }

  const ICON = {
    dashboard: '<path d="M3 13h8V3H3zm0 8h8v-6H3zm10 0h8V11h-8zm0-18v6h8V3z"/>',
    approvals: '<path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/>',
    transactions: '<path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4z"/>',
    members: '<path d="M16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm0 2c-2.3 0-7 1.2-7 3.5V19h14v-2.5C15 14.2 10.3 13 8 13zm8 0c-.3 0-.6 0-1 .1 1.2.8 2 2 2 3.4V19h6v-2.5c0-2.3-4.7-3.5-7-3.5z"/>',
    settings: '<path d="M19.4 13a7.6 7.6 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.4 7.4 0 0 0-1.7 1l-2.5-1-2 3.5L6.5 11a7.6 7.6 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1c.5.4 1.1.7 1.7 1L11 21h4l.4-2.9c.6-.3 1.2-.6 1.7-1l2.5 1 2-3.5zM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z"/>',
    logout: '<path d="M10 17l1.4-1.4-2.6-2.6H20v-2H8.8l2.6-2.6L10 7l-5 5zM4 5h8V3H4a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h8v-2H4z"/>',
  };
  const icon = (n) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICON[n]}</svg>`;

  // ------------------------------------------------------------------ data
  const api = {
    async institutions() {
      const uid = (await db.auth.getUser()).data.user.id;
      return must(await db.from("institution_admins").select("institution:institutions(*)").eq("user_id", uid)).map((r) => r.institution).filter(Boolean);
    },
    createInstitution: async (name) => must(await db.rpc("create_institution", { p_name: name })),
    summary: async (inst) => must(await db.from("institution_summary").select().eq("institution_id", inst).single()),
    members: async (inst) => must(await db.from("member_summary").select().eq("institution_id", inst).order("name")),
    async txs(inst, { status, kind, limit = 200 } = {}) {
      let q = db.from("transactions").select("*, member:profiles(name, sms_id)").eq("institution_id", inst);
      if (status) q = q.eq("status", status);
      if (kind) q = q.eq("kind", kind);
      return must(await q.order("created_at", { ascending: status === "awaiting_approval" }).limit(limit));
    },
    // Paystack mode: approve (pays out via Paystack) or reject a loan request.
    async decideLoan(id, approve, note, dueDate) {
      const { data, error } = await db.functions.invoke("admin-loan-decision", { body: { id, approve, note, due_date: dueDate || null } });
      if (error) throw error; return data;
    },
    // Manual mode: the admin sent the loan by MoMo.
    payoutLoan: async (id, ref, note, due) => must(await db.rpc("admin_payout_loan", { p_tx: id, p_payout_ref: ref, p_note: note || null, p_due: due })),
    setDue: async (id, due) => must(await db.rpc("set_loan_due_date", { p_tx: id, p_due: due })),
    // Approves or rejects a receipt or MoMo payment, or rejects a loan request.
    reviewReceipt: async (id, approve, note) => must(await db.rpc("review_receipt", { p_tx: id, p_approve: approve, p_note: note })),
    receiptUrl: async (path) => must(await db.storage.from("receipts").createSignedUrl(path, 600)).signedUrl,
    saveSettings: async (inst, v) => must(await db.from("institutions").update(v).eq("id", inst).select().single()),
    addAdmin: async (inst, email) => must(await db.rpc("add_admin", { p_institution: inst, p_email: email })),
  };

  // ------------------------------------------------------------------ auth screens
  function renderAuth(mode = "login", email = "") {
    const signup = mode === "signup", code = mode === "code";
    $app.innerHTML = `<div class="center"><form class="card auth" id="auth" novalidate>
      <div class="logo">SMS Admin</div>
      <h1>${code ? "Check your email" : signup ? "Create admin account" : "Log in"}</h1>
      ${code ? `<p class="muted">Enter the code we sent to ${esc(email)}.</p>
        <label class="field"><span>Code</span><input class="in mono" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required></label>`
      : `<label class="field"><span>Email</span><input class="in" id="email" type="email" autocomplete="email" placeholder="you@institution.org" value="${esc(email)}" required></label>
        <label class="field"><span>Password</span><div class="pw"><input class="in" id="pw" type="password" autocomplete="${signup ? "new-password" : "current-password"}" placeholder="6+ characters" minlength="6" required>
          <button type="button" id="eye" aria-label="Show password">👁</button></div></label>`}
      <div style="height:18px"></div>
      <button class="btn block" id="go">${code ? "Verify" : signup ? "Create account" : "Log in"}</button>
      ${code ? "" : `<div style="margin-top:12px;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px">
        <button type="button" class="link" id="switch">${signup ? "I already have an account" : "New institution? Create an admin account"}</button>
        ${signup ? "" : '<button type="button" class="link" id="forgot">Forgot password?</button>'}</div>`}
    </form></div>`;
    const f = document.getElementById("auth");
    const eye = document.getElementById("eye"); if (eye) eye.onclick = () => { const p = document.getElementById("pw"); p.type = p.type === "password" ? "text" : "password"; };
    const sw = document.getElementById("switch"); if (sw) sw.onclick = () => renderAuth(signup ? "login" : "signup", document.getElementById("email").value);
    const fg = document.getElementById("forgot"); if (fg) fg.onclick = () => renderReset(document.getElementById("email").value.trim());
    f.onsubmit = (ev) => { ev.preventDefault(); run(document.getElementById("go"), async () => {
      if (code) { must(await db.auth.verifyOTP({ email, token: document.getElementById("code").value.trim(), type: "signup" })); return; }
      const em = document.getElementById("email").value.trim().toLowerCase(), pw = document.getElementById("pw").value;
      if (!/^\S+@\S+\.\S+$/.test(em) || pw.length < 6) throw new Error("Enter a valid email and a password of 6+ characters.");
      if (signup) { const d = must(await db.auth.signUp({ email: em, password: pw })); if (!d.session) renderAuth("code", em); return; }
      must(await db.auth.signInWithPassword({ email: em, password: pw }));
    }); };
  }

  function renderReset(email = "", sent = false) {
    $app.innerHTML = `<div class="center"><form class="card auth" id="rs" novalidate>
      <div class="logo">SMS Admin</div><h1>Reset password</h1>
      <p class="muted">${sent ? "Enter the code we emailed you and choose a new password." : "We'll email you a reset code."}</p>
      ${sent ? `<label class="field"><span>Code</span><input class="in mono" id="code" inputmode="numeric" maxlength="10"></label>
        <label class="field"><span>New password</span><input class="in" id="pw" type="password" minlength="6" autocomplete="new-password"></label>`
      : `<label class="field"><span>Email</span><input class="in" id="email" type="email" value="${esc(email)}"></label>`}
      <div style="height:18px"></div><button class="btn block" id="go">${sent ? "Set new password" : "Send code"}</button>
      <button type="button" class="link" id="back" style="margin-top:10px">Back to log in</button></form></div>`;
    document.getElementById("back").onclick = () => renderAuth("login", email);
    document.getElementById("rs").onsubmit = (ev) => { ev.preventDefault(); run(document.getElementById("go"), async () => {
      if (!sent) { const em = document.getElementById("email").value.trim().toLowerCase(); must(await db.auth.resetPasswordForEmail(em)); renderReset(em, true); return; }
      const pw = document.getElementById("pw").value; if (pw.length < 6) throw new Error("Password must be 6+ characters.");
      must(await db.auth.verifyOTP({ email, token: document.getElementById("code").value.trim(), type: "recovery" }));
      must(await db.auth.updateUser({ password: pw })); toast("Password changed");
    }); };
  }

  // ------------------------------------------------------------------ app shell
  const state = { insts: [], inst: null, page: "dashboard", awaiting: 0 };
  const PAGES = [["dashboard", "Dashboard"], ["approvals", "Approvals"], ["transactions", "Transactions"], ["members", "Members"], ["settings", "Settings"]];

  async function boot() {
    $app.innerHTML = '<div class="center"><div class="spinner"></div></div>';
    try { state.insts = await api.institutions(); } catch (e) { toast(await errText(e)); state.insts = []; }
    if (!state.insts.length) return renderCreateInstitution();
    const saved = localStorage.getItem("sms_inst");
    state.inst = state.insts.find((i) => i.id === (state.inst?.id || saved)) || state.insts[0];
    localStorage.setItem("sms_inst", state.inst.id);
    route();
  }

  function renderCreateInstitution() {
    $app.innerHTML = `<div class="center"><form class="card auth" id="ci">
      <div class="logo">SMS Admin</div><h1>Set up your institution</h1>
      <p class="muted">You are not an admin of any institution yet. Create one, or ask an existing admin to add your email under Settings.</p>
      <label class="field"><span>Institution name</span><input class="in" id="name" placeholder="e.g. KNUST Staff Welfare Scheme" maxlength="120"></label>
      <div style="height:18px"></div><button class="btn block" id="go">Create institution</button>
      <button type="button" class="link" id="out" style="margin-top:10px;color:var(--mu)">Log out</button></form></div>`;
    document.getElementById("out").onclick = () => db.auth.signOut();
    document.getElementById("ci").onsubmit = (ev) => { ev.preventDefault(); run(document.getElementById("go"), async () => {
      const n = document.getElementById("name").value.trim(); if (n.length < 2) throw new Error("Enter the institution's name.");
      const i = await api.createInstitution(n); state.inst = i; localStorage.setItem("sms_inst", i.id); toast(`Created. Your members' join code is ${i.join_code}`); await boot();
    }); };
  }

  function shell(inner) {
    const i = state.inst;
    $app.innerHTML = `<div class="shell">
      <nav class="side"><div class="logo">SMS Admin</div>
        ${PAGES.map(([k, l]) => `<a class="nav ${state.page === k ? "on" : ""}" href="#/${k}">${icon(k)}<span class="label">${l}</span>${k === "approvals" && state.awaiting ? `<span class="count">${state.awaiting}</span>` : ""}</a>`).join("")}
        <div class="grow"></div><a class="nav" href="#" id="logout">${icon("logout")}<span class="label">Log out</span></a></nav>
      <div class="main"><header class="top">
        ${state.insts.length > 1 ? `<select class="in" id="inst" style="width:auto">${state.insts.map((x) => `<option value="${esc(x.id)}" ${x.id === i.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>`
        : `<div class="inst">${esc(i.name)}</div>`}
        <div class="sp"></div><button class="code-chip" id="code" title="Members join with this code">🔑 Join code: <span class="mono">${esc(i.join_code)}</span></button>
      </header><main class="page" id="page">${inner}</main></div></div>`;
    document.getElementById("logout").onclick = (e) => { e.preventDefault(); db.auth.signOut(); };
    document.getElementById("code").onclick = () => navigator.clipboard?.writeText(i.join_code).then(() => toast("Join code copied"), () => toast(i.join_code));
    const sel = document.getElementById("inst"); if (sel) sel.onchange = () => { state.inst = state.insts.find((x) => x.id === sel.value); localStorage.setItem("sms_inst", state.inst.id); route(); };
    return document.getElementById("page");
  }

  async function route() {
    if (!state.inst) return;
    state.page = (location.hash.replace(/^#\/?/, "") || "dashboard").split("?")[0];
    if (!PAGES.some(([k]) => k === state.page)) state.page = "dashboard";
    const el = shell('<div class="spinner"></div>');
    try { await PAGE[state.page](el); } catch (e) { el.innerHTML = `<div class="card empty">${esc(await errText(e))}<br><br><button class="btn small" id="retry">Retry</button></div>`; document.getElementById("retry").onclick = route; }
  }
  const refreshBtn = '<button class="btn small ghost" data-refresh title="Refresh">↻ Refresh</button>';
  const wireRefresh = (el) => el.querySelectorAll("[data-refresh]").forEach((b) => b.onclick = route);

  // ------------------------------------------------------------------ pages
  const PAGE = {
    async dashboard(el) {
      const id = state.inst.id;
      const [s, ms, latest] = await Promise.all([api.summary(id), api.members(id), api.txs(id, { limit: 8 })]);
      state.awaiting = s.awaiting_approval;
      const debt = ms.reduce((a, m) => a + Number(m.debt), 0);
      const overdue = ms.filter((m) => m.is_overdue).sort((a, b) => String(a.next_due_date).localeCompare(String(b.next_due_date)));
      const stat = (k, v, color = "", extra = "") => `<div class="card stat ${extra}"><div class="k">${k}</div><div class="v" style="color:${color || "inherit"}">${v}</div></div>`;
      el.innerHTML = `<h2>Dashboard<span class="sp"></span>${refreshBtn}</h2>
        <div class="stats">
          ${stat("Contributions in", "GH₵" + money(s.contributions_in), "var(--gd)")}
          ${stat("Loans paid out", "GH₵" + money(s.loans_out), "var(--red)")}
          ${stat("Loan repayments in", "GH₵" + money(s.repayments_in))}
          ${stat("Outstanding debt", "GH₵" + money(debt), "var(--red)")}
          ${s.overdue_members === undefined ? "" : stat("Overdue", `${esc(s.overdue_members)} member${Number(s.overdue_members) === 1 ? "" : "s"} • GH₵${money(s.overdue_amount)}`, Number(s.overdue_members) ? "var(--red)" : "", Number(s.overdue_members) ? "overdue" : "")}
          ${MANUAL ? "" : stat("Fees collected", "GH₵" + money(s.fees))}
          ${stat("Members", esc(s.members))}
          <a href="#/approvals" style="text-decoration:none;color:inherit">${stat("Awaiting approval", esc(s.awaiting_approval), "var(--amber)", "click")}</a>
        </div>
        ${overdue.length ? `<div class="section-t" style="color:var(--red)">Overdue loans (${overdue.length})</div>
          <div class="card table-wrap"><table><thead><tr><th>Member</th><th>SMS ID</th><th class="num">Owes</th><th>Was due</th><th class="num">Days late</th></tr></thead><tbody>
          ${overdue.map((m) => `<tr class="overdue-row"><td><b>${esc(m.name)}</b><div class="muted">${esc(m.email)}</div></td><td class="mono">${esc(m.sms_id)}</td>
            <td class="num"><b>GH₵${money(m.debt)}</b></td><td>${esc(dayLabel(m.next_due_date))}</td><td class="num"><b>${-daysFromToday(m.next_due_date)}</b></td></tr>`).join("")}
          </tbody></table></div>` : ""}
        <div class="section-t">Latest activity</div>
        <div class="card table-wrap">${latest.length ? `<table><tbody>${latest.map((t) => `<tr><td><b>${esc(t.member?.name || "—")}</b><div class="muted">${esc(date(t.created_at))}</div></td>
          <td>${esc(kindLabel(t))}</td><td class="num"><b>GH₵${money(t.amount)}</b></td><td>${chip(t.status)}</td></tr>`).join("")}</tbody></table>` : '<div class="empty">No transactions yet.</div>'}</div>`;
      wireRefresh(el); shellCount();
    },

    async approvals(el) {
      const id = state.inst.id;
      const [txs, ms] = await Promise.all([api.txs(id, { status: "awaiting_approval" }), api.members(id)]);
      state.awaiting = txs.length; shellCount();
      const byId = Object.fromEntries(ms.map((m) => [m.user_id, m]));
      const loans = txs.filter((t) => t.kind === "loan"), payments = txs.filter((t) => t.kind !== "loan");
      const who = (t) => `<div><b>${esc(t.member?.name || "—")}</b> <span class="muted">• SMS ID <span class="mono">${esc(t.member?.sms_id ?? "—")}</span></span></div>
            <div class="muted">${esc(date(t.created_at))}</div>`;
      const payCard = (t) => `
        <div class="card approval" data-id="${esc(t.id)}">
          ${t.receipt_path ? `<img class="thumb" data-path="${esc(t.receipt_path)}" alt="Screenshot or receipt photo">` : `<div class="thumb none">No photo</div>`}
          <div class="info">
            <div class="kind">${esc(kindLabel(t))}</div>
            <div class="amt">GH₵${money(t.amount)}</div>
            ${who(t)}
            ${t.momo_ref ? `<div class="ref">MoMo transaction ID: <span class="mono">${esc(t.momo_ref)}</span></div>` : ""}
            ${t.kind === "repay" ? `<div class="muted">Current debt ₵${money(byId[t.user_id]?.debt)}</div>` : ""}
            ${t.member_note ? `<div class="muted">Member note: ${esc(t.member_note)}</div>` : ""}
          </div>
          <div class="actions"><button class="btn dark" data-act="approve">✓ Approve</button><button class="btn danger" data-act="reject">✕ Reject</button></div>
        </div>`;
      const loanCard = (t) => { const m = byId[t.user_id]; return `
        <div class="card approval" data-id="${esc(t.id)}">
          <div class="info">
            <div class="kind">${esc(kindLabel(t))}</div>
            <div class="amt">GH₵${money(t.amount)}</div>
            ${who(t)}
            <div class="ref">${MANUAL ? "Send to" : "Pay to"}: <span class="mono">${esc(t.phone || "—")}</span> (${esc(t.network || "—")})</div>
            ${Number(t.fee) > 0 ? `<div class="muted">Fee ₵${money(t.fee)} added to debt</div>` : ""}
            <div class="muted">Current debt ₵${money(m?.debt)} • Unpaid loans ₵${money(m?.loan_principal)} • Contribution ₵${money(m?.contribution)}</div>
            ${m?.is_overdue ? `<div class="late">Overdue since ${esc(dayLabel(m.next_due_date))}</div>` : ""}
          </div>
          <div class="actions"><button class="btn dark" data-act="loan">✓ ${MANUAL ? "Mark as sent" : "Approve"}</button><button class="btn danger" data-act="reject">✕ Reject</button></div>
        </div>`; };
      el.innerHTML = `<h2>Approvals<span class="sp"></span>${refreshBtn}</h2>
        ${MANUAL ? `<div class="card notice">ⓘ Check the MoMo transaction in your MoMo history before approving.</div>
          ${!state.inst.momo_number ? `<div class="card notice warn">Members can't pay by MoMo yet: add your MoMo number in <a href="#/settings">Settings</a>.</div>` : ""}` : ""}
        <div class="section-t">${MANUAL ? "Payments to check" : "Receipts to check"} (${payments.length})</div>
        ${payments.length ? payments.map(payCard).join("") : `<div class="card empty">No ${MANUAL ? "payments" : "receipts"} waiting.</div>`}
        <div class="section-t">Loan requests (${loans.length})</div>
        ${loans.length ? loans.map(loanCard).join("") : '<div class="card empty">No loan requests waiting.</div>'}`;
      wireRefresh(el);
      el.querySelectorAll("img.thumb").forEach(async (img) => {
        try { const url = await api.receiptUrl(img.dataset.path); img.src = url; img.onclick = () => showPhoto(url); } catch (_) { img.alt = "Photo unavailable"; }
      });
      el.querySelectorAll(".approval").forEach((card) => {
        const t = txs.find((x) => x.id === card.dataset.id);
        card.querySelectorAll("[data-act]").forEach((b) => b.onclick = async () => {
          const act = b.dataset.act, name = t.member?.name || "The member";
          if (act === "loan") {
            const r = await loanBox(t); if (!r) return;
            await run(b, async () => {
              if (MANUAL) { await api.payoutLoan(t.id, r.ref, r.note, r.due); toast("Loan marked as sent"); }
              else {
                const res = await api.decideLoan(t.id, true, r.note, r.due);
                toast(res.status === "failed" ? "Approved, but the payout failed. See Transactions." : "Loan approved and sent to MoMo");
              }
              await route();
            });
            return;
          }
          const approve = act === "approve";
          const body = !approve ? `${name} will see that it was rejected.`
            : t.momo_ref ? `Only approve if you can see MoMo transaction ${t.momo_ref} for GH₵${money(t.amount)} in your MoMo history.`
            : t.kind === "repay" ? `GH₵${money(t.amount)} will be taken off ${name}'s debt.` : `GH₵${money(t.amount)} will be added to ${name}'s contribution.`;
          const note = await confirmBox(`${approve ? "Approve" : "Reject"} ${kindLabel(t).replace(/^\w/, (c) => c.toLowerCase())} of GH₵${money(t.amount)}?`, body, approve ? "Approve" : "Reject", !approve);
          if (note === null) return;
          await run(b, async () => {
            if (t.kind === "loan" && !MANUAL) await api.decideLoan(t.id, false, note);
            else await api.reviewReceipt(t.id, approve, note);
            toast(t.kind === "loan" ? "Loan request rejected" : approve ? "Approved" : "Rejected");
            await route();
          });
        });
      });
    },

    async transactions(el) {
      const q = new URLSearchParams(location.hash.split("?")[1] || "");
      const kind = q.get("kind") || "", status = q.get("status") || "";
      const txs = await api.txs(state.inst.id, { kind: kind || undefined, status: status || undefined });
      const opt = (v, l, cur) => `<option value="${v}" ${v === cur ? "selected" : ""}>${l}</option>`;
      const canDue = (t) => t.kind === "loan" && ["awaiting_approval", "pending", "success"].includes(t.status);
      const dueCell = (t) => t.kind !== "loan" ? "" : `${t.due_date ? `<span class="${t.status === "success" && daysFromToday(t.due_date) < 0 ? "late" : ""}">${esc(dayLabel(t.due_date))}</span>` : '<span class="muted">—</span>'}
        ${canDue(t) ? `<button class="link small" data-due="${esc(t.id)}">${t.due_date ? "Change" : "Set"}</button>` : ""}`;
      el.innerHTML = `<h2>Transactions<span class="sp"></span>${refreshBtn}</h2>
        <div class="filters">
          <select class="in" id="fk">${opt("", "All types", kind)}${opt("pay", "Contributions", kind)}${opt("loan", "Loans", kind)}${opt("repay", "Repayments", kind)}</select>
          <select class="in" id="fs">${opt("", "All statuses", status)}${Object.entries(STATUS).map(([k, l]) => opt(k, l, status)).join("")}</select>
          <button class="btn small ghost" id="csv">⇩ Download CSV</button>
        </div>
        <div class="card table-wrap">${txs.length ? `<table><thead><tr><th>Date</th><th>Member</th><th>Type</th><th class="num">Amount</th><th class="num">Fee</th><th>Method</th><th>Status</th><th>Loan due</th><th>Reference</th></tr></thead><tbody>
          ${txs.map((t) => `<tr><td>${esc(date(t.created_at))}</td><td>${esc(t.member?.name || "—")}</td><td>${esc(kindLabel(t))}</td><td class="num">${money(t.amount)}</td><td class="num">${money(t.fee)}</td>
            <td>${t.channel === "receipt" ? "Receipt" : t.channel === "manual" ? (t.kind === "loan" ? esc(`To ${t.phone || "—"}`) + (t.payout_ref ? ` <span class="mono muted">${esc(t.payout_ref)}</span>` : "") : `MoMo <span class="mono muted">${esc(t.momo_ref || "")}</span>`) : esc(`${t.network} ${t.phone}`)}</td><td>${chip(t.status)}</td>
            <td>${dueCell(t)}</td><td class="mono" style="font-size:12px">${esc(t.reference)}</td></tr>`).join("")}
          </tbody></table>` : '<div class="empty">No transactions match.</div>'}</div>
        ${txs.length >= 200 ? '<p class="muted">Showing the latest 200. Use the filters to narrow down.</p>' : ""}`;
      wireRefresh(el);
      const go = () => { const p = new URLSearchParams(); const k = el.querySelector("#fk").value, s = el.querySelector("#fs").value; if (k) p.set("kind", k); if (s) p.set("status", s); location.hash = "#/transactions" + (p.toString() ? "?" + p : ""); };
      el.querySelector("#fk").onchange = go; el.querySelector("#fs").onchange = go;
      el.querySelectorAll("[data-due]").forEach((b) => b.onclick = async () => {
        const t = txs.find((x) => x.id === b.dataset.due);
        const due = await dueBox(t); if (!due) return;
        await run(b, async () => { await api.setDue(t.id, due); toast("Due date saved"); await route(); });
      });
      el.querySelector("#csv").onclick = () => {
        const rows = [["date", "member", "sms_id", "type", "amount", "fee", "total", "network", "phone", "status", "due_date", "reference", "momo_transaction_id", "payout_transaction_id"],
          ...txs.map((t) => [t.created_at, t.member?.name, t.member?.sms_id, kindLabel(t), t.amount, t.fee, t.total, t.network, t.phone, t.status, t.due_date, t.reference, t.momo_ref, t.payout_ref])];
        const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
        const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `sms-transactions-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
      };
    },

    async members(el) {
      const ms = await api.members(state.inst.id);
      el.innerHTML = `<h2>Members (${ms.length})<span class="sp"></span>${refreshBtn}</h2>
        <div class="filters"><input class="in" id="q" placeholder="Search name, email or SMS ID" style="min-width:300px"></div>
        <div class="card table-wrap"><table><thead><tr><th>Name</th><th>SMS ID</th><th>Email</th><th class="num">Contribution</th><th class="num">Debt</th><th>Next loan due</th><th class="num">Loans awaiting</th></tr></thead><tbody id="rows"></tbody></table>
        ${ms.length ? "" : `<div class="empty">No members yet. Share the join code <b class="mono">${esc(state.inst.join_code)}</b> with your members.</div>`}</div>
        <p class="muted">To change a loan's due date, open <a href="#/transactions?kind=loan">Transactions → Loans</a>.</p>`;
      wireRefresh(el);
      const draw = (q) => { el.querySelector("#rows").innerHTML = ms.filter((m) => `${m.name} ${m.email} ${m.sms_id}`.toLowerCase().includes(q.toLowerCase())).map((m) => `<tr class="${m.is_overdue ? "overdue-row" : ""}">
        <td><b>${esc(m.name)}</b></td><td class="mono">${esc(m.sms_id)}</td><td>${esc(m.email)}</td><td class="num">${money(m.contribution)}</td>
        <td class="num" style="color:${Number(m.debt) > 0 ? "var(--red)" : "inherit"}">${money(m.debt)}</td>
        <td>${m.next_due_date ? `${esc(dayLabel(m.next_due_date))}${m.is_overdue ? ' <span class="chip rejected">● Overdue</span>' : ""}` : '<span class="muted">—</span>'}</td>
        <td class="num">${money(m.pending_loans)}</td></tr>`).join(""); };
      draw(""); el.querySelector("#q").oninput = (e) => draw(e.target.value);
    },

    async settings(el) {
      const i = state.inst;
      const local = i.momo_number ? "0" + String(i.momo_number).replace(/^\+233/, "") : "";
      el.innerHTML = `<h2>Settings</h2><div style="max-width:560px">
        <form class="card" id="sf"><div class="section-t" style="margin-top:0">Institution</div>
          <label class="field"><span>Name</span><input class="in" id="name" value="${esc(i.name)}" maxlength="120"></label>
          <label class="field"><span>Minimum contribution (GH₵)</span><input class="in" id="min" type="number" min="0" step="0.01" value="${esc(i.min_contribution)}"></label>
          <label class="field"><span>Maximum unpaid loan per member (GH₵${MANUAL ? "" : ", fees not counted"})</span><input class="in" id="max" type="number" min="0" step="0.01" value="${esc(i.max_loan)}"></label>
          ${MANUAL ? `<div class="section-t">MoMo for payments</div>
          <p class="muted">Members send contributions and loan repayments to this number, then enter the MoMo transaction ID in the app for you to approve.</p>
          <label class="field"><span>MoMo number</span><input class="in mono" id="mnum" inputmode="tel" placeholder="e.g. 0241234567" value="${esc(local)}"></label>
          <label class="field"><span>Account name (as it shows on MoMo)</span><input class="in" id="mname" maxlength="120" value="${esc(i.momo_name || "")}"></label>
          <label class="field"><span>Network</span><select class="in" id="mnet"><option value="">Choose network</option>
            ${Object.entries(NETWORKS).map(([k, l]) => `<option value="${k}" ${i.momo_network === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>`
          : `<label class="field"><span>Fee (%) added on top of MoMo payments and loans</span><input class="in" id="fee" type="number" min="0" max="20" step="0.01" value="${esc((Number(i.fee_rate) * 100).toFixed(2))}"></label>
          <p class="muted">The Terms & Conditions tell members the fee is 2%. If you change it, update the terms in the app too.</p>`}
          <div style="height:18px"></div><button class="btn dark" id="save">Save</button></form>
        <div style="height:18px"></div>
        <form class="card" id="af"><div class="section-t" style="margin-top:0">Admins</div>
          <p class="muted">Add another admin. They must create an SMS account first (on this site or in the app).</p>
          <label class="field"><span>Email</span><input class="in" id="aemail" type="email" placeholder="colleague@institution.org"></label>
          <div style="height:18px"></div><button class="btn" id="add">Add admin</button></form></div>`;
      el.querySelector("#sf").onsubmit = (ev) => { ev.preventDefault(); run(el.querySelector("#save"), async () => {
        const name = el.querySelector("#name").value.trim();
        const min = Number(el.querySelector("#min").value), max = Number(el.querySelector("#max").value);
        if (name.length < 2 || !(min >= 0) || !(max >= 0)) throw new Error("Check the name and amounts.");
        const v = { name, min_contribution: min, max_loan: max };
        if (MANUAL) {
          const num = normPhone(el.querySelector("#mnum").value), mname = el.querySelector("#mname").value.trim(), mnet = el.querySelector("#mnet").value;
          if (num === false) throw new Error("Enter a valid Ghana MoMo number, e.g. 0241234567.");
          if (num && (mname.length < 2 || !mnet)) throw new Error("Enter the MoMo account name and choose the network.");
          Object.assign(v, { momo_number: num, momo_name: num ? mname : null, momo_network: num ? mnet : null });
        } else {
          const fee = Number(el.querySelector("#fee").value) / 100;
          if (!(fee >= 0 && fee <= 0.2)) throw new Error("The fee must be between 0 and 20%.");
          v.fee_rate = fee;
        }
        const upd = await api.saveSettings(i.id, v);
        Object.assign(i, upd); toast("Settings saved"); await route();
      }); };
      el.querySelector("#af").onsubmit = (ev) => { ev.preventDefault(); run(el.querySelector("#add"), async () => {
        await api.addAdmin(i.id, el.querySelector("#aemail").value.trim()); el.querySelector("#aemail").value = ""; toast("Admin added");
      }); };
    },
  };

  function shellCount() {
    const a = document.querySelector('.nav[href="#/approvals"]'); if (!a) return;
    a.querySelector(".count")?.remove();
    if (state.awaiting) a.insertAdjacentHTML("beforeend", `<span class="count">${state.awaiting}</span>`);
  }

  // ------------------------------------------------------------------ start
  window.addEventListener("hashchange", () => { if (state.inst) route(); });
  let signedIn = null;
  db.auth.onAuthStateChange((_event, session) => {
    const now = !!session;
    if (now === signedIn) return; // ignore token refreshes
    signedIn = now;
    if (now) setTimeout(boot, 0); else { state.inst = null; renderAuth(); }
  });
})();
