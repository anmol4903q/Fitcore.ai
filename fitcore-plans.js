(() => {
'use strict'

const days = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday']

function buildPrompt(p) {
  const trainingMap = {
    gym: 'gym with full equipment (barbells, machines, cables, dumbbells)',
    home_dumbbell: 'home with dumbbells and basic equipment',
    calisthenics: 'bodyweight/calisthenics only (no equipment)',
    hybrid: 'hybrid of gym and home/bodyweight exercises'
  };
  const goalMap = {
    bulk: 'build muscle mass (bulking)',
    cut: 'lose body fat (cutting)',
    maintain: 'maintain weight and improve overall fitness',
    strength: 'build strength (powerlifting style)',
    endurance: 'improve cardiovascular endurance and stamina'
  };
  const weightKg = p.weight_unit === 'lbs' ? Math.round(p.weight * 0.453592) : p.weight;
  const heightCm = p.height_unit === 'ft'  ? Math.round(p.height * 30.48)    : p.height;

  return `Create a complete personalised 7-day workout plan for ${p.nickname || 'this user'}.

Profile:
- Gender: ${p.gender || 'not specified'}
- Age: ${p.age || 'not specified'}
- Weight: ${weightKg}kg
- Height: ${heightCm}cm
- Goal: ${goalMap[p.goal] || p.goal}
- Training type: ${trainingMap[p.training_type] || p.training_type}
- Fitness level: ${p.fitness_level}
- Training days per week: ${p.days_per_week} days

Requirements:
- Create exactly ${p.days_per_week} training days and ${7 - p.days_per_week} rest/recovery day(s)
- Label each day clearly: "Monday — Push Day", "Tuesday — Pull Day", etc.
- For each training day list 5–7 specific exercises with sets and reps
- Place rest days intelligently for maximum recovery
- Match all exercises to the training type (${trainingMap[p.training_type] || p.training_type})
- Align the split and volume with the goal: ${goalMap[p.goal] || p.goal}
- Include every weekday exactly once, starting Monday. Use a separate heading like "## Monday — Push" or "## Friday — Rest".
- Use a separate bullet per exercise like "- Bench press: 3 x 8 reps" or "- Jog: 20 min". Leave rest days empty. Omit commentary.`;
}

function category(title) {
  if (/\b(rest|recovery|off)\b/i.test(title)) return 'rest'
  if (/push|chest|shoulder|tricep/i.test(title)) return 'push'
  if (/pull|back|bicep/i.test(title)) return 'pull'
  if (/leg|lower|glute|quad/i.test(title)) return 'legs'
  if (/core|abs|oblique/i.test(title)) return 'core'
  return 'general'
}

// Treat the model response as plain text. A partial week or an explanation
// must not replace a member's saved plan.
function parse(raw, expectedDays) {
  if (typeof raw !== 'string' || raw.length > 60000) throw new Error('Invalid workout response.')
  const plan = {}
  const heading = new RegExp('^(?:day\\s+\\d\\s*[:.\\-–—)]*\\s*)?('+days.join('|')+')\\b(.*)$', 'i')
  let current, type, trainingDays = 0
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim().replace(/\*\*|__/g,'').replace(/^#+\s*|^\d+[.)]\s*/, '')
    const match = heading.exec(text)
    if (match) {
      current = match[1].toLowerCase()
      if (plan[current]) throw new Error('Repeated weekday.')
      plan[current] = []
      type = category(match[2])
      if (type !== 'rest') trainingDays++
      continue
    }
    if (!current || type === 'rest') continue
    const exercise = text.replace(/^[-+•*]\s*/, '').trim()
    if (exercise.length > 300 || !/[a-z]{2,}/i.test(exercise) ||
        !/\d\s*(?:[×x]\s*\d|sets?\b|reps?\b|min(?:s|utes?)?\b|sec(?:s|onds?)?\b|s\b|km\b|rounds?\b)/i.test(exercise)) continue
    plan[current].push({task_text:exercise, day_type:type, badge:'workout'})
  }
  const active = days.filter(day => plan[day]?.length).length
  if (!active || active !== trainingDays || (expectedDays && active !== Number(expectedDays)) ||
      days.some(day => !plan[day] || plan[day].length > 100)) {
    throw new Error('The coach returned an incomplete week. Please retry.')
  }
  return plan
}

async function generate(profile) {
  const response = await fitcoreFetch(BACKEND+'/chat', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({page:'workout', message:buildPrompt(profile), history:[]})
  })
  if (!response.ok) throw new Error('The coach is unavailable. Please retry.')
  const raw = (await response.json()).reply
  return {plan:parse(raw, profile.days_per_week), raw}
}
window.FitcorePlans = Object.freeze({generate, parse, days:Object.freeze(days)})
})()
