# Statements (PWA)

Static app. No server. Data stays in this device's browser (IndexedDB).

## 1. Google Cloud (once, free)
1. console.cloud.google.com → new project.
2. APIs & Services → Library → enable **Gmail API**.
3. OAuth consent screen → External → app name "Statements", your email. Add scope `.../auth/gmail.readonly`. Under **Test users** add shaheemhussainvp@gmail.com. Leave it in Testing.
4. Credentials → Create credentials → **OAuth client ID** → Web application.
   - Authorized JavaScript origins: `https://<your-github-username>.github.io` (origin only, no path).
5. Copy the client ID into `config.js` (`clientId`).

## 2. GitHub Pages
1. New repo, upload everything in this folder to the root.
2. Settings → Pages → Deploy from branch → `main` / root.
3. Open `https://<username>.github.io/<repo>/`, then Install / Add to Home Screen.

## Use
- Sign in with Google (only the email in `config.js` is accepted).
- Upload tab: enter name, DOB, mobile last 4, SBI last 4 once.
- "Fetch from Gmail" reads PDFs from emails matching `statement` and parses them.
- Testing-mode apps show "Google hasn't verified this app": Advanced → Continue. Sign-in lapses about every 7 days.
- Forgot PIN: press and hold the "Statements" logo on the PIN screen for 3 seconds, then sign in with Google.
