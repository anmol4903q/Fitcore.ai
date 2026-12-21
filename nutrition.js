// Adult EER equations by physical activity category, age (years), cm and kg.
// https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/equations-estimate-energy-requirement.html
(() => {
  'use strict';
  const models = {
    male: {
      inactive: [753.07, -10.83, 6.50, 14.10],
      low: [581.47, -10.83, 8.30, 14.94],
      active: [1004.82, -10.83, 6.52, 15.91],
      very: [-517.88, -10.83, 15.61, 19.11]
    },
    female: {
      inactive: [584.90, -7.01, 5.72, 11.71],
      low: [575.77, -7.01, 6.60, 12.14],
      active: [710.25, -7.01, 6.54, 12.34],
      very: [511.83, -7.01, 9.07, 12.56]
    }
  };
  function estimate(profile) {
    const {goal, equation, activity, diet, height_unit, weight_unit} = profile;
    const age = Number(profile.age);
    const cm = Number(profile.height) * (height_unit === 'ft' ? 30.48 : 1);
    const kg = Number(profile.weight) * (weight_unit === 'lbs' ? 0.45359237 : 1);
    if (!['vegetarian','vegan','mixed'].includes(diet)) return {reason: 'Choose a food preference or skip the meal plan.'};
    if (!Number.isInteger(age) || age < 19 || age > 100) {
      return {reason: 'Automatic targets need an age from 19 to 100. Check your age in About you or skip the meal plan.'};
    }
    if (!Object.hasOwn(models, equation)) {
      return {reason: 'Choose a calorie equation or skip the meal plan.'};
    }
    if (!Object.hasOwn(models[equation], activity)) return {reason: 'Choose your usual activity for a calorie estimate.'};
    if (!['bulk','cut','maintain','strength','endurance'].includes(goal)) return {reason: 'Choose a training goal.'};
    const bmi = kg / ((cm / 100) ** 2);
    // Skip automatic targets outside the scope of this example menu. Never
    // turn an out-of-range result into a more extreme target by clamping it.
    if (!['kg','lbs'].includes(weight_unit) || !['ft','cm'].includes(height_unit) ||
        !(cm >= 130 && cm <= 230 && bmi >= (goal === 'cut' ? 20 : 18.5) && bmi < 40)) {
      return {reason: 'Check your measurements. For this weight and goal, skip automatic targets and ask a dietitian for guidance.'};
    }
    const [base, years, height, weight] = models[equation][activity];
    const maintenance = base + years * age + height * cm + weight * kg;
    // FitCore's starting adjustments are separate from the maintenance equation.
    const adjustment = goal === 'bulk' ? 300 : goal === 'cut' ? -Math.min(300, maintenance * .10) : 0;
    const calories = Math.round((maintenance + adjustment) / 10) * 10;
    if (calories < 1600 || calories > 3800) {
      return {reason: 'This estimate is outside the menu range. Skip the meal plan and check your target with a dietitian.'};
    }
    return {maintenance: Math.round(maintenance), calories};
  }

  function create(profile) {
    const result = estimate(profile);
    if (result.reason) return result;
    const menu = FitcoreMenu.create(profile.diet, result.calories);
    return {...menu, maintenance: result.maintenance, goal: profile.goal, diet: profile.diet};
  }

  window.FitcoreNutrition = Object.freeze({estimate, create});
})();
