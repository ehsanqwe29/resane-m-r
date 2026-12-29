/* میم ر — products */
const $ = (s,r=document)=>r.querySelector(s);
function esc(s){return String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
let all=[];
function render(list){
  const c=$("#products-list"),e=$("#products-empty"); if(!c) return;
  const q=($("[data-product-search]")?.value||"").trim().toLowerCase();
  let f=list; if(q) f=f.filter(p=>(p.title+" "+p.summary).toLowerCase().includes(q));
  if(!f.length){c.innerHTML=""; if(e) e.hidden=false; return;} if(e) e.hidden=true;
  c.innerHTML=f.map(p=>`
    <article class="product-card">
      <div class="product-card__image">${p.image?`<img src="${esc(p.image)}" alt="">`:`<svg class="icon" style="inline-size:2rem;block-size:2rem;"><use href="#icon-package"></use></svg>`}</div>
      <h3>${esc(p.title)}</h3>
      <p class="card__text">${esc(p.summary||p.description||"")}</p>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;"><span class="tag">${esc(p.category||"عمومی")}</span>${p.price?`<span class="tag">${Number(p.price).toLocaleString("fa-IR")} تومان</span>`:""}</div>
    </article>`).join("");
}
async function load(){ try{const r=await fetch("/api/products?limit=50"); const d=await r.json(); if(d.ok){all=d.items||[]; render(all);}}catch{const c=$("#products-list"); if(c) c.innerHTML=`<p class="muted">خطا.</p>`;} }
function boot(){load(); const s=$("[data-product-search]"); if(s) s.addEventListener("input",()=>render(all));}
if(document.readyState==="loading") document.addEventListener("DOMContentLoaded",boot); else boot();
