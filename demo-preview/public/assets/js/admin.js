/* میم ر — Admin panel */

const el = (s, r=document) => r.querySelector(s);
const $ = el;
const esc = s => String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
const showToast = (msg, isError=false) => { const n=document.querySelector("[data-console-notice]") || document.querySelector("#admin-login-notice"); if(n){ n.textContent=msg; n.className=isError?"notice notice--error":"notice"; n.hidden=false; } };
let currentUser = null;

// --- auth ---
async function checkAuth() {
  const state = el("#admin-state");
  const loginCard = el("#admin-login-card");
  const loginSection = el("#admin-login-section");
  const app = el("#admin-app");
  try {
    const res = await fetch("/api/auth/me", { credentials: "include" });
    const data = await res.json();
    if (data?.user && data.user.role === "admin") {
      currentUser = data.user;
      if (state) state.hidden = true;
      if (loginSection) loginSection.hidden = true;
      if (loginCard) loginCard.hidden = true;
      if (app) app.hidden = false;
      const label = el("#admin-user-label");
      if (label) label.textContent = data.user.fullName + " (مدیر)";
      initTabs();
      loadStats();
      loadUsers();
      loadEvents();
      loadBooks();
      loadProducts();
      loadAdminRequests();
      loadAnnouncements();
      return;
    }
    // not admin
    if (state) { state.textContent = "برای دسترسی به پنل مدیریت وارد شوید."; state.className = "notice"; }
    if (loginCard) loginCard.hidden = false;
  } catch {
    if (state) { state.textContent = "خطا در ارتباط با سرور."; state.className = "notice notice--error"; }
    if (loginCard) loginCard.hidden = false;
  }
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const form = e.target;
  const notice = el("#admin-login-notice");
  const identifier = form.identifier?.value?.trim();
  const password = form.password?.value || "";
  if (!identifier || !password) { if(notice){notice.textContent="فیلدها الزامی است."; notice.className="notice notice--error";} return;}
  const btn = form.querySelector("button[type=submit]");
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("/api/auth/login", { method:"POST", headers:{"Content-Type":"application/json"}, credentials:"include", body: JSON.stringify({ identifier, password })});
    const data = await res.json();
    if (!res.ok || !data.ok) { if(notice){notice.textContent=data.error||"ورود ناموفق."; notice.className="notice notice--error";} return; }
    if (data.user?.role !== "admin") { if(notice){notice.textContent="شما دسترسی مدیر ندارید."; notice.className="notice notice--error";} await fetch("/api/auth/logout",{method:"POST",credentials:"include"}); return; }
    location.reload();
  } catch { if(notice){notice.textContent="خطا در ارتباط."; notice.className="notice notice--error";} }
  finally { if(btn) btn.disabled=false; }
}

// --- tabs ---
function initTabs() {
  const tabs = document.querySelectorAll("[data-tab]");
  const panels = document.querySelectorAll("[data-panel]");
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      for (const t of tabs) { t.classList.remove("is-active"); t.setAttribute("aria-selected","false"); }
      tab.classList.add("is-active"); tab.setAttribute("aria-selected","true");
      const target = tab.getAttribute("data-tab");
      for (const p of panels) p.hidden = p.getAttribute("data-panel") !== target;
    });
  }
}

