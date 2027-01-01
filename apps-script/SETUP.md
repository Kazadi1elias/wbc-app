# The group's server script

`Code.gs` is a free Google Apps Script. Every morning between 07:00 and 08:00 (Lusaka time) it runs the **monthly update**:

- **on each 22nd**: charges 12% interest on loan balances and opens the payment window;
- **on each 6th**: closes the window, records defaults and penalties, and shares the month's interest 80/20;
- **every day**: moves the records date to today.

It saves everything in **one atomic commit**. Firestore refuses the commit if the group record changed after the script read it, so an update can never be half-saved or run twice.

The script uses its Google account's own access to the Firebase project, which isn't bound by the app's security rules. That's why the rules can stop every phone, officers included, from touching the group record or writing monthly-update entries.

It also handles the group's emails:

- **After each window closes**, it emails **every active member their own statement**: what they can borrow, the month's contribution, savings, social, loans, amounts owed, their 80/20 interest shares, the month's entries and the next window dates. The statement shows the records as they stood at the close. Then it emails the **treasurer(s)** (everyone with the treasurer role) a full **data backup**.
- **Every Monday**, it emails the treasurer(s) the weekly backup: a ZIP with the records as CSV files (open in Excel) plus `full-backup.json`, an exact copy of every record.

- **Every 10 minutes**, it emails an **invitation** to each member an admin has added: who added them, a **Create your account** button that opens the app with their email filled in, and the steps (password, confirming their email, installing the app, reading the constitution). The Admin tab shows each member's invitation status, with **Send again** for anyone who lost theirs.
- **Also every 10 minutes**, it emails officers about **new work waiting for them**, one email per person: payments members have sent to the treasurer (to treasurers), loan requests (to everyone who can approve: committee, chair, treasurer, admin) and approved loans to pay out (to treasurers). Nobody is told about their own payment or loan; when no other treasurer can act, it goes to the admins. To switch these off, set `ALERTS: false` in `CONFIG`.

Each month's statements go out once, and each invitation once (unless an admin presses Send again). If a run stops half-way, the next run carries on with whoever hasn't had theirs.

**The app needs this script to be running.** Without it, no interest is charged and no window closes.

## Which account runs it

The emails come from this account, and the script needs **write** access to the Firebase project:

- **Your own Google account**, as the Firebase project owner. This is the simplest option.
- **Or a group Gmail account**, for example `wealthbuilderscircle.zm@gmail.com`, so members don't see a personal address. Give it access first: Firebase console > ⚙ **Project settings** > **Users and permissions** > **Add member** > the group Gmail with the **Editor** role. For narrower access, use Google Cloud console > IAM and give it **Cloud Datastore User** instead.

## Setup (about 10 minutes)

1. Signed in as that account, open https://script.google.com and click **New project**. Name it *WBC server*.
2. Click ⚙ **Project Settings** and tick **Show "appsscript.json" manifest file in editor**.
3. Back in **Editor**, open `appsscript.json` and replace its contents with `appsscript.json` from this folder.
4. Open `Code.gs`, delete everything, and paste in `Code.gs` from this folder. At the top, fill in `CONFIG`:
   - `PROJECT_ID`: Firebase console > Project settings > **Project ID**.
   - `REPLY_TO` (optional): the treasurer's email, so members' replies go to them.
   - `BACKUP_ALSO_TO` (optional): anyone else who should get backups, for example `['you@gmail.com']`. Treasurers get them automatically.
   Click **Save**.
5. Choose **previewMonthlyUpdate** in the function menu and click **Run**. Google asks for permission. Because this is your own script, it says "Google hasn't verified this app": click **Advanced** > **Go to WBC server** > **Allow**. The **Execution log** shows what the next update would write, and nothing is saved.
6. Choose **sendTestToMe** and click **Run**. You get every member's statement (marked `[TEST for …]`) and the backup, and nobody else gets anything. Before the first window closes there are no statements yet, so you only get the backup.
7. Choose **installDailyTrigger** and click **Run**. It now runs every morning, and sends invitations and officer alerts every 10 minutes. **After pasting a new version of `Code.gs`, run installDailyTrigger again**: it replaces the old triggers. Members added before this step get their invitations on its first run.

## Good to know

- **Each day's run is logged.** Open **Executions** to see each run, and the line "Saved. Update from … to …" listing the jobs it ran.
- **The app pauses changes on job days until the update has run.** On the 22nd and the 6th, from midnight until that morning's update finishes (07:00 to 08:00), the app won't accept changes: loan requests, payments, approvals or new members. Anyone who tries is told the update runs that morning. This is how the update always works from records nobody is changing. If the script ever stops running, that pause doesn't lift, so a stuck app on the 22nd or 6th means: check **Executions**.
- **A missed day catches up.** If a morning is missed, for example during a Google outage, the next run catches up on every 22nd and 6th in between, in order.
- **Statements go out the same morning a window closes** (the 6th), because each run does the monthly update first.
- **To resend a month's statements**, open ⚙ **Project Settings** > **Script properties** and delete `statementsSent` and `sent:YYYY-MM` for that month, then run **sendStatementsAndBackups**.
- **Email limits:** a free Gmail account can email about 100 people a day, which is plenty for the group.
- **To change the money settings** (amounts, interest rate, loan cap, penalty, approvals, deadline), edit `meta/state` in the Firebase console. The app and this script read them from there.

## If something goes wrong

- **`Firestore said 403 … PERMISSION_DENIED`**: the account can't write to the Firebase project. Give it access as described under "Which account runs it".
- **`… Cloud Firestore API has not been used in project …`**: point the script at the Firebase project. ⚙ Project Settings > **Google Cloud Platform (GCP) Project** > **Change project**, then enter the **Project number** from Firebase console > Project settings.
- **`Firestore said 400 … FAILED_PRECONDITION`**: the group record changed while the script was working, so nothing was saved. The next run tries again. Run **dailyRun** by hand if you don't want to wait.

## Keeping it in step with the app

The app code in `Code.gs`, between the `>>> COPIED FROM index.html` markers, is copied exactly, so the server computes exactly what the app would. If the app's ledger, write, monthly-job or export code changes, run `node tests/check-script-sync.mjs` from the repository folder. It names any block that no longer matches. Copy that block across, then paste the updated `Code.gs` into Apps Script.

## One-off: move older registration fees (after PR #14)

Registration fees recorded before PR #14 were saved under random names, so the rules can't stop a second fee for those members. After pasting this version, choose **migrateRegFees** and click **Run** once. It moves each older fee to the member's own fee entry (`txns/reg_<member id>`) and keeps every detail. The log shows how many it moved. It only moves a fee of exactly K250 for a member who exists. Anything else (two fees for one member, another amount, an unknown member) is listed in the log and left alone, for the treasurer to sort out. It's safe to run again.

## One-off: lock intentions already waiting (after PR #15)

Intentions sent before PR #15 have no lock, so the rules can't stop a member sending another while one waits. Right after publishing the PR #15 rules and pasting this version, choose **lockWaitingIntentions** and click **Run** once. For each member with intentions waiting, it locks the newest one (savings and loan repayments separately; older intentions with no type count as savings). It also repairs any lock that names an intention that is no longer waiting: it points it at the newest waiting one, or removes it if nothing is waiting. The log shows what it did. Older duplicates stay waiting: cancel or confirm them on the Treasurer tab. It's safe to run again. If you cleared all intentions, there is nothing for it to do.
