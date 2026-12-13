// SMS Admin website. Plain JavaScript, no build step.
// Talks to the same Supabase project as the member app (tables, RPCs, Edge Functions, receipts bucket).
"use strict";

(function () {
  const cfg = window.SMS_CONFIG || {};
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
  const kindLabel = (t) => t.channel === "receipt" ? "Contribution (receipt)" : ({ pay: "Contribution", loan: "SMS Loan", repay: "Loan Repayment" }[t.kind] || t.kind);

  const ERR = {
    NOT_ADMIN: "You are not an admin of this institution.", NOT_AWAITING: "This was already decided.",
    NO_SUCH_USER: "No SMS account uses that email yet. Ask them to sign up first.", NOT_SIGNED_IN: "Please log in again.",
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
    async decideLoan(id, approve, note) {
      const { data, error } = await db.functions.invoke("admin-loan-decision", { body: { id, approve, note } });
      if (error) throw error; return data;
    },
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
      if (code) { must(await db.auth.verifyOtp({ email, token: document.getElementById("code").value.trim(), type: "signup" })); return; }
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
      must(await db.auth.verifyOtp({ email, token: document.getElementById("code").value.trim(), type: "recovery" }));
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
      const stat = (k, v, color = "", extra = "") => `<div class="card stat ${extra}"><div class="k">${k}</div><div class="v" style="color:${color || "inherit"}">${v}</div></div>`;
      el.innerHTML = `<h2>Dashboard<span class="sp"></span>${refreshBtn}</h2>
        <div class="stats">
          ${stat("Contributions in", "GH₵" + money(s.contributions_in), "var(--gd)")}
          ${stat("Loans paid out", "GH₵" + money(s.loans_out), "var(--red)")}
          ${stat("Loan repayments in", "GH₵" + money(s.repayments_in))}
          ${stat("Outstanding debt", "GH₵" + money(debt), "var(--red)")}
          ${stat("Fees collected", "GH₵" + money(s.fees))}
          ${stat("Members", esc(s.members))}
          <a href="#/approvals" style="text-decoration:none;color:inherit">${stat("Awaiting approval", esc(s.awaiting_approval), "var(--amber)", "click")}</a>
        </div>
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
      el.innerHTML = `<h2>Approvals<span class="sp"></span>${refreshBtn}</h2>` + (txs.length ? txs.map((t) => `
        <div class="card approval" data-id="${esc(t.id)}">
          ${t.receipt_path ? `<img class="thumb" data-path="${esc(t.receipt_path)}" alt="Receipt photo">` : ""}
          <div class="info">
            <div class="kind">${esc(kindLabel(t))}</div>
            <div class="amt">GH₵${money(t.amount)}</div>
            <div><b>${esc(t.member?.name || "—")}</b> <span class="muted">• SMS ID <span class="mono">${esc(t.member?.sms_id ?? "—")}</span></span></div>
            <div class="muted">${esc(date(t.created_at))}</div>
            ${t.kind === "loan" ? `<div class="muted">Pay to ${esc(t.phone)} (${esc(t.network)})</div>
              <div class="muted">Fee ₵${money(t.fee)} added to debt • Current debt ₵${money(byId[t.user_id]?.debt)} • Unpaid loans ₵${money(byId[t.user_id]?.loan_principal)}</div>` : ""}
            ${t.member_note ? `<div class="muted">Member note: ${esc(t.member_note)}</div>` : ""}
          </div>
          <div class="actions"><button class="btn dark" data-act="approve">✓ Approve</button><button class="btn danger" data-act="reject">✕ Reject</button></div>
        </div>`).join("") : '<div class="card empty">Nothing waiting for approval.</div>');
      wireRefresh(el);
      el.querySelectorAll("img.thumb").forEach(async (img) => {
        try { const url = await api.receiptUrl(img.dataset.path); img.src = url; img.onclick = () => showPhoto(url); } catch (_) { img.alt = "Photo unavailable"; }
      });
      el.querySelectorAll(".approval").forEach((card) => {
        const t = txs.find((x) => x.id === card.dataset.id);
        card.querySelectorAll("[data-act]").forEach((b) => b.onclick = async () => {
          const approve = b.dataset.act === "approve", name = t.member?.name || "The member";
          const body = t.kind === "loan" && approve ? `GH₵${money(t.amount)} will be sent from your Paystack balance to ${t.phone} (${t.network}) right away.`
            : t.channel === "receipt" && approve ? `GH₵${money(t.amount)} will be added to ${name}'s contribution.` : `${name} will see that it was rejected.`;
          const note = await confirmBox(`${approve ? "Approve" : "Reject"} ${kindLabel(t).toLowerCase()} of GH₵${money(t.amount)}?`, body, approve ? "Approve" : "Reject", !approve);
          if (note === null) return;
          await run(b, async () => {
            if (t.kind === "loan") {
              const r = await api.decideLoan(t.id, approve, note);
              toast(!approve ? "Loan rejected" : r.status === "failed" ? "Approved, but the payout failed. See Transactions." : "Loan approved and sent to MoMo");
            } else {
              await api.reviewReceipt(t.id, approve, note); toast(approve ? "Receipt approved" : "Receipt rejected");
            }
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
      el.innerHTML = `<h2>Transactions<span class="sp"></span>${refreshBtn}</h2>
        <div class="filters">
          <select class="in" id="fk">${opt("", "All types", kind)}${opt("pay", "Contributions", kind)}${opt("loan", "Loans", kind)}${opt("repay", "Repayments", kind)}</select>
          <select class="in" id="fs">${opt("", "All statuses", status)}${Object.entries(STATUS).map(([k, l]) => opt(k, l, status)).join("")}</select>
          <button class="btn small ghost" id="csv">⇩ Download CSV</button>
        </div>
        <div class="card table-wrap">${txs.length ? `<table><thead><tr><th>Date</th><th>Member</th><th>Type</th><th class="num">Amount</th><th class="num">Fee</th><th>Method</th><th>Status</th><th>Reference</th></tr></thead><tbody>
          ${txs.map((t) => `<tr><td>${esc(date(t.created_at))}</td><td>${esc(t.member?.name || "—")}</td><td>${esc(kindLabel(t))}</td><td class="num">${money(t.amount)}</td><td class="num">${money(t.fee)}</td>
            <td>${t.channel === "receipt" ? "Receipt" : esc(`${t.network} ${t.phone}`)}</td><td>${chip(t.status)}</td><td class="mono" style="font-size:12px">${esc(t.reference)}</td></tr>`).join("")}
          </tbody></table>` : '<div class="empty">No transactions match.</div>'}</div>
        ${txs.length >= 200 ? '<p class="muted">Showing the latest 200. Use the filters to narrow down.</p>' : ""}`;
      wireRefresh(el);
      const go = () => { const p = new URLSearchParams(); const k = el.querySelector("#fk").value, s = el.querySelector("#fs").value; if (k) p.set("kind", k); if (s) p.set("status", s); location.hash = "#/transactions" + (p.toString() ? "?" + p : ""); };
      el.querySelector("#fk").onchange = go; el.querySelector("#fs").onchange = go;
      el.querySelector("#csv").onclick = () => {
        const rows = [["date", "member", "sms_id", "type", "amount", "fee", "total", "network", "phone", "status", "reference"],
          ...txs.map((t) => [t.created_at, t.member?.name, t.member?.sms_id, kindLabel(t), t.amount, t.fee, t.total, t.network, t.phone, t.status, t.reference])];
        const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
        const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = `sms-transactions-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
      };
    },

    async members(el) {
      const ms = await api.members(state.inst.id);
      el.innerHTML = `<h2>Members (${ms.length})<span class="sp"></span>${refreshBtn}</h2>
        <div class="filters"><input class="in" id="q" placeholder="Search name, email or SMS ID" style="min-width:300px"></div>
        <div class="card table-wrap"><table><thead><tr><th>Name</th><th>SMS ID</th><th>Email</th><th class="num">Contribution</th><th class="num">Debt</th><th class="num">Loans awaiting</th></tr></thead><tbody id="rows"></tbody></table>
        ${ms.length ? "" : `<div class="empty">No members yet. Share the join code <b class="mono">${esc(state.inst.join_code)}</b> with your members.</div>`}</div>`;
      wireRefresh(el);
      const draw = (q) => { el.querySelector("#rows").innerHTML = ms.filter((m) => `${m.name} ${m.email} ${m.sms_id}`.toLowerCase().includes(q.toLowerCase())).map((m) => `<tr>
        <td><b>${esc(m.name)}</b></td><td class="mono">${esc(m.sms_id)}</td><td>${esc(m.email)}</td><td class="num">${money(m.contribution)}</td>
        <td class="num" style="color:${Number(m.debt) > 0 ? "var(--red)" : "inherit"}">${money(m.debt)}</td><td class="num">${money(m.pending_loans)}</td></tr>`).join(""); };
      draw(""); el.querySelector("#q").oninput = (e) => draw(e.target.value);
    },

    async settings(el) {
      const i = state.inst;
      el.innerHTML = `<h2>Settings</h2><div style="max-width:560px">
        <form class="card" id="sf"><div class="section-t" style="margin-top:0">Institution</div>
          <label class="field"><span>Name</span><input class="in" id="name" value="${esc(i.name)}" maxlength="120"></label>
          <label class="field"><span>Minimum contribution (GH₵)</span><input class="in" id="min" type="number" min="0" step="0.01" value="${esc(i.min_contribution)}"></label>
          <label class="field"><span>Maximum unpaid loan per member (GH₵, fees not counted)</span><input class="in" id="max" type="number" min="0" step="0.01" value="${esc(i.max_loan)}"></label>
          <label class="field"><span>Fee (%) added on top of MoMo payments and loans</span><input class="in" id="fee" type="number" min="0" max="20" step="0.01" value="${esc((Number(i.fee_rate) * 100).toFixed(2))}"></label>
          <div style="height:18px"></div><button class="btn dark" id="save">Save</button></form>
        <div style="height:18px"></div>
        <form class="card" id="af"><div class="section-t" style="margin-top:0">Admins</div>
          <p class="muted">Add another admin. They must create an SMS account first (on this site or in the app).</p>
          <label class="field"><span>Email</span><input class="in" id="aemail" type="email" placeholder="colleague@institution.org"></label>
          <div style="height:18px"></div><button class="btn" id="add">Add admin</button></form></div>`;
      el.querySelector("#sf").onsubmit = (ev) => { ev.preventDefault(); run(el.querySelector("#save"), async () => {
        const fee = Number(el.querySelector("#fee").value) / 100, name = el.querySelector("#name").value.trim();
        const min = Number(el.querySelector("#min").value), max = Number(el.querySelector("#max").value);
        if (name.length < 2 || !(fee >= 0 && fee <= 0.2) || !(min >= 0) || !(max >= 0)) throw new Error("Check the values: fee must be between 0 and 20%.");
        const upd = await api.saveSettings(i.id, { name, min_contribution: min, max_loan: max, fee_rate: fee });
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
