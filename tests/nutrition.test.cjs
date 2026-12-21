'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({});
context.window = context;
for (const file of ['fitcore-menu.js','nutrition.js']) {
  vm.runInContext(readFileSync(path.join(__dirname, '..', file), 'utf8'), context);
}
const { create, estimate } = context.FitcoreNutrition;
const base = { age: '25', equation:'male', height:176, weight:72, height_unit:'cm', weight_unit:'kg',
  goal:'maintain', activity:'low', diet:'vegan' };

test('one adult profile produces distinct calorie totals for the three goals', () => {
  const cut = create({...base, goal:'cut'});
  const normal = create(base);
  const bulk = create({...base, goal:'bulk'});
  assert.equal(normal.maintenance, 2847);
  assert.equal(cut.calories, 2560);
  assert.equal(normal.calories, 2850);
  assert.equal(bulk.calories, 3150);
  for (const plan of [cut,normal,bulk]) {
    for (const key of ['calories','protein','carbs','fat']) {
      assert.equal(plan[key], plan.meals.reduce((sum,m) => sum + m[key],0));
    }
  }
});

test('metric and US entries agree and activity changes the estimate', () => {
  const imperial = {...base, height:176/30.48, weight:72/.45359237, height_unit:'ft', weight_unit:'lbs'};
  assert.deepEqual(create(base), create(imperial));
  const targets = ['inactive','low','active','very'].map(activity =>
    estimate({...base, equation:'female', activity}).calories);
  assert.equal(targets[0], 2260);
  assert.ok(targets.every((n,i) => !i || n > targets[i-1]));
});

test('incomplete or unsupported profiles never silently produce calorie targets', () => {
  for (const change of [{age:''},{age:'17'},{age:18},{age:120},{activity:''},{equation:''},{goal:'x'},
     {weight_unit:'unknown'}, {height:0}, {weight:45,goal:'cut'}, {weight:NaN},
     {diet:''},{height:200,weight:140,activity:'very',goal:'bulk'}]) {
    const plan = create({...base,...change});
    assert.ok(plan.reason, JSON.stringify(change));
    assert.equal(plan.calories, undefined);
    assert.equal(plan.meals, undefined);
  }
});
