// Health Canada, Nutrient Value of Some Common Foods
// https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/nutrient-data/nutrient-value-some-common-foods-2008.html
// Each row gives the reference weight in grams, kcal, protein, carbs and fat.
// Trace quantities count as zero. Brands and preparations will vary.
(() => {
  'use strict';

  const foods = {
    'natural peanut butter': [31, 184, 7, 7, 16],
    'oat flour': [53, 200, 7, 35, 4],
    'banana': [118, 105, 1, 27, 0],
    'unsweetened fortified soy drink': [257, 85, 7, 4, 4],
    '1% milk': [258, 108, 9, 13, 3],
    'olive oil': [14, 121, 0, 0, 14],
    'firm tofu': [150, 189, 21, 3, 11],
    'roast skinless chicken breast': [75, 119, 25, 0, 2],
    'cooked brown rice': [103, 115, 3, 24, 1],
    'cooked green peas': [85, 66, 4, 12, 0],
    'cooked broccoli': [82, 29, 2, 6, 0],
    'almonds': [36, 208, 8, 7, 18],
    'silken tofu': [150, 83, 7, 4, 4],
    'plain low-fat yogurt without gelatin': [181, 114, 10, 13, 3],
    'blueberries': [77, 44, 1, 11, 0],
    'pumpkin seeds': [35, 189, 9, 6, 16],
    'vegan whole-wheat pita': [64, 170, 6, 35, 2],
    'cooked lentils': [146, 170, 13, 29, 1],
    'baked Atlantic salmon': [75, 155, 17, 0, 9],
    'cooked spinach': [95, 22, 3, 4, 0],
    'green bell pepper': [82, 16, 1, 4, 0]
  };

  const nutrients = ['calories', 'protein', 'carbs', 'fat'];

  function meal(slot, name, kcal, recipe) {
    const ingredients = Object.entries(recipe);
    let base = ingredients.reduce((sum, [food, grams]) => sum + grams * foods[food][1] / foods[food][0], 0);
    const result = {slot, name, portions: [], calories: 0, protein: 0, carbs: 0, fat: 0};
    // Scale each remaining portion against the energy still to allocate.
    // Round portions first so the estimates always describe the food shown.
    for (const [food, grams] of ingredients) {
      const [weight, ...values] = foods[food];
      const amount = 5 * Math.round(grams * (kcal - result.calories) / base / 5);
      result.portions.push(amount + ' g ' + food);
      nutrients.forEach((key, i) => { result[key] += amount * values[i] / weight; });
      base -= grams * values[0] / weight;
    }
    for (const key of nutrients) result[key] = Math.round(result[key]);
    return result;
  }

  function create(diet, kcal) {
    if (!['vegetarian', 'vegan', 'mixed'].includes(diet)) throw new RangeError('Unknown food preference.');
    if (!Number.isInteger(kcal) || kcal < 1600 || kcal > 3800) throw new RangeError('Unsupported daily target.');

    const vegan = diet === 'vegan', mixed = diet === 'mixed';
    const meals = [
      meal('Breakfast', 'Banana oat pancakes', kcal * .27, {
        'natural peanut butter': 25, 'oat flour': 80, banana: 120,
        [vegan ? 'unsweetened fortified soy drink' : '1% milk']: 140
      }),
      meal('Lunch', mixed ? 'Chicken and brown rice bowl' : 'Tofu and brown rice bowl', kcal * .28, {
        'olive oil': 10, [mixed ? 'roast skinless chicken breast' : 'firm tofu']: mixed ? 95 : 170,
        'cooked brown rice': mixed ? 205 : 180, 'cooked green peas': 60, 'cooked broccoli': 95
      }),
      meal('Snack', vegan ? 'Blueberry tofu smoothie' : 'Blueberry almond yogurt', kcal * .15, {
        almonds: 30, [vegan ? 'silken tofu' : 'plain low-fat yogurt without gelatin']: vegan ? 160 : 180, blueberries: 110
      })
    ];
    const remaining = kcal - meals.reduce((sum, m) => sum + m.calories, 0);
    // Bell pepper is last because its 5 g step adds less than 1 kcal.
    meals.push(meal('Dinner', mixed ? 'Salmon and spinach pita' : 'Lentil and spinach pita', remaining, {
      'pumpkin seeds': 25, 'vegan whole-wheat pita': 95, [mixed ? 'baked Atlantic salmon' : 'cooked lentils']: mixed ? 110 : 180,
      'cooked spinach': 90, 'green bell pepper': 90
    }));
    const day = {meals};
    for (const key of nutrients) day[key] = meals.reduce((sum, m) => sum + m[key], 0);
    return day;
  }

  window.FitcoreMenu = Object.freeze({create});
})();
