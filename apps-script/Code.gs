/**
 * Wealth Builders Circle: the group's server script (Google Apps Script, free).
 *
 * Every morning between 07:00 and 08:00 (Lusaka time) it:
 *   A. runs the monthly update (below), then
 *   B. once a month's window has closed, emails every active member their own statement and the treasurer(s) a
 *      full data backup; and on Mondays emails the treasurer(s) the weekly backup.
 * And every 10 minutes:
 *   C. emails an invitation to each member an admin has added (or asked to invite again), so they can create
 *      their account; and
 *   D. tells officers about new work waiting for them: payments to confirm (treasurers), loan requests to approve
 *      (committee, chair, treasurer, admin) and approved loans to pay out (treasurers). One email per person per run.
 *
 * A. The monthly update, which the app used to run on officers' phones:
 *   - on each 22nd: charges 12% interest on loan balances and opens the payment window;
 *   - on each 6th: closes the window, records defaults and penalties, and shares the month's interest 80/20;
 *   - and moves the records date to today, and re-opens the app for changes until the next job day starts.
 * Everything is saved in ONE atomic commit, which Firestore refuses if the group record changed since it was read,
 * so an update can never be half-saved or run twice.
 *
 * It uses this Google account's access to the Firebase project (owner, or the "Cloud Datastore User" role), which
 * isn't bound by the app's security rules. That is why the rules can stop every phone, officers included, from
 * writing the group record or monthly-update entries.
 *
 * Setup: see SETUP.md in this folder.
 * The app code below is copied from index.html; tests/check-script-sync.mjs fails if the copies drift apart.
 */

// ===== Settings: fill these in =====
var CONFIG = {
  PROJECT_ID: 'your-firebase-project-id',          // Firebase console > Project settings > Project ID
  APP_URL: 'https://kazadi1elias.github.io/wbc-app/',
  SENDER_NAME: 'Wealth Builders Circle',
  REPLY_TO: '',                                     // optional: e.g. the treasurer's email, for members' questions
  BACKUP_ALSO_TO: [],                               // optional: extra backup recipients besides the treasurer(s)
  BACKUP_WEEKDAY: 1,                                // weekly backup day: 1 = Monday ... 7 = Sunday
  ALERTS: true,                                     // email officers about payments to confirm and loans to approve or pay out
  TIME_ZONE: 'Africa/Lusaka'
};

// ===== Entry points =====

/** Run once by hand (and again after pasting a new version): installs the daily run (07:00 to 08:00) and the
 *  10-minute run (invitations and officer alerts). Old triggers from earlier versions are removed first. */
function installDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (['dailyRun', 'sendInvites', 'everyTenMinutes'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyRun').timeBased().everyDays(1).atHour(7).inTimezone(CONFIG.TIME_ZONE).create();
  ScriptApp.newTrigger('everyTenMinutes').timeBased().everyMinutes(10).create();
  Logger.log('Installed: daily run at 07:00-08:00 ' + CONFIG.TIME_ZONE + ', and invitations and officer alerts every 10 minutes.');
}

/** Run once by hand after merging the registration-fee change (PR #14). Registration fees recorded before it were
 *  saved under random ids; the rules now allow a member's fee only at txns/reg_<member id>, so a second one is refused.
 *  This moves each older fee there, so the rules protect every member. Each move is one commit that creates the new
 *  entry (only if none is there yet) and deletes the old one (only if unchanged), so nothing is lost or doubled.
 *  Only a sound fee is moved: exactly K250, for a member who exists. Anything else (a member with more than one fee,
 *  another amount, an unknown member) is listed in the log and left alone, for the treasurer to sort out. Safe to run again. */
function migrateRegFees() {
  var byMid = {};
  list('txns').forEach(function (t) { if (t.type === 'REG') (byMid[t.mid] = byMid[t.mid] || []).push(t); });
  var members = {}; list('members').forEach(function (m) { members[m.id] = m; });
  var show = function (r) { return r.id + ' (' + (typeof r.amt === 'number' ? K(r.amt) : 'amount ' + JSON.stringify(r.amt)) + ', ' + r.date + ')'; };
  var moved = 0, already = 0, skipped = 0, doubles = [], review = [];
  Object.keys(byMid).forEach(function (mid) {
    var regs = byMid[mid], target = 'reg_' + mid;
    if (regs.length > 1) { doubles.push(mid + ': ' + regs.map(show).join(', ')); return; }
    var t = regs[0];
    if (t.id === target) { already++; return; }
    var why = !/^[A-Za-z0-9_-]{1,100}$/.test(mid) ? 'member id is not valid'
      : !members[mid] ? 'no such member'
      : t.amt !== 250 ? 'amount is not K250' : '';
    if (why) { review.push(mid + ': ' + show(t) + ', ' + why); return; }
    var data = {}; Object.keys(t).forEach(function (k) { if (k !== 'id') data[k] = t[k]; });
    data.movedFrom = t.id;
    if (tryCommit([{ kind: 'create', path: 'txns/' + target, data: data }, { kind: 'delete', path: 'txns/' + t.id, updateTime: t.__updateTime }])) moved++; else skipped++;
  });
  Logger.log('Registration fees: ' + moved + ' moved, ' + already + ' already in place' + (skipped ? ', ' + skipped + ' changed meanwhile (run again)' : '') + '.');
  if (doubles.length) Logger.log('More than one registration fee (left alone, check with the treasurer):\n' + doubles.join('\n'));
  if (review.length) Logger.log('Not moved, check with the treasurer:\n' + review.join('\n'));
  return { moved: moved, already: already, skipped: skipped, doubles: doubles, review: review };
}

/** Run once by hand after merging the one-waiting-intention change (PR #15), right after publishing its rules.
 *  Intentions sent before it have no lock, so the rules can't yet stop a member sending another while one waits.
 *  For each member and kind (savings, loan repayment; an older intention with no kind counts as savings):
 *    - intentions waiting and no lock: create the lock, naming the newest waiting one;
 *    - a lock naming an intention that is no longer waiting (confirmed, cancelled, gone) or the wrong member or kind:
 *      point it at the newest waiting one, or remove it when nothing of that kind is waiting.
 *  Every write is checked at save time: the lock must be exactly as read (or not exist yet), and the intention it
 *  will name must be exactly as read (so still waiting; its lockedAt is stamped). Anything that changed meanwhile is
 *  skipped for the next run. Older duplicates stay waiting for a treasurer to cancel or confirm. Safe to run again. */
function lockWaitingIntentions() {
  var intents = {}, newest = {};
  list('intentions').forEach(function (i) {
    intents[i.id] = i;
    if (i.status !== 'submitted' || !i.mid) return;
    var k = i.mid + '_' + (i.kind || 'save');
    if (!newest[k] || (i.ts || 0) > (newest[k].ts || 0)) newest[k] = i;
  });
  var locks = {}; list('intentLocks').forEach(function (l) { locks[l.id] = l; });   // list() id = <member>_<kind>
  var stamp = Utilities.formatDate(new Date(), CONFIG.TIME_ZONE, 'yyyy-MM-dd HH:mm');
  var keep = function (i) { return { kind: 'update', path: 'intentions/' + i.id, data: { lockedAt: stamp }, updateTime: i.__updateTime }; };
  var r = { made: 0, had: 0, repointed: 0, removed: 0, changed: 0 };
  var keys = {}; Object.keys(newest).concat(Object.keys(locks)).forEach(function (k) { keys[k] = 1; });
  Object.keys(keys).forEach(function (k) {
    var l = locks[k], want = newest[k];
    var named = l && intents[l.dataId];
    var sound = named && named.status === 'submitted' && named.mid + '_' + (named.kind || 'save') === k;
    if (l && sound) { r.had++; return; }
    var ok;
    if (!l) ok = tryCommit([{ kind: 'create', path: 'intentLocks/' + k, data: { id: want.id, kind: want.kind || 'save' } }, keep(want)]) && ++r.made;
    else if (want) ok = tryCommit([{ kind: 'update', path: 'intentLocks/' + k, data: { id: want.id, kind: want.kind || 'save' }, updateTime: l.__updateTime }, keep(want)]) && ++r.repointed;
    else ok = tryCommit([{ kind: 'delete', path: 'intentLocks/' + k, updateTime: l.__updateTime }]) && ++r.removed;
    if (!ok) r.changed++;
  });
  Logger.log('Intention locks: ' + r.made + ' created, ' + r.repointed + ' pointed at the newest waiting one, ' + r.removed + ' removed (nothing waiting), '
    + r.had + ' already right' + (r.changed ? ', ' + r.changed + ' changed meanwhile (run again)' : '') + '.');
  return r;
}

/** The 10-minute job: invitations (C), then officer alerts (D). A failure in one doesn't stop the other. */
function everyTenMinutes() {
  var failed = null;
  try { sendInvites(); } catch (e) { failed = e; Logger.log('Invitations failed: ' + e.message); }
  try { sendAlerts(); } catch (e) { failed = failed || e; Logger.log('Alerts failed: ' + e.message); }
  if (failed) throw failed;   // marks the run as failed in Executions
}

/** D. Tell officers about new work waiting for them, in one email per person per run:
 *    - a payment a member sent to the treasurer        -> treasurers
 *    - a loan request                                   -> everyone who can approve: committee, chair, treasurer, admin
 *    - a loan that now has enough approvals             -> treasurers, to pay it out
 *  Nobody is told about their own payment or loan. When no other treasurer can act on it (none set, or it is the
 *  treasurer's own), it goes to the admins instead, who can also confirm payments and pay out loans. Each item is marked first (alertedAt or payoutAlertedAt, saved only
 *  if the record is exactly as read), and only marked items are emailed, so nothing is announced twice. An item that
 *  changed meanwhile, has nobody to tell yet, or would go over today's email quota waits for a later run. */
function sendAlerts() {
  if (CONFIG.ALERTS === false) return 0;
  var members = list('members'), loans = list('loans'), intents = list('intentions');
  var stampNow = Utilities.formatDate(new Date(Date.now()), CONFIG.TIME_ZONE, 'd MMM yyyy HH:mm');
  var byId = {}; members.forEach(function (m) { byId[m.id] = m; });
  var withRole = function (roles) {
    return members.filter(function (m) { return m.active !== false && m.email && (m.roles || []).some(function (r) { return roles.indexOf(r) >= 0; }); });
  };
  var treasurers = withRole(['treasurer']), admins = withRole(['admin']);
  var approvers = withRole(['committee', 'chair', 'treasurer', 'admin']);
  var items = [];
  intents.slice().sort(byTs).forEach(function (i) {
    if (i.status === 'submitted' && !i.alertedAt) items.push({ path: 'intentions/' + i.id, field: 'alertedAt', doc: i, kind: 'pay', to: treasurers, orElse: admins });
  });
  loans.slice().sort(byTs).forEach(function (l) {
    if (l.status === 'pending' && !l.alertedAt) items.push({ path: 'loans/' + l.id, field: 'alertedAt', doc: l, kind: 'approve', to: approvers });
    else if (l.status === 'approved' && !l.payoutAlertedAt) items.push({ path: 'loans/' + l.id, field: 'payoutAlertedAt', doc: l, kind: 'payout', to: treasurers, orElse: admins });
  });
  var inbox = {}, people = 0, quota = MailApp.getRemainingDailyQuota() - 1;
  items.forEach(function (it) {
    var notOwn = function (m) { return m.id !== it.doc.mid; };
    var to = it.to.filter(notOwn);
    if (!to.length && it.orElse) to = it.orElse.filter(notOwn);
    if (!to.length) return;                                               // nobody to tell yet: try again later
    var fresh = to.filter(function (m) { return !inbox[m.email.toLowerCase()]; }).length;
    if (people + fresh > quota) return;                                   // over today's quota: a later run
    var data = {}; data[it.field] = stampNow;
    if (!tryCommit([{ kind: 'update', path: it.path, data: data, updateTime: it.doc.__updateTime }])) return;
    to.forEach(function (m) {
      var k = m.email.toLowerCase();
      if (!inbox[k]) { inbox[k] = { m: m, pay: [], approve: [], payout: [] }; people++; }
      inbox[k][it.kind].push(it.doc);
    });
  });
  var sent = 0;
  Object.keys(inbox).forEach(function (addr) {
    var e = buildAlert(inbox[addr], byId);
    try { send(addr, e.subject, e.html, e.text); sent++; }
    catch (err) { Logger.log('Alert to ' + addr + ' not sent: ' + err.message); }
  });
  Logger.log('Officer alerts sent: ' + sent);
  return sent;
}
function byTs(a, b) { return (a.ts || 0) - (b.ts || 0); }

function buildAlert(box, byId) {
  var who = function (id) { return (byId[id] || {}).name || 'A member'; };
  var first = (box.m.name || '').split(' ')[0];
  var plural = function (n, one, many) { return n + ' ' + (n === 1 ? one : many); };
  var parts = [], textParts = [];
  var table = function (title, note, rows) {
    return '<h3 style="margin:18px 0 4px;font-size:15px;color:#064E3B">' + title + '</h3><p style="margin:0 0 8px;font-size:13px;color:#4B5563">' + note + '</p>'
      + '<table style="border-collapse:collapse;width:100%;font-size:14px">' + rows.map(function (r) {
        return '<tr><td style="padding:7px 10px 7px 0;border-top:1px solid #E6DFCC">' + r[0] + '<div style="font-size:12px;color:#4B5563">' + r[1] + '</div></td>'
          + '<td style="padding:7px 0;border-top:1px solid #E6DFCC;text-align:right;font-weight:700;white-space:nowrap">' + r[2] + '</td></tr>';
      }).join('') + '</table>';
  };
  if (box.pay.length) {
    parts.push(table(plural(box.pay.length, 'payment', 'payments') + ' to confirm', 'Check each one against the Zanaco account, then confirm it on the <b>Treasurer</b> tab.',
      box.pay.map(function (i) { return [esc(who(i.mid)), esc((kindLbl[i.kind] || 'Payment') + (i.month ? ' for ' + mName(i.month) : '') + ' · sent ' + dName(i.date)), K(i.total)]; })));
    textParts.push('Payments to confirm (Treasurer tab):\n' + box.pay.map(function (i) { return '- ' + who(i.mid) + ': ' + K(i.total) + ', ' + (kindLbl[i.kind] || 'Payment') + (i.month ? ' for ' + mName(i.month) : ''); }).join('\n'));
  }
  if (box.approve.length) {
    parts.push(table(plural(box.approve.length, 'loan request', 'loan requests') + ' to approve', 'Review them on the <b>Approvals</b> tab. You can\'t approve your own loan.',
      box.approve.map(function (l) { return [esc(who(l.mid)), esc((l.purpose ? l.purpose + ' · ' : '') + 'requested ' + dName(l.date)), K(l.amount)]; })));
    textParts.push('Loan requests to approve (Approvals tab):\n' + box.approve.map(function (l) { return '- ' + who(l.mid) + ': ' + K(l.amount) + (l.purpose ? ' for ' + l.purpose : ''); }).join('\n'));
  }
  if (box.payout.length) {
    parts.push(table(plural(box.payout.length, 'approved loan', 'approved loans') + ' to pay out', 'Pay from the Zanaco account, then record the payout on the <b>Treasurer</b> tab.',
      box.payout.map(function (l) { return [esc(who(l.mid)), esc('Approved by ' + ((l.approvals || []).map(who).join(', ') || 'the committee')), K(l.amount)]; })));
    textParts.push('Approved loans to pay out (Treasurer tab):\n' + box.payout.map(function (l) { return '- ' + who(l.mid) + ': ' + K(l.amount); }).join('\n'));
  }
  var bits = [];
  if (box.pay.length) bits.push(plural(box.pay.length, 'payment', 'payments') + ' to confirm');
  if (box.approve.length) bits.push(plural(box.approve.length, 'loan', 'loans') + ' to approve');
  if (box.payout.length) bits.push(plural(box.payout.length, 'loan', 'loans') + ' to pay out');
  var h = '<div style="background:#F8F5EB;padding:24px 12px;font-family:Manrope,Segoe UI,Arial,sans-serif;color:#1F2937">'
    + '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #E6DFCC">'
    + '<div style="background:#064E3B;color:#F8F5EB;padding:20px 24px"><div style="font-size:20px;font-weight:800">Wealth Builders Circle</div><div style="color:#D4AF37;font-size:13px;font-weight:600">Waiting for you</div></div>'
    + '<div style="padding:8px 24px 22px"><p style="margin:14px 0 0;font-size:16px">Hello ' + esc(first) + ',</p>'
    + parts.join('')
    + '<p style="margin:20px 0 0"><a href="' + CONFIG.APP_URL + '" style="background:#064E3B;color:#F8F5EB;text-decoration:none;font-weight:700;padding:13px 20px;border-radius:8px;display:inline-block">Open the app</a></p>'
    + '<p style="font-size:12px;color:#4B5563;margin:16px 0 0">You get this email because of your role in the group. Another officer may already have dealt with some of these: the app always shows what is still waiting.</p>'
    + '</div></div></div>';
  var text = 'Hello ' + first + ',\n\n' + textParts.join('\n\n') + '\n\nOpen the app: ' + CONFIG.APP_URL + '\n';
  return { subject: 'WBC: ' + bits.join(', '), html: h, text: text };
}

/** C. Every 10 minutes: invite each active member who hasn't been invited yet, or whom an admin asked to invite again.
 *  Each invitation goes in three steps, so nobody gets the same one twice and no 'Send again' is lost:
 *    1. claim: inviteClaim = now and inviteRequested = false, saved only if the member record is exactly as read;
 *    2. send the email (if sending fails, the claim is released and the next run tries again; a 'Send again'
 *       pressed meanwhile is never cleared);
 *    3. record: invitedAt, and clear the claim. A 'Send again' pressed meanwhile stays set for the next run.
 *  A claim left by a run that stopped after sending is never resent: after 30 minutes it is recorded as sent. */
function sendInvites() {
  var members = list('members'), now = Date.now(), sent = 0;
  var fmt = function (ms) { return Utilities.formatDate(new Date(ms), CONFIG.TIME_ZONE, 'd MMM yyyy HH:mm'); };
  members.forEach(function (m) {
    if (m.active === false || !m.email) return;
    var path = 'members/' + m.id;
    if (m.inviteClaim) {
      if (now - m.inviteClaim < 30 * 60e3) return;                     // another run is sending it right now
      if (m.inviteRequested !== true) {                                // that run sent it but stopped before recording
        tryCommit([{ kind: 'update', path: path, data: { invitedAt: fmt(m.inviteClaim), inviteClaim: null }, updateTime: m.__updateTime }]);
        return;
      }
    } else if (m.invitedAt && m.inviteRequested !== true) return;     // already invited, nothing asked
    if (MailApp.getRemainingDailyQuota() < 2) return;                 // the rest go out on a later run
    var wasRequested = m.inviteRequested === true;
    if (!tryCommit([{ kind: 'update', path: path, data: { inviteClaim: now, inviteRequested: false }, updateTime: m.__updateTime }])) return;
    var adder = members.find(function (x) { return x.id === m.addedBy; });
    var e = buildInvite(m, adder ? adder.name : '');
    try { send(String(m.email).toLowerCase(), e.subject, e.html, e.text); }
    catch (err) {
      Logger.log('Invitation to ' + m.email + ' not sent: ' + err.message);
      // Release the claim. Never write inviteRequested = false here: a 'Send again' pressed during the send must survive.
      // If this send was itself a 'Send again', ask again so it is retried (a first invitation retries anyway: no invitedAt).
      tryCommit([{ kind: 'update', path: path, data: wasRequested ? { inviteClaim: null, inviteRequested: true } : { inviteClaim: null } }]);
      return;
    }
    tryCommit([{ kind: 'update', path: path, data: { invitedAt: fmt(now), inviteClaim: null } }]);
    sent++;
  });
  Logger.log('Invitations sent: ' + sent);
  return sent;
}

function buildInvite(m, adderName) {
  var email = String(m.email).toLowerCase(), first = (m.name || '').split(' ')[0];
  var link = CONFIG.APP_URL + '?email=' + encodeURIComponent(email);
  var who = adderName ? esc(adderName) + ' has added you' : 'You have been added';
  var step = function (n, s) { return '<tr><td style="vertical-align:top;padding:6px 10px 6px 0"><span style="display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:50%;background:#064E3B;color:#F8F5EB;font-weight:700;font-size:13px">' + n + '</span></td><td style="padding:6px 0;font-size:14px">' + s + '</td></tr>'; };
  var h = '<div style="background:#F8F5EB;padding:24px 12px;font-family:Manrope,Segoe UI,Arial,sans-serif;color:#1F2937">'
    + '<div style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #E6DFCC">'
    + '<div style="background:#064E3B;color:#F8F5EB;padding:20px 24px"><div style="font-size:20px;font-weight:800">Wealth Builders Circle</div><div style="color:#D4AF37;font-size:13px;font-weight:600">Building Wealth. Together.</div></div>'
    + '<div style="padding:22px 24px">'
    + '<p style="margin:0 0 6px;font-size:16px">Hello ' + esc(first) + ',</p>'
    + '<p style="margin:0 0 16px;color:#4B5563">' + who + ' to the Wealth Builders Circle app, where you can see your savings, request loans, send payment details to the treasurer and get your monthly statement.</p>'
    + '<p style="margin:0 0 18px"><a href="' + link + '" style="background:#064E3B;color:#F8F5EB;text-decoration:none;font-weight:700;padding:13px 20px;border-radius:8px;display:inline-block">Create your account</a></p>'
    + '<table style="border-collapse:collapse;margin:0 0 10px">'
    + step(1, 'Tap <b>Create your account</b>. Your email, <b>' + esc(email) + '</b>, is already filled in. Use this exact address.')
    + step(2, 'Choose a password of at least 8 characters.')
    + step(3, 'We send you a second email to confirm your address. Open it and tap the link (check spam or junk if you can\'t see it), then come back to the app and tap <b>Continue</b>.')
    + step(4, 'Add the app to your phone: in Chrome on Android tap ⋮ then <b>Install app</b>; on iPhone, in Safari, tap Share then <b>Add to Home Screen</b>.')
    + '</table>'
    + '<p style="font-size:13px;color:#4B5563;margin:12px 0 0">Before your first contribution, please read the group\'s constitution: it\'s on the sign-in screen under <b>View constitution</b>. Already created your account? Just sign in.</p>'
    + '<p style="font-size:12px;color:#4B5563;margin:16px 0 0">If the button doesn\'t work, open ' + esc(CONFIG.APP_URL) + ' and choose <b>First time here? Create your account</b>.</p>'
    + '</div></div></div>';
  var text = 'Hello ' + first + ',\n\n' + (adderName ? adderName + ' has added you' : 'You have been added') + ' to the Wealth Builders Circle app.\n\n'
    + 'Create your account: ' + link + '\n\n1. Use this exact email: ' + email + '\n2. Choose a password (at least 8 characters).\n'
    + '3. Confirm your email from the second message we send (check spam), then tap Continue in the app.\n'
    + '4. Add the app to your home screen.\n\nPlease read the constitution (View constitution on the sign-in screen) before your first contribution.\n';
  return { subject: 'You\'re invited to the Wealth Builders Circle app', html: h, text: text };
}

/** The daily job (installed by installDailyTrigger): the monthly update first, then statements and backups. */
function dailyRun() {
  var updateError = null;
  try { runMonthlyUpdate(false); } catch (e) { updateError = e; Logger.log('Monthly update failed: ' + e.message); }
  sendStatementsAndBackups();
  if (updateError) throw updateError;   // marks the run as failed in Executions (and Google emails you about it)
}

/** Run by hand to check the emails without sending anything to members: statements and backup come to you only. */
function sendTestToMe() {
  var me = Session.getEffectiveUser().getEmail();
  var data = loadAll();
  var M = latestClosedMonth(data.st);
  if (M) statementsFor(data, M).forEach(function (s) {
    send(me, '[TEST for ' + s.name + ' <' + s.email + '>] ' + s.subject, s.html, s.text);
  });
  else Logger.log('No month has closed yet, so there are no statements to test. Sending the backup only.');
  sendBackup(data, 'test', [me]);
  Logger.log('Test emails sent to ' + me + (M ? ' for ' + mName(M) : ''));
}

/** B. Statements for every closed month not yet completed (oldest first, resuming safely), then the close backup.
 *  A month counts as completed ('done:YYYY-MM') only after all its statements AND the close backup have gone out,
 *  so a run that stops anywhere is picked up again by the next one. Otherwise, the weekly backup on its day. */
function sendStatementsAndBackups() {
  var props = PropertiesService.getScriptProperties();
  var data = loadAll();
  var legacy = props.getProperty('statementsSent') || '';         // older versions recorded only the last month
  var pending = closedMonths(data.st).filter(function (M) { return M > legacy && !props.getProperty('done:' + M); });
  if (pending.length) {
    pending.forEach(function (M) {
      var sent = JSON.parse(props.getProperty('sent:' + M) || '[]');
      statementsFor(data, M).forEach(function (s) {
        if (sent.indexOf(s.email) >= 0) return;               // resume safely if a previous run stopped half-way
        if (MailApp.getRemainingDailyQuota() < 2) throw new Error('Daily email quota reached; the rest go tomorrow.');
        send(s.email, s.subject, s.html, s.text);
        sent.push(s.email);
        props.setProperty('sent:' + M, JSON.stringify(sent));
      });
    });
    sendBackup(data, (pending.length > 1 ? 'the ' + pending.map(mName).join(' and ') + ' windows closed' : 'the ' + mName(pending[0]) + ' window closed'));
    pending.forEach(function (M) { props.setProperty('done:' + M, today()); });
    props.setProperty('lastBackup', today());
    return;
  }
  var weekday = Number(Utilities.formatDate(new Date(), CONFIG.TIME_ZONE, 'u'));
  if (weekday === CONFIG.BACKUP_WEEKDAY && props.getProperty('lastBackup') !== today()) {
    sendBackup(data, 'weekly backup');
    props.setProperty('lastBackup', today());
  }
}

/** Run by hand to see what the next update would write, without saving anything. */
function previewMonthlyUpdate() {
  runMonthlyUpdate(true);
}

/** Brings the records up to today: runs every 22nd and 6th job that is due, then saves it all in one commit. */
function runMonthlyUpdate(dryRun) {
  var data = loadAll(), t = today();
  useData(data);
  if (!S.st.date || S.st.date >= t) { Logger.log('Records are already up to ' + S.st.date + '. Nothing to do.'); return null; }
  writes = [];
  var from = S.st.date, d = from, ran = [];
  while (d < t) {
    d = addDays(d, 1); S.st.date = d;
    if (day(d) === 22) { openWindow(d); ran.push('22nd job on ' + d); }
    if (day(d) === 6) { closeWindow(d); ran.push('6th job on ' + d); }
  }
  // Re-open the app for changes until midnight before the next job day (22nd or 6th).
  saveState({ date: t, writableUntil: nextJobStart(t) });
  var summary = 'Update from ' + from + ' to ' + t + ': ' + (ran.length ? ran.join(', ') : 'no monthly jobs due, date moved on') + '; ' + writes.length + ' writes.';
  if (dryRun) { Logger.log('DRY RUN, nothing saved. ' + summary); writes.forEach(function (w) { Logger.log(JSON.stringify(w)); }); return summary; }
  commit(writes, data.stateUpdateTime);
  Logger.log('Saved. ' + summary);
  return summary;
}

/** Midnight (Lusaka) at the start of the next 22nd or 6th after day t: from then until that morning's update has run,
 *  the security rules refuse changes from the app, so the update always works from records nobody is changing. */
function nextJobStart(t) {
  var d = t;
  do { d = addDays(d, 1); } while (day(d) !== 22 && day(d) !== 6);
  return new Date(d + 'T00:00:00+02:00').toISOString();
}

// ===== Firestore (REST, using this Google account's access) =====
function base() { return 'https://firestore.googleapis.com/v1/projects/' + CONFIG.PROJECT_ID + '/databases/(default)/documents'; }
function docName(path) { return 'projects/' + CONFIG.PROJECT_ID + '/databases/(default)/documents/' + path; }
function headers() { return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': CONFIG.PROJECT_ID }; }
function fsValue(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('mapValue' in v) { var o = {}, f = v.mapValue.fields || {}; for (var k in f) o[k] = fsValue(f[k]); return o; }
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fsValue);
  return null;
}
function toValue(x) {
  if (x === null) return { nullValue: null };
  if (typeof x === 'string') return { stringValue: x };
  if (typeof x === 'boolean') return { booleanValue: x };
  if (typeof x === 'number') return Number.isInteger(x) ? { integerValue: String(x) } : { doubleValue: x };
  if (Array.isArray(x)) return { arrayValue: { values: x.filter(function (v) { return v !== undefined; }).map(toValue) } };
  return { mapValue: { fields: toFields(x) } };
}
function toFields(o) {
  var f = {};
  Object.keys(o).forEach(function (k) {
    if (o[k] === undefined) return;
    f[k] = k === 'writableUntil' && typeof o[k] === 'string' ? { timestampValue: o[k] } : toValue(o[k]);   // the rules compare it with the server clock
  });
  return f;
}
function request(method, url, body) {
  var opt = { method: method, headers: headers(), muteHttpExceptions: true, contentType: 'application/json' };
  if (body) opt.payload = JSON.stringify(body);
  var r = UrlFetchApp.fetch(url, opt), code = r.getResponseCode();
  if (code === 404 && method === 'get') return null;
  if (code !== 200) {
    var text = r.getContentText(), err = new Error('Firestore said ' + code + ' for ' + url.replace(base(), '') + ': ' + text.slice(0, 400));
    err.httpCode = code;
    try { err.status = (JSON.parse(text).error || {}).status || ''; } catch (x) { err.status = ''; }
    throw err;
  }
  return JSON.parse(r.getContentText());
}
function list(coll) {
  var out = [], token = '';
  do {
    var j = request('get', base() + '/' + coll + '?pageSize=300' + (token ? '&pageToken=' + encodeURIComponent(token) : '')) || {};
    (j.documents || []).forEach(function (d) {
      var o = fsValue({ mapValue: { fields: d.fields || {} } });
      if ('id' in o) Object.defineProperty(o, 'dataId', { value: o.id, enumerable: false });   // a stored "id" field (intentLocks name their intention)
      o.id = d.name.split('/').pop();
      Object.defineProperty(o, '__updateTime', { value: d.updateTime, enumerable: false });
      out.push(o);
    });
    token = j.nextPageToken || '';
  } while (token);
  return out;
}
function loadAll() {
  var state = request('get', base() + '/meta/state');
  if (!state) throw new Error('No group found in project ' + CONFIG.PROJECT_ID + ' (meta/state is missing).');
  return { st: fsValue({ mapValue: { fields: state.fields || {} } }), stateUpdateTime: state.updateTime,
    members: list('members'), loans: list('loans'), intents: list('intentions'), txns: list('txns') };
}
/** One atomic commit. The group record must be exactly as it was read (updateTime), or nothing is saved. */
function commit(ws, stateUpdateTime) {
  if (ws.length > 490) throw new Error('This update has ' + ws.length + ' writes, more than one commit can hold.');
  var out = ws.map(function (w) {
    if (w.kind === 'delete') return { delete: docName(w.path), currentDocument: w.updateTime ? { updateTime: w.updateTime } : { exists: true } };
    var x = { update: { name: docName(w.path), fields: toFields(w.data) } };
    if (w.kind === 'create') x.currentDocument = { exists: false };
    if (w.kind === 'update') { x.updateMask = { fieldPaths: Object.keys(w.data) }; x.currentDocument = w.updateTime ? { updateTime: w.updateTime } : { exists: true }; }
    if (w.path === 'meta/state') x.currentDocument = { updateTime: stateUpdateTime };
    return x;
  });
  return request('post', base() + ':commit', { writes: out });
}

/** Like commit, but returns false (instead of throwing) if a record changed since it was read. */
function tryCommit(ws) {
  try { commit(ws); return true; }
  catch (e) {
    // Only "the record changed or appeared meanwhile" is skipped for a later run. Anything else (a malformed write,
    // no permission, quota) is a real error and stops the run, so it shows in Executions.
    if (['FAILED_PRECONDITION', 'ABORTED', 'ALREADY_EXISTS'].indexOf(e.status) >= 0) { Logger.log('Skipped (record changed meanwhile): ' + ws[0].path); return false; }
    throw e;
  }
}

// The app's write helpers record into this list instead of writing straight away.
var writes = [];
function ref(path) {
  return {
    set: function (data) { writes.push({ kind: 'set', path: path, data: JSON.parse(JSON.stringify(data)) }); return Promise.resolve(); },
    update: function (data) { writes.push({ kind: 'update', path: path, data: JSON.parse(JSON.stringify(data)) }); return Promise.resolve(); }
  };
}

// ===== App code (copied from index.html; do not edit here) =====
var crypto = {};                 // no browser crypto here: the app's id helper falls back to time + random
var S = { st: null, members: [], loans: [], intents: [], txns: [] };
var me = null, pending = 0, busy = false, incoming = {};
var db = { doc: ref, collection: function (c) { return { doc: function (id) { return ref(c + '/' + id); } }; } };
function render() {}
function saveErr(e) { return String(e && e.message || e); }
function toast(m) { Logger.log(m); }
function useData(d) { S.st = d.st; S.members = d.members; S.loans = d.loans; S.intents = d.intents; S.txns = d.txns; }
function today() { return Utilities.formatDate(new Date(), CONFIG.TIME_ZONE, 'yyyy-MM-dd'); }
var todayStr = today;
var nm = function (id) { return (S.members.find(function (m) { return m.id === id; }) || {}).name || 'Unknown'; };
var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
var kindLbl = { save: 'Savings', loan: 'Loan repayment' };
var stLbl = { pending: 'Waiting for approval', approved: 'Approved, waiting for payout', active: 'Active', closed: 'Repaid', rejected: 'Declined' };
// >>> COPIED FROM index.html: helpers
const K=n=>{const v=Math.round(((n||0)+Number.EPSILON)*100)/100;return (v<0?'-K':'K')+Math.abs(v).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})};
const pd=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(Date.UTC(y,m-1,d))};
const fd=d=>d.toISOString().slice(0,10);
const addDays=(s,n)=>{const d=pd(s);d.setUTCDate(d.getUTCDate()+n);return fd(d)};
const mk=(y,m)=>y+'-'+String(m).padStart(2,'0');
const mAdd=(k,n)=>{let[y,m]=k.split('-').map(Number);m+=n;while(m>12){m-=12;y++}while(m<1){m+=12;y--}return mk(y,m)};
const mOf=s=>s.slice(0,7),day=s=>+s.slice(8,10);
const MN=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const mName=k=>k?MN[+k.slice(5,7)-1]+' '+k.slice(0,4):'';
const dName=s=>s?day(s)+' '+MN[+s.slice(5,7)-1]+' '+s.slice(0,4):'';
const rid=()=>(crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2)).replace(/-/g,'').slice(0,16);
let ctr=0;const stamp=()=>Date.now()*1000+(ctr++%1000);
function win(s){const d=day(s),M=mOf(s);if(d>=22)return{open:true,month:mAdd(M,1),closes:mAdd(M,1)+'-05'};if(d<=5)return{open:true,month:M,closes:M+'-05'};return{open:false,month:mAdd(M,1),opens:M+'-22'}}
const LBL={REG:'Registration fee',SAV:'Mandatory savings',XSAV:'Extra savings',SOC:'Social contribution',SOCX:'Social fund expense',PEN:'Penalty charged',PENP:'Penalty paid',DEF:'Missed K300 (default)',DISB:'Loan paid out',INT:'Interest charged (12%)',INTP:'Interest paid',PRIN:'Principal repaid',A80:'80% savings share (provisional)',A20:'20% borrower share (provisional)'};
// <<< END helpers
// >>> COPIED FROM index.html: writes
/* ---------- writes: one queue, applied locally first ---------- */
let q=Promise.resolve();
let jobMode=false;
function W(fn){if(jobMode){fn();return q}pending++;q=q.then(fn).catch(e=>toast(saveErr(e),1)).finally(()=>{pending--;if(!pending)flush()});return q}
/* Live mode: several writes that belong together (a payout, a confirmed payment) are saved as one batch:
   all of them or none. If the batch is refused, the app reloads the records so nothing unsaved stays on screen. */