// --- stats ---
async function loadStats() {
  const grid = el("#stats-grid");
  if (!grid) return;
  try {
    const res = await fetch("/api/admin/stats", { credentials:"include" });
    const data = await res.json();
    if (!data.ok) { grid.innerHTML = `<p class="muted">${esc(data.error||"خطا")}</p>`; return; }
    const s = data.stats;
    grid.innerHTML = `
      <div class="stat"><span class="stat__value">${s.totalUsers}</span><span class="stat__label">کاربران</span></div>
      <div class="stat"><span class="stat__value">${s.totalEvents}</span><span class="stat__label">رویدادها (${s.activeEvents} فعال)</span></div>
      <div class="stat"><span class="stat__value">${s.totalRegs}</span><span class="stat__label">ثبت‌نام‌ها</span></div>
      <div class="stat"><span class="stat__value">${s.pendingRequests}</span><span class="stat__label">در انتظار بررسی</span></div>
      <div class="stat"><span class="stat__value">${s.totalBooks}</span><span class="stat__label">کتاب‌ها</span></div>
      <div class="stat"><span class="stat__value">${s.totalProducts}</span><span class="stat__label">محصولات</span></div>
      <div class="stat"><span class="stat__value">${s.totalViews}</span><span class="stat__label">بازدید صفحات</span></div>
      <div class="stat"><span class="stat__value">${(s.pendingRequests + s.totalRegs)}</span><span class="stat__label">تعاملات کل</span></div>
    `;
    // top events
    const topEl = el("#stats-top-events");
    if (topEl && data.topEvents) {
      topEl.innerHTML = data.topEvents.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>رویداد</th><th>ثبت‌نام</th></tr></thead><tbody>${data.topEvents.map(e=>`<tr><td>${esc(e.title)}</td><td>${e.regCount}</td></tr>`).join("")}</tbody></table></div>` : `<p class="muted">هنوز ثبت‌نامی وجود ندارد.</p>`;
    }
    // trend as simple bars
    const charts = el("#stats-charts");
    if (charts && data.trend?.length) {
      charts.innerHTML = `<h3>ثبت‌نام ۱۴ روز اخیر</h3><div style="display:flex;align-items:end;gap:4px;block-size:4rem;">${data.trend.map(d=>`<div title="${d.day}: ${d.count}" style="flex:1;background:var(--accent);border-radius:4px 4px 0 0;block-size:${Math.max(4, d.count*8)}px;min-block-size:4px;"></div>`).join("")}</div>`;
    }
  } catch { grid.innerHTML = `<p class="muted">خطا در بارگذاری آمار.</p>`; }
}

// --- users ---
async function loadUsers(q="") {
  const body = el("#users-body");
  if (!body) return;
  body.innerHTML = `<tr><td colspan="7">در حال بارگذاری…</td></tr>`;
  try {
    const params = new URLSearchParams({ limit: "50" });
    if (q) params.set("q", q);
    const res = await fetch(`/api/admin/users?${params}`, { credentials:"include" });
    const data = await res.json();
    if (!data.ok) { body.innerHTML = `<tr><td colspan="7">${esc(data.error||"خطا")}</td></tr>`; return; }
    if (!data.items.length) { body.innerHTML = `<tr><td colspan="7">کاربری یافت نشد.</td></tr>`; return; }
    body.innerHTML = data.items.map(u=>`
      <tr>
        <td>${esc(u.fullName)}</td>
        <td dir="ltr">${esc(u.email||"—")}</td>
        <td dir="ltr">${esc(u.mobile||"—")}</td>
        <td><span class="pill ${u.role==="admin"?"pill--gold":""}">${u.role==="admin"?"مدیر":"کاربر"}</span></td>
        <td><span class="pill ${u.status==="active"?"pill--gold":u.status==="suspended"?"pill--rose":""}">${u.status==="active"?"فعال":"مسدود"}</span></td>
        <td>${esc(u.createdAt?.slice(0,10)||"")}</td>
        <td>
          <button class="btn btn--ghost btn--sm" type="button" data-user-action="toggle-status" data-id="${u.id}" data-status="${u.status}">${u.status==="active"?"مسدود":"فعال‌سازی"}</button>
          ${u.role!=="admin"?`<button class="btn btn--ghost btn--sm" type="button" data-user-action="make-admin" data-id="${u.id}">مدیر کن</button>`:`<button class="btn btn--ghost btn--sm" type="button" data-user-action="remove-admin" data-id="${u.id}">حذف مدیریت</button>`}
        </td>
      </tr>
    `).join("");
    body.querySelectorAll("[data-user-action]").forEach(btn=>{
      btn.addEventListener("click", async ()=>{
        const id=btn.getAttribute("data-id"), action=btn.getAttribute("data-user-action");
        let payload={};
        if(action==="toggle-status") payload={status: btn.getAttribute("data-status")==="active"?"suspended":"active"};
        else if(action==="make-admin") payload={role:"admin"};
        else if(action==="remove-admin") payload={role:"user"};
        try{
          const r=await fetch(`/api/admin/users/${id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
          if(r.ok) loadUsers(el("#users-search")?.value||"");
          else showToast("خطا در انجام عملیات.", true);
        }catch{ showToast("خطا در انجام عملیات.", true); }
      });
    });
  } catch { body.innerHTML = `<tr><td colspan="7">خطا در ارتباط.</td></tr>`; }
}

