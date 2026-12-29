/* میم ر — books */
const $ = (s, r=document) => r.querySelector(s);
function esc(s){return String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
let all=[]; 
function render(list){
  const c=$("#books-list"), e=$("#books-empty"); if(!c) return;
  const q=($("[data-book-search]")?.value||"").trim().toLowerCase();
  let f=list; if(q) f=f.filter(b=>(b.title+" "+b.author+" "+b.summary).toLowerCase().includes(q));
  if(!f.length){c.innerHTML=""; if(e) e.hidden=false; return;} if(e) e.hidden=true;
  c.innerHTML=f.map(b=>`
    <article class="book-card">
      <div class="book-card__cover">${b.image?`<img src="${esc(b.image)}" alt="">`:`<div class="book-cover"><span class="book-cover__eyebrow">کتاب</span><span class="book-cover__title">${esc(b.title)}</span></div>`}</div>
      <div class="book-card__body">
        <h3>${esc(b.title)}</h3>
        ${b.author?`<p class="muted" style="font-size:var(--fs-xs);">نویسنده: ${esc(b.author)}</p>`:""}
        <p class="card__text">${esc(b.summary||b.description||"")}</p>
        <div style="display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap;"><span class="tag">${esc(b.category||"عمومی")}</span>${b.price?`<span class="tag">${Number(b.price).toLocaleString("fa-IR")} تومان</span>`:""}</div>
      </div>
    </article>`).join("");
}
async function load(){ try{const r=await fetch("/api/books?limit=50"); const d=await r.json(); if(d.ok){all=d.items||[]; render(all);} }catch{ const c=$("#books-list"); if(c) c.innerHTML=`<p class="muted">خطا در بارگذاری.</p>`; } }
function boot(){ load(); const s=$("[data-book-search]"); if(s) s.addEventListener("input",()=>render(all)); }
if(document.readyState==="loading") document.addEventListener("DOMContentLoaded", boot); else boot();
