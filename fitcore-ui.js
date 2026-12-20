(() => {
'use strict'
const root=document.documentElement, reduce=matchMedia('(prefers-reduced-motion: reduce)')
const theme=window.fitcoreState?.getItem('fitcore_theme_v1')
root.dataset.theme=['light','dark'].includes(theme)?theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const IC={dash:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',coach:'M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z',work:'M6 6v12M18 6v12M3 9v6M21 9v6M6 12h12',nut:'M12 7c-3-2-8-1-8 5 0 5 3 9 6 9 1 0 1.5-.5 2-.5s1 .5 2 .5c3 0 6-4 6-9 0-6-5-7-8-5zM12 7c0-2 1-4 3-4',prog:'M4 20V10M10 20V4M16 20v-7M22 20H2',prof:'M12 4a4 4 0 100 8 4 4 0 000-8zM4 21c0-4 4-6 8-6s8 2 8 6',sb:'M3 5h18v14H3zM9 5v14',moon:'M21 13A9 9 0 1111 3a7 7 0 0010 10z',sun:'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4'};
const ic=(n,c='')=>`<svg aria-hidden="true" class="ic ${c}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${IC[n]}"/></svg>`;

Object.assign(IC,{
  arrow:'M5 12h14m-6-6 6 6-6 6', fire:'M12 2c2 6-5 7-2 12 2 0 4-2 5-5 7 7 3 13-3 13S2 16 6 10c0 2 1 3 2 3-1-4 0-8 4-11Z',
  water:'M12 2C10 6 5 11 5 15a7 7 0 0 0 14 0c0-4-5-9-7-13ZM8 15a4 4 0 0 0 4 4',
  cal:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM3 10h18M8 3v4m8-4v4M8 15h2m4 0h2',
  trend:'M3 17l7-7 4 4 7-9m-6 0h6v6', check:'M4 12l5 5L20 6', close:'M6 6l12 12M6 18 18 6',
  plus:'M5 12h14M12 5v14', minus:'M5 12h14', sparkle:'M11 3c1 6 2 8 8 9-6 1-7 3-8 9-1-6-2-8-8-9 6-1 7-3 8-9ZM19 2v5m-2.5-2.5h5',
  trash:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  undo:'M4 10a8 8 0 1 1 1 8M4 4v6h6', time:'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l3 2'
})

const mark='<svg width="25" height="25" viewBox="0 0 26 26" aria-hidden="true"><path fill="currentColor" d="M5 3h21l-3 6H2zm-3 9h18l-3 5H8l-3 7H0z"/></svg>FITCORE<b>.AI</b>'
const goals={bulk:'Build muscle',cut:'Lose fat',maintain:'Stay fit',strength:'Build strength',endurance:'Improve endurance'}
const allowMotion=()=>!reduce.matches&&!root.classList.contains('instant')&&!document.hidden

// Use the positions in the new layout, including a wrapped row on small phones.
// Nothing from the outgoing page needs to be copied into the next one.
function glide(from,to){
  if(!from||!to||from===to||!allowMotion()||matchMedia('(forced-colors: active)').matches)return
  const a=from.getBoundingClientRect(), b=to.getBoundingClientRect()
  if(!a.width||!b.width||!a.height||!b.height)return
  to.style.setProperty('--from-pill',`translate(${a.left-b.left}px,${a.top-b.top}px) scale(${a.width/b.width},${a.height/b.height})`)
  to.classList.add('gliding')
  const clear=()=>to.classList.remove('gliding')
  to.addEventListener('animationend',clear,{once:true})
  // A media change can cancel the animation before it sends an end event.
  setTimeout(clear,500)
}

let reveal
async function switchTheme(button){
  const dark=root.dataset.theme!=='dark'
  const apply=()=>{
    root.dataset.theme=dark?'dark':'light'
    button.classList.toggle('on',dark)
    button.setAttribute('aria-checked',String(dark))
  }
  reveal?.skipTransition()
  if(!document.startViewTransition||!allowMotion())return apply()
  const box=button.getBoundingClientRect()
  const x=box.left+box.width/2, y=box.top+box.height/2
  const radius=Math.ceil(Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y)))
  root.style.setProperty('--origin',x+'px '+y+'px')
  root.style.setProperty('--radius',radius+'px')
  root.classList.add('theme-reveal')
  try{
    const current=document.startViewTransition(apply)
    reveal=current
    current.ready.catch(()=>{}) // The browser can skip snapshots on a hidden tab.
    current.finished.finally(()=>{
      if(reveal!==current)return
      root.classList.remove('theme-reveal')
      reveal=null
    }).catch(()=>{})
    // Saving the preference depends only on the update, not the reveal.
    await current.updateCallbackDone
  }catch{
    root.classList.remove('theme-reveal')
    apply()
  }
}
reduce.addEventListener('change',()=>{if(reduce.matches)reveal?.skipTransition()})

// draw() has replaced the busy button. The toast announces the result, so
// keep its accessible name and dimensions stable during visual confirmation.
function planReady(button) {
  if (!button) return
  const badge = document.createElement('span')
  badge.className = 'plan-confirmed'
  badge.setAttribute('aria-hidden', 'true')
  badge.innerHTML = ic('check') + 'Plan ready'
  button.append(badge)
  const clear = () => {
    badge.remove()
    button.removeEventListener('click', clear)
  }
  button.addEventListener('click', clear)
  setTimeout(clear, 1300)
}

window.FitcoreUI=Object.freeze({html:esc,icon:ic,mark,goals:Object.freeze(goals),glide,switchTheme,planReady})


// Ignore an isolated slow frame during page load. Back off only for the
// current screen when several consecutive frames miss the budget.
let sampling=false
function sampleMotion(){
  if(sampling||reduce.matches||root.classList.contains('instant')||document.hidden)return
  sampling=true
  let last=0,slow=0,frames=0
  function tick(time){
    if(!allowMotion()||(++frames%6===0&&!document.getAnimations().some(a=>a.playState==='running'))){
      sampling=false
      return
    }
    slow=last&&time-last>1000/24?slow+1:0
    if(slow>=3){
      root.classList.add('instant')
      reveal?.skipTransition()
      // A slow device should not restart every entrance when a timer expires.
      // The next screen will assess its own frame budget.
      sampling=false
      return
    }
    last=time
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}
document.addEventListener('animationstart',sampleMotion)
document.addEventListener('transitionrun',sampleMotion)
})()
