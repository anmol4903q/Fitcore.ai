// Loaded only from AI Coach. The shell owns the account and authenticated requests.
const {icon,html:escape,glide}=FitcoreUI
const moods=[
  ['Rough','😰','M8 17Q12 10 16 17'],
  ['Low','😔','M8 16Q12 13 16 16'],
  ['Okay','😐','M8 15h8'],
  ['Good','🙂','M8 14Q12 18 16 14'],
  ['Great','😁','M7 13Q12 14 17 13Q12 22 7 13Z']
].map(([label,emoji,mouth],index)=>({label,emoji,score:index+1,
  face:`<svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M9 9v1m6-1v1${mouth}"/></svg>`}))
const prompts=[
  'What gave you a little energy today?',
  'What’s one thing you can leave for tomorrow?',
  'When did you feel most like yourself today?',
  'What would you tell a friend who had your day?',
  'What felt easier this week than it did last week?'
]
const affirmations={
  Patience:['I can take my time.','One small step is enough for today.','I can begin again at my own pace.'],
  Rest:['I can pause without earning it.','I have time for a quiet moment.','I can listen to what my body needs.'],
  Confidence:['I can notice the progress I’ve made.','I can learn as I go.','I can ask for help.']
}
const patterns={'Calm':[4,0,6],'Box':[4,4,4,4],'4-7-8':[4,7,8],'Belly':[5,0,5]}
const localDate=d=>new Date(d+'T12:00:00')
const pretty=d=>localDate(d).toLocaleDateString(undefined,{weekday:'short',month:'short',day:'numeric',year:'numeric'})
const panels={write:'Check-in',history:'History',pause:'Take a break'}
const options=items=>Object.keys(items).map(key=>`<option>${key}</option>`).join('')
const limit=30

function contents(){
  return `<div class="well-top">
    <div class="row spread"><h2 id="well-title">Mood log &amp; journal</h2>
    <button class="ib" data-well-close aria-label="Close mood log and journal" autofocus>${icon('close')}</button></div>
    <div class="chips seg" role="group" aria-label="Wellness tools">
      ${Object.entries(panels).map(([key,title])=>`<button data-panel="${key}" aria-controls="well-${key}">${title}</button>`).join('')}
    </div>
  </div>
  <div class="well-body">
    <div class="well-load"><span role="status"></span><button class="textlink" hidden>Retry</button></div>
    <section id="well-write" class="well-pair">
      <form id="mood-form">
        <div class="row spread"><h2>Mood log</h2><time class="fine"></time></div>
        <fieldset disabled><legend>How are you feeling today?</legend>
          <div class="feelings">${moods.map(({score,face,label})=>`<label>
            <input type="radio" name="score" value="${score}" required>${face}${label}</label>`).join('')}</div>
          <label class="well-label">A quick note <span class="fine">(optional)</span>
            <textarea name="note" rows="3" maxlength="2000" placeholder="What influenced your mood?"></textarea>
          </label>
          <div class="well-action"><button type="submit" class="btn s">Save mood</button><span role="status"></span></div>
        </fieldset>
      </form>
      <form id="journal-form">
        <h2>Journal</h2>
        <div class="well-prompt"><span></span><button type="button" class="ib" aria-label="Another writing prompt" title="Another prompt">${icon('arrow')}</button></div>
        <fieldset disabled>
          <textarea name="text" aria-label="Journal entry" rows="6" maxlength="24000" placeholder="Write whatever is on your mind…" required></textarea>
          <div class="well-action"><button type="submit" class="btn">Save entry</button><span role="status"></span></div>
        </fieldset>
      </form>
      <p class="fine">Your entries are saved to your account and stay separate from Coach chat.</p>
    </section>
    <section id="well-history" hidden>
      <div class="row spread"><h2>Last 7 days</h2><button class="textlink" id="well-refresh">Refresh</button></div>
      <div class="well-week"></div>
      <div class="well-log"></div>
      <button class="btn s" id="well-older" hidden>Show older entries</button>
    </section>
    <section id="well-pause" class="well-pair" hidden>
      <div><div class="row spread"><h2>Breathing</h2><select aria-label="Breathing pattern">${options(patterns)}</select></div>
        <div class="well-breath"><div role="status">Ready</div><strong></strong></div>
        <button class="btn" id="well-start">Start breathing</button>
      </div>
      <div><div class="row spread"><h2>Affirmations</h2><select aria-label="Affirmation category">${options(affirmations)}</select></div>
        <blockquote aria-live="polite"></blockquote>
        <button class="btn s" id="well-next">Next affirmation ${icon('arrow')}</button>
      </div>
    </section>
  </div>`
}

let show
export function open(api){
  show ||= setup(api)
  show()
}