function atomic(fn){if(!PROD()){fn();return}
 const real=db,bt=real.batch(),bref=p=>{const r=real.doc(p);return{set:(d,o)=>{if(o)bt.set(r,d,o);else bt.set(r,d);return Promise.resolve()},update:d=>{bt.update(r,d);return Promise.resolve()},delete:()=>{bt.delete(r);return Promise.resolve()}}};
 db={doc:bref,collection:c=>({doc:id=>bref(c+'/'+id)})};jobMode=true;
 try{fn()}finally{db=real;jobMode=false}
 W(()=>bt.commit().catch(e=>{setTimeout(()=>bootUser(fbUser),1500);throw e}))}
function addTxn(t){const o={id:rid(),ts:stamp(),by:me?me.id:'system',...t};S.txns.push(o);const{id,...data}=o;W(()=>db.collection('txns').doc(id).set(data));return o}
function putDoc(coll,arr,o){arr.push(o);const{id,...data}=o;W(()=>db.collection(coll).doc(id).set(data))}
function upd(coll,obj,fields){Object.assign(obj,fields);W(()=>db.collection(coll).doc(obj.id).update(fields))}
function saveState(fields){Object.assign(S.st,fields);W(()=>db.doc('meta/state').set({...S.st}))}
function flush(){if(pending||busy)return;for(const k in incoming)S[k]=incoming[k];incoming={};render()}
function take(k,v){if(pending||busy){incoming[k]=v}else{S[k]=v;render()}}
// <<< END writes
jobMode = true;                  // app write helper: record each write at once (into the commit list) instead of queueing
// >>> COPIED FROM index.html: ledger
/* ---------- ledger maths ---------- */
const st=()=>S.st;
function txnsSorted(){return S.txns.slice().sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:(a.ts||0)-(b.ts||0))}
function calc(){
 const s=st(),M={},L={},G={cash:0,soc:0,charged:{},collected:{},a80:{},a20:{},defs:{},elig:{},prin:0,int:0,savings:0};
 S.members.forEach(m=>M[m.id]={sav:0,xsav:0,soc:0,savM:{},socM:{},pen:0,penPaid:0,a80:{},a20:{},used20:0,defs:{},bal:0,prin:0,int:0});
 S.loans.forEach(l=>L[l.id]={disb:0,prinPaid:0,ch:{},pd:{}});
 const add=(o,k,a)=>o[k]=(o[k]||0)+a;
 for(const t of txnsSorted()){const m=M[t.mid],l=L[t.ref],a=+t.amt||0,cash=t.src!=='share';
  switch(t.type){
   case'REG':G.cash+=a;break;
   case'SAV':if(m){m.sav+=a;add(m.savM,t.month,a);if(!cash)m.used20+=a}if(cash)G.cash+=a;break;
   case'XSAV':if(m)m.xsav+=a;G.cash+=a;break;
   case'SOC':if(m){m.soc+=a;add(m.socM,t.month,a);if(!cash)m.used20+=a}G.soc+=a;if(cash)G.cash+=a;break;
   case'SOCX':G.soc-=a;G.cash-=a;break;
   case'PEN':if(m)m.pen+=a;break;
   case'PENP':if(m){m.penPaid+=a;if(!cash)m.used20+=a}if(cash)G.cash+=a;break;
   case'DEF':if(m)m.defs[t.month]=a;(G.defs[t.month]=G.defs[t.month]||[]).push(t.mid);break;
   case'DISB':if(l)l.disb+=a;G.cash-=a;break;
   case'INT':if(l)add(l.ch,t.month,a);add(G.charged,t.month,a);break;
   case'INTP':if(l)add(l.pd,t.month,a);add(G.collected,t.month,a);G.cash+=a;break;
   case'PRIN':if(l)l.prinPaid+=a;G.cash+=a;break;
   case'A80':if(m)add(m.a80,t.month,a);add(G.a80,t.month,a);break;
   case'A20':if(m)add(m.a20,t.month,a);add(G.a20,t.month,a);(G.elig[t.month]=G.elig[t.month]||[]).push(t.mid);break;
  }}
 const ratio=k=>G.charged[k]?Math.min(1,(G.collected[k]||0)/G.charged[k]):0;G.ratio=ratio;
 for(const id in L){const l=L[id];l.prin=l.disb-l.prinPaid;l.int=Object.keys(l.ch).reduce((x,k)=>x+l.ch[k]-(l.pd[k]||0),0);if(Math.abs(l.int)<.005)l.int=0;if(Math.abs(l.prin)<.005)l.prin=0;l.bal=l.prin+l.int}
 S.loans.forEach(l=>{if(l.status==='active'&&M[l.mid]){const x=L[l.id];M[l.mid].prin+=x.prin;M[l.mid].int+=x.int;M[l.mid].bal+=x.bal;G.prin+=x.prin;G.int+=x.int}});
 const sum=o=>Object.values(o).reduce((a,b)=>a+b,0),relOf=o=>Object.keys(o).reduce((x,k)=>x+o[k]*ratio(k),0);
 const closed=Object.keys(s.closed||{}).sort();
 S.members.forEach(mm=>{const m=M[mm.id];m.savings=m.sav+m.xsav;G.savings+=m.savings;m.al80=sum(m.a80);m.al20=sum(m.a20);m.rel80=relOf(m.a80);m.rel20=relOf(m.a20);m.avail20=Math.max(0,m.rel20-m.used20);
  m.penOwed=Math.max(0,m.pen-m.penPaid);m.arrears=[];closed.forEach(k=>{if(k<(mm.joinMonth||'0'))return;const a=Math.max(0,s.mand-(m.savM[k]||0)),b=Math.max(0,s.social-(m.socM[k]||0));if(a+b>.004)m.arrears.push({month:k,sav:a,soc:b})});
  m.arrearsTotal=m.arrears.reduce((x,r)=>x+r.sav+r.soc,0);m.owed=m.arrearsTotal+m.penOwed;m.defCount=Object.keys(m.defs).length;
  const pendAmt=S.loans.filter(l=>l.mid===mm.id&&(l.status==='pending'||l.status==='approved')).reduce((x,l)=>x+l.amount,0);
  m.capRaw=s.cap*m.savings;m.limit=Math.max(0,m.capRaw-m.bal-pendAmt);m.pendAmt=pendAmt;m.overCap=m.bal>m.capRaw+.004&&m.bal>0});
 G.pool=G.cash-G.soc;G.allocTot=sum(G.a80)+sum(G.a20);G.chargedTot=sum(G.charged);G.collectedTot=sum(G.collected);
 G.releasedTot=Object.keys(G.a80).concat(Object.keys(G.a20)).filter((k,i,a)=>a.indexOf(k)===i).reduce((x,k)=>x+((G.a80[k]||0)+(G.a20[k]||0))*ratio(k),0);
 return{M,L,G};
}
function split(total,weights){const ids=Object.keys(weights).filter(k=>weights[k]>0),T=ids.reduce((a,k)=>a+weights[k],0),out={};if(!T)return out;const c=Math.round(total*100);const b=ids.map(k=>{const v=c*weights[k]/T;return{k,c:Math.floor(v),f:v-Math.floor(v)}});let r=c-b.reduce((a,x)=>a+x.c,0);b.sort((x,y)=>y.f-x.f);for(let i=0;i<r;i++)b[i%b.length].c++;b.forEach(x=>out[x.k]=x.c/100);return out}
// <<< END ledger
// >>> COPIED FROM index.html: jobs
function openWindow(date){const Wm=mAdd(mOf(date),1),s=st();if((s.opened||{})[Wm])return;const{L}=calc();
 S.loans.filter(l=>l.status==='active'&&(l.lastCharged||'')<Wm).forEach(l=>{const b=L[l.id].bal;if(b>.004){addTxn({type:'INT',mid:l.mid,ref:l.id,month:Wm,amt:b*s.rate,date,by:'system',note:'12% on balance '+K(b)});upd('loans',l,{lastCharged:Wm})}});
 s.opened={...(s.opened||{}),[Wm]:date}}
