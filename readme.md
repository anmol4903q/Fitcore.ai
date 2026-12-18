# 🧠 FITCORE.AI

### Smart Fitness & Wellness Assistant

FITCORE.AI is a chatbot-based fitness and wellness assistant designed to help users maintain a healthy lifestyle by providing guidance on workouts, diet, and mental well-being in an interactive way.

---

## 🚀 Features

* 💬 Chat-based interaction
* 🏋️ Fitness and workout guidance
* 🥗 Basic diet and wellness suggestions
* ⚡ Fast and responsive system
* 🌐 Deployed on cloud

---

## 🛠️ Tech Stack

* **Frontend:** HTML, CSS, JavaScript
* **Backend:** Python (Flask)
* **AI Processing:** Language model integration
* **Database and sign-in:** Supabase Postgres and Supabase Auth, with account-level row security
* **Deployment:** GitHub Pages and Render

---

## 📌 How It Works

1. User enters a query related to fitness or wellness
2. The system processes the request
3. Generates a structured response
4. Displays the response in chat format

---

## 📂 Project Structure

```
fitcore-ai/
├── app.html                  Signed-in browser session and navigation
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

Follow [the Supabase setup guide](SUPABASE_SETUP.md) to apply the schema and configure authentication. The web app and Flask use the same project URL and publishable key in [public-config.json](public-config.json). Set `GROQ_API_KEY` on the server if you use AI features. Sign-in, navigation, and account storage work independently of Groq.

### 4. Run locally

```
python app.py
```

In a second terminal, run `python -m http.server 5500 --bind 127.0.0.1` in the repository directory. Set `backendUrl` in your local copy of `public-config.json` to `http://127.0.0.1:5000` and open `http://127.0.0.1:5500/app.html`. Serve only this repository’s public files when hosting the frontend.

Fitcore shares the Supabase sign-in session across tabs in the same browser profile. Refreshing the page verifies the session again and loads the member’s saved records from the cloud. Signing out clears the session across these tabs. Browsers that block site storage keep the login in memory for the current page. Older, unlabelled browser records are excluded because the app cannot establish who owns them.

## Moving to cloud storage

Supabase verifies the member session and restricts every private table to its owner. Flask sends values as structured database parameters. The daily checklist keeps custom tasks and completed exercises when a new plan is generated. Food and water updates write to both cloud views in a single transaction.

The app stores a shared login session in browser site storage. Any app published on the same origin shares the browser security boundary. Keep untrusted sites on a separate origin. Sign out after using a shared device. Mood notes are saved privately and no longer sent automatically to AI chat. Chat messages and relevant profile information go to Groq when using AI features.

Private API requests require a bearer token. Each server worker limits AI calls to 15 per account per minute. Private responses disable caching. The browser restricts executable scripts and checks the integrity of the two pinned external libraries.

### Development checks

After changing an inline script or switching the API or Supabase URL in `public-config.json`, run `python security_policy.py --write` to refresh the browser policy. For a different deployment origin, also update `ALLOWED_ORIGINS` in `app.py` and the sign-in callback settings. Apply `schema.sql` before updating the API.

Run `python -m unittest discover -s tests` and `node --test tests/auth.test.cjs`. Both suites use synthetic accounts. The Python suite also verifies the script hashes on all screens.

---

## 🌍 Deployment

Open [Fitcore on GitHub Pages](https://anmol4903q.github.io/Fitcore.ai/). The Flask API runs on Render and private records are stored in Supabase.

---

## ⚠️ Limitations

* Basic user interaction system
* Limited scalability
* Depends on external AI service

---

## 🔮 Future Improvements

* Improved UI/UX
* Mobile app version
* Advanced personalization features
* Integration with fitness tracking devices

---

## 🙌 Acknowledgment

This project was developed as part of a college project to explore AI-based fitness assistance systems.

---

## 📬 Contact

For any queries or suggestions, feel free to reach out.
