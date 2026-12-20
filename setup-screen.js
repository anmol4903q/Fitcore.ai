(() => {
  'use strict';

  if (!window.requireAuth?.()) return; // page-entry.js sends guests to sign-in.
  const { goals, icon, mark } = FitcoreUI;
  const identity = getLocalAuth();
  const profileKey = 'fitcore_profile_' + identity.uid;
  const byId = id => document.getElementById(id);
  const button = action => document.querySelector('[data-act="' + action + '"]');
  const choices = {
    height_unit: { cm: 'cm', ft: 'ft' },
    weight_unit: { kg: 'kg', lbs: 'lbs' },
    gender: { male: 'Male', female: 'Female', other: 'Other', '': 'Skip' },
    goal: goals,
    level: { beginner: 'Beginner', intermediate: 'Intermediate', advanced: 'Advanced' },
    place: { gym: 'Gym', home_dumbbell: 'Home dumbbells', calisthenics: 'Bodyweight', hybrid: 'Gym and home' },
    days: { 1: '1', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7' }
  };
  const selected = {};
  const aiUnavailable = window.parent.FITCORE_CONFIG?.aiEnabled === false;
  let original = {};
  let editing = false;
  let pendingPlan;
  let planSaved = false;
  let busy = false;

  document.querySelector('.logo').innerHTML = mark;
  byId('aboutform').querySelector('button[type=submit]').insertAdjacentHTML('beforeend', icon('arrow'));
  button('signout').addEventListener('click', () => supabaseSignOut());
  button('reload').addEventListener('click', load);
  button('back').addEventListener('click', () => show('about'));
  button('retryplan').addEventListener('click', createPlan);

  function show(id) {
    const goingBack = id === 'about' && !byId('training').hidden;
    byId('about').classList.toggle('step-back', goingBack);
    for (const section of document.querySelectorAll('.setup-entry')) section.hidden = section.id !== id;
    byId('pg').scrollTop = 0;
    byId(id).querySelector('h1')?.focus({ preventScroll: true });
  }

  function setBusy(state) {
    busy = state;
    byId('trainingform').inert = state;
    button('signout').disabled = state;
  }

  function choose(key, value) {
    if (!Object.hasOwn(choices[key], value)) return;
    selected[key] = value;
    for (const option of byId(key).children) {
      option.setAttribute('aria-pressed', String(option.dataset.v === value));
    }
  }

  function renderOptions(key, value) {
    const area = byId(key);
    area.replaceChildren();
    for (const [code, label] of Object.entries(choices[key])) {
      const option = document.createElement('button');
      option.type = 'button';
      option.textContent = label;
      option.dataset.k = key;
      option.dataset.v = code;
      option.setAttribute('aria-pressed', 'false');
      option.addEventListener('click', () => {
        if (key === 'height_unit' || key === 'weight_unit') updateUnits(key, code);
        choose(key, code);
        byId('save-error').textContent = '';
      });
      area.append(option);
    }
    choose(key, String(value));
  }

  function updateUnits(key, unit) {
    const field = key === 'height_unit' ? 'height' : 'weight';
    const input = byId(field);
    const scales = { cm: 1, ft: 30.48, kg: 1, lbs: 0.45359237 };
    const previous = selected[key];
    if (previous && previous !== unit && input.value) {
      input.value = Number((input.valueAsNumber * scales[previous] / scales[unit]).toFixed(3));
    }
    input.min = (1 / scales[unit]).toFixed(3);
    input.max = ((field === 'height' ? 300 : 1000) / scales[unit]).toFixed(3);
    byId(field + '-label').textContent = (field === 'height' ? 'Height' : 'Weight') + ' (' + unit + ')';
  }

  async function load() {
    const loading = byId('loading');
    const status = loading.querySelector('[role=status]');
    status.textContent = 'Loading your profile…';
    button('reload').parentElement.hidden = true;
    try {
      const response = await fitcoreFetch(BACKEND + '/profile/load');
      if (!response.ok) throw new Error();
      const { profile } = await response.json();
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) throw new Error();
      original = profile;
      if (!Object.keys(profile).length) {
        // Some older accounts only have a profile in their cloud page state.
        const fallback = JSON.parse(fitcoreState.getItem(profileKey) || 'null');
        if (fallback && typeof fallback === 'object' && !Array.isArray(fallback)) original = fallback;
      }
    } catch {
      status.textContent = 'Could not load your profile. Please try again.';
      button('reload').parentElement.hidden = false;
      return;
    }
    editing = Object.keys(original).length > 0;
    byId('alias').value = String(original.nickname || identity.name.split(' ')[0]).slice(0, 30);
    for (const key of ['age', 'height', 'weight']) byId(key).value = original[key] ?? '';
    renderOptions('height_unit', original.height_unit === 'ft' ? 'ft' : 'cm');
    renderOptions('weight_unit', original.weight_unit === 'lbs' ? 'lbs' : 'kg');
    updateUnits('height_unit', selected.height_unit);
    updateUnits('weight_unit', selected.weight_unit);
    renderOptions('gender', original.gender || '');
    renderOptions('goal', original.goal);
    renderOptions('level', original.fitness_level);
    renderOptions('place', original.training_type);
    renderOptions('days', original.days_per_week || 4);
    if (aiUnavailable && !editing) {
      byId('training').querySelector('p').textContent = 'AI is offline in this preview. Add exercises manually after saving.';
      button('applysetup').textContent = 'Save profile';
      button('saveonly').remove();
    }
    if (editing) {
      byId('cancel').hidden = false;
      byId('training').querySelector('p').textContent = 'Your current plan stays in place. You can generate a new one in Workouts.';
      button('applysetup').textContent = 'Save profile';
      button('saveonly').remove();
    }
    show('about');
  }

  byId('alias').addEventListener('input', () => byId('alias').setCustomValidity(''));
  byId('aboutform').addEventListener('submit', event => {
    event.preventDefault();
    if (!byId('alias').value.trim()) {
      byId('alias').setCustomValidity('Enter a name or nickname.');
      byId('alias').reportValidity();
      return;
    }
    show('training');
  });

  byId('trainingform').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const saveOnly = event.submitter === button('saveonly');
    const error = byId('save-error');
    error.textContent = '';
    for (const [key, label] of [['goal', 'a goal'], ['level', 'your experience level'], ['place', 'your equipment'], ['days', 'your workouts per week']]) {
      if (selected[key]) continue;
      error.textContent = 'Choose ' + label + ' to continue.';
      byId(key).firstElementChild.focus();
      return;
    }
    const profile = {
      ...original,
      nickname: byId('alias').value.trim(),
      name: identity.name,
      age: byId('age').value,
      gender: selected.gender || '',
      weight: byId('weight').valueAsNumber,
      weight_unit: selected.weight_unit,
      height: byId('height').valueAsNumber,
      height_unit: selected.height_unit,
      goal: selected.goal,
      fitness_level: selected.level,
      training_type: selected.place,
      days_per_week: Number(selected.days)
    };

    setBusy(true);
    const submit = event.submitter || button('applysetup');
    submit.textContent = 'Saving…';
    submit.setAttribute('aria-busy', 'true');
    try {
      const response = await fitcoreFetch(BACKEND + '/profile/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile })
      });
      if (!response.ok || (await response.json()).status !== 'saved') throw new Error();
      fitcoreState.setItem(profileKey, JSON.stringify(profile));
      await window.parent.FitcoreStorage.flush();
    } catch {
      error.textContent = 'Could not finish saving your profile. Your choices are still here.';
      submit.removeAttribute('aria-busy');
      submit.textContent = saveOnly ? 'Retry without AI' : 'Retry save';
      setBusy(false);
      submit.focus();
      return;
    }
    if (editing || saveOnly || aiUnavailable) {
      location.replace('index.html');
      return;
    }
    original = profile;
    show('planning');
    await createPlan();
  });

  async function createPlan() {
    setBusy(true);
    const status = byId('planning').querySelector('[role=status]');
    button('retryplan').parentElement.hidden = true;
    status.textContent = pendingPlan ? 'Saving your training plan…' : 'Creating your training plan…';
    try {
      // Keep a valid result through save retries without repeating the AI request.
      pendingPlan ??= await FitcorePlans.generate(original);
      status.textContent = 'Saving your training plan…';
      if (!planSaved) {
        await saveWorkoutPlan(pendingPlan.plan, pendingPlan.raw);
        planSaved = true;
      }
      await window.parent.FitcoreStorage.flush();
      // Carry the confirmation to the dashboard without delaying navigation.
      window.parent.fitcorePlanReadyFor = identity.uid;
      location.replace('index.html');
    } catch {
      status.textContent = pendingPlan
        ? 'Your profile is saved. Fitcore could not finish saving your workout plan.'
        : 'Your profile is saved. Try creating your plan again now or later in Workouts.';
      button('retryplan').parentElement.hidden = false;
      setBusy(false);
      button('retryplan').focus();
    }
  }

  // Keep the shell loader up until the form or its retry action is ready.
  const loading = byId('loading');
  loading.setAttribute('data-starting', '');
  load().finally(() => {
    loading.removeAttribute('data-starting');
    window.parent.fitcoreScreenReady(document);
  });
})();