function closeWindow(date){const Mo=mOf(date),s=st();if((s.closed||{})[Mo])return;
 let c=calc();const defaulters=new Set();
 S.members.filter(m=>m.active!==false&&(m.joinMonth||'')<=Mo).forEach(mm=>{const m=c.M[mm.id],ps=m.savM[Mo]||0,pc=m.socM[Mo]||0;let a=Math.max(0,s.mand-ps),b=Math.max(0,s.social-pc);if(a+b<.005)return;
  defaulters.add(mm.id);addTxn({type:'DEF',mid:mm.id,month:Mo,amt:a+b,date,by:'system',note:'K'+(a+b).toFixed(2)+' of '+mName(Mo)+' contribution missing at close'});addTxn({type:'PEN',mid:mm.id,month:Mo,amt:s.penalty,date,by:'system',note:'Late or missed contribution'});
  let av=m.avail20;const x=Math.min(av,a);if(x>.004){addTxn({type:'SAV',mid:mm.id,month:Mo,amt:x,src:'share',date,by:'system',note:'Covered from 20% share'});av-=x}
  const y=Math.min(av,b);if(y>.004){addTxn({type:'SOC',mid:mm.id,month:Mo,amt:y,src:'share',date,by:'system',note:'Covered from 20% share'});av-=y}
  const z=Math.min(av,s.penalty);if(z>.004){addTxn({type:'PENP',mid:mm.id,month:Mo,amt:z,src:'share',date,by:'system',note:'Covered from 20% share'})}});
 c=calc();const I=c.G.charged[Mo]||0;
 if(I>.004){const elig={},grp=!S.loans.some(l=>(c.L[l.id].ch[Mo]||0)>0);S.loans.forEach(l=>{if((c.L[l.id].ch[Mo]||0)>0)elig[l.mid]=1});
  const p80=I*.8,p20=I*.2;
  const wts={};S.members.forEach(m=>{if((m.joinMonth||'')<=Mo&&m.active!==false){wts[m.id]=c.M[m.id].savings;if(grp)elig[m.id]=1}});
  const s80=split(p80,wts),s20=split(p20,elig),nb=Object.keys(elig).length;
  for(const id in s80)addTxn({type:'A80',mid:id,month:Mo,amt:s80[id],date,by:'system',note:'Share of '+mName(Mo)+' 80% pool '+K(p80)});
  for(const id in s20)addTxn({type:'A20',mid:id,month:Mo,amt:s20[id],date,by:'system',note:(grp?'No active loans: shared by all '+nb+' members':'1 of '+nb+' active borrowers')+', 20% pool '+K(p20)});}
 s.closed={...(s.closed||{}),[Mo]:date}}