// --- events ---
let editingEventId = null;
async function loadEvents() {
  const body=el("#events-body"); if(!body) return;
  body.innerHTML=`<tr><td colspan="6">در حال بارگذاری…</td></tr>`;
  try{
    const res=await fetch("/api/admin/events?limit=50",{credentials:"include"});
    const data=await res.json();
    if(!data.ok){body.innerHTML=`<tr><td colspan="6">${esc(data.error||"خطا")}</td></tr>`; return;}
    if(!data.items.length){body.innerHTML=`<tr><td colspan="6">رویدادی وجود ندارد.</td></tr>`; return;}
    body.innerHTML=data.items.map(e=>`
      <tr>
        <td>${esc(e.title)}</td>
        <td><span class="tag">${esc(e.category)}</span></td>
        <td dir="ltr">${esc(e.eventDate||"—")}</td>
        <td><span class="pill ${e.status==="published"?"pill--gold":e.status==="draft"?"":"pill--muted"}">${e.status==="published"?"منتشر شده":e.status==="draft"?"پیش‌نویس":"بایگانی"}</span></td>
        <td>${e.capacity?`${esc(e.category)} capacity`:""}<button class="btn btn--ghost btn--sm" type="button" data-event-view="${e.id}">شرکت‌کنندگان</button></td>
        <td>
          <button class="btn btn--ghost btn--sm" type="button" data-event-edit="${e.id}">ویرایش</button>
          <button class="btn btn--ghost btn--sm" type="button" data-event-delete="${e.id}">حذف</button>
        </td>
      </tr>
    `).join("");
    body.querySelectorAll("[data-event-edit]").forEach(b=>b.addEventListener("click",()=>openEventForm(Number(b.getAttribute("data-event-edit")))));
    body.querySelectorAll("[data-event-delete]").forEach(b=>b.addEventListener("click",async()=>{
      if(!confirm("حذف شود؟")) return;
      await fetch(`/api/admin/events/${b.getAttribute("data-event-delete")}`,{method:"DELETE",credentials:"include"});
      loadEvents();
    }));
    body.querySelectorAll("[data-event-view]").forEach(b=>b.addEventListener("click",()=>loadParticipants(Number(b.getAttribute("data-event-view")))));
  }catch{body.innerHTML=`<tr><td colspan="6">خطا.</td></tr>`;}
}
function openEventForm(id=null){
  const form=el("#event-form"), titleEl=el("#event-form-title");
  editingEventId=id;
  if(!form) return;
  form.hidden=false;
  if(titleEl) titleEl.textContent=id?"ویرایش رویداد":"رویداد جدید";
  if(id){
    fetch(`/api/events/${id}`,{credentials:"include"}).then(r=>r.json()).then(d=>{
      const e=d.event||d;
      form.title.value=e.title||""; form.slug.value=e.slug||""; form.summary.value=e.summary||""; form.description.value=e.description||"";
      form.category.value=e.category||"general"; form.location.value=e.location||""; form.eventDate.value=e.eventDate||""; form.eventTime.value=e.eventTime||"";
      form.capacity.value=e.capacity||""; form.price.value=e.price||""; form.image.value=e.image||""; form.status.value=e.status||"draft";
    }).catch(()=>{});
  } else { form.reset(); }
  form.scrollIntoView({behavior:"smooth",block:"nearest"});
}
async function loadParticipants(eventId){
  const wrap=el("#event-participants"), body=el("#participants-body");
  if(!wrap||!body) return;
  wrap.hidden=false;
  body.innerHTML=`<tr><td colspan="4">در حال بارگذاری…</td></tr>`;
  try{
    const res=await fetch(`/api/admin/events/${eventId}/registrations`,{credentials:"include"});
    const data=await res.json();
    if(!data.ok||!data.items.length){body.innerHTML=`<tr><td colspan="4">شرکت‌کننده‌ای وجود ندارد.</td></tr>`; return;}
    body.innerHTML=data.items.map(r=>`<tr><td>${esc(r.fullName)}</td><td dir="ltr">${esc(r.email||"")}</td><td dir="ltr">${esc(r.mobile||"")}</td><td>${esc(r.createdAt?.slice(0,10)||"")}</td></tr>`).join("");
  }catch{body.innerHTML=`<tr><td colspan="4">خطا.</td></tr>`;}
}

