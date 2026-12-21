# 🧠 FITCORE.AI

Fitcore brings workouts, nutrition, progress and AI coaching into a single dashboard. Sign in with Google, set a training goal, then build a plan or add exercises yourself.

## Features

* Workouts shows your saved goal. Select it to edit your profile. Changing a goal keeps the current plan until you generate a new one.
* Mark exercises complete or add your own. The checklist follows your local calendar.
* Plan a full day of vegetarian, vegan or non-vegetarian meals during setup. See ingredient portions and calories, protein, carbs and fat in Nutrition. You can override daily targets or restore the plan totals. Suggested meals stay separate from the food log.
* Record meals, hydration and weigh-ins. Review completed workouts and calendar-based 7-day and 30-day weight trends in Progress.
* AI Coach formats headings, lists, emphasis and tables in new replies and saved messages. Wellness opens the mood log and journal.
* Accept the [Privacy and Security Policy](policy.html) before starting Google sign-in. Open Profile → Settings to review it, switch themes, sign out or permanently delete your FitCore account.

## How the meal planner works

The planner uses [Health Canada’s adult energy equations](https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/dietary-reference-intakes/tables/equations-estimate-energy-requirement.html) with age, measurements, selected equation and usual activity. FitCore adds 300 kcal for building muscle or subtracts 10% up to 300 kcal for fat loss. Other goals use the maintenance estimate. Daily estimates are rounded to 10 kcal. These are product defaults for general fitness planning.

Each food preference has one example menu. FitCore scales gram portions from [Health Canada’s food composition tables](https://www.canada.ca/en/health-canada/services/food-nutrition/healthy-eating/nutrient-data/nutrient-value-some-common-foods-2008.html). Automatic planning supports ages 19–100 and 1,600–3,800 kcal. Unsupported inputs offer a skip option. The browser calculates the plan without an additional AI request and saves the meals and totals together in Supabase. Manual targets take priority until reset.

## 🛠️ Tech Stack

* **Frontend:** HTML, CSS, JavaScript
* **Backend:** Python (Flask)
* **AI Processing:** Language model integration
* **Database and sign-in:** Supabase Postgres and Supabase Auth, with account-level row security
* **Deployment:** GitHub Pages and Render

---

## 📂 Project Structure

```
fitcore-ai/
├── app.html                  Signed-in browser session and navigation
├── auth.html                 Google sign-in and account creation
├── policy.html               Public privacy and security page
├── coach-format.js           Safe formatting for Coach replies
├── nutrition.js              Adult calorie estimates
├── fitcore-menu.js           Ingredient portions and meal totals
├── profile-setup.html        Onboarding and profile editing
├── fitcore-app.js            Signed-in screens and interactions
├── fitcore-ui.js             Shared branding, icons, goals and theme
├── fitcore-plans.js          Weekly plan generation and validation
├── fitcore.css               Responsive layout and reduced-motion styles
├── app.py                    Flask API
├── schema.sql                Supabase tables and account ownership policies
└── SUPABASE_SETUP.md         Database, sign-in and callback setup
```

---

## ⚙️ Installation & Setup

### 1. Clone the repository

```
git clone https://github.com/anmol4903q/Fitcore.ai.git
cd Fitcore.ai
```

### 2. Install dependencies

```
pip install -r requirements.txt
```

### 3. Connect Supabase

Follow [the Supabase setup guide](SUPABASE_SETUP.md) to apply the schema and configure authentication. The preview uses a separate Supabase project. The Render entry point serves its own public configuration and checks the Google provider each time the app opens. Set `GROQ_API_KEY` on the server if you use AI features. Sign-in, navigation, and account storage work independently of Groq.

### 4. Run locally

```
python app.py
```

In a second terminal, run `python -m http.server 5500 --bind 127.0.0.1` in the repository directory. Set `backendUrl` in your local copy of `public-config.json` to `http://127.0.0.1:5000` and open `http://127.0.0.1:5500/app.html`. Serve only this repository’s public files when hosting the frontend.

Fitcore shares the Supabase sign-in session across tabs in the same browser profile. Refreshing the page verifies the session again and loads the member’s saved records from the cloud. Signing out clears the session across these tabs. Google sign-in requires site storage to complete the redirect. Older, unlabelled browser records are excluded because the app cannot establish who owns them.

## Moving to cloud storage

Supabase verifies the member session and restricts every private table to its owner. Flask sends values as structured database parameters. The daily checklist keeps custom tasks and completed exercises when a new plan is generated. Food and water updates write to both cloud views in a single transaction.

Browser site storage holds the shared login session and a theme hint. Sign-out clears both. The initiating tab temporarily remembers a sign-in verifier, return page and policy version. Any app published on the same origin shares the browser security boundary. Keep untrusted sites on a separate origin. Sign out after using a shared device. Mood notes are saved privately and no longer sent automatically to AI chat. Chat messages and relevant profile information go to Groq when using AI features.

Private API requests require a bearer token. Each server worker limits AI calls to 15 per account per minute. Private responses disable caching. The browser restricts executable scripts and checks the integrity of the pinned external scripts.

### Development checks

After changing an inline script or switching the API or Supabase URL in `public-config.json`, run `python security_policy.py --write` to refresh the browser policy. For a different deployment origin, also update `ALLOWED_ORIGINS` in `app.py` and the sign-in callback settings. Apply `schema.sql` before updating the API.

Run `python -m unittest discover -s tests` and `node --test tests/auth.test.cjs tests/plans.test.cjs tests/coach-format.test.cjs tests/menu.test.cjs tests/nutrition.test.cjs`. These tests use synthetic data. The Python suite also verifies the script hashes on all screens.

Run `node tests/frontend.cjs` with Playwright and Chrome available. This test intercepts all browser requests and uses a simulated account, so it can exercise signup, failed saves, cross-tab sign-out, phone layouts and account data without connecting to production.

---

## 🌍 Deployment

Open [Fitcore on GitHub Pages](https://anmol4903q.github.io/Fitcore.ai/). The Flask API runs on Render and private records are stored in Supabase.

---

## Limitations

AI chat and plan generation require the configured model service. You can skip plan generation during setup and use a manual checklist. Some settings and daily logs use a per-tab working copy. Reload a second tab to see updates from the first.

## 🙌 Acknowledgment

This project was developed as part of a college project to explore AI-based fitness assistance systems.

---

## 📬 Contact

For any queries or suggestions, feel free to reach out.