// <<< END jobs
// >>> COPIED FROM index.html: export
/* Rows for the Excel export: plain numbers (2 decimals) and ISO dates, so they sort and total cleanly in Excel or Power BI. */
function exportSheets(){const c=calc(),s=st(),G=c.G,r2=n=>Math.round(((+n||0)+Number.EPSILON)*100)/100,byName=(a,b)=>a.name.localeCompare(b.name);
 const summary=S.members.slice().sort(byName).map(mm=>{const m=c.M[mm.id];return{'Member':mm.name,'Email':mm.email||'','Phone':mm.phone||'','Next of kin':((mm.kinName||'')+(mm.kinRel?' ('+mm.kinRel+')':'')+' '+(mm.kinPhone||'')).trim(),'Roles':(mm.roles||[]).join(', '),'Joined (month)':mm.joinMonth||'','Active':mm.active!==false?'Yes':'No',
  'Mandatory savings':r2(m.sav),'Extra savings':r2(m.xsav),'Total savings':r2(m.savings),'Social paid':r2(m.soc),'Loan principal':r2(m.prin),'Loan interest unpaid':r2(m.int),'Loan balance':r2(m.bal),
  'Contributions owed':r2(m.arrearsTotal),'Penalties owed':r2(m.penOwed),'Missed months':m.defCount,'80% share allocated':r2(m.al80),'80% share cash-backed':r2(m.rel80),'20% share allocated':r2(m.al20),'20% share cash-backed':r2(m.rel20),'20% share used for arrears':r2(m.used20),
  'Loan limit (2.5x savings, less owed)':r2(m.limit)}});
 const ledger=txnsSorted().map(t=>({'Date':t.date,'Member':t.mid?nm(t.mid):'Group','Entry':LBL[t.type]||t.type,'Type code':t.type,'For month':t.month||'','Amount':r2(t.amt),'Paid from':t.src==='share'?'20% share':'Cash','Loan ID':t.ref||'','Note':t.note||'','Recorded by':t.by==='system'?'Monthly update':nm(t.by),'Entry ID':t.id}));
 const loans=S.loans.slice().sort((a,b)=>(a.ts||0)-(b.ts||0)).map(l=>{const x=c.L[l.id]||{prin:0,int:0,bal:0};return{'Requested':l.date,'Member':nm(l.mid),'Amount':r2(l.amount),'Purpose':l.purpose||'','Status':stLbl[l.status]||l.status,'Approved by':(l.approvals||[]).map(nm).join(', '),'Declined reason':l.reason||'','Paid out':l.disbursedAt||'','Repaid':l.closedAt||'','Principal outstanding':r2(x.prin),'Interest unpaid':r2(x.int),'Balance':r2(x.bal),'Loan ID':l.id}});
 const intents=S.intents.slice().sort((a,b)=>(a.ts||0)-(b.ts||0)).map(i=>({'Sent':i.date,'Member':nm(i.mid),'Type':kindLbl[i.kind]||'Mixed','For month':i.month||'','Planned':r2(i.total),'Extra savings':r2(i.extra),'Status':i.status==='verified'?'Received':i.status==='cancelled'?'Cancelled':'Waiting for treasurer','Received':i.status==='verified'?r2(i.received):'','Confirmed by':i.verifiedBy?nm(i.verifiedBy):'','Confirmed on':i.verifiedAt||''}));
 const months=[...new Set(Object.keys(G.charged).concat(Object.keys(s.closed||{})))].sort().map(k=>({'Month':k,'Interest charged':r2(G.charged[k]),'Interest collected':r2(G.collected[k]),'Collected %':G.charged[k]?Math.round(G.ratio(k)*1000)/10:'','80% pool':r2(G.a80[k]),'20% pool':r2(G.a20[k]),'Members sharing 20%':(G.elig[k]||[]).length,'Defaults':(G.defs[k]||[]).length,'Window closed on':(s.closed||{})[k]||''}));
 const group=[['Records up to',s.date],['Lending pool available',r2(G.pool)],['Cash in the bank',r2(G.cash)],['Social fund',r2(G.soc)],['Total member savings',r2(G.savings)],['Loans outstanding: principal',r2(G.prin)],['Loans outstanding: unpaid interest',r2(G.int)],['Interest charged to date',r2(G.chargedTot)],['Interest collected to date',r2(G.collectedTot)],['Interest shares allocated',r2(G.allocTot)],['Interest shares cash-backed',r2(G.releasedTot)],['Members',S.members.length],['Monthly savings (K)',s.mand],['Monthly social (K)',s.social],['Interest a month',s.rate],['Loan cap (x savings)',s.cap],['Late penalty (K)',s.penalty],['Approvals needed',s.approvals],['Loans due by',s.deadline],['Exported on',todayStr()]].map(([a,b])=>({'Item':a,'Value':b}));
 return[['Members',summary],['Ledger',ledger],['Loans',loans],['Payment intentions',intents],['Monthly interest',months],['Group totals',group]]}
