const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(readFileSync(path.join(__dirname, '..', 'fitcore-menu.js'), 'utf8'), {window});
const {create} = window.FitcoreMenu;

test('every supported daily budget matches the four displayed meals', () => {
  for (const diet of ['vegan', 'vegetarian', 'mixed']) {
    for (let kcal = 1600; kcal <= 3800; kcal++) {
      const day = create(diet, kcal);
      assert.equal(day.calories, kcal);
      assert.deepEqual(Array.from(day.meals, m => m.slot), ['Breakfast', 'Lunch', 'Snack', 'Dinner']);
      for (const key of ['calories', 'protein', 'carbs', 'fat']) {
        assert.equal(day[key], day.meals.reduce((sum, m) => sum + m[key], 0));
      }
      for (const m of day.meals) {
        assert.ok(m.protein > 0 && m.carbs > 0 && m.fat > 0);
        for (const portion of m.portions) {
          assert.match(portion, /^[1-9]\d* g .+/);
          assert.equal(parseInt(portion, 10) % 5, 0);
        }
      }
    }
  }
});

test('food preference controls ingredients, including milk and yogurt', () => {
  const foods = diet => create(diet, 2050).meals.flatMap(m => m.portions).join(' ');
  assert.doesNotMatch(foods('vegan'), /salmon|chicken|egg|milk|yogurt|cheese/i);
  assert.match(foods('vegan'), /soy drink/);
  assert.doesNotMatch(foods('vegetarian'), /salmon|chicken|egg/i);
  assert.match(foods('vegetarian'), /yogurt/);
  assert.match(foods('mixed'), /chicken.*salmon/i);
});

test('meal estimates are calculated from the portions shown', () => {
  const snack = create('vegan', 2050).meals[2];
  assert.deepEqual([...snack.portions], ['30 g almonds', '140 g silken tofu', '100 g blueberries']);
  assert.equal(snack.calories, Math.round(30 * 208/36 + 140 * 83/150 + 100 * 44/77));
  assert.equal(snack.protein, Math.round(30 * 8/36 + 140 * 7/150 + 100 * 1/77));
  assert.equal(snack.carbs, Math.round(30 * 7/36 + 140 * 4/150 + 100 * 11/77));
  assert.equal(snack.fat, Math.round(30 * 18/36 + 140 * 4/150));
});

test('unsupported preferences and calorie budgets never silently replace a target', () => {
  for (const diet of ['meat', '', '__proto__', null]) assert.throws(() => create(diet, 2000));
  for (const kcal of [null, NaN, Infinity, '2000', 1600.1, 1599, 3801]) assert.throws(() => create('vegan', kcal));
});
