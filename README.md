# SwaraMitra — Offline-First Assistive Communication & Emergency Support

> **Every person deserves a voice.**

SwaraMitra is an offline-first, mobile-first assistive communication, emergency support, and caretaker facial-expression assistance web application supporting **English, Telugu (తెలుగు), Hindi (हिन्दी), Tamil (தமிழ்), and Kannada (ಕನ್ನಡ)**.

## Project Structure

```text
SwaraMitra/
├── .gitignore
├── package.json
├── README.md
├── scripts/
│   └── serve-frontend.js          # Zero-dependency local dev server for frontend
├── frontend/
│   ├── swaramitra.html            # Complete 5-language offline-first web/PWA app
│   ├── manifest.json              # PWA web app manifest
│   ├── sw.js                      # Offline-first PWA Service Worker
│   └── icon.svg                   # App icon
├── android/
│   └── SwaraMitraAndroidBridge.kt # Native Android WebView bridge (GPS + safe fallbacks)
└── backend/
    ├── .env.example               # Environment variables template (no secrets)
    ├── package.json
    ├── config.js
    ├── server.js                  # Zero-dependency Node.js 18+ API server
    ├── services/
    │   ├── contactService.js      # +91 Indian mobile validation & CRUD
    │   ├── locationService.js     # GPS freshness validation & Google Maps link
    │   ├── smsService.js          # MSG91 Flow v5 (India DLT), Exotel SMS, Mock
    │   ├── voiceService.js        # Exotel Connect-to-Flow outbound voice, Mock
    │   ├── emergencyService.js    # Event IDs, deduplication, live location session
    │   └── emotionWatchService.js # Text-only caretaker notifications & cooldown
    └── tests/
        └── api.test.js            # 25 automated end-to-end HTTP tests
```

## Prerequisites
- **Node.js 18 or higher** (zero external npm packages are required — no `npm install` needed).
- **Visual Studio Code** (recommended).

## Running Locally in VS Code (Windows / macOS / Linux)

1. Extract `SwaraMitra.zip` and open the `SwaraMitra` folder in **Visual Studio Code**.
2. Open the VS Code integrated terminal (`Ctrl + \``).
3. Create your local backend `.env` file from the template:
   - **Windows PowerShell:**
     ```powershell
     Copy-Item backend\.env.example backend\.env
     ```
   - **macOS / Linux / Git Bash:**
     ```bash
     cp backend/.env.example backend/.env
     ```
   Keep `TEST_MODE=true` in `backend/.env` while testing locally so no real SMS or calls are sent.
4. Run the automated backend test suite:
   ```bash
   npm test
   ```
5. Start the frontend locally:
   ```bash
   npm run start:frontend
   ```
   Open `http://localhost:8080/` in your browser.
6. In a second terminal tab, start the backend API server (optional for cloud SMS/voice/Emotion Watch notifications):
   ```bash
   npm run start:backend
   ```

## Uploading to GitHub Safely
`.gitignore` automatically excludes `backend/.env`, `backend/data/`, and `node_modules/` so your API keys and local test data are never pushed to GitHub.

```bash
git init
git add .
git commit -m "Initial commit: SwaraMitra assistive communication app"
git branch -M main
git remote add origin https://github.com/<your-username>/SwaraMitra.git
git push -u origin main
```