// <<< END export

// ===== Statements =====
function closedMonths(st) { return Object.keys(st.closed || {}).sort(); }
function latestClosedMonth(st) { var k = closedMonths(st); return k.length ? k[k.length - 1] : null; }

/** The records as they stood when month M's window closed, so a statement doesn't change if it's sent a few days late. */
function asOfClose(d, M) {
  var close = d.st.closed[M];
  var closed = {}, opened = {};
  Object.keys(d.st.closed || {}).forEach(function (k) { if (d.st.closed[k] <= close) closed[k] = d.st.closed[k]; });
  Object.keys(d.st.opened || {}).forEach(function (k) { if (d.st.opened[k] <= close) opened[k] = d.st.opened[k]; });
  var loans = d.loans.filter(function (l) { return l.date <= close; }).map(function (l) {
    var o = JSON.parse(JSON.stringify(l));
    if (o.disbursedAt && o.disbursedAt > close) { o.status = (o.approvals || []).length >= d.st.approvals ? 'approved' : 'pending'; delete o.disbursedAt; }
    if (o.closedAt && o.closedAt > close) { o.status = 'active'; delete o.closedAt; }
    return o;
  });
  var st = JSON.parse(JSON.stringify(d.st)); st.date = close; st.closed = closed; st.opened = opened;
  return { st: st, members: d.members, loans: loans, intents: d.intents.filter(function (i) { return i.date <= close; }), txns: d.txns.filter(function (t) { return t.date <= close; }) };
}

