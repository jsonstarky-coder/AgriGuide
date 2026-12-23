# AgriGuide

## Run it on your computer
1. Open this folder in VS Code (the folder that contains package.json).
2. Install Node.js 18+ and Python 3.9+. Terminal: `npm install`
3. Install speech support with `python -m pip install -r requirements.txt`. On systems where Python is invoked as `python3`, set `PYTHON_BIN=python3` in `.env`.
4. Copy `.env.example` to `.env`, set JWT_SECRET, ADMIN_PHONE, ADMIN_NAME and ADMIN_PASSWORD. Put any AI provider credential in this private .env file only.
5. Terminal: `npm start`

## Addresses
- Admin dashboard:                       http://localhost:3000 (or /admin)
- Officer dashboard:                     http://localhost:3000/officer

The root address redirects to the admin dashboard. Sign in with ADMIN_PHONE and ADMIN_PASSWORD. Admins can add named admins and officers from the staff settings. Update account contact details and password from Settings. AI provider credentials are read only by the server from .env; never commit a real credential to source control. To enable Microsoft Azure speech (including Swahili), set AZURE_SPEECH_KEY and AZURE_SPEECH_REGION on the server.