function setup({request,read}){
  const dialog=document.createElement('dialog')
  dialog.id='wellness'
  dialog.setAttribute('aria-labelledby','well-title')
  dialog.innerHTML=contents()
  document.body.append(dialog)
  const $=selector=>dialog.querySelector(selector)
  const moodForm=$('#mood-form'),journalForm=$('#journal-form')
  const moodButton=$('#mood-form button[type=submit]'),note=moodForm.elements.note,entry=journalForm.elements.text
  const stop=setupBreak(dialog)
  const saving=new Set()
  let date,prompt=0,dirty=false,loading=false,ready=false
  let moodRows=[],journalRows=[],moreMoods=false,moreEntries=false
  function panel(key){
    const previous=$('.chips .on')
    for(const b of dialog.querySelectorAll('[data-panel]')){
      const active=b.dataset.panel===key
      b.setAttribute('aria-pressed',String(active))
      b.classList.toggle('on',active)
      $('#well-'+b.dataset.panel).hidden=!active
      if(active && dialog.open)glide(previous,b)
    }
    if(key!=='pause')stop()
    dialog.scrollTop=0
    $('.well-body').scrollTop=0
    $('.well-load').hidden=key==='pause'
  }
  for(const b of dialog.querySelectorAll('[data-panel]'))b.onclick=()=>panel(b.dataset.panel)
  $('[data-well-close]').onclick=()=>dialog.close()
  dialog.addEventListener('close',stop)
  dialog.addEventListener('click',e=>e.stopPropagation())
  $('.well-prompt span').textContent=prompts[prompt]
  $('.well-prompt button').onclick=()=>{
    prompt=(prompt+1)%prompts.length
    $('.well-prompt span').textContent=prompts[prompt]
  }

  // Older versions sometimes wrote only the per-account cloud snapshot.
  // Prefer dedicated table rows, including repeated entries on the same day.
  function legacy(key){
    try{
      const list=read(key,[])
      return Array.isArray(list)?list.filter(row=>/^\d{4}-\d\d-\d\d$/.test(row?.date)).reverse():[]
    }catch{return []}
  }
  function moodsByDay(){
    return new Map([...legacy('fitcore_mood_log_v1'),...moodRows].map(m=>[m.date,m]))
  }
  function render(){
    const byDay=moodsByDay(),current=byDay.get(date)
    if(!dirty){
      moodForm.elements.score.value=String(current?.score||'')
      note.value=current?.note||''
    }
    moodButton.textContent=current?'Update mood':'Save mood'
    const week=Array.from({length:7},(_,i)=>{
      const d=localDate(date)
      d.setDate(d.getDate()+i-6)
      const key=fitcoreDay(d),m=moods[byDay.get(key)?.score-1]
      const marker=m?.face||'<span class="well-empty" aria-label="No mood logged"></span>'
      return `<div><small>${d.toLocaleDateString(undefined,{weekday:'short'})}</small>${marker}<small>${m?.label||'&nbsp;'}</small></div>`
    })
    $('.well-week').innerHTML=week.join('')
    const days=new Map([...byDay].map(([d,mood])=>[d,{mood,entries:[]}]))
    const older=legacy('fitcore_journal_v1').filter(x=>!journalRows.some(j=>x.date===j.date && x.text===j.text))
    for(const j of [...journalRows,...older]){
      if(!days.has(j.date))days.set(j.date,{entries:[]})
      days.get(j.date).entries.push(j)
    }
    $('.well-log').innerHTML=[...days.keys()].sort().reverse().map(d=>{
      const {mood,entries}=days.get(d),feeling=moods[mood?.score-1]
      const items=entries.map(j=>{
        const t=j.created_at?new Date(j.created_at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}):j.time
        return `<div><strong>Journal</strong> <small class="fine">${escape(t||'')} ${escape(j.mood||'')}</small><p>${escape(j.text)}</p></div>`
      }).join('')
      return `<article><h3>${pretty(d)}</h3>${feeling?`<div><strong>${feeling.emoji} ${feeling.label}</strong><p>${escape(mood.note||'')}</p></div>`:''}${items}</article>`
    }).join('')||'<p class="m">Your saved moods and journal entries will appear here.</p>'
    $('#well-older').hidden=!(moreMoods||moreEntries)
  }

  const loadStatus=$('.well-load span'),retry=$('.well-load button')
  function controls(){
    for(const f of [moodForm,journalForm])f.querySelector('fieldset').disabled=!ready||loading||saving.has(f)
    $('#well-refresh').disabled=$('#well-older').disabled=loading||saving.size>0
  }
  async function load(older=false){
    if(loading||saving.size)return
    loading=true
    controls()
    retry.hidden=true
    loadStatus.textContent='Loading your history…'
    try{
      const [m,j]=await Promise.all([
        older&&!moreMoods?{mood_log:[]}:request('/mood?limit='+limit+'&offset='+(older?moodRows.length:0)),
        older&&!moreEntries?{entries:[]}:request('/journal?limit='+limit+'&offset='+(older?journalRows.length:0))
      ])
      if(!Array.isArray(m.mood_log)||!Array.isArray(j.entries))throw new Error()
      moodRows=older?moodRows.concat(m.mood_log):m.mood_log
      journalRows=older?journalRows.concat(j.entries):j.entries
      moreMoods=m.mood_log.length===limit
      moreEntries=j.entries.length===limit
      render()
      ready=true
      loadStatus.textContent=''
    }catch{
      loadStatus.textContent='Couldn’t load your history.'
      retry.hidden=false
      retry.onclick=()=>load(older)
    }finally{
      loading=false
      controls()
    }
  }
  $('#well-refresh').onclick=()=>load()
  $('#well-older').onclick=()=>load(true)

  function report(form,message,error=false){
    const status=form.querySelector('[role=status]')
    status.classList.toggle('failed',error)
    status.textContent=message
  }
  moodForm.oninput=()=>{dirty=true;report(moodForm,'')}
  journalForm.oninput=()=>{entry.setCustomValidity('');report(journalForm,'')}
  dialog.addEventListener('submit',async event=>{
    event.preventDefault()
    event.stopPropagation()
    const f=event.target,isMood=f===moodForm
    if(!ready||loading||saving.has(f))return
    if(date!==fitcoreDay())return report(f,'A new day has started. Reopen the card for today.',true)
    const choice=moods[moodForm.elements.score.value-1]
    if(isMood&&!choice)return report(f,'Choose a mood first.',true)
    if(!isMood&&!entry.value.trim()){
      entry.setCustomValidity('Write something first.')
      return entry.reportValidity()
    }
    const record=isMood?{date,score:choice.score,emoji:choice.emoji,label:choice.label,note:note.value.trim()}:
      {date,text:entry.value.trim(),mood:moodsByDay().get(date)?.emoji||''}
    saving.add(f)
    controls()
    report(f,'Saving…')
    try{
      const result=await request(isMood?'/mood':'/journal',record)
      if(result.status!=='saved'||result.date!==date)throw new Error()
      if(isMood){
        dirty=false
        moodRows=[record,...moodRows.filter(m=>m.date!==date)]
      }else{
        journalRows.unshift({...record,created_at:new Date().toISOString()})
        entry.value=''
      }
      render()
      report(f,isMood?'Mood saved.':'Entry saved.')
    }catch{
      report(f,isMood?'Couldn’t save. Try again.':'Save unconfirmed. Refresh History before retrying.',true)
    }finally{
      saving.delete(f)
      controls()
    }
  })
  return ()=>{
    if(dialog.open)return
    if(!saving.size&&!loading){
      if(date!==fitcoreDay()){
        date=fitcoreDay()
        $('.well-pair time').textContent=pretty(date)
        ready=dirty=false
        moodForm.reset()
        $('.well-week').replaceChildren()
        $('.well-log').replaceChildren()
      }
      report(moodForm,'')
      report(journalForm,'')
      load()
    }
    panel('write')
    dialog.showModal()
  }
}