function statementsFor(data, M) {
  var snap = asOfClose(data, M);
  useData(snap);
  var c = calc(), s = st();
  var prevClose = (s.closed || {})[mAdd(M, -1)] || '0000-00-00', close = s.closed[M];
  return S.members.filter(function (mm) { return mm.active !== false && mm.email && (mm.joinMonth || '') <= M; }).map(function (mm) {
    return buildStatement(mm, c, s, M, prevClose, close);
  });
}

function row(label, value, strong) {
  return '<tr><td style="padding:6px 0;color:#4B5563;border-bottom:1px solid #E6DFCC">' + label + '</td><td style="padding:6px 0;text-align:right;white-space:nowrap;border-bottom:1px solid #E6DFCC;' + (strong ? 'font-weight:800;color:#064E3B' : '') + '">' + value + '</td></tr>';
}
function section(title, body) {
  return '<h3 style="font-size:16px;margin:22px 0 8px;color:#064E3B">' + title + '</h3>' + body;
}

function buildStatement(mm, c, s, M, prevClose, close) {
  var m = c.M[mm.id], G = c.G, due = s.mand + s.social;
  var paidM = Math.min(due, (m.savM[M] || 0) + (m.socM[M] || 0));
  var missed = m.defs[M];
  var blocked = m.overCap ? 'blocked: your loan balance is above ' + s.cap + 'x your savings'
    : m.owed > 0.004 ? 'blocked until you clear the ' + K(m.owed) + ' you owe the group'
    : m.savings <= 0 ? 'none yet: the limit is based on your savings' : '';
  var canBorrow = blocked ? 0 : Math.min(m.limit, Math.max(0, G.pool));
  var entries = txnsSorted().filter(function (t) { return t.mid === mm.id && t.date > prevClose && t.date <= close; });
  var myLoans = S.loans.filter(function (l) { return l.mid === mm.id && (l.status === 'active' || l.status === 'approved' || l.status === 'pending'); });
  var next = mAdd(M, 1), opens = M + '-22', closes = next + '-05';
  var first = (mm.name || '').split(' ')[0];

  var h = '';
  h += '<div style="background:#F8F5EB;padding:24px 12px;font-family:Manrope,Segoe UI,Arial,sans-serif;color:#1F2937">';
  h += '<div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #E6DFCC">';
  h += '<div style="background:#064E3B;color:#F8F5EB;padding:20px 24px"><div style="font-size:20px;font-weight:800">Wealth Builders Circle</div><div style="color:#D4AF37;font-size:13px;font-weight:600">Building Wealth. Together.</div></div>';
  h += '<div style="padding:22px 24px">';
  h += '<p style="margin:0 0 4px">Hello ' + esc(first) + ',</p><p style="margin:0 0 16px;color:#4B5563">Here is your statement for <b>' + mName(M) + '</b>, as at ' + dName(close) + ' when the payment window closed.</p>';
  h += '<div style="background:#D4AF37;border-radius:10px;padding:16px 18px;margin-bottom:8px"><div style="font-size:13px;font-weight:700">You can request a loan of up to</div><div style="font-size:30px;font-weight:800">' + K(canBorrow) + '</div>'
    + '<div style="font-size:12px">' + (blocked ? 'Loans ' + blocked + '.' : 'Savings ' + K(m.savings) + ' x ' + s.cap + ', minus ' + K(m.bal) + ' owed. Subject to cash in the lending pool.') + '</div></div>';

  h += section('This month', '<table style="width:100%;border-collapse:collapse;font-size:14px">'
    + row(mName(M) + ' contribution (K' + s.mand + ' savings + K' + s.social + ' social)', K(paidM) + ' of ' + K(due))
    + (missed ? row('<span style="color:#B3261E">Missed at close (default)</span>', '<span style="color:#B3261E">' + K(missed) + '</span>') : '')
    + row('80% interest share for ' + mName(M), K(m.a80[M] || 0))
    + row('20% interest share for ' + mName(M), K(m.a20[M] || 0))
    + '</table>');

  h += section('Your balances', '<table style="width:100%;border-collapse:collapse;font-size:14px">'
    + row('Total savings', K(m.savings), true)
    + row('&nbsp;&nbsp;Mandatory savings', K(m.sav))
    + row('&nbsp;&nbsp;Extra savings', K(m.xsav))
    + row('Social contributions paid', K(m.soc))
    + row('Loan balance', K(m.bal), m.bal > 0)
    + (m.bal > 0 ? row('&nbsp;&nbsp;Principal', K(m.prin)) + row('&nbsp;&nbsp;Unpaid interest', K(m.int)) : '')
    + row('Contributions owed', K(m.arrearsTotal))
    + row('Penalties owed', K(m.penOwed))
    + row('Missed months so far', String(m.defCount))
    + '</table>');

  h += section('Your share of interest (whole cycle)', '<table style="width:100%;border-collapse:collapse;font-size:14px">'
    + row('80% savings share: allocated', K(m.al80)) + row('&nbsp;&nbsp;backed by collected cash', K(m.rel80))
    + row('20% borrower share: allocated', K(m.al20)) + row('&nbsp;&nbsp;backed by collected cash', K(m.rel20))
    + (m.used20 ? row('&nbsp;&nbsp;used to cover missed contributions or penalties', K(m.used20)) : '')
    + '</table><p style="font-size:12px;color:#4B5563;margin:6px 0 0">Shares stay provisional until borrowers\' interest is collected, and are paid out at the end of the cycle.</p>');

  if (myLoans.length) {
    h += section('Your loans', '<table style="width:100%;border-collapse:collapse;font-size:14px">' + myLoans.map(function (l) {
      var x = c.L[l.id] || { bal: 0, prin: 0, int: 0 };
      return row(K(l.amount) + (l.purpose ? ' for ' + esc(l.purpose) : '') + ' &middot; ' + (stLbl[l.status] || l.status),
        l.status === 'active' ? K(x.bal) + ' owed' : '&nbsp;');
    }).join('') + '</table><p style="font-size:12px;color:#4B5563;margin:6px 0 0">Interest is ' + Math.round(s.rate * 100) + '% a month on the balance, charged on the 22nd. All loans are due by ' + dName(s.deadline) + '.</p>');
  }

  h += section('Entries this period', entries.length ? '<table style="width:100%;border-collapse:collapse;font-size:13px">' + entries.map(function (t) {
    return '<tr><td style="padding:5px 8px 5px 0;white-space:nowrap;color:#4B5563;border-bottom:1px solid #E6DFCC;vertical-align:top">' + dName(t.date) + '</td><td style="padding:5px 0;border-bottom:1px solid #E6DFCC">' + (LBL[t.type] || t.type) + (t.month ? ' &middot; ' + mName(t.month) : '') + (t.src === 'share' ? ' &middot; from 20% share' : '') + '</td><td style="padding:5px 0;text-align:right;white-space:nowrap;border-bottom:1px solid #E6DFCC;vertical-align:top">' + K(t.amt) + '</td></tr>';
  }).join('') + '</table>' : '<p style="color:#4B5563;margin:0">No entries this period.</p>');

  h += section('Next payment window', '<p style="margin:0">Opens <b>' + dName(opens) + '</b> and closes <b>' + dName(closes) + '</b>, for ' + mName(next) + ' contributions: ' + K(due) + (m.owed > 0.004 ? ', plus ' + K(m.owed) + ' you still owe' : '') + '.</p>');

  h += '<p style="margin:24px 0 8px"><a href="' + CONFIG.APP_URL + '" style="background:#064E3B;color:#F8F5EB;text-decoration:none;font-weight:700;padding:12px 18px;border-radius:8px;display:inline-block">Open the app</a></p>';
  h += '<p style="font-size:12px;color:#4B5563;margin:16px 0 0">If anything here looks wrong, ' + (CONFIG.REPLY_TO ? 'reply to this email' : 'contact the treasurer') + '. This statement was created automatically from the group\'s records.</p>';
  h += '</div></div></div>';

  var t = 'Wealth Builders Circle: your statement for ' + mName(M) + ' (as at ' + dName(close) + ')\n\n'
    + 'You can request a loan of up to ' + K(canBorrow) + (blocked ? ' (loans ' + blocked + ')' : '') + '\n\n'
    + 'This month: contribution ' + K(paidM) + ' of ' + K(due) + (missed ? '; missed ' + K(missed) + ' (default)' : '') + '\n'
    + 'Interest shares for ' + mName(M) + ': 80% ' + K(m.a80[M] || 0) + ', 20% ' + K(m.a20[M] || 0) + '\n\n'
    + 'Total savings ' + K(m.savings) + ' (mandatory ' + K(m.sav) + ', extra ' + K(m.xsav) + ')\n'
    + 'Social paid ' + K(m.soc) + '\nLoan balance ' + K(m.bal) + ' (principal ' + K(m.prin) + ', interest ' + K(m.int) + ')\n'
    + 'Owed to the group: contributions ' + K(m.arrearsTotal) + ', penalties ' + K(m.penOwed) + '\n\n'
    + 'Entries this period:\n' + (entries.length ? entries.map(function (x) { return '  ' + x.date + '  ' + (LBL[x.type] || x.type) + '  ' + K(x.amt); }).join('\n') : '  none') + '\n\n'
    + 'Next window: ' + dName(opens) + ' to ' + dName(closes) + ' for ' + mName(next) + '.\n' + CONFIG.APP_URL + '\n';
  return { email: String(mm.email).toLowerCase(), name: mm.name, subject: 'Your Wealth Builders Circle statement: ' + mName(M), html: h, text: t };
}

