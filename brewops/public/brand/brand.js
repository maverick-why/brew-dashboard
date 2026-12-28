/* Phone menu for every DB BREW page: three lines at the top right. Load right after the header. Same file on all sites. */
(()=>{const sb=document.querySelector('.sb'),links=sb&&sb.querySelector('.sb-links'),side=sb&&sb.querySelector('.sb-side');if(!links||!side)return
const b=document.createElement('button');b.type='button';b.className='sb-menu';links.id=links.id||'sb-links'
b.setAttribute('aria-label','Menu 選單');b.setAttribute('aria-controls',links.id)
b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path class="l" d="M3 6h18M3 12h18M3 18h18"/><path class="x" d="M5 5l14 14M19 5L5 19"/></svg>'
const set=o=>{sb.classList.toggle('open',o);b.setAttribute('aria-expanded',o)}
b.addEventListener('click',()=>set(!sb.classList.contains('open')))
links.addEventListener('click',e=>{if(e.target.closest('a'))set(false)})
document.addEventListener('click',e=>{if(!sb.contains(e.target))set(false)})
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&sb.classList.contains('open')){set(false);b.focus()}})
addEventListener('pageshow',()=>set(false))
side.append(b);sb.classList.add('sb-js');set(false)})()