// --- books ---
let editingBookId=null;
async function loadBooks(){
  const body=el("#books-body"); if(!body) return;
  body.innerHTML=`<tr><td colspan="4">در حال بارگذاری…</td></tr>`;
  try{
    const res=await fetch("/api/admin/books?limit=50",{credentials:"include"});
    const data=await res.json();
    if(!data.ok){body.innerHTML=`<tr><td colspan="4">${esc(data.error||"خطا")}</td></tr>`; return;}
    if(!data.items.length){body.innerHTML=`<tr><td colspan="4">کتابی وجود ندارد.</td></tr>`; return;}
    body.innerHTML=data.items.map(b=>`<tr><td>${esc(b.title)}</td><td>${esc(b.author||"—")}</td><td><span class="pill ${b.status==="published"?"pill--gold":"pill--muted"}">${b.status==="published"?"منتشر":"پیش‌نویس"}</span></td><td><button class="btn btn--ghost btn--sm" data-book-edit="${b.id}">ویرایش</button><button class="btn btn--ghost btn--sm" data-book-delete="${b.id}">حذف</button></td></tr>`).join("");
    body.querySelectorAll("[data-book-edit]").forEach(b=>b.addEventListener("click",()=>openBookForm(Number(b.dataset.bookEdit))));
    body.querySelectorAll("[data-book-delete]").forEach(b=>b.addEventListener("click",async()=>{if(!confirm("حذف؟"))return; await fetch(`/api/admin/books/${b.dataset.bookDelete}`,{method:"DELETE",credentials:"include"}); loadBooks();}));
  }catch{body.innerHTML=`<tr><td colspan="4">خطا.</td></tr>`;}
}
function openBookForm(id=null){
  const form=el("#book-form"); if(!form) return;
  editingBookId=id; form.hidden=false;
  if(id){
    fetch(`/api/books/${id}`).then(r=>r.json()).then(d=>{
      const b=d.item||d;
      form.title.value=b.title||""; form.slug.value=b.slug||""; form.author.value=b.author||""; form.summary.value=b.summary||""; form.description.value=b.description||""; form.image.value=b.image||""; form.price.value=b.price||""; form.status.value=b.status||"draft";
    });
  } else form.reset();
  form.scrollIntoView({behavior:"smooth"});
}