// ===== Backups =====
function toCsv(rows) {
  if (!rows.length) return 'No records yet\n';
  var keys = Object.keys(rows[0]);
  var q = function (v) {
    if (v == null) return '';
    // Text that starts like a formula (= + - @, tab, CR) gets a leading apostrophe, so Excel shows it instead of running it.
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) v = "'" + v;
    v = String(v);
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  };
  return '\ufeff' + [keys.map(q).join(',')].concat(rows.map(function (r) { return keys.map(function (k) { return q(r[k]); }).join(','); })).join('\r\n') + '\r\n';
}
function backupRecipients() {
  var to = S.members.filter(function (m) { return m.active !== false && m.email && (m.roles || []).indexOf('treasurer') >= 0; }).map(function (m) { return String(m.email).toLowerCase(); });
  CONFIG.BACKUP_ALSO_TO.forEach(function (e) { e = String(e).toLowerCase(); if (to.indexOf(e) < 0) to.push(e); });
  return to;
}
function sendBackup(data, reason, toOverride) {
  useData(data);
  var to = toOverride || backupRecipients();
  if (!to.length) { Logger.log('No treasurer with an email, and BACKUP_ALSO_TO is empty: backup not sent.'); return; }
  var day = today(), c = calc(), G = c.G;
  var files = exportSheets().map(function (pair) {
    return Utilities.newBlob(toCsv(pair[1]), 'text/csv', pair[0].replace(/ /g, '-').toLowerCase() + '.csv');
  });
  files.push(Utilities.newBlob(JSON.stringify({ group: 'Wealth Builders Circle', exportedAt: new Date().toISOString(), state: data.st, members: data.members, loans: data.loans, intentions: data.intents, txns: data.txns }, null, 1), 'application/json', 'full-backup.json'));
  var zip = Utilities.zip(files, 'wbc-backup-' + day + '.zip');
  var html = '<div style="font-family:Segoe UI,Arial,sans-serif;color:#1F2937;max-width:600px">'
    + '<h2 style="color:#064E3B;margin:0 0 6px">Wealth Builders Circle data backup</h2>'
    + '<p style="margin:0 0 12px;color:#4B5563">' + esc(reason.charAt(0).toUpperCase() + reason.slice(1)) + '. Records up to ' + dName(data.st.date) + '.</p>'
    + '<table style="border-collapse:collapse;font-size:14px">'
    + [['Members', String(S.members.length)], ['Lending pool available', K(G.pool)], ['Cash in the bank', K(G.cash)], ['Social fund', K(G.soc)], ['Total member savings', K(G.savings)], ['Loans outstanding', K(G.prin + G.int)], ['Ledger entries', String(S.txns.length)]]
      .map(function (r) { return '<tr><td style="padding:4px 18px 4px 0;color:#4B5563">' + r[0] + '</td><td style="padding:4px 0;text-align:right;font-weight:700">' + r[1] + '</td></tr>'; }).join('')
    + '</table><p style="font-size:13px;margin:14px 0 0">Attached: the records as CSV files (open in Excel), and <b>full-backup.json</b>, an exact copy of every record that can rebuild the app\'s data. <b>Keep this email.</b></p>'
    + '<p style="font-size:12px;color:#4B5563">Cash in the bank should match the Zanaco balance. If it doesn\'t, raise it at the next meeting.</p></div>';
  var text = 'Wealth Builders Circle data backup (' + reason + '). Records up to ' + data.st.date + '.\nCash in the bank: ' + K(G.cash) + ', lending pool: ' + K(G.pool) + ', social fund: ' + K(G.soc) + '.\nAttached: CSV files and full-backup.json. Keep this email.';
  to.forEach(function (addr) { send(addr, 'WBC data backup: records up to ' + dName(data.st.date), html, text, [zip]); });
}

// ===== Sending =====
function send(to, subject, html, text, attachments) {
  var opts = { to: to, subject: subject, htmlBody: html, body: text, name: CONFIG.SENDER_NAME };
  if (CONFIG.REPLY_TO) opts.replyTo = CONFIG.REPLY_TO;
  if (attachments) opts.attachments = attachments;
  MailApp.sendEmail(opts);
}
