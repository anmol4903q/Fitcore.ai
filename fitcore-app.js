(() => {
'use strict'
if (!window.requireAuth?.() || !document.documentElement.hasAttribute('data-fitcore-access')) return
const {html:esc,icon:ic,mark,goals,glide,switchTheme} = FitcoreUI
const $=(s,e=document)=>e.querySelector(s), $$=(s,e=document)=>[...e.querySelectorAll(s)]
let page = document.body.dataset.page
const aiUnavailable = window.parent.FITCORE_CONFIG?.aiEnabled === false
const root = document.documentElement
const account = getLocalAuth()
const PAGES = [["index.html","dash","Dashboard"],["coach.html","coach","AI Coach"],["workout.html","work","Workouts"],["diet.html","nut","Nutrition"],["progress.html","prog","Progress"],["profile.html","prof","Profile"]]
const channels = ['chat','workout','diet','mental']
const legacyChatKeys = ['fitcore_chat_v5','fitcore_workout_chat_v2','fitcore_diet_chat_v2','fitcore_mental_chat_v2']
const modes = ['General','Workout','Nutrition','Wellness']
const suggestions = [
  ['Plan my week','How can I build a habit?','Ideas for a rest day'],
  ['How should I warm up?','Check my form','Suggest a cooldown'],
  ['Ideas for lunch','Help me plan my meals','Explain macros'],
  ['Start a mindful break','Help me wind down','How can I improve my sleep?']
]
const foodKey='fitcore_food_log_v1', waterKey='fitcore_water_v1', targetKey='fitcore_macro_targets_v1'
const asNumber = value => Number.isFinite(Number(value)) ? Math.max(0,Number(value)) : 0
const fmt = value => Number(Math.abs(value).toFixed(1)).toLocaleString('en-US')
const today = fitcoreDay(), now = new Date()
const day = n => fitcoreDay(new Date(now.getFullYear(),now.getMonth(),now.getDate()+n,12))
const weekday = now.toLocaleDateString('en-US',{weekday:'long'}).toLowerCase()
const dateLabel = d => new Date(d+'T12:00').toLocaleDateString('en-US',{month:'short',day:'numeric'})
const wDays = Array.from({length:7},(_,i)=>day(i-6))
const cap = word => word ? word[0].toUpperCase()+word.slice(1).replaceAll('_',' ') : ''
const initialState = () => ({name:account.name,profile:{},goal:'',days:0,target:8,water:0,food:[],targets:{},cal:0,metric:true,
  plan:{},tasks:[],sessions:[],weights:[],range:'30d',mode:0,messages:[[],[],[],[]],fav:{}})
let S=initialState()
let pending=false, activeFilter=false, pendingPlan=null, timer, drafts={}, loaded=false
const count = () => S.tasks.filter(t=>t.completed).length
const finished = () => S.tasks.length>0 && count()===S.tasks.length
const total = key => S.food.reduce((n,f)=>n+f[key],0)
const percent = (n,max) => max>0 ? Math.min(100,Math.max(0,n/max*100)) : 0
const hits = () => S.sessions.filter(x=>wDays.includes(x.d)).length
function streak(){
  const done = new Set(S.sessions.map(x=>x.d))
  let days=0, i=done.has(today)?0:-1
  while(done.has(day(i--))) days++
  return days
}
const unit=()=>S.metric?'kg':'lb',weight=v=>S.metric?v:v*2.20462262

// All per-account state is supplied by the authenticated shell.
function read(key, fallback={}) {
  const value = fitcoreState.getItem(key)
  if (!value) return fallback
  const data = JSON.parse(value)
  return data && typeof data==='object' ? data : fallback
}
async function persist(key, value) {
  fitcoreState.setItem(key, typeof value==='string'?value:JSON.stringify(value))
  await window.parent.FitcoreStorage.flush()
}
async function request(path, body, signal) {
  const init = body===undefined ? {signal} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}
  const response=await fitcoreFetch(BACKEND+path,init)
  if(!response.ok) throw new Error('Could not reach Fitcore.')
  return response.json()
}
function loadMeals(state=S) {
  const plan = read('fitcore_meal_plan_v1')
  const manual = read(targetKey, null)
  state.menu = plan.goal===state.profile.goal && plan.diet===state.profile.diet &&
    Object.hasOwn(diets,plan.diet) && Array.isArray(plan.meals) && plan.meals.length===4 &&
    plan.meals.every(meal=>Array.isArray(meal?.portions)) ? plan : null
  state.customTargets = !!manual
  state.targets = manual || state.menu || {}
  state.cal = asNumber(state.targets.calories)
  state.water = asNumber(read(waterKey)[today])
  state.food = (read(foodKey)[today]||[]).map(x=>({
    name:String(x.name), k:asNumber(x.cals), p:asNumber(x.protein), c:asNumber(x.carbs), f:asNumber(x.fat)
  }))
}
let seeding
async function loadTraining(state=S,signal) {
  const [{plan},{tasks}]=await Promise.all([request('/plan/load',undefined,signal),request('/tasks?date='+today,undefined,signal)])
  state.plan = plan || read('fitcore_plan_full_v1')
  state.fav = read('fitcore_favourites_v1')
  const scheduled = state.plan[weekday] || []
  if(!tasks.length && scheduled.length){
    // A read can be superseded, but a daily checklist write must finish only once.
    if(signal?.aborted||getLocalAuth()!==account)return
    seeding ||= saveChecklist(scheduled,'seed',now).finally(()=>{seeding=null})
    state.tasks=await seeding
  }else state.tasks=tasks
}
function updateToday() {
  S.sessions = S.sessions.filter(x=>x.d!==today)
  if(finished()) S.sessions.push({d:today,count:count()})
}
async function loadProgress(state,signal) {
  const {by_date} = await request('/tasks/history',undefined,signal)
  state.sessions = by_date.filter(x=>x.total>0 && x.done===x.total).map(x=>({d:x.date,count:asNumber(x.done)}))
}
async function loadMessages(mode,state=S,signal) {
  const [{history}] = await Promise.all([
    request('/history?page='+channels[mode],undefined,signal),
    import('./coach-format.js')
  ])
  state.messages[mode] = history.map(m=>({text:String(m.content),user:m.role==='user'}))
}

function messageBubble(message) {
  if(message.user) return `<div class="bub u">${showText(message.text)}</div>`
  message.formatted ??= FitcoreCoach.format(message.text)
  return `<div class="bub reply">${message.formatted}</div>`
}

// Keep the shell, avatar and navigation mounted. Fetch into an isolated state
// and commit only the latest request for the currently verified account.
let navigation, queuedRoute, transition
const shell=window.parent
const byFile=file=>PAGES.find(([path])=>path===file)
const currentRoute=()=>PAGES.find(([,id])=>id===page)
function highlight(id){
  const from=$('aside [aria-current=page]'),to=$('aside [data-page="'+id+'"]')
  if(from===to)return
  from?.classList.remove('on','gliding')
  from?.removeAttribute('aria-current')
  to.classList.toggle('on',id!=='prof')
  to.setAttribute('aria-current','page')
  if(matchMedia('(max-width:760px)').matches || (from?.dataset.page!=='prof' && id!=='prof'))glide(from,to)
}
function focusTarget(hash){
  if(hash==='#targetform' && page==='nut') {
    $('#targetform').closest('details').open=true
    $('#targetform input').focus()
  }else if((hash==='#fn' && page==='nut')||(hash==='#wi' && page==='prog')){
    $(hash).focus()
  }else{
    pg.scrollTop=page==='coach'&&S.messages[0].length?pg.scrollHeight:0
    if(!document.activeElement?.closest('aside'))pg.focus({preventScroll:true})
  }
}

const cleanPaths = {
  'index.html': '/dashboard',
  'workout.html': '/workout',
  'diet.html': '/nutrition',
  'mental.html': '/wellness',
  'progress.html': '/progress',
  'coach.html': '/coach',
  'profile.html': '/profile'
}

function setAddress(route,method){
  const url=new URL(shell.location.href)
  url.search=''
  url.hash=''

  if(url.hostname.endsWith('.vercel.app') && cleanPaths[route[0]]){
    url.pathname=cleanPaths[route[0]]
  }else{
    url.searchParams.set('page',route[0])
  }

  if(url.href!==shell.location.href)shell.history[method](null,'',url)
  shell.document.title=document.title=(shell.FITCORE_CONFIG.preview?'Preview · ':'')+route[2]+' · Fitcore.ai'
}

function firstScreenReady(){
  if(!pg.hasAttribute('data-starting'))return
  pg.removeAttribute('data-starting')
  shell.fitcoreScreenReady(document)
}
function loading(on){
  pg.inert=on
  pg.toggleAttribute('data-pending',on)
  if(on||busy)pg.setAttribute('aria-busy','true')
  else pg.removeAttribute('aria-busy')
  $('#plus').disabled=on||!loaded
}
async function navigate(route,hash='',method='pushState'){
  if(!route||getLocalAuth()!==account)return
  if(today!==fitcoreDay())return shell.location.reload()
  const [,next]=route
  closeMenu()
  modal.close()
  $('#wellness')?.close()
  cancelHold()
  cancelSwipe()
  transition?.skipTransition()
  navigation?.abort()
  navigation=null
  queuedRoute=null
  root.classList.remove('instant')
  highlight(next)
  $('#route-error').hidden=true
  if(loaded && next===page){
    loading(false)
    setAddress(route,'replaceState')
    focusTarget(hash)
    return
  }
  loading(true)
  if(busy){
    queuedRoute=[route,hash,method]
    return
  }
  const controller=navigation=new AbortController()
  const {signal}=controller
  const valid=()=>!signal.aborted && shell.document.getElementById('screen')?.contentDocument===document &&
    getLocalAuth()===account && root.hasAttribute('data-fitcore-access')
  const state=initialState()
  try{
    // Setup and account switches start a new document. Within this one
    // the verified profile is already in memory.
    if(loaded){
      Object.assign(state,{profile:S.profile,name:S.name,goal:S.goal,days:S.days,metric:S.metric})
    }else{
      const {profile}=await request('/profile/load',undefined,signal)
      if(!valid())return
      if(!profile || typeof profile!=='object')throw new Error('Invalid profile')
      const p=Object.keys(profile).length?profile:read('fitcore_profile_'+account.uid)
      if(typeof p.goal!=='string'||!Object.hasOwn(goals,p.goal)){
        location.replace('profile-setup.html')
        return
      }
      Object.assign(state,{profile:p,name:String(p.nickname||account.name||'Member').trim(),
        goal:goals[p.goal],days:Math.min(7,Math.max(1,Math.round(asNumber(p.days_per_week)||3))),metric:p.weight_unit!=='lbs'})
    }
    if(next==='dash'||next==='nut')loadMeals(state)
    if(next==='dash')await Promise.all([loadTraining(state,signal),loadProgress(state,signal)])
    if(next==='work'){
      if(loaded && page==='dash')Object.assign(state,{tasks:S.tasks,plan:S.plan,fav:S.fav})
      else await loadTraining(state,signal)
    }
    const bookmark=!loaded && next==='coach' && document.body.hasAttribute('data-wellness')
    if(bookmark)state.mode=3
    if(next==='coach')await loadMessages(state.mode,state,signal)
    if(next==='prog'){
      const [{progress}]=await Promise.all([request('/progress?limit=30',undefined,signal),loadProgress(state,signal)])
      state.weights=progress.filter(x=>asNumber(x.weight)>0).map(x=>({d:x.date,v:asNumber(x.weight),done:x.workout_done===true}))
    }
    if(!valid())return
    const swap=()=>{
      if(!valid())return
      const previous=currentRoute()
      page=document.body.dataset.page=next
      S=state
      if(next==='dash')updateToday()
      activeFilter=false
      drafts={}
      clearTimeout(timer)
      $('.toast').classList.remove('show')
      const entering=loaded
      if(!entering)$('.identity .person').innerHTML=`<span class="avatar">${avatar()}</span><span class="who">${esc(S.name)}<small>${esc(S.goal)}</small></span>`
      if(entering)root.style.setProperty('--route-shift',PAGES.indexOf(route)>PAGES.indexOf(previous)?'24px':'-24px')
      draw(true)
      if(entering)$('.canvas',pg).classList.add('arrived')
      loaded=true
      loading(false)
      firstScreenReady()
      if(method)setAddress(route,method)
      if(entering||hash)focusTarget(hash)
      else if(page==='coach'&&S.messages[0].length)pg.scrollTop=pg.scrollHeight
      if(bookmark)openWellness()
      if(page==='dash' && shell.fitcorePlanReadyFor===account.uid){
        delete shell.fitcorePlanReadyFor
        toast('Your weekly plan is ready.')
      }
    }
    if(loaded && document.startViewTransition && !reducedStats.matches && !document.hidden && !root.classList.contains('instant') && !root.classList.contains('theme-reveal')){
      root.classList.add('changing-page')
      const change=transition=document.startViewTransition(swap)
      change.ready.catch(()=>{})
      change.finished.finally(()=>{
        if(transition===change){
          transition=null
          root.classList.remove('changing-page')
        }
      }).catch(()=>{})
      await change.updateCallbackDone
    }else swap()
  }catch{
    if(!valid())return
    highlight(page)
    loading(false)
    if(loaded){
      setAddress(currentRoute(),'replaceState')
      const message=$('#route-error')
      message.hidden=false
      $('span',message).textContent='Couldn’t load '+route[2]+'.'
      $('button',message).onclick=()=>navigate(route,hash)
    }else{
      firstScreenReady()
      pg.innerHTML='<div class="canvas"><h1>Couldn’t load this page</h1><p role="alert" class="status">Check your connection and try again.</p><button data-act="retry" class="btn">Retry</button></div>'
    }
  }finally{
    if(navigation===controller)navigation=null
  }
}

function onHistory(){
  const url=new URL(shell.location.href)

  const file=Object.keys(cleanPaths).find(
    key=>cleanPaths[key]===url.pathname
  ) || url.searchParams.get('page')

  const route=byFile(file==='mental.html'?'coach.html':file)
  if(route)navigate(route,'','replaceState')
}

shell.addEventListener('popstate',onHistory)
window.addEventListener('pagehide',()=>{
  navigation?.abort()
  shell.removeEventListener('popstate',onHistory)
})
window.addEventListener('pageshow',e=>{if(e.persisted){shell.addEventListener('popstate',onHistory);onHistory()}})
// Preserve both ends of a file name, including version and extension.
function displayToken(s){
  const word=s.replace(/[.,!?;:)\]}”]+$/u,''),suffix=s.slice(word.length)
  if(/^[^\s/\\]+\.[A-Za-z0-9]{1,8}$/.test(word)&&/[a-z]/i.test(word.split('.').at(-1))&&Array.from(word).length>23){
    const pts=Array.from(word),short=pts.slice(0,8).join('')+'…'+pts.slice(-13).join('')
    return `<span class="filename" title="${esc(word)}" aria-label="${esc(word)}">${esc(short)}</span>${esc(suffix)}`
  }
  if(/^`[^`]+`$/.test(word))return '<code>'+esc(word.slice(1,-1))+'</code>'+esc(suffix)
  if(/^(?=.*\d)(?=.*[A-Z])[A-Z0-9_-]{4,}$/.test(word))return '<code>'+esc(word)+'</code>'+esc(suffix)
  return esc(s)
}
function showText(s){
  return s.split('\n').map(line=>{
    const mark=/^["'“‘«]/.test(line)?line[0]:''
    const words=line.slice(mark.length).split(/(\s+)/).map(displayToken).join('')
    return mark?`<span class="quotation"><span class="leadquote">${esc(mark)}</span>${words}</span>`:words
  }).join('\n')
}



function sidebar(collapsed,animate=false) {
  const main=$('.main')
  main.classList.toggle('shifting',animate)
  root.classList.toggle('nosb',collapsed)
  const button=$('[data-act=sb]')
  button.setAttribute('aria-expanded',String(!collapsed))
  button.setAttribute('aria-label',collapsed?'Expand sidebar':'Collapse sidebar')
}
const logo=`<a href="index.html" class="logo" aria-label="Fitcore home">${mark}</a>`
const menu=PAGES.filter(([,id])=>id!=='prof').map(([href,id,label])=>`
  <a href="${href}" data-page="${id}" title="${label}" aria-label="${label}" ${id===page?'class="on" aria-current="page"':''}>
    ${ic(id)}<span class="long">${label}</span><span class="short">${({dash:'Home',coach:'Coach',work:'Train',nut:'Meals',prog:'Stats'})[id]}</span>
  </a>`).join('')
$('#app').outerHTML=`<aside>
  <div class="ah">${logo}<button class="ib" data-act="sb">${ic('sb')}</button></div>
  <nav class="seg" id="nav" aria-label="Main">${menu}</nav>
  <div class="sidefoot"><a href="profile.html" class="identity" data-page="prof" aria-label="View profile">
    <span class="person"><span class="avatar">${ic('prof')}</span></span><span class="mobile-profile">${ic('prof')}Profile</span>
  </a></div>
