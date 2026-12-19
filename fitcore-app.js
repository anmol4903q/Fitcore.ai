(() => {
'use strict'
if (!window.requireAuth?.() || !document.documentElement.hasAttribute('data-fitcore-access')) return
const {html:esc,icon:ic,mark,goals} = FitcoreUI
const $=(s,e=document)=>e.querySelector(s), $$=(s,e=document)=>[...e.querySelectorAll(s)]
const page = document.body.dataset.page
const aiUnavailable = window.parent.FITCORE_CONFIG?.aiEnabled === false
const root = document.documentElement
const account = getLocalAuth()
const PAGES = [["index.html","dash","Dashboard"],["coach.html","coach","AI Coach"],["workout.html","work","Workouts"],["diet.html","nut","Nutrition"],["progress.html","prog","Progress"],["profile.html","prof","Profile"]]
const channels = ['chat','workout','diet','mental']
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
const S = {name:account.name,profile:{},goal:'',days:0,target:8,water:0,food:[],targets:{},cal:0,metric:true,
  plan:{},tasks:[],sessions:[],weights:[],range:'30d',mode:0,messages:[[],[],[],[]],fav:{}}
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
async function request(path, body) {
  const init = body===undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}
  const response=await fitcoreFetch(BACKEND+path,init)
  if(!response.ok) throw new Error('Could not reach Fitcore.')
  return response.json()
}
function loadMeals() {
  S.targets = read(targetKey)
  S.cal = asNumber(S.targets.calories)
  S.water = asNumber(read(waterKey)[today])
  S.food = (read(foodKey)[today]||[]).map(x=>({
    name:String(x.name), k:asNumber(x.cals), p:asNumber(x.protein), c:asNumber(x.carbs), f:asNumber(x.fat)
  }))
}
async function loadTraining() {
  const [{plan},{tasks}]=await Promise.all([request('/plan/load'),request('/tasks?date='+today)])
  S.plan = plan || read('fitcore_plan_full_v1')
  S.fav = read('fitcore_favourites_v1')
  const scheduled = S.plan[weekday] || []
  S.tasks = !tasks.length && scheduled.length ? await saveChecklist(scheduled,'seed',now) : tasks
}
function updateToday() {
  S.sessions = S.sessions.filter(x=>x.d!==today)
  if(finished()) S.sessions.push({d:today,count:count()})
}
async function loadProgress() {
  const {by_date} = await request('/tasks/history')
  S.sessions = by_date.filter(x=>x.total>0 && x.done===x.total).map(x=>({d:x.date,count:asNumber(x.done)}))
}
async function loadMessages(mode) {
  const {history} = await request('/history?page='+channels[mode])
  S.messages[mode] = history.map(m=>({text:String(m.content),user:m.role==='user'}))
}
async function load() {
  try {
    const {profile} = await request('/profile/load')
    if (!profile || typeof profile!=='object') throw new Error('Invalid profile')
    const p = Object.keys(profile).length ? profile : read('fitcore_profile_'+account.uid)
    if (typeof p.goal!=='string' || !Object.hasOwn(goals,p.goal)) {
      location.replace('profile-setup.html')
      return
    }
    S.profile=p
    S.name=String(p.nickname||account.name||'Member').trim()
    S.goal=goals[p.goal]
    S.days=Math.min(7,Math.max(1,Math.round(asNumber(p.days_per_week)||3)))
    S.metric=p.weight_unit!=='lbs'
    if(page==='dash'||page==='nut') loadMeals()
    if(page==='dash') {
      await Promise.all([loadTraining(),loadProgress()])
      updateToday()
    }
    if(page==='work') await loadTraining()
    if(page==='coach') await loadMessages(0)
    if(page==='prog') {
      const [{progress}]=await Promise.all([request('/progress?limit=365'),loadProgress()])
      S.weights=progress.filter(x=>asNumber(x.weight)>0).map(x=>({d:x.date,v:asNumber(x.weight),done:x.workout_done===true}))
    }
    draw(true)
    loaded=true
    $('#plus').disabled=false
    const jump = {'#fn':'fn','#wi':'wi'}[location.hash]
    if(jump) document.getElementById(jump)?.focus()
    if(location.hash==='#targetform' && page==='nut') {
      $('#targetform').closest('details').open=true
      $('#targetform input').focus()
    }
    if(page==='coach'&&S.messages[0].length) pg.scrollTop=pg.scrollHeight
  } catch {
    pg.innerHTML='<div class="canvas"><h1>Couldn’t load this page</h1><p role="alert" class="status">Check your connection and try again.</p><button data-act="retry" class="btn">Retry</button></div>'
  }
}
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



function sidebar(collapsed) {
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
  <main id="pg" tabindex="-1"><div class="canvas status" role="status">Opening ${PAGES.find(p=>p[1]===page)[2]}…</div></main>
</section>
<div class="menu" id="menu" inert>
  <button data-act="mw">${ic('water')} Add a glass of water</button>
  <a href="diet.html#fn">${ic('nut')} Log a meal</a>
  <a href="progress.html#wi">${ic('trend')} Log weight</a>
</div>
<div class="toast" role="status" aria-live="polite"></div>
<dialog id="dialog" aria-labelledby="dtitle"></dialog>`
sidebar(window.parent.fitcoreCompact===true)
const avatar=()=>esc(S.name.slice(0,1).toUpperCase())
const pg=$('#pg'),modal=$('#dialog')
function toast(t,kind='success'){const el=$('.toast');clearTimeout(timer);el.dataset.kind=kind;el.textContent=t;el.classList.add('show');timer=setTimeout(()=>el.classList.remove('show'),2400)}
function dialog(title,content,label='',action=''){
  modal.innerHTML=`<div class="row spread"><h2 id="dtitle">${esc(title)}</h2><button class="ib" data-act="cancel" aria-label="Close">${ic('close')}</button></div><p class="m">${esc(content)}</p><div class="row"><button class="btn s" data-act="cancel">${label?'Cancel':'Got it'}</button>${label?`<button class="btn" data-act="${action}">${esc(label)}</button>`:''}</div>`
  modal.showModal()
}
const header=(title,sub,more='')=>`<div class="ph row spread"><div><h1>${title}</h1><p class="m">${sub}</p></div>${more}</div>`
const title=(_icon,text)=>`<h3>${text}</h3>`
const bar=(n,max)=>`<div class="bar"><i style="width:${percent(n,max)}%"></i></div>`
const seg=(list,current,act)=>`<div class="chips seg">${list.map(i=>`<button aria-pressed="${i===current}" class="${i===current?'on':''}" data-act="${act}" data-v="${esc(i)}">${esc(i)}</button>`).join('')}</div>`
const dots=()=>`<div class="dots">${wDays.map(d=>`<div title="${dateLabel(d)}"><i class="${S.sessions.some(x=>x.d===d)?'f':''}">${S.sessions.some(x=>x.d===d)?ic('check'):''}</i>${new Date(d+'T12:00').toLocaleDateString('en-US',{weekday:'short'}).slice(0,1)}</div>`).join('')}</div>`
const glass=()=>`<div class="glass">${Array.from({length:S.target},(_,i)=>`<i class="${i<S.water?'f':''}"></i>`).join('')}</div>`
const water=()=>`<section data-water class="card tile">${title('water','Hydration')}<div class="big"><span data-count aria-live="polite">${S.water}</span><small> / ${S.target} glasses</small></div>${glass()}<div class="row"><button class="btn s small" data-act="mw" ${S.water>=S.target?'disabled':''}>${ic('plus')} Glass</button><button class="ib small" data-act="lw" aria-label="Remove one glass" ${S.water?'':'disabled'}>${ic('minus')}</button></div></section>`


const heart=k=>`<button class="heart" data-act="fav" data-k="${esc(k)}" aria-label="Favourite ${esc(k)}" aria-pressed="${!!S.fav[k]}"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 21s-8-5.3-8-11a4.5 4.5 0 018-2.8A4.5 4.5 0 0120 10c0 5.7-8 11-8 11z"/></svg></button>`

const mealRows=(list,edit)=>list.length?list.map((x,i)=>`<div class="swr" ${edit?`data-sl="${i}"`:''}><div aria-hidden="true" class="bg bgl">Delete</div><div class="swi li"><div class="flexible">${showText(x.name)}${edit?`<small class="m">${x.p}g protein · ${x.c}g carbs · ${x.f}g fat</small>`:''}</div><span class="energy">${fmt(x.k)} kcal</span>${edit?`<button class="ib" data-act="rmf" data-i="${i}" aria-label="Remove ${esc(x.name)}">${ic('trash')}</button>`:''}</div></div>`).join(''):'<p class="m">No meals logged today.</p>'


// Smoothstep gives both ends of a fade a zero slope.
const ease=t=>t*t*(3-2*t)
function stops(from,to,span=1){
  return Array.from({length:17},(_,i)=>{
    const t=i/16,a=from+(to-from)*ease(t)
    return `<stop offset="${span*t}" stop-color="currentColor" stop-opacity="${a.toFixed(4)}"/>`
  }).join('')
}
function trend(chart,compact=false){
  const v=chart.map(x=>weight(x.v)),min=Math.min(...v)-.3,max=Math.max(...v)+.3
  const delta=d=>Math.round((new Date(d+'T12:00')-new Date(chart[0].d+'T12:00'))/864e5)
  const pts=chart.map((x,i)=>[+(delta(x.d)/Math.max(1,delta(chart.at(-1).d))*480).toFixed(1),+(100-(v[i]-min)*100/(max-min)).toFixed(1)])
  return `<div class="plot ${compact?'compact':''}"><svg viewBox="0 0 480 104" preserveAspectRatio="none" role="img" aria-label="Weight from ${fmt(v[0])} to ${fmt(v.at(-1))} ${unit()}">
  <defs><linearGradient id="shade" color="var(--a)" x1="0" y1="0" x2="0" y2="1">${stops(.22,0)}</linearGradient></defs>
  <path d="M0 10H480M0 50H480M0 90H480" fill="none" stroke="var(--b)" stroke-dasharray="4 5" vector-effect="non-scaling-stroke"/>
  <polygon points="0,104 ${pts.join(' ')} 480,104" fill="url(#shade)"/>
  <polyline points="${pts.join(' ')}" stroke="var(--a)" fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.7" vector-effect="non-scaling-stroke"/>
  </svg>${!compact?pts.map(([x,y],i)=>`<i style="left:${x/4.8}%;top:${y/1.04}%" title="${dateLabel(chart[i].d)} · ${fmt(v[i])} ${unit()}"></i>`).join(''):''}</div><div class="m row spread fine"><span>${dateLabel(chart[0].d)}</span><span>${dateLabel(chart.at(-1).d)}</span></div>`
}


function checklist() {
  const tasks = S.tasks.map((task,i)=>`<div class="swr" data-sr="${i}">
    <div aria-hidden="true" class="bg bgr">Done ✓</div>
    <label class="swi li"><input type="checkbox" data-act="chk" data-i="${i}" ${task.completed?'checked':''}>
    <span>${esc(task.task_text)}</span></label></div>`).join('')
  const rest = Array.isArray(S.plan[weekday]) && !S.plan[weekday].length
  const label = {push:'Push day',pull:'Pull day',legs:'Leg day',core:'Core',rest:'Recovery'}[dayTypeOf(S.tasks[0]?.day_type)] || cap(weekday)
  return `<section class="card today">${title('work','Today’s workout')}
    <div class="row spread"><h2>${finished()?'Workout complete':rest&&!tasks?'Rest day':label}</h2><span class="tag">${count()} / ${S.tasks.length} done</span></div>
    ${bar(count(),S.tasks.length)}<div class="ex">${tasks || `<p class="m status">${rest?'No exercises scheduled today.':aiUnavailable?'Add an exercise to get started.':'Add an exercise or generate your weekly plan.'}</p>`}</div>
    ${page==='dash'?`<a class="btn" href="workout.html">${finished()?'View workout':count()?'Continue workout':'Open workouts'} ${ic('arrow')}</a>`:
    `<form class="fm" id="exerciseform"><input aria-label="Exercise" maxlength="200" placeholder="Add an exercise" required><button class="btn">${ic('plus')} Add</button></form>`}
  </section>`
}

function week() {
  const days = FitcorePlans.days.filter(d=>Array.isArray(S.plan[d]) && (!activeFilter || S.fav[d]))
  return days.map(d=>`<details class="routine" ${d===weekday||activeFilter?'open':''}>
    <summary><span>${d===weekday?'<small>Today</small>':''}${cap(d)}${S.plan[d].length?'':' · Rest'}</span>${heart(d)}</summary>
    ${S.plan[d].map(task=>`<div class="li">${esc(task.task_text)}</div>`).join('')||'<p class="m">No exercises scheduled.</p>'}
    </details>`).join('') || `<p class="m">${activeFilter?'Tap the heart on a day to save it here.':aiUnavailable?'AI is offline. You can add exercises to today’s checklist.':'Generate a plan to see your week here.'}</p>`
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
    <section class="card tile calorie">${title('nut','Calories')}<div class="ringrow"><div class="calmeter"><svg class="ring" viewBox="0 0 100 100" role="img" aria-label="${cal} calories today"><circle cx="50" cy="50" r="44"/><circle class="v" cx="50" cy="50" r="44" transform="rotate(-90 50 50)" stroke-dasharray="276.5" stroke-dashoffset="${276.5*(1-percent(cal,S.cal)/100)}"/></svg><strong>${fmt(cal)}</strong></div><span class="m">${S.cal?'of '+fmt(S.cal)+' kcal':'kcal today'}</span></div></section>
    ${water()}
    <section class="card tile">${title('fire','Streak')}<div class="big">${streak()}<small> day${streak()===1?"":"s"} in a row</small></div>${dots()}</section>
    <section class="card tile">${title('cal','Last 7 days')}<div class="big">${hits()}<small> / ${S.days} workouts</small></div>${bar(hits(),S.days)}<a class="textlink" href="progress.html">See progress ${ic('arrow')}</a></section>
    </div>`
  },
  coach(){
    const list=S.messages[S.mode]
    return header('AI Coach',aiUnavailable?'AI is offline in this preview. You can still review saved messages.':'Choose a topic for your conversation.',list.length?'<button class="textlink" data-act="clear">Clear chat</button>':'')+
    `<div class="coachbox">${seg(modes,modes[S.mode],'mode')}
    ${S.mode===3?'<a class="textlink" href="mental.html">Open mood log and journal</a>':''}<div class="chat" id="chat" role="log"><div class="bub">${ic('sparkle')} Hi ${esc(S.name)}! ${['Ask me about today’s activity or your plan.','Let’s look at your training.','Ask about your meals, water or macros.','Ready for a short break?'][S.mode]}</div>${list.map(m=>`<div class="bub ${m.user?'u':''}">${showText(m.text)}</div>`).join('')}${pending===S.mode?'<div class="bub skel">Typing…</div>':''}</div>
    ${aiUnavailable?'':`<div class="sug">${suggestions[S.mode].map(s=>`<button data-act="sug">${esc(s)}</button>`).join('')}</div>
    <form class="fm" id="coachform"><input aria-label="Message your coach" id="cm" maxlength="4000" placeholder="Message your coach" autocomplete="off" required><button class="btn" ${pending!==false?'disabled':''}>Send ${ic('arrow')}</button></form>`}</div>`
  },

  work(){
    return header('Workouts',S.days+' '+(S.days===1?'workout':'workouts')+' a week')+
    `<div class="row spread plan-actions">
      <div class="plan-controls">
      <button class="btn s goal" data-act="editgoal" title="Edit your goal in profile setup">${ic('work')} ${esc(S.goal)}</button>
      </div>
      <button class="pbtn" data-act="gen" ${aiUnavailable?'disabled title="AI is offline in this preview"':''}><span class="lbl">${aiUnavailable?'AI offline':pendingPlan?'Retry save':'Generate plan'}</span><i class="fill"></i></button>
    </div><div class="grid training">${checklist()}
    <section class="card"><div class="row spread">${title('cal','Training plan')}
    <button class="textlink" data-act="filter">${activeFilter?'All days':'Favourites'}</button></div>
    ${week()}</section></div>`
  },
  nut(){
    const cal=fmt(total('k'))+(S.cal?' of '+fmt(S.cal):'')+' kcal today'
    return header('Nutrition',cal)+
    `<div class="grid pairs"><section class="card">${title('nut','Macros')}
    ${[['protein','p'],['carbs','c'],['fat','f']].map(([key,prop])=>{
      const limit=asNumber(S.targets[key])
      return `<div class="row spread"><span>${cap(key)}</span><span class="m">${fmt(total(prop))}${limit?' / '+fmt(limit):''} g</span></div>${bar(total(prop),limit)}`
    }).join('')}</section>${water()}
    <section class="card wide">${title('plus','Food log')}<form class="fm foodform" id="foodform"><label>Food<input id="fn" maxlength="55" placeholder="Meal or snack" required></label>${[['fk','Calories'],['fp','Protein (g)'],['fc','Carbs (g)'],['ff','Fat (g)']].map(([id,label])=>`<label>${label}<input id="${id}" type="number" inputmode="decimal" step="0.1" min="0" max="9999" placeholder="0" ${id==='fk'?'required':''}></label>`).join('')}<button class="btn">Add meal</button></form><div class="meals">${mealRows(S.food,true)}</div></section>${targetsForm()}</div>`
  },
  prog(){
    const chart=S.weights.filter(x=>x.d>=day(1-parseInt(S.range)))
    const curr=weight(chart.at(-1)?.v||0),delta=curr-weight(chart[0]?.v||0)
    return header('Progress','Trends and workout history')+
    `<div class="grid pairs"><section class="card wide"><div class="row spread">${title('trend','Weight trend')}${seg(['7d','30d','365d'],S.range,'range')}</div>${chart.length?`<div class="big">${fmt(curr)}<small> ${unit()}</small></div><p class="m">${delta>0?'+':delta<0?'−':''}${fmt(delta)} ${unit()} since ${dateLabel(chart[0].d)}</p>${chart.length>1?trend(chart):''}<details class="loglist"><summary>View weigh-ins (${chart.length})</summary><ul>${[...chart].reverse().map(x=>`<li class="li"><span>${dateLabel(x.d)}</span><strong>${fmt(weight(x.v))} ${unit()}</strong></li>`).join('')}</ul></details>`:'<p class="m">No weigh-ins in this period.</p>'}</section>
    <section class="card">${title('plus','Log weight')}<form class="fm" id="weightform"><input id="wi" aria-label="Today’s ${unit()}" type="number" step="0.1" min="0.1" max="${S.metric?1000:2204}" placeholder="Today’s ${unit()}" inputmode="decimal" required><button class="btn">Log</button></form><p class="m fine">A new weigh-in replaces today’s entry.</p></section>
    <section class="card">${title('fire','Totals')}<h2>${S.sessions.length} workouts</h2><p class="m">${streak()}-day streak</p></section>
    <section class="card wide">${title('cal','Workout history')}${[...S.sessions].reverse().map(x=>`<div class="li"><span>Workout completed</span><span class="m">${dateLabel(x.d)} · ${x.count} ${x.count===1?'exercise':'exercises'}</span></div>`).join('')||'<p class="m">Completed workouts will appear here.</p>'}</section></div>`
  },

  prof(){
    const p = S.profile, dark=root.dataset.theme==='dark'
    const rows = [['Name',S.name],['Email',account.email],['Goal',S.goal],['Experience',cap(String(p.fitness_level||''))],
      ['Training',cap(String(p.training_type||''))],['Days per week',S.days]]
    return header('Profile','Your account and training preferences','<button class="btn s" data-act="editsetup">Edit setup</button>')+
    `<div class="grid pairs">
      <section class="card summary-list">${title('prof','About you')}
        ${rows.map(([label,value])=>`<div class="li"><span class="m">${label}</span><strong>${esc(value||'—')}</strong></div>`).join('')}
      </section>
      <section class="card">${title('prof','Settings')}
        <div class="li"><span>Dark mode</span><button class="sw ${dark?'on':''}" role="switch" aria-label="Dark mode" aria-checked="${dark}" data-act="theme"><i></i></button></div>
        <div class="li"><span>Weight units</span><span class="m">${unit()}</span></div>
        <div class="li"><a class="textlink" href="diet.html#targetform">Daily nutrition targets ${ic('arrow')}</a></div>
        <div class="li"><button class="btn s" data-act="leave">Sign out</button></div>
      </section>
    </div>`
  }
}

function remember(){for(const el of $$('input[id]',pg))drafts[el.id]=el.value}
function draw(reset=false,skip=[]){
  const y=pg.scrollTop, prev=document.activeElement
  const oldBar=$('.today .bar i',pg)?.style.width
  const restore=!reset&&pg.contains(prev)&&prev!==pg
  const form=prev?.form?.id
  const sel=prev?.selectionStart
  const oldDetails=reset?[]:$$('details',pg).map(el=>[$('summary',el).textContent,el.open])
  if(!reset)remember()
  for(const key of skip)delete drafts[key]
  $('.identity .person').innerHTML=`<span class="avatar">${avatar()}</span><span class="who">${esc(S.name)}<small>${esc(S.goal)}</small></span>`
  if(page==='prof')$('.identity').setAttribute('aria-current','page')
  else $('.identity').removeAttribute('aria-current')
  pg.innerHTML=`<div class="canvas${reset?'':' ready'}">${views[page]()}</div>`
  for(const input of $$('input[id]',pg))if(input.id in drafts)input.value=drafts[input.id]
  for(const detail of $$('details',pg)){
    const state=oldDetails.find(a=>a[0]===$('summary',detail).textContent)
    if(state)detail.open=state[1]
  }
  // A checklist redraw replaces its progress element. Animate from its last
  // fraction without forcing layout or replaying the whole page transition.
  const fill=$('.today .bar i',pg)
  if(!reset&&oldBar&&fill&&oldBar!==fill.style.width&&!root.classList.contains('instant')&&
     !matchMedia('(prefers-reduced-motion: reduce)').matches){
    const before=parseFloat(oldBar),after=parseFloat(fill.style.width)
    if(Number.isFinite(before)&&Number.isFinite(after)){
      const scale=Math.max(before,after)
      if(scale>0)fill.animate([
        {width:scale+'%',transform:'scaleX('+before/scale+')'},
        {width:scale+'%',transform:'scaleX('+after/scale+')'}
      ],{duration:280,easing:'cubic-bezier(.2,.7,.2,1)'})
    }
  }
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
  el.classList.add('open')
  button.setAttribute('aria-expanded','true')
  $('button',el).focus({preventScroll:true})
}

async function changeWater(amount) {
  const log=read(waterKey)
  const previous=asNumber(log[today])
  if(amount>0 && previous>=S.target) return toast('Daily water goal reached.')
  S.water=Math.max(0,previous+amount)
  const saving=persist(waterKey,{...log,[today]:S.water})
  if($('[data-water]')) draw()
  await saving
  toast(S.water+' of '+S.target+' glasses logged')
}

async function saveFood(items) {
  const saving=persist(foodKey,{...read(foodKey),[today]:items})
  loadMeals()
  draw(false,['fn','fk','fp','fc','ff'])
  await saving
  toast('Food log saved.')
}

async function saveWeight() {
  const input=Number($('#wi').value)
  const value=S.metric?input:Number((input/2.20462262).toFixed(3))
  const done=S.weights.find(x=>x.d===today)?.done||false
  await request('/progress',{date:today,weight:value,workout_done:done})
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
    toast('Weekly plan saved.')
  } catch {
    $('.lbl',button).textContent=pendingPlan?'Retry save':'Try again'
    toast(pendingPlan?'Couldn’t finish saving. Retry save.':'Couldn’t create a complete plan. Try again.','error')
  } finally {
    button.classList.remove('load')
    button.disabled=false
  }
}

async function checkTask(input) {
  const task=S.tasks[Number(input.dataset.i)]
  const completed=input.checked
  try {
    await request('/tasks/update',{task_id:task.id,completed,utc_offset_minutes:-new Date().getTimezoneOffset()})
    task.completed=completed
    updateToday()
    draw()
    if(completed)$('[data-act=chk]')[Number(input.dataset.i)]?.classList.add('just-checked')
    if(finished()) toast('Workout complete.')
  } catch {
    input.checked=task.completed
    toast('Exercise wasn’t saved. Tap it to retry.','error')
  }
}

async function send() {
  const message=$('#cm').value.trim()
  if(!message || pending!==false) return
  const mode=S.mode, list=S.messages[mode]
  list.push({user:true,text:message})
  pending=mode
  draw(false,['cm'])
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
    pg.scrollTop=pg.scrollHeight
    $('#cm').focus({preventScroll:true})
  }
}

// Serialize changes inside each screen. The shell owns retries for queued
// account writes even if the user navigates away while a save is in flight.
let busy=false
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
  }
}

document.addEventListener('click',event=>{
  const button=event.target.closest('[data-act]')
  const act=button?.dataset.act
  if(act!=='menu') closeMenu()
  if(!button) return
  if(act==='retry') return location.reload()
  if(act==='cancel') return modal.close()
  if(act==='sb') {
    window.parent.fitcoreCompact=!root.classList.contains('nosb')
    sidebar(window.parent.fitcoreCompact)
    const main=$('.main')
    main.classList.remove('shifting')
    requestAnimationFrame(()=>main.classList.add('shifting'))
    return
  }
  if(!loaded) return
  const {v,k,i}=button.dataset
  if(act==='menu') return toggleMenu(button)
  if(act==='leave') return supabaseSignOut().catch(()=>toast('Couldn’t sign out. Please retry.','error'))
  if(act==='editgoal'||act==='editsetup') return location.assign('profile-setup.html?edit=1')
  if(act==='clear') return dialog('Clear conversation?','This removes the messages for this topic from your account.','Clear','confirmClear')
  if(act==='sug') {
    $('#cm').value=button.textContent
    $('#cm').focus()
    return
  }
  run(async()=>{
    switch(act) {
      case 'theme': {
        const dark=root.dataset.theme!=='dark'
        root.dataset.theme=dark?'dark':'light'
        button.classList.toggle('on',dark)
        button.setAttribute('aria-checked',String(dark))
        await persist('fitcore_theme_v1',root.dataset.theme)
        break
      }
      case 'chk': return checkTask(button)
      case 'gen': return generate(button)
      case 'mw': case 'lw': return changeWater(act==='mw'?1:-1)
      case 'rmf': return saveFood(read(foodKey)[today].filter((_,index)=>index!==Number(i)))
      case 'range': S.range=v; draw(); break
      case 'filter': activeFilter=!activeFilter; draw(); break
      case 'fav': {
        S.fav[k]=!S.fav[k]
        draw()
        await persist('fitcore_favourites_v1',S.fav)
        break
      }
      case 'mode': {
        const next=modes.indexOf(v)
        if(next===S.mode) break
        try { await loadMessages(next) }
        catch { return toast('Couldn’t load this chat. Try again.','error') }
        const forward=next>S.mode
        S.mode=next
        draw()
        const chat=$('#chat')
        chat.style.setProperty('--slide',forward?'12px':'-12px')
        chat.classList.add('new-topic')
        pg.scrollTop=pg.scrollHeight
        break
      }
      case 'confirmClear': {
        modal.close()
        await request('/clear',{page:channels[S.mode]})
        S.messages[S.mode]=[]
        draw()
        toast('Conversation cleared.')
        break
      }
    }
  },button)
})
window.addEventListener('hashchange',()=>{
  if(location.hash==='#fn'||location.hash==='#wi') $(location.hash)?.focus()
})
document.addEventListener('submit',event=>{
  event.preventDefault()
  const form=event.target
  run(async()=>{
    switch(form.id) {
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
        const item={id:Date.now(),name,cals:+$('#fk').value,protein:+$('#fp').value,carbs:+$('#fc').value,fat:+$('#ff').value}
        return saveFood([...(read(foodKey)[today]||[]),item])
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
  if(!document.hidden && fitcoreDay()!==today && !busy) location.reload()
})

let swipe
function cancelSwipe(){if(!swipe)return;swipe.row.classList.remove('drag');swipe.inner.style.transform='';swipe.bg.style.opacity='0';swipe=null}
document.addEventListener('pointerdown',e=>{
  if(!e.isPrimary||e.button!==0)return
  const row=e.target.closest('[data-sl],[data-sr]')
  if(!row||e.target.closest('input,button,a')||('sr' in row.dataset&&finished()))return
  swipe={row,inner:$('.swi',row),bg:$('.bg',row),x:e.clientX,y:e.clientY,dx:0,id:e.pointerId}
})
document.addEventListener('pointermove',e=>{
  if(!swipe||swipe.id!==e.pointerId)return
  const s=swipe,dx=e.clientX-s.x
  if(Math.abs(e.clientY-s.y)>Math.abs(dx)+6)return cancelSwipe()
  if(Math.abs(dx)<7&&!s.dx)return
  s.row.classList.add('drag');s.row.setPointerCapture?.(e.pointerId)
  s.dx='sr' in s.row.dataset?Math.max(0,dx):Math.min(0,dx)
  s.inner.style.transform=`translateX(${s.dx}px)`;s.bg.style.opacity=Math.min(1,Math.abs(s.dx)/75)
})
document.addEventListener('pointercancel',()=>{cancelSwipe()})
document.addEventListener('pointerup',()=>{
  if(!swipe)return
  const {row,dx}=swipe;cancelSwipe()
  if(!row.isConnected)return
  if(dx< -75) $('[data-act=rmf]',row)?.click()
  if(dx>75) $('input:not(:checked)',row)?.click()
})

window.addEventListener('blur',cancelSwipe)
let viewportTick=0
function layoutViewport(){
  if(viewportTick)return
  viewportTick=requestAnimationFrame(()=>{
    viewportTick=0
    const vv=window.visualViewport, field=document.activeElement
    const typing=field?.matches('input:not([type=checkbox])')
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


load()
})()