function setupBreak(dialog){
  const [pattern,category]=dialog.querySelectorAll('#well-pause select')
  const start=dialog.querySelector('#well-start'),orb=dialog.querySelector('.well-breath')
  const phase=orb.querySelector('div'),seconds=orb.querySelector('strong')
  const quote=dialog.querySelector('blockquote')
  let timer,index=0
  function affirmation(){
    const lines=affirmations[category.value]
    quote.textContent=lines[index++%lines.length]
  }
  category.onchange=()=>{index=0;affirmation()}
  dialog.querySelector('#well-next').onclick=affirmation
  affirmation()
  function stop(){
    clearTimeout(timer)
    timer=null
    start.textContent='Start breathing'
    phase.textContent='Ready'
    seconds.textContent=''
    orb.classList.remove('expanded')
  }
  start.onclick=()=>{
    if(timer)return stop()
    const steps=patterns[pattern.value]
    const length=steps.reduce((a,b)=>a+b)
    const since=performance.now()
    start.textContent='Stop'
    function tick(){
      const elapsed=(performance.now()-since)/1000
      if(elapsed>=length*4){
        stop()
        phase.textContent='Finished'
        return
      }
      let part=elapsed%length,i=0
      while(part>=steps[i])part-=steps[i++]
      const label=['Breathe in','Hold','Breathe out','Hold'][i]
      if(label!==phase.textContent){
        phase.textContent=label
        orb.style.setProperty('--breath',steps[i]+'s')
        orb.classList.toggle('expanded',i<2)
      }
      seconds.textContent=Math.ceil(steps[i]-part)+' s'
      timer=setTimeout(tick,Math.max(40,1000*(1-elapsed%1)))
    }
    tick()
  }
  pattern.onchange=stop
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
  return stop
}