</aside>
<section class="main">
  <header class="top">${logo}<span class="sp"></span>
    <button class="btn" id="plus" disabled data-act="menu" aria-expanded="false" aria-controls="menu">${ic('plus')} Log</button>
  </header>
  <div id="route-error" role="alert" hidden><span></span> <button type="button" class="textlink">Retry</button></div>
  <main id="pg" tabindex="-1" data-starting></main>
</section>
<div class="menu" id="menu" inert>
  <button data-act="mw">${ic('water')} Add a glass of water</button>
  <a href="diet.html#fn">${ic('nut')} Log a meal</a>
  <a href="progress.html#wi">${ic('trend')} Log weight</a>
</div>
<div class="toast" role="status" aria-live="polite"></div>
<dialog id="dialog" aria-labelledby="dtitle"></dialog>`
sidebar(window.parent.fitcoreCompact===true)
if(page==='prof')$('.identity').setAttribute('aria-current','page')
const avatar=()=>esc(S.name.slice(0,1).toUpperCase())
const pg=$('#pg'),modal=$('#dialog')
function toast(t,kind='success'){const el=$('.toast');clearTimeout(timer);el.dataset.kind=kind;el.textContent=t;el.classList.add('show');timer=setTimeout(()=>el.classList.remove('show'),2400)}
function dialog(title,content,label='',action=''){
  modal.innerHTML=`<div class="row spread"><h2 id="dtitle">${esc(title)}</h2><button class="ib" data-act="cancel" aria-label="Close">${ic('close')}</button></div><p class="m">${esc(content)}</p><div class="row"><button class="btn s" data-act="cancel">${label?'Cancel':'Got it'}</button>${label?`<button class="btn" data-act="${action}">${esc(label)}</button>`:''}</div>`
  modal.showModal()
}
const header=(title,sub,more='')=>`<div class="ph row spread"><div><h1>${title}</h1><p class="m">${sub}</p></div>${more}</div>`
const title=(_icon,text)=>`<h3>${text}</h3>`
const bar=(n,max,key='today')=>`<div class="bar"><i data-meter="${key}" style="--fill:${percent(n,max)/100}"></i></div>`
const stat=(key,n)=>`<span data-stat="${key}" data-value="${n}"><span>${fmt(n)}</span></span>`
const seg=(list,current,act)=>`<div class="chips seg">${list.map(i=>`<button aria-pressed="${i===current}" class="${i===current?'on':''}" data-act="${act}" data-v="${esc(i)}">${esc(i)}</button>`).join('')}</div>`
const dots=()=>`<div class="dots">${wDays.map(d=>`<div title="${dateLabel(d)}"><i class="${S.sessions.some(x=>x.d===d)?'f':''}">${S.sessions.some(x=>x.d===d)?ic('check'):''}</i>${new Date(d+'T12:00').toLocaleDateString('en-US',{weekday:'short'}).slice(0,1)}</div>`).join('')}</div>`
const glass=()=>`<div class="glass" aria-hidden="true">${Array.from({length:S.target},(_,i)=>`<i class="${i<S.water?'f':''}"></i>`).join('')}</div>`
const water=()=>`<section data-water class="card tile">${title('water','Hydration')}<div class="big"><span data-count aria-live="polite">${S.water}</span><small> / ${S.target} glasses</small></div>${glass()}<div class="row"><button class="btn s small" data-act="mw" ${S.water>=S.target?'disabled':''}>${ic('plus')} Glass</button><button class="ib small" data-act="lw" aria-label="Remove one glass" ${S.water?'':'disabled'}>${ic('minus')}</button></div></section>`


const heartOutline='M12 21s-8-5.3-8-11a4.5 4.5 0 018-2.8A4.5 4.5 0 0120 10c0 5.7-8 11-8 11z'
const heart=k=>`<button class="heart" data-act="fav" data-k="${esc(k)}" aria-label="Favourite ${esc(k)}" aria-pressed="${!!S.fav[k]}">
  <svg aria-hidden="true" viewBox="0 0 24 24">
    <defs><clipPath id="heart-${esc(k)}"><path d="${heartOutline}"/></clipPath></defs>
    <g clip-path="url(#heart-${esc(k)})"><g class="heart-fill">
      <path class="heart-wave" d="M0 3q3 -2 6 0t6 0t6 0t6 0t6 0t6 0t6 0t6 0v21H0Z"/>
    </g></g>
    <path fill="none" d="${heartOutline}"/>
  </svg></button>`

const mealRows=(list,edit)=>list.length?list.map((x,i)=>`<div class="swr" ${edit?`data-sl="${i}"`:''}><div aria-hidden="true" class="bg bgl">Delete</div><div class="swi li"><div class="flexible">${showText(x.name)}${edit?`<small class="m">${x.p}g protein · ${x.c}g carbs · ${x.f}g fat</small>`:''}</div><span class="energy">${fmt(x.k)} kcal</span>${edit?`<button class="ib" data-act="rmf" data-i="${i}" aria-label="Remove ${esc(x.name)}">${ic('trash')}</button>`:''}</div></div>`).join(''):'<p class="m">No meals logged today.</p>'


// Smoothstep gives both ends of a fade a zero slope.
const ease=t=>t*t*(3-2*t)
function stops(from,to,span=1){
  return Array.from({length:17},(_,i)=>{
    const t=i/16,a=from+(to-from)*ease(t)
    return `<stop offset="${span*t}" stop-color="currentColor" stop-opacity="${a.toFixed(4)}"/>`
  }).join('')
}
function trend(chart,dates){
  // Keep the entire local calendar window visible, even with sparse weigh-ins.
  const x=d=>+(dates.indexOf(d)*100/(dates.length-1)).toFixed(2)
  const ticks=Array.from({length:7},(_,i)=>dates[Math.round(i*(dates.length-1)/6)])
  const values=chart.map(entry=>entry.v)
  const low=values.length?Math.min(...values):0,high=values.length?Math.max(...values):0
  // Four equal intervals with half-unit steps and headroom for the markers.
  const step=(Math.floor((high-low)/3*2)+1)/2
  const floor=Math.max(0,Math.round((low+high)/(2*step)-2)*step)
  const y=v=>+(100-(v-floor)*25/step).toFixed(2)
  const points=chart.map(({d,v})=>`${x(d)},${y(v)}`).join(' ')
  const summary=chart.length?`${chart.length} weigh-in${chart.length===1?'':'s'}, latest ${fmt(chart.at(-1).v)} ${unit()}`:'No weigh-ins'
  return `<div class="plot fine" data-range="${dates.length}d" role="img" aria-label="${dateLabel(dates[0])} to ${dateLabel(today)}. ${summary}.">
    ${chart.length?`<div class="plot-scale">${[4,3,2,1,0].map(i=>`<span>${fmt(floor+i*step)}</span>`).join('')}</div>`:''}
    <div class="plot-area">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 0H100M0 25H100M0 50H100M0 75H100M0 100H100" fill="none" stroke="var(--line)" stroke-dasharray="3 5" vector-effect="non-scaling-stroke"/>
        ${chart.length>1?`<defs><linearGradient id="shade" color="var(--a)" x1="0" y1="0" x2="0" y2="1">${stops(.2,0)}</linearGradient></defs>
        <polygon points="${x(chart[0].d)},100 ${points} ${x(chart.at(-1).d)},100" fill="url(#shade)"/>
        <polyline points="${points}" stroke="var(--a)" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`:''}
      </svg>
      ${chart.length?chart.map(({d,v})=>`<i data-date="${d}" style="left:${x(d)}%;top:${y(v)}%" title="${dateLabel(d)} · ${fmt(v)} ${unit()}"></i>`).join(''):'<span class="plot-empty">No weigh-ins in this period.</span>'}
    </div>
    <div class="plot-days">${ticks.map(d=>`<span style="left:${x(d)}%">${dateLabel(d)}</span>`).join('')}</div>
  </div>`
}


function checklist() {
  const tasks = S.tasks.map((task,i)=>`<div class="swr" data-sr="${i}">
    <div aria-hidden="true" class="bg bgr">Done ✓</div>
    <label class="swi li"><input type="checkbox" data-act="chk" data-i="${i}" ${task.completed?'checked':''}>
    <span>${esc(task.task_text)}</span></label></div>`).join('')
  const rest = Array.isArray(S.plan[weekday]) && !S.plan[weekday].length
  const label = {push:'Push day',pull:'Pull day',legs:'Leg day',core:'Core',rest:'Recovery'}[dayTypeOf(S.tasks[0]?.day_type)] || cap(weekday)
  return `<section class="card today">${title('work','Today’s workout')}
    <div class="row spread"><h2>${finished()?ic('check','workout-saved')+' Workout complete':rest&&!tasks?'Rest day':label}</h2><span class="tag">${count()} / ${S.tasks.length} done</span></div>
    ${bar(count(),S.tasks.length)}<div class="ex">${tasks || `<p class="m status">${rest?'No exercises scheduled today.':aiUnavailable?'Add an exercise to get started.':'Add an exercise or generate your weekly plan.'}</p>`}</div>
    ${page==='dash'?`<a class="btn" href="workout.html">${finished()?'View workout':count()?'Continue workout':'Open workouts'} ${ic('arrow')}</a>`:
    `<form class="fm" id="exerciseform"><input aria-label="Exercise" maxlength="200" placeholder="Add an exercise" required><button class="btn">${ic('plus')} Add</button></form>
     ${tasks&&!finished()?'<button class="btn s finish" data-act="finish" aria-description="Tap to confirm or hold to mark all remaining exercises done.">Hold to mark all done</button>':''}`}
  </section>`
}

function week() {
  const days = FitcorePlans.days.filter(d=>Array.isArray(S.plan[d]) && (!activeFilter || S.fav[d]))
  return days.map(d=>`<details class="routine" ${d===weekday||activeFilter?'open':''}>
    <summary><span>${d===weekday?'<small>Today</small>':''}${cap(d)}${S.plan[d].length?'':' · Rest'}</span>${heart(d)}</summary>
    ${S.plan[d].map(task=>`<div class="li">${esc(task.task_text)}</div>`).join('')||'<p class="m">No exercises scheduled.</p>'}
    </details>`).join('') || `<p class="m">${activeFilter?'Tap the heart on a day to save it here.':aiUnavailable?'AI is offline. You can add exercises to today’s checklist.':'Generate a plan to see your week here.'}</p>`
}

const diets = {vegetarian:'Vegetarian',vegan:'Vegan',mixed:'Non-vegetarian'}
function dailyPlan() {
  const menu=S.menu
  const edit='<button class="textlink" data-act="editsetup">Edit setup '+ic('arrow')+'</button>'
  if(!menu) return `<section class="card wide plan-summary">
    <div class="row spread"><h2>Daily meal plan</h2>${edit}</div>
    <p class="m">Choose your food preference in profile setup to get meals, portions and daily targets.</p>
  </section>`
  return `<section class="card wide plan-summary">
    <div class="row spread"><h2>Daily meal plan</h2>${edit}</div>
    <p class="m">${diets[menu.diet]} · ${esc(S.goal)} · ${fmt(asNumber(menu.calories))} kcal</p>
    <div class="menu-grid">${menu.meals.map(meal=>`<article>
      <div class="row spread"><strong>${esc(meal.slot)}</strong><span class="fine">${fmt(asNumber(meal.calories))} kcal</span></div>
      <h3>${esc(meal.name)}</h3>
      <p class="m">${meal.portions.map(esc).join(' · ')}</p>
      <p class="fine">${fmt(asNumber(meal.protein))} g protein · ${fmt(asNumber(meal.carbs))} g carbs · ${fmt(asNumber(meal.fat))} g fat</p>
    </article>`).join('')}</div>
    ${S.customTargets?`<div class="manual-targets row spread"><span>Custom targets are active.</span><button class="textlink" data-act="useplan">Use plan targets</button></div>`:''}
    <details class="loglist"><summary>How we estimated your targets</summary>
      <p class="m">Your estimated maintenance is ${fmt(asNumber(menu.maintenance))} kcal per day, based on your measurements, age, activity and chosen equation. ${menu.goal==='bulk'?'This plan adds about 300 kcal.':menu.goal==='cut'?'This plan subtracts about 10%, up to 300 kcal.':'This plan aims to maintain your weight.'} Meal totals depend on brands, portions and preparation.</p>
    </details>
    <p class="fine">Check ingredients for allergies. Only meals you log count toward today’s totals.</p>
  </section>`
}

function targetsForm() {
  return `<section class="card wide"><details><summary>Daily targets</summary>
    <form class="fm foodform targets spaced" id="targetform">
      ${['calories','protein','carbs','fat'].map(key=>`<label>${cap(key)} ${key==='calories'?'(kcal)':'(g)'}
      <input type="number" id="target-${key}" name="${key}" min="0" max="99999" step="0.1" inputmode="decimal" value="${asNumber(S.targets[key])||''}" placeholder="0"></label>`).join('')}
      <button class="btn">Save targets</button>
    </form></details></section>`
}

const views={
  dash(){
    const hour=new Date().getHours(),cal=total('k')
    return header(`Good ${hour<12?'morning':hour<18?'afternoon':'evening'}, ${esc(S.name)}`,now.toLocaleDateString('en-US',{weekday:'long',month:'long',day:'numeric'}))+
    `<div class="grid home">${checklist()}
    <section class="card tile calorie">${title('nut','Calories')}<div class="ringrow"><div class="calmeter"><svg class="ring" viewBox="0 0 100 100" role="img" aria-label="${cal} calories today"><circle cx="50" cy="50" r="44"/><circle class="v" cx="50" cy="50" r="44" transform="rotate(-90 50 50)" stroke-dasharray="276.5" stroke-dashoffset="${276.5*(1-percent(cal,S.cal)/100)}"/></svg><strong>${stat('calories',cal)}</strong></div><span class="m">${S.cal?'of '+fmt(S.cal)+' kcal':'kcal today'}</span></div></section>
    ${water()}
    <section class="card tile">${title('fire','Streak')}<div class="big">${stat('streak',streak())}<small> day${streak()===1?"":"s"} in a row</small></div>${dots()}</section>
    <section class="card tile">${title('cal','Last 7 days')}<div class="big">${stat('weekly',hits())}<small> / ${S.days} workouts</small></div>${bar(hits(),S.days,'weekly')}<a class="textlink" href="progress.html">See progress ${ic('arrow')}</a></section>
    </div>`
  },
  coach(){
    const list=S.messages[S.mode]
    const canClear=list.length || fitcoreState.getItem(legacyChatKeys[S.mode])!==null
    return header('AI Coach',aiUnavailable?'AI is offline. You can still review saved messages.':'Choose a topic for your conversation.',canClear?'<button class="textlink" data-act="clear">Clear chat</button>':'')+
    `<div class="coachbox">${seg(modes,modes[S.mode],'mode')}
    ${S.mode===3?`<button class="well-link" data-act="wellness" aria-haspopup="dialog">${ic('cal')} Open mood log and journal ${ic('arrow')}</button>`:''}<div class="chat" id="chat" role="log"><div class="bub">${ic('sparkle')} Hi ${esc(S.name)}! ${['Ask me about today’s activity or your plan.','Let’s look at your training.','Ask about your meals, water or macros.','Ready for a short break?'][S.mode]}</div>${list.map(messageBubble).join('')}${pending===S.mode?'<div class="bub skel">Typing…</div>':''}</div>
    ${aiUnavailable?'':`<div class="sug">${suggestions[S.mode].map(s=>`<button data-act="sug">${esc(s)}</button>`).join('')}</div>
    <form class="fm" id="coachform"><input aria-label="Message your coach" id="cm" maxlength="4000" placeholder="Message your coach" autocomplete="off" required><button class="btn" ${pending!==false?'disabled':''}>Send ${ic('arrow')}</button></form>`}</div>`
  },

  work(){
    return header('Workouts',S.days+' '+(S.days===1?'workout':'workouts')+' a week')+
    `<div class="row spread plan-actions">
      <div class="plan-controls">
      <button class="btn s goal" data-act="editgoal" title="Edit your goal in profile setup">${ic('work')} ${esc(S.goal)}</button>
      </div>
      <button class="pbtn" data-act="gen" ${aiUnavailable?'disabled title="AI is offline"':''}><span class="lbl">${aiUnavailable?'AI offline':pendingPlan?'Retry save':'Generate plan'}</span><i class="fill"></i></button>
    </div><div class="grid training">${checklist()}
    <section class="card"><div class="row spread">${title('cal','Training plan')}
    <button class="textlink" data-act="filter">${activeFilter?'All days':'Favourites'}</button></div>
    ${week()}</section></div>`
  },
  nut(){
    const cal=stat('calories',total('k'))+(S.cal?' of '+fmt(S.cal):'')+' kcal today'
    return header('Nutrition',cal)+
    `<div class="grid pairs"><section class="card">${title('nut','Macros')}
    ${[['protein','p'],['carbs','c'],['fat','f']].map(([key,prop])=>{
      const limit=asNumber(S.targets[key])
      return `<div class="row spread"><span>${cap(key)}</span><span class="m">${stat(key,total(prop))}${limit?' / '+fmt(limit):''} g</span></div>${bar(total(prop),limit,key)}`
    }).join('')}</section>${water()}
    ${dailyPlan()}
    <section class="card wide">${title('plus','Food log')}<form class="fm foodform" id="foodform"><label>Food<input id="fn" maxlength="55" placeholder="Meal or snack" required></label>${[['fk','Calories'],['fp','Protein (g)'],['fc','Carbs (g)'],['ff','Fat (g)']].map(([id,label])=>`<label>${label}<input id="${id}" type="number" inputmode="decimal" step="0.1" min="0" max="9999" placeholder="0" ${id==='fk'?'required':''}></label>`).join('')}<button class="btn">Add meal</button></form><div class="meals">${mealRows(S.food,true)}</div></section>${targetsForm()}</div>`
  },
  prog(){
    const days=S.range==='7d'?7:30
    const dates=Array.from({length:days},(_,i)=>day(i+1-days))
    const weights=new Map(S.weights.map(x=>[x.d,x.v]))
    const chart=dates.filter(d=>weights.has(d)).map(d=>({d,v:Number(weight(weights.get(d)).toFixed(1))}))
    const curr=chart.at(-1)?.v,delta=chart.length>1?curr-chart[0].v:0
    return header('Progress','Trends and workout history')+
    `<div class="grid pairs"><section class="card wide">
      <div class="row spread">${title('trend','Weight trend')}${seg(['7d','30d'],S.range,'range')}</div>
      ${chart.length?`<div class="big">${fmt(curr)}<small> ${unit()}</small></div>
      <p class="m">${chart.length>1?`${delta>0?'+':delta<0?'−':''}${fmt(delta)} ${unit()} since`:'Logged'} ${dateLabel(chart[0].d)}</p>`:''}
      ${trend(chart,dates)}
      ${chart.length?`<details class="loglist"><summary>View weigh-ins (${chart.length})</summary><ul>${[...chart].reverse().map(x=>`<li class="li"><span>${dateLabel(x.d)}</span><strong>${fmt(x.v)} ${unit()}</strong></li>`).join('')}</ul></details>`:''}
    </section>
    <section class="card">${title('plus','Log weight')}<form class="fm" id="weightform"><input id="wi" aria-label="Today’s ${unit()}" type="number" step="0.1" min="${S.metric?0.1:0.2}" max="${S.metric?1000:2204}" placeholder="Today’s ${unit()}" inputmode="decimal" required><button class="btn">Log</button></form><p class="m fine">A new weigh-in replaces today’s entry.</p></section>
    <section class="card">${title('fire','Totals')}<h2>${stat('total',S.sessions.length)} ${S.sessions.length===1?'workout':'workouts'}</h2><p class="m">${stat('streak',streak())}-day streak</p></section>
    <section class="card wide">${title('cal','Workout history')}${[...S.sessions].reverse().map(x=>`<div class="li"><span>Workout completed</span><span class="m">${dateLabel(x.d)} · ${x.count} ${x.count===1?'exercise':'exercises'}</span></div>`).join('')||'<p class="m">Completed workouts will appear here.</p>'}</section></div>`
  },

  prof(){
    const p = S.profile, dark=root.dataset.theme==='dark'
    const rows = [['Name',S.name],['Email',account.email],['Goal',S.goal],['Experience',cap(String(p.fitness_level||''))],
      ['Training',cap(String(p.training_type||''))],['Days per week',S.days],
      ['Meal plan',Object.hasOwn(diets,p.diet)?diets[p.diet]:'None']]
    return header('Profile','Your account and training preferences','<button class="btn s" data-act="editsetup">Edit setup</button>')+
    `<div class="grid pairs">
      <details class="card summary-list preferences" open><summary>About you</summary>
        ${rows.map(([label,value])=>`<div class="li"><span class="m">${label}</span><strong>${esc(value||'—')}</strong></div>`).join('')}
      </details>
      <details class="card preferences" open><summary>Settings</summary>
        <div class="li"><span>Dark mode</span><button class="sw ${dark?'on':''}" role="switch" aria-label="Dark mode" aria-checked="${dark}" data-act="theme"><i></i></button></div>
        <div class="li"><span>Weight units</span><span class="m">${unit()}</span></div>
        <div class="li"><a class="textlink" href="diet.html#targetform">Daily nutrition targets ${ic('arrow')}</a></div>
        <div class="policy-links"><a href="policy.html#privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a><a href="policy.html#security" target="_blank" rel="noopener noreferrer">Security Policy</a></div>
        <div class="row spread account-actions"><button class="btn s" data-act="leave">Sign out</button>
          <button class="textlink danger" data-act="deleteAccount">Delete account</button>
        </div>
      </details>
    </div>`
  }
}

function remember(){for(const el of $$('input[id]',pg))drafts[el.id]=el.value}
// The saved figure stays in the document for layout and assistive technology.
// A single short frame loop paints just the changing digits above it.
const reducedStats=matchMedia('(prefers-reduced-motion: reduce)')
const statFormat=new Intl.NumberFormat('en-US',{maximumFractionDigits:1})
function animateStats(previous){
  if(reducedStats.matches||document.hidden||root.classList.contains('instant'))return
  if(previous){
    for(const fill of $$('[data-meter]',pg)){
      const old=$('[data-meter="'+fill.dataset.meter+'"]',previous)
      const from=old?.style.getPropertyValue('--fill')
      if(from&&from!==fill.style.getPropertyValue('--fill')){
        fill.style.setProperty('--from',from)
        fill.classList.add('changed')
      }
    }
  }
  if(!CSS.supports('selector(:has(*))'))return
  const counters=[]
  for(const el of $$('[data-stat]',pg)){
    const old=previous&&$('[data-stat="'+el.dataset.stat+'"]',previous)
    const from=Number(old?.dataset.value||0),to=Number(el.dataset.value)
    if(from===to||!Number.isFinite(to)||statFormat.format(from).length>statFormat.format(to).length)continue
    const overlay=document.createElement('span')
    overlay.setAttribute('aria-hidden','true')
    overlay.dataset.digits=statFormat.format(from)
    el.append(overlay)
    counters.push({overlay,from,to,whole:Number.isInteger(to)})
  }
  if(!counters.length)return
  const start=performance.now(),duration=previous?320:650
  function update(time){
    const t=Math.min(1,Math.max(0,(time-start)/duration))
    if(t===1||document.hidden||reducedStats.matches||root.classList.contains('instant')||!counters[0].overlay.isConnected){
      for(const {overlay} of counters)overlay.remove()
      return
    }
    const progress=1-(1-t)**3
    for(const {overlay,from,to,whole} of counters){
      const n=from+(to-from)*progress, digits=statFormat.format(whole?Math.round(n):n)
      if(overlay.dataset.digits!==digits)overlay.dataset.digits=digits
    }
    requestAnimationFrame(update)
  }
  requestAnimationFrame(update)
}
function draw(reset=false,skip=[]){
  const y=pg.scrollTop, prev=document.activeElement
  const previousStats=reset?null:$('.canvas',pg)
  const restore=!reset&&pg.contains(prev)&&prev!==pg
  const form=prev?.form?.id
  const sel=prev?.selectionStart
  const oldDetails=reset?[]:$$('details',pg).map(el=>[$('summary',el).textContent,el.open])
  if(!reset)remember()
  for(const key of skip)delete drafts[key]
  pg.innerHTML=`<div class="canvas${reset?'':' ready'}">${views[page]()}</div>`
  for(const input of $$('input[id]',pg))if(input.id in drafts)input.value=drafts[input.id]
  for(const detail of $$('details',pg)){
    const state=oldDetails.find(a=>a[0]===$('summary',detail).textContent)
    if(state)detail.open=state[1]
  }
  animateStats(previousStats)
  pg.scrollTop=reset?0:y
  if(restore){
    const similar=$$('input,button,summary,a',pg).filter(x=>!x.disabled&&x.tagName===prev.tagName&&
      (prev.id?x.id===prev.id:prev.dataset.act?x.dataset.act===prev.dataset.act:
        form?form===x.form?.id:prev.textContent===x.textContent))
    const match=similar.find(x=>['v','k','i'].every(key=>x.dataset[key]===prev.dataset[key]))||similar.at(-1)
    const fallback=prev.dataset.act==='mw'?$('[data-act="lw"]',pg):prev.dataset.act==='lw'?$('[data-act="mw"]',pg):prev.dataset.act==='rmf'?$('#fn'):prev.dataset.act==='fav'?$('[data-act="filter"]'):null
    const dest=match||fallback||$('h1',pg)
    if(dest){
      if(dest.tagName==='H1')dest.tabIndex=-1
      dest.focus({preventScroll:true})
      if(sel!=null&&dest.id===prev.id&&dest.setSelectionRange&&!skip.includes(dest.id)){
        dest.setSelectionRange(sel,prev.selectionEnd)
      }
    }
  }
}

function closeMenu(restore=false){
  const menu=$('#menu')
  if(menu.inert)return
  const bringBack=restore||menu.contains(document.activeElement)
  menu.inert=true;menu.classList.remove('open');$('#plus').setAttribute('aria-expanded','false')
  if(bringBack)$('#plus').focus({preventScroll:true})
}
document.addEventListener('keydown',e=>{
  const menu=$('#menu')
  if(menu.inert)return
  if(e.key==='Escape'){e.preventDefault();closeMenu(true);return}
  const items=$$('button,a',menu)
  if(e.key==='Tab'){
    if(e.shiftKey&&document.activeElement===items[0]){e.preventDefault();closeMenu(true)}
    else if(!e.shiftKey&&document.activeElement===items.at(-1)){e.preventDefault();closeMenu();$('a,button,input,summary',pg)?.focus()}
  }
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
    e.preventDefault()
    items[(items.indexOf(document.activeElement)+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus()
  }
})


function toggleMenu(button) {
  const el=$('#menu')
  if(!el.inert) return closeMenu(true)
  const rect=button.getBoundingClientRect()
  el.inert=false
  el.style.left=Math.max(8,rect.right-el.offsetWidth)+'px'
  el.style.top=rect.bottom+8+'px'
  el.style.transformOrigin=(rect.left+rect.width/2-parseFloat(el.style.left))+'px -8px'
  el.classList.add('open')
  button.setAttribute('aria-expanded','true')
  $('button',el).focus({preventScroll:true})
}

async function changeWater(amount) {
  const log=read(waterKey)
  const previous=asNumber(log[today])
  if(amount>0 && previous>=S.target) return toast('Daily water goal reached.')
  S.water=Math.max(0,previous+amount)
  const saving=fitcoreState.editLog(today,amount>0?'drink':'undo_drink',null,{...log,[today]:S.water})
  paintWater()
  await saving
  toast(S.water+' of '+S.target+' glasses logged')
}
function paintWater(){
  // Keep the existing glasses mounted so only the changed one fills or drains.
  const card=$('[data-water]')
  if(card){
    const add=$('[data-act=mw]',card),remove=$('[data-act=lw]',card),focus=document.activeElement
    $('[data-count]',card).textContent=S.water
    $$('.glass i',card).forEach((glass,i)=>glass.classList.toggle('f',i<S.water))
    add.disabled=S.water>=S.target
    remove.disabled=!S.water
    if(focus===add&&add.disabled)remove.focus({preventScroll:true})
    if(focus===remove&&remove.disabled)add.focus({preventScroll:true})
  }
}

// A shell-level retry can finish after the original form has returned.
function syncLog(event){
  if(!loaded||getLocalAuth()!==account||!['dash','nut'].includes(page))return
  if(event.detail.key===waterKey){
    S.water=asNumber(read(waterKey)[today])
    paintWater()
  }else if(!savingFood){
    loadMeals()
    draw()
  }
}
shell.addEventListener('fitcore-log-saved',syncLog)
window.addEventListener('pagehide',()=>shell.removeEventListener('fitcore-log-saved',syncLog))
window.addEventListener('pageshow',()=>shell.addEventListener('fitcore-log-saved',syncLog))

let savingFood=false
async function saveFood(item,removedIndex) {
  const row=removedIndex===undefined?null:$('.meals [data-sl="'+removedIndex+'"]')
  const log=read(foodKey),list=log[today]||[]
  const items=row?list.filter((_,i)=>i!==removedIndex):[...list,item]
  savingFood=true
  try {
    await fitcoreState.editLog(today,row?'remove_meal':'add_meal',item,{...log,[today]:items})
    if(row){
      row.classList.add('removing')
      const slide=$('.swi',row).getAnimations().find(a=>a.animationName==='meal-out')
      if(slide) await slide.finished.catch(()=>{})
    }
  } finally {
    savingFood=false
    // A failed write is still in the shell's retry queue. Keep its working
    // copy in sync and preserve any draft being typed while removing a row.
    loadMeals()
    draw(false,row?[]:['fn','fk','fp','fc','ff'])
  }
  toast(row?'Meal removed.':'Food log saved.')
}

async function saveWeight() {
  const input=Number($('#wi').value)
  const value=S.metric?input:Number((input/2.20462262).toFixed(1))
  const done=S.sessions.some(x=>x.d===today)
  const result=await request('/progress',{date:today,weight:value,workout_done:done})
  if(result.status!=='saved'||result.date!==today)throw new Error('Unconfirmed weigh-in')
  S.weights=S.weights.filter(x=>x.d!==today)
  S.weights.push({d:today,v:value,done})
  draw(false,['wi'])
  toast('Weight saved.')
}

async function generate(button) {
  button.classList.add('load')
  button.disabled=true
  $('.lbl',button).textContent=pendingPlan?'Saving…':'Generating…'
  try {
    pendingPlan ||= await FitcorePlans.generate(S.profile)
    await saveWorkoutPlan(pendingPlan.plan,pendingPlan.raw)
    await window.parent.FitcoreStorage.flush()
    await loadTraining()
    pendingPlan=null
    activeFilter=false
    draw()
    FitcoreUI.planReady($('[data-act=gen]'))
    toast('Weekly plan saved.')
  } catch {
    $('.lbl',button).textContent=pendingPlan?'Retry save':'Try again'
    toast(pendingPlan?'Couldn’t finish saving. Retry save.':'Couldn’t create a complete plan. Try again.','error')
  } finally {
    button.classList.remove('load')
    button.disabled=false
  }
}

async function writeTask(task,completed) {
  const result=await request('/tasks/update',{task_id:task.id,completed,utc_offset_minutes:-new Date().getTimezoneOffset()})
  if(result.status!=='updated'||('completed' in result&&result.completed!==completed))throw new Error()
  task.completed=completed
}

function showTaskChanges(indices) {
  updateToday()
  draw()
  const inputs=$$('[data-act=chk]')
  for(const index of indices) inputs[index]?.classList.add('just-checked')
  if(finished()){
    $('.workout-saved')?.classList.add('celebrate')
    toast('Workout complete.')
  }
}

async function checkTask(input) {
  const index=Number(input.dataset.i), task=S.tasks[index], completed=input.checked
  try {
    await writeTask(task,completed)
  } catch {
    input.checked=task.completed
    return toast('Exercise wasn’t saved. Tap it to retry.','error')
  }
  showTaskChanges(completed?[index]:[])
}

async function finishWorkout() {
  const button=$('[data-act=finish]')
  if(!button)return
  const remaining=S.tasks.length-count(), saved=[]
  button.setAttribute('aria-disabled','true')
  button.setAttribute('aria-live','polite')
  // Save only outstanding rows. Retrying a partially completed batch
  // leaves every acknowledged exercise intact.
  for(const [index,task] of S.tasks.entries()){
    if(task.completed)continue
    button.textContent=`Saving ${saved.length+1} of ${remaining}…`
    try {
      await writeTask(task,true)
      saved.push(index)
    } catch {
      showTaskChanges(saved)
      return toast(saved.length?'Some exercises saved. Retry the remaining ones.':'Workout wasn’t saved. Try again.','error')
    }
  }
  showTaskChanges(saved)
}

async function send() {
  const message=$('#cm').value.trim()
  if(!message || pending!==false) return
  const mode=S.mode, list=S.messages[mode]
  const beforeSend=list.length
  list.push({user:true,text:message})
  pending=mode
  draw(false,['cm'])
  $('#chat .skel')?.previousElementSibling?.classList.add('incoming')
  pg.scrollTop=pg.scrollHeight
  try {
    const {reply}=await request('/chat',{message,page:channels[mode]})
    if(typeof reply!=='string'||!reply.trim()) throw new Error()
    list.push({user:false,text:reply})
  } catch {
    list.pop()
    $('#cm').value=message
    toast('Coach unavailable. Your message is ready to retry.','error')
  } finally {
    pending=false
    draw()
    if(list.length>beforeSend)$('#chat .bub:last-child')?.classList.add('incoming')
    pg.scrollTop=pg.scrollHeight
    $('#cm').focus({preventScroll:true})
  }
}

// Serialize changes inside each screen. The shell owns retries for queued
// account writes even if the user navigates away while a save is in flight.
let busy=false
async function openWellness(){
  const trigger=$('[data-act=wellness]')
  if(!trigger||trigger.hasAttribute('aria-busy'))return
  trigger.setAttribute('aria-busy','true')
  try{
    const {open}=await import('./wellness.js')
    if(trigger.isConnected && !pg.inert && getLocalAuth()===account){
      trigger.focus({preventScroll:true})
      open({request,read})
    }
  }catch{
    toast('Could not open your journal. Please retry.','error')
  }finally{
    trigger.removeAttribute('aria-busy')
  }
}

function confirmAccountRemoval() {
  modal.innerHTML = `<h2 id="dtitle">Delete your FitCore account?</h2>
    <p>This permanently removes <strong>${esc(account.email || S.name)}</strong> from FitCore, including your workouts, meals, progress, chats and journal. You can’t undo this. Your Google account stays intact.</p>
    <form id="delete-account">
      <label class="field">Type DELETE to confirm
        <input id="confirm-delete" type="text" required pattern="DELETE" autocomplete="off" autocapitalize="characters" spellcheck="false">
      </label>
      <div role="alert" class="field-error"></div>
      <div class="row spread">
        <button type="button" data-act="cancel" class="btn s">Cancel</button>
        <button type="submit" class="btn danger" disabled>Delete account</button>
      </div>
    </form>`
  const input=$('#confirm-delete',modal), submit=$('button[type=submit]',modal)
  input.addEventListener('input',()=>{ submit.disabled=input.value!=='DELETE' })
  modal.showModal()
  input.focus()
}

modal.addEventListener('cancel',event=>{
  if($('#delete-account[aria-busy=true]',modal))event.preventDefault()
})

async function removeAccount(form) {
  const input=$('#confirm-delete',form)
  if(page!=='prof' || !modal.open || input.value!=='DELETE' || getLocalAuth()!==account)return
  form.setAttribute('aria-busy','true')
  for(const control of form.elements)control.disabled=true
  const submit=$('[type=submit]',form)
  submit.textContent='Deleting…'
  try {
    await shell.FitcoreAuth.deleteAccount(account,input.value)
  } catch {
    form.removeAttribute('aria-busy')
    input.value=''
    input.disabled=false
    $('[data-act=cancel]',form).disabled=false
    submit.textContent='Delete account'
    $('[role=alert]',form).textContent='Couldn’t confirm deletion. Check your connection and sign in again before retrying.'
    input.focus()
  }
}

async function run(action, control) {
  if (busy) {
    if (control?.type==='checkbox') control.checked=!control.checked
    return
  }
  if (today!==fitcoreDay()) {
    if(control?.type==='checkbox') control.checked=!control.checked
    dialog('A new day has started','Reload to open today’s log.','Reload','retry')
    return
  }
  busy=true
  pg.setAttribute('aria-busy','true')
  try { await action() }
  catch { toast('Couldn’t save this change. Please retry.','error') }
  finally {
    busy=false
    pg.removeAttribute('aria-busy')
    if(queuedRoute)navigate(...queuedRoute)
  }
}

document.addEventListener('click',event=>{
  const link=event.target.closest('a[href]')
  if(link && !event.defaultPrevented && event.button===0 && !event.metaKey && !event.ctrlKey &&
      !event.shiftKey && !event.altKey && !link.target && !link.hasAttribute('download')){
    const [file,fragment]=link.getAttribute('href').split('#')
    const route=byFile(file)
    if(route){
      event.preventDefault()
      navigate(route,fragment?'#'+fragment:'')
      return
    }
  }
  const button=event.target.closest('[data-act]')
  const act=button?.dataset.act
  if(act!=='menu') closeMenu()
  if(!button) return
  if(act==='retry') return shell.location.reload()
  if(act==='cancel' && !button.disabled) return modal.close()
  if(act==='sb') {
    window.parent.fitcoreCompact=!root.classList.contains('nosb')
    sidebar(window.parent.fitcoreCompact,true)
    return
  }
  if(!loaded || pg.inert) return
  const {v,k,i}=button.dataset
  if(act==='deleteAccount' && page==='prof' && !busy)return confirmAccountRemoval()
  if(act==='wellness')return openWellness()
  if(act==='menu') return toggleMenu(button)
  if(act==='leave') return supabaseSignOut().catch(()=>toast('Couldn’t sign out. Please retry.','error'))
  if(act==='editgoal'||act==='editsetup') return location.assign('profile-setup.html?edit=1')
  if(act==='clear' && !busy) return dialog('Clear conversation?','This removes all messages for this topic, including any copy saved by an older version of FitCore.','Clear','confirmClear')
  if(act==='sug') {
    $('#cm').value=button.textContent
    $('#cm').focus()
    return
  }
  run(async()=>{
    switch(act) {
      case 'theme': {
        transition?.skipTransition()
        await switchTheme(button)
        await persist('fitcore_theme_v1',root.dataset.theme)
        shell.fitcoreThemeChanged(root.dataset.theme)
        break
      }
      case 'chk': return checkTask(button)
      case 'finish':
        if(button.dataset.held&&event.detail)return
        return dialog('Finish workout?', 'Mark all remaining exercises as done for today?', 'Mark all done', 'confirmFinish')
      case 'confirmFinish':
        modal.close()
        return finishWorkout()
      case 'useplan':
        if(!S.menu || !S.customTargets)return
        return dialog('Use plan targets?', 'This will replace your custom calories and macros with the daily meal plan totals.', 'Use plan', 'applyplan')
      case 'applyplan': {
        modal.close()
        if(!S.menu || !S.customTargets)return
        fitcoreState.removeItem(targetKey)
        loadMeals()
        draw(false,['target-calories','target-protein','target-carbs','target-fat'])
        await shell.FitcoreStorage.flush()
        toast('Daily targets updated.')
        break
      }
      case 'gen': return generate(button)
      case 'mw': case 'lw': return changeWater(act==='mw'?1:-1)
      case 'rmf':
        dialog('Remove meal?', 'Remove “'+S.food[Number(i)].name+'” from today’s food log?', 'Remove', 'confirmMeal')
        $('[data-act=confirmMeal]',modal).dataset.i=i
        break
      case 'confirmMeal':
        modal.close()
        return saveFood(read(foodKey)[today][Number(i)],Number(i))
      case 'range': {
        const old=S.range
        S.range=v
        draw()
        glide($$('[data-act=range]').find(b=>b.dataset.v===old),$('[data-act=range].on'))
        break
      }
      case 'filter': activeFilter=!activeFilter; draw(); break
      case 'fav': {
        S.fav[k]=!S.fav[k]
        button.setAttribute('aria-pressed',String(S.fav[k]))
        button.classList.toggle('just-loved',S.fav[k])
        if(activeFilter&&!S.fav[k])draw()
        await persist('fitcore_favourites_v1',S.fav)
        break
      }
      case 'mode': {
        const next=modes.indexOf(v)
        if(next===S.mode) break
        try { await loadMessages(next) }
        catch { return toast('Couldn’t load this chat. Try again.','error') }
        const forward=next>S.mode
        const previous=S.mode
        S.mode=next
        draw()
        glide($$('[data-act=mode]')[previous],$('[data-act=mode].on'))
        const chat=$('#chat')
        chat.style.setProperty('--slide',forward?'12px':'-12px')
        chat.classList.add('new-topic')
        pg.scrollTop=next===3?0:pg.scrollHeight
        break
      }
      case 'confirmClear': {
        modal.close()
        const key=legacyChatKeys[S.mode], previous=fitcoreState.getItem(key)
        const result=await request('/clear',{page:channels[S.mode]})
        if(result.status!=='cleared')throw new Error('Could not confirm chat removal.')
        fitcoreState.forgetCleared(key,previous)
        S.messages[S.mode]=[]
        draw()
        toast('Conversation cleared.')
        break
      }
    }
  },button)
})
document.addEventListener('submit',event=>{
  event.preventDefault()
  const form=event.target
  run(async()=>{
    switch(form.id) {
      case 'delete-account': return removeAccount(form)
      case 'exerciseform': {
        const task=$('input',form).value.trim()
        if(!task) return $('input',form).focus()
        if(S.tasks.some(t=>t.task_text===task)) return toast('Already on today’s checklist.','notice')
        S.tasks=await saveChecklist([{task_text:task,day_type:'general',badge:'workout'}],'custom')
        updateToday()
        draw()
        toast('Exercise added.')
        break
      }
      case 'foodform': {
        const name=$('#fn').value.trim()
        if(!name) return $('#fn').focus()
        const item={id:crypto.randomUUID(),name,cals:+$('#fk').value,protein:+$('#fp').value,carbs:+$('#fc').value,fat:+$('#ff').value}
        return saveFood(item)
      }
      case 'targetform': {
        const targets=Object.fromEntries([...new FormData(form)].map(([key,value])=>[key,asNumber(value)]))
        const saving=persist(targetKey,targets)
        loadMeals()
        draw()
        await saving
        toast('Targets saved.')
        break
      }
      case 'weightform': return saveWeight()
      case 'coachform': return send()
    }
  })
})
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && fitcoreDay()!==today && !busy) shell.location.reload()
})

// A brief tap or keyboard activation uses the confirmation dialog instead.
let hold,swipe
function cancelHold(){
  if(!hold)return
  clearTimeout(hold.timer)
  hold.button.classList.remove('holding')
  hold.button.dataset.held='true'
  hold=null
}
function cancelSwipe(){
  if(!swipe)return
  swipe.row.classList.remove('drag')
  swipe.inner.style.transform=''
  swipe.bg.style.opacity=''
  swipe=null
}
document.addEventListener('pointerdown',e=>{
  if(!e.isPrimary||e.button!==0||busy)return
  const button=e.target.closest('[data-act=finish]')
  if(button){
    delete button.dataset.held
    button.classList.add('holding')
    button.setPointerCapture(e.pointerId)
    hold={button,id:e.pointerId,rect:button.getBoundingClientRect(),timer:setTimeout(()=>{
      cancelHold()
      if(button.isConnected&&!document.hidden&&!busy) run(finishWorkout,button)
    },900)}
    return
  }
  const row=e.target.closest('[data-sl],[data-sr]')
  if(!row||e.target.closest('input,button,a')||$('input:checked',row))return
  swipe={row,inner:$('.swi',row),bg:$('.bg',row),x:e.clientX,y:e.clientY,dx:0,id:e.pointerId}
})
document.addEventListener('pointermove',e=>{
  if(hold?.id===e.pointerId){
    const {left,right,top,bottom}=hold.rect
    if(e.clientX<left||e.clientX>right||e.clientY<top||e.clientY>bottom)cancelHold()
    return
  }
  if(!swipe||swipe.id!==e.pointerId)return
  const s=swipe,dx=e.clientX-s.x
  if(Math.abs(e.clientY-s.y)>Math.abs(dx)+6)return cancelSwipe()
  if(Math.abs(dx)<7&&!s.row.classList.contains('drag'))return
  // Capture on the row, outside its label. Releasing a drag must not
  // trigger an extra native click on the nested checkbox.
  s.row.classList.add('drag')
  s.row.setPointerCapture(e.pointerId)
  const direction='sr' in s.row.dataset?1:-1
  s.dx=Math.min(112,Math.max(0,dx*direction))
  s.inner.style.transform=`translateX(${direction*s.dx}px)`
  s.bg.style.opacity=Math.min(1,s.dx/75)
})
document.addEventListener('pointercancel',e=>{
  if(hold?.id===e.pointerId)cancelHold()
  if(swipe?.id===e.pointerId)cancelSwipe()
})
document.addEventListener('pointerup',e=>{
  if(hold?.id===e.pointerId){
    const {button}=hold
    cancelHold()
    delete button.dataset.held
  }
  if(swipe?.id!==e.pointerId)return
  const {row,dx}=swipe
  cancelSwipe()
  if(row.isConnected&&dx>=75&&!busy)$('[data-act=rmf],input:not(:checked)',row)?.click()
})

window.addEventListener('blur',()=>{cancelHold();cancelSwipe()})
document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelHold();cancelSwipe()}})
let viewportTick=0
function layoutViewport(){
  if(viewportTick)return
  viewportTick=requestAnimationFrame(()=>{
    viewportTick=0
    const vv=window.visualViewport, field=document.activeElement
    const typing=field?.matches('input:not([type=checkbox],[type=radio]),textarea')
    const available=vv&&Math.abs(vv.scale-1)<.025?Math.round(vv.height):window.innerHeight
    const keyboard=!!typing&&(window.innerHeight-available>100||available<470)&&matchMedia('(max-width:1024px),(pointer:coarse)').matches
    document.body.classList.toggle('keyboard',keyboard)
    if(keyboard)root.style.setProperty('--key-height',available+'px')
    else root.style.removeProperty('--key-height')
    if(typing&&field.id==='cm'&&matchMedia('(max-width:760px)').matches)pg.scrollTop=pg.scrollHeight
    else if(typing){
      const r=field.getBoundingClientRect()
      if(r.bottom>available-12||r.top<0)field.scrollIntoView({block:'center',behavior:'instant'})
    }
  })
}
window.visualViewport?.addEventListener('resize',layoutViewport)
window.addEventListener('resize',()=>{layoutViewport();closeMenu()})
document.addEventListener('focusin',layoutViewport)
document.addEventListener('focusout',layoutViewport)
layoutViewport()


navigate(currentRoute(),location.hash,null)
})()