// --- products ---
let editingProductId=null;
async function loadProducts(){
  const body=el("#products-body"); if(!body) return;
  body.innerHTML=`<tr><td colspan="4">در حال بارگذاری…</td></tr>`;
  try{
    const res=await fetch("/api/admin/products?limit=50",{credentials:"include"});
    const data=await res.json();
    if(!data.ok){body.innerHTML=`<tr><td colspan="4">${esc(data.error||"خطا")}</td></tr>`; return;}
    if(!data.items.length){body.innerHTML=`<tr><td colspan="4">محصولی وجود ندارد.</td></tr>`; return;}
    body.innerHTML=data.items.map(p=>`<tr><td>${esc(p.title)}</td><td>${p.price?Number(p.price).toLocaleString("fa-IR")+" ت":"رایگان"}</td><td><span class="pill ${p.status==="published"?"pill--gold":"pill--muted"}">${p.status==="published"?"منتشر":"پیش‌نویس"}</span></td><td><button class="btn btn--ghost btn--sm" data-product-edit="${p.id}">ویرایش</button><button class="btn btn--ghost btn--sm" data-product-delete="${p.id}">حذف</button></td></tr>`).join("");
    body.querySelectorAll("[data-product-edit]").forEach(b=>b.addEventListener("click",()=>openProductForm(Number(b.dataset.productEdit))));
    body.querySelectorAll("[data-product-delete]").forEach(b=>b.addEventListener("click",async()=>{if(!confirm("حذف؟"))return; await fetch(`/api/admin/products/${b.dataset.productDelete}`,{method:"DELETE",credentials:"include"}); loadProducts();}));
  }catch{body.innerHTML=`<tr><td colspan="4">خطا.</td></tr>`;}
}
function openProductForm(id=null){
  const form=el("#product-form"); if(!form) return;
  editingProductId=id; form.hidden=false;
  if(id){
    fetch(`/api/products/${id}`).then(r=>r.json()).then(d=>{
      const p=d.item||d;
      form.title.value=p.title||""; form.slug.value=p.slug||""; form.summary.value=p.summary||""; form.description.value=p.description||""; form.image.value=p.image||""; form.price.value=p.price||""; form.status.value=p.status||"draft";
    });
  } else form.reset();
  form.scrollIntoView({behavior:"smooth"});
}

