# Wealth Builders Circle: app version (PWA)

This folder is the installable app. One set of files runs in three places:

| Where it's opened | Where records are kept |
|---|---|
| Inside Claude (the "App version" artifact) | Its own Claude artifact database, separate from the original test artifact |
| Your website (GitHub Pages), with `config.js` filled in | **Live mode:** Firebase Firestore, email sign-in, real dates |
| Your website, with `config.js` left empty | Practice mode: each phone keeps a private copy |

Live mode has no test tools (test clock, rewind, reset, "pay minimum for all"). Practice mode and the Claude copy keep them for trying things out.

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

## Going live (production)

Do these **in this order**. Steps 1 to 3 are in the Firebase console (https://console.firebase.google.com).

1. **Turn on email sign-in.** Authentication > Sign-in method: enable **Email/Password** (the first switch only, not "Email link"). Then open **Anonymous** and disable it.
2. **Clear the test data.** Firestore Database > Data: for each collection (`meta`, `members`, `loans`, `intentions`, `txns`, and `access` if it exists), open the ⋮ menu > **Delete collection**. The database should be empty.
3. **Publish the live rules.** Firestore Database > Rules: replace everything with the contents of `firestore.rules`. On the line `function founder() { return 'REPLACE_WITH_FOUNDER_EMAIL'; }`, put **your own email in lowercase** between the quotes (only that email can create the group). Then **Publish**.
4. **Merge the production pull request** on GitHub and wait for the green tick under Actions.
5. *(Optional)* Authentication > Templates: set the sender name to *Wealth Builders Circle* on the verification and password-reset emails.
6. **Create the group.** Open the app > **First time here? Create your account** with your own email > open the confirmation email > **Continue** > **Set up the group**. You become the first admin, and records start that day.
7. **Add the members.** Admin tab > Add a member: name and **the email they'll sign in with** (plus phone and next of kin). Once the server script is running (step 9), each one gets an email invitation within about 10 minutes. Tick the K250 registration fee if it's been paid. Then tick roles (chair, treasurer, committee) in the Members table.
8. **Tell members:** open the link, tap **First time here? Create your account** with that same email, confirm it from their inbox, and they're in.
9. **Start the server script** that runs the monthly update every morning: follow `apps-script/SETUP.md` (about 10 minutes). Without it, no interest is charged and no window closes.

### How access works

- Anyone can create a login, but they see nothing until **an admin has added their exact email** and they've **confirmed it from their inbox**. The database rules enforce this on every request, not just the app.
- Only the **founder email** in the rules can create the group, once, and the settings, the founder's member record and their member-list entry must be written together in one step.
- To remove someone's access, set `active` to `false` on their entry in the `access` collection (console). Nothing is ever deleted.
- Members can only send their own loan requests and payment intentions. Officers (committee, treasurer, chair, admin) approve loans, confirm payments and write the ledger. Only admins add members or change roles, and nobody can change their own roles. Nothing can be deleted.
- Forgotten password: **Forgot password?** on the sign-in screen sends a reset link.

### Monthly jobs

On each **22nd** interest is charged and the payment window opens; on each **6th** the window closes, defaults are recorded and the interest is shared 80/20. The **server script** (`apps-script/Code.gs`, a free Google Apps Script) does this every morning between 07:00 and 08:00 and moves the records date to today, saving it all in one atomic commit. Phones never run it, and the rules stop any phone, officers included, from changing the group record or writing monthly-update entries. On the 22nd and 6th the app pauses changes from midnight until that morning's update has run, so the update never works from half-changed records. Admins see the records date on the Admin tab.

### Interim rules and backups

- The amounts (K250 savings + K50 social, 12% a month, 2.5× loan cap, K25 penalty, 2 approvals, loans due 30 Nov 2027) are stored in Firestore at `meta/state`. If the group agrees different figures, change them there in the console.
- Admin tab > **Download backup** saves every record as one file. Keep a copy each month after the window closes.

### Exporting data, member statements and backups by email

- **Export to Excel** (Admin tab, or the Treasurer tab for treasurers): a workbook with sheets for members, the full ledger, loans, payment intentions, monthly interest and group totals. Ready for Excel or Power BI. Admins also get the JSON backup.
- **Monthly statements and backups by email**: the same server script (`apps-script/Code.gs`) that runs the monthly update also emails every member their own statement after each window closes, and sends the treasurer(s) a full backup then and every Monday. See `apps-script/SETUP.md`.

### Testing the rules

`tests/` checks `firestore.rules` against Firebase's emulator (needs Node 18+ and Java 11+): `cd tests && npm install && npm test`. It copies the rules into `tests/` with a test founder email (`kz@x.com`) before running 98 allow/deny cases.
