const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const path = require('node:path')
const { readFileSync } = require('node:fs')

const source = readFileSync(path.join(__dirname, '..', 'fitcore-plans.js'), 'utf8')
const week = `## Monday — Push
- Bench press: 3 x 8 reps
## Tuesday — Pull
- Row: 3×12
## Wednesday — Rest
## Thursday — Legs
1. Squat: 3 sets of 10
## Friday — Rest
## Saturday — Cardio
- Jog: 20 minutes
## Sunday — Recovery`

function planner(fetch) {
  const window = {}
  vm.runInNewContext(source, {window, fitcoreFetch:fetch, BACKEND:'https://api.example.test'})
  return window.FitcorePlans
}

test('a complete week parses with local weekday keys, exercise types and clean rest days', () => {
  const {parse} = planner()
  const result = parse(week, 4)
  assert.equal(result.monday[0].day_type,'push')
  assert.equal(result.tuesday[0].task_text,'Row: 3×12')
  assert.equal(result.thursday[0].day_type,'legs')
  assert.equal(result.saturday[0].task_text,'Jog: 20 minutes')
  assert.equal(result.sunday.length,0)
})

test('an incomplete week, duplicate day, wrong split or prose cannot replace a plan', () => {
  const {parse} = planner()
  for (const input of [undefined, 'Sorry, try again', week.slice(0,100), week+'\nMonday — Rest',
      week.replace('Row: 3×12','Here is your plan')]) {
    assert.throws(()=>parse(input,4))
  }
  assert.throws(()=>parse(week,5))
})

test('plan generation uses the selected goal and the authenticated workout channel', async () => {
  const {generate}=planner(async(url,options)=>{
    assert.equal(url,'https://api.example.test/chat')
    const {page,message,history}=JSON.parse(options.body)
    assert.equal(page,'workout')
    assert.deepEqual(history,[])
    assert.match(message,/build strength/i)
    assert.match(message,/4 training days/)
    return {ok:true,json:async()=>({reply:week})}
  })
  const result=await generate({goal:'strength',days_per_week:4,training_type:'gym'})
  assert.equal(result.raw,week)
  assert.equal(Object.keys(result.plan).length,7)
})
