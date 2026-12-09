# Wealth Builders Circle: app version (PWA)

This folder is the installable app. One set of files runs in three places:

| Where it's opened | Where records are kept |
|---|---|
| Inside Claude (the "App version" artifact) | Its own Claude artifact database, separate from the original test artifact |
| Your website (GitHub Pages), with `config.js` filled in | Firebase Firestore, shared by every member |
| Your website, with `config.js` left empty | Practice mode: each phone keeps a private copy |

## 1. Create the free Firebase database (about 10 minutes)

1. Go to https://console.firebase.google.com and click **Create a project** (name it e.g. `wealth-builders-circle`). You can turn Google Analytics off. Stay on the free **Spark** plan; no card is needed.
2. **Build > Authentication > Get started > Sign-in method**: enable **Anonymous**.
3. **Build > Firestore Database > Create database**: choose **production mode** and the region closest to Zambia.
4. In Firestore, open the **Rules** tab, replace everything with the contents of `firestore.rules`, and click **Publish**.
5. **Project settings (gear icon) > Your apps > Web (</>)**: register an app (no hosting needed). Copy the `firebaseConfig` values into `config.js`, replacing `null`.

## 2. Put it online for free with GitHub Pages

1. Create a free account at https://github.com, then **New repository** (e.g. `wbc-app`, Public).
2. **Add file > Upload files**: drag in everything from this folder, keeping the `icons` folder. Commit.
3. **Settings > Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`. Save.
4. After a minute the app is live at `https://YOUR-USERNAME.github.io/wbc-app/`.
5. Back in Firebase: **Authentication > Settings > Authorized domains > Add domain**: `YOUR-USERNAME.github.io`.

The Firebase config in `config.js` is not a secret; it's meant to be public. The rules are what protect the data.

## 3. Install on phones

- **Android (Chrome):** open the link, tap the menu, then **Install app** or **Add to Home screen**.
- **iPhone (Safari):** open the link, tap **Share**, then **Add to Home Screen**.

## 4. Updating the app later

Upload the changed files to GitHub, and change `VERSION` in `sw.js` (e.g. `wbc-v1` to `wbc-v2`) so installed phones pick up the new version.

## Before real money goes through it

This is still the **test version**: PIN sign-in, a simulated clock, and rules that let any device running the app read and write. Before going live:

- replace PINs with real sign-in (Firebase email or phone sign-in, one account per member),
- tighten `firestore.rules` so members only write their own intentions and only officers confirm payments,
- switch the test clock to the real date.