// --- requests ---
async function loadAdminRequests(){
  const body=el("#admin-requests-body"), empty=el("#admin-requests-empty");
  if(!body) return;
  body.innerHTML=`<tr><td colspan="5">در حال بارگذاری…</td></tr>`;
  try{
    const res=await fetch("/api/admin/event-requests",{credentials:"include"});
    const data=await res.json();
    if(!data.ok){body.innerHTML=`<tr><td colspan="5">${esc(data.error||"خطا")}</td></tr>`; return;}
    if(!data.items.length){body.innerHTML=""; if(empty) empty.hidden=false; return;}
    if(empty) empty.hidden=true;
    const labels={pending:"در انتظار",approved:"تأیید شده",rejected:"رد شده",needs_revision:"نیاز به اصلاح",published:"منتشر شده"};
    body.innerHTML=data.items.map(r=>`
      <tr>
        <td>${esc(r.title)}</td>
        <td>${esc(r.userFullName||r.userId||"")}</td>
        <td><span class="pill">${esc(labels[r.status]||r.status)}</span></td>
        <td>${esc(r.createdAt?.slice(0,10)||"")}</td>
        <td>
          <select data-req-status="${r.id}" style="font-size:0.85rem;padding:0.2rem 0.4rem;border-radius:6px;background:var(--bg-800);border:1px solid var(--line);color:var(--text-primary);">
            <option value="pending" ${r.status==="pending"?"selected":""}>در انتظار</option>
            <option value="approved" ${r.status==="approved"?"selected":""}>تأیید</option>
            <option value="rejected" ${r.status==="rejected"?"selected":""}>رد</option>
            <option value="needs_revision" ${r.status==="needs_revision"?"selected":""}>نیاز به اصلاح</option>
            <option value="published" ${r.status==="published"?"selected":""}>انتشار</option>
          </select>
          <button class="btn btn--primary btn--sm" type="button" data-req-save="${r.id}">ذخیره</button>
        </td>
      </tr>
    `).join("");
    body.querySelectorAll("[data-req-save]").forEach(b=>{
      b.addEventListener("click", async()=>{
        const id=b.getAttribute("data-req-save");
        const sel=document.querySelector(`[data-req-status="${id}"]`);
        const status=sel?.value;
        b.disabled=true;
        try{
          const res=await fetch(`/api/admin/event-requests/${id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify({status})});
          if(res.ok){ b.textContent="ذخیره شد"; setTimeout(()=>{b.textContent="ذخیره"; b.disabled=false; loadAdminRequests(); loadStats();},1200); }
          else { b.disabled=false; showToast("خطا در انجام عملیات.", true); }
        }catch{ b.disabled=false; showToast("خطا در انجام عملیات.", true); }
      });
    });
  }catch{body.innerHTML=`<tr><td colspan="5">خطا.</td></tr>`;}
}

// --- announcements ---
async function loadAnnouncements(){
  const list=el("#announce-list"); if(!list) return;
  try{
    const res=await fetch("/api/admin/announcements",{credentials:"include"});
    const data=await res.json();
    if(!data.ok) return;
    // populate form with latest
    const latest=data.items?.[0];
    const form=el("#announce-form");
    if(latest && form){ form.text.value=latest.text||""; form.link.value=latest.link||""; form.enabled.checked=!!latest.enabled; }
    if(data.items.length>1){
      list.innerHTML=`<h4 style="margin-block-start:1rem;">سابقه</h4><div class="stack" style="gap:0.5rem;">${data.items.slice(1).map(a=>`<div class="card card--flat" style="padding:0.75rem;"><p>${esc(a.text)}</p><span class="tag">${a.enabled?"فعال":"غیرفعال"}</span> <button class="btn btn--ghost btn--sm" data-ann-delete="${a.id}">حذف</button></div>`).join("")}</div>`;
      list.querySelectorAll("[data-ann-delete]").forEach(b=>b.addEventListener("click",async()=>{await fetch(`/api/admin/announcements/${b.dataset.annDelete}`,{method:"DELETE",credentials:"include"}); loadAnnouncements();}));
    }
  }catch{}
}

// --- form handlers ---
function setupForms(){
  // event form
  const eventForm=el("#event-form");
  if(eventForm){
    eventForm.addEventListener("submit", async (e)=>{
      e.preventDefault();
      const notice=el("#event-form-notice");
      const fd=new FormData(eventForm);
      const payload=Object.fromEntries(fd.entries());
      // coerce numbers
      if(payload.capacity) payload.capacity=Number(payload.capacity);
      if(payload.price) payload.price=Number(payload.price);
      try{
        let res;
        if(editingEventId){
          res=await fetch(`/api/admin/events/${editingEventId}`,{method:"PATCH",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        } else {
          res=await fetch("/api/admin/events",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        }
        const data=await res.json();
        if(!res.ok||!data.ok){ if(notice){notice.textContent=data.error||"خطا"; notice.className="notice notice--error";} return; }
        if(notice){notice.textContent="ذخیره شد."; notice.className="notice notice--success";}
        eventForm.hidden=true; editingEventId=null; loadEvents(); loadStats();
      }catch{ if(notice){notice.textContent="خطا در ارتباط."; notice.className="notice notice--error";}}
    });
    el("#btn-new-event")?.addEventListener("click",()=>openEventForm(null));
    el("#btn-cancel-event")?.addEventListener("click",()=>{eventForm.hidden=true; editingEventId=null;});
  }
  // book form
  const bookForm=el("#book-form");
  if(bookForm){
    bookForm.addEventListener("submit", async(e)=>{
      e.preventDefault();
      const fd=new FormData(bookForm); const payload=Object.fromEntries(fd.entries());
      if(payload.price) payload.price=Number(payload.price);
      const notice=el("#book-form-notice");
      try{
        let res;
        if(editingBookId) res=await fetch(`/api/admin/books/${editingBookId}`,{method:"PATCH",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        else res=await fetch("/api/admin/books",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        const data=await res.json();
        if(!res.ok||!data.ok){if(notice){notice.textContent=data.error||"خطا"; notice.className="notice notice--error";}return;}
        bookForm.hidden=true; editingBookId=null; loadBooks(); loadStats();
      }catch{if(notice){notice.textContent="خطا"; notice.className="notice notice--error";}}
    });
    el("#btn-new-book")?.addEventListener("click",()=>openBookForm(null));
    el("#btn-cancel-book")?.addEventListener("click",()=>{bookForm.hidden=true; editingBookId=null;});
  }
  // product form
  const productForm=el("#product-form");
  if(productForm){
    productForm.addEventListener("submit", async(e)=>{
      e.preventDefault();
      const fd=new FormData(productForm); const payload=Object.fromEntries(fd.entries());
      if(payload.price) payload.price=Number(payload.price);
      const notice=el("#product-form-notice");
      try{
        let res;
        if(editingProductId) res=await fetch(`/api/admin/products/${editingProductId}`,{method:"PATCH",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        else res=await fetch("/api/admin/products",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
        const data=await res.json();
        if(!res.ok||!data.ok){if(notice){notice.textContent=data.error||"خطا"; notice.className="notice notice--error";}return;}
        productForm.hidden=true; editingProductId=null; loadProducts(); loadStats();
      }catch{if(notice){notice.textContent="خطا"; notice.className="notice notice--error";}}
    });
    el("#btn-new-product")?.addEventListener("click",()=>openProductForm(null));
    el("#btn-cancel-product")?.addEventListener("click",()=>{productForm.hidden=true; editingProductId=null;});
  }
  // announce
  const announceForm=el("#announce-form");
  if(announceForm){
    announceForm.addEventListener("submit", async(e)=>{
      e.preventDefault();
      const fd=new FormData(announceForm);
      const text=String(fd.get("text")||"").trim();
      if(!text) return;
      const notice=el("#announce-notice");
      try{
        const res=await fetch("/api/admin/announcements",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify({text, link:String(fd.get("link")||"").trim(), enabled: announceForm.enabled.checked})});
        const data=await res.json();
        if(!res.ok||!data.ok){if(notice){notice.textContent=data.error||"خطا"; notice.className="notice notice--error";}return;}
        if(notice){notice.textContent="ذخیره شد."; notice.className="notice notice--success";}
        loadAnnouncements();
      }catch{if(notice){notice.textContent="خطا"; notice.className="notice notice--error";}}
    });
  }
  // users search
  el("#users-search-btn")?.addEventListener("click",()=>loadUsers(el("#users-search")?.value||""));
  el("#users-search")?.addEventListener("keydown",(e)=>{if(e.key==="Enter"){e.preventDefault(); loadUsers(e.target.value);}});
  // admin login
  el("#admin-login-form")?.addEventListener("submit", handleAdminLogin);
  el("#admin-logout")?.addEventListener("click", async()=>{
    await fetch("/api/auth/logout",{method:"POST",credentials:"include"});
    location.reload();
  });
  // settings
  el("#settings-form")?.addEventListener("submit", async(e)=>{
    e.preventDefault();
    const fd=new FormData(e.target); const payload=Object.fromEntries(fd.entries());
    const notice=el("#settings-notice");
    try{
      const res=await fetch("/api/admin/settings",{method:"POST",headers:{"Content-Type":"application/json"},credentials:"include",body:JSON.stringify(payload)});
      if(res.ok){ if(notice){notice.textContent="ذخیره شد."; notice.className="notice notice--success";}}
      else if(notice){notice.textContent="خطا"; notice.className="notice notice--error";}
    }catch{if(notice){notice.textContent="خطا"; notice.className="notice notice--error";}}
  });

  // also support legacy inbox loading
  setupLegacyInbox();
}

async function setupLegacyInbox(){
  // try to load legacy requests if any
  try{
    const res=await fetch("/api/admin/requests?limit=5",{credentials:"include"});
    // legacy NDJSON store — show count if exists
    if(res.ok){
      const data=await res.json();
      if(data.items?.length){
        const inbox=el("#legacy-inbox");
        if(inbox) inbox.hidden=false;
        const list=el("#legacy-list");
        if(list) list.innerHTML=`<p class="muted">${data.items.length} درخواست قدیمی یافت شد — از طریق پنل جدید پیگیری کنید.</p>`;
      }
    }
  }catch{}
}

if(document.readyState==="loading") document.addEventListener("DOMContentLoaded", ()=>{ checkAuth(); setupForms(); });
else { checkAuth(); setupForms(); }
