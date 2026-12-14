/* Nemry Family Secret Santa: the website.
   It holds no secrets. Everything it shows comes from the database's get_state() call,
   which returns only what the signed-in player is allowed to see. */
(function () {
"use strict";
var CFG = window.SS_CONFIG || {};
var PRIZE = "$250 gift card", BUYIN = "$28", TZ = "America/Chicago";
var SITE = location.origin + location.pathname;
var sb = null, session = null, S = null, lastJson = "", skew = 0, pending = false, lastKey = "", lastRefresh = 0;
var ui = { authView: "signin", authEmail: "", recovery: false, tab: "home", step: 1,
           draft: { pw: "", pw2: "", read: false, list: ["", "", ""], sub: ["", "", ""] },
           err: "", msg: "", addErr: "", link: null, editPref: false, pf: {}, mode: "open", kick: "no", editList: false, g: {}, opened: {}, busy: false, loadErr: "" };

function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
function $(id) { return document.getElementById(id); }
function P(id) { var a = (S && S.players) || []; for (var i = 0; i < a.length; i++) if (a[i].id === id) return a[i]; return null; }
function first(n) { return String(n || "").split(" ")[0]; }
function nowMs() { return Date.now() + skew; }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

/* ---------- Central Time ---------- */
function tzOff(ms) { var o = {}; new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(ms)).forEach(function (x) { o[x.type] = +x.value; }); return Date.UTC(o.year, o.month - 1, o.day, o.hour % 24, o.minute, o.second) - Math.floor(ms / 1000) * 1000; }
function centralToMs(str) { var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(str || ""); if (!m) return NaN; var g = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]); return g - tzOff(g - tzOff(g)); }
function msToCentralInput(ms) { var d = new Date(ms + tzOff(ms)); function z(n) { return (n < 10 ? "0" : "") + n; } return d.getUTCFullYear() + "-" + z(d.getUTCMonth() + 1) + "-" + z(d.getUTCDate()) + "T" + z(d.getUTCHours()) + ":" + z(d.getUTCMinutes()); }
function fmtShort(t) { return new Date(t).toLocaleString("en-US", { timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); }
function fmt(t) { return new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " Central"; }
function unlockMs() { return S ? Date.parse(S.game.unlock_at) : NaN; }
function guessEndMs() { return S ? Date.parse(S.game.guess_end) : NaN; }
function cdParts() { var d = Math.max(0, unlockMs() - nowMs()), s = Math.floor(d / 1000); return { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600), m: Math.floor(s % 3600 / 60), s: s % 60 }; }
function cdHtml() { var p = cdParts(), L = [["d", "Days"], ["h", "Hours"], ["m", "Minutes"], ["s", "Seconds"]]; return '<div class="cd" role="timer" aria-label="Time until the lists unlock">' + L.map(function (x) { return '<div class="cdt"><b data-u="' + x[0] + '">' + (p[x[0]] < 10 ? "0" : "") + p[x[0]] + '</b><span>' + x[1] + '</span></div>'; }).join("") + '</div>'; }
function cdTick() { var els = document.querySelectorAll("[data-u]"); if (!els.length) return; var p = cdParts(); els.forEach(function (e) { var v = p[e.dataset.u]; e.textContent = (v < 10 ? "0" : "") + v; }); }

/* ---------- talking to the database ---------- */
function friendly(m) {
  m = String(m || "Something went wrong. Please try again.");
  if (/Database error saving new user|not on the Secret Santa player list/i.test(m)) return "That email is not on the player list.";
  if (/Invalid login credentials/i.test(m)) return "That email and password do not match.";
  if (/expired|invalid.*(link|token)|otp/i.test(m)) return "That link has expired or was already used. Enter your email to get a new one.";
  if (/Email not confirmed/i.test(m)) return "Open the link in your invitation email first.";
  if (/only request this after|rate limit|too many/i.test(m)) return "Too many emails in a short time. Wait a minute and try again.";
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Could not reach the server. Check your connection and try again.";
  if (/different from the old password/i.test(m)) return "Choose a password you have not used here before.";
  return m;
}
async function rpc(name, args) { var r = await sb.rpc(name, args || {}); if (r.error) throw new Error(friendly(r.error.message)); return r.data; }
async function refresh() {
  if (!session) return;
  lastRefresh = Date.now();
  try {
    var st = await rpc("get_state");
    skew = Date.parse(st.game.now) - Date.now();
    var j = JSON.stringify(Object.assign({}, st, { game: Object.assign({}, st.game, { now: 0 }) }));
    S = st; ui.loadErr = "";
    if (j !== lastJson) { lastJson = j; if (typing()) pending = true; else render(); }
  } catch (e) { ui.loadErr = e.message; if (!S) render(); }
}
function typing() { var a = document.activeElement; return !!(a && $("panel").contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)); }

/* Sends the right kind of link for this address: invitation, a fresh invitation, or a password reset. */
async function sendLink(email) {
  var kind = await rpc("link_kind", { p_email: email }), r = null;
  if (kind === "invite") r = await sb.auth.signInWithOtp({ email: email, options: { shouldCreateUser: true, emailRedirectTo: SITE } });
  else if (kind === "resend") r = await sb.auth.resend({ type: "signup", email: email, options: { emailRedirectTo: SITE } });
  else if (kind === "reset") r = await sb.auth.resetPasswordForEmail(email, { redirectTo: SITE });
  if (r && r.error) throw new Error(friendly(r.error.message));
  return kind;
}
async function sendReady(email) {
  var r = await sb.auth.signInWithOtp({ email: email, options: { shouldCreateUser: false, emailRedirectTo: SITE } });
  if (r.error) throw new Error(friendly(r.error.message));
}
/* Emails a group one at a time and shows progress. kind: "invite" or "ready". */
async function mailRun(title, people, kind) {
  var rows = people.map(function (p) { return { name: p.name, email: p.email, status: "Waiting" }; });
  function draw(done) {
    modal('<h3>' + esc(title) + '</h3><ul class="mailrows">' + rows.map(function (r) { return '<li><span>' + esc(r.name) + '</span><span>' + esc(r.status) + '</span></li>'; }).join("") + '</ul>'
      + (done ? '<p class="lead">Anything marked "Failed" can be sent again from the Players table.</p><p style="margin-top:14px"><button class="btn" data-act="closeModal">Close</button></p>' : '<p class="lead">Keep this window open until every email is sent.</p>'));
  }
  for (var i = 0; i < rows.length; i++) {
    rows[i].status = "Sending…"; draw(false);
    try {
      if (kind === "ready") { await sendReady(rows[i].email); rows[i].status = "Sent"; }
      else { var k = await sendLink(rows[i].email); rows[i].status = k === "none" ? "Skipped" : "Sent"; }
    } catch (e) { rows[i].status = "Failed: " + e.message; }
    draw(false);
    if (i < rows.length - 1) await sleep(CFG.mailGapMs == null ? 1500 : CFG.mailGapMs);
  }
  draw(true);
}

/* ---------- shared pieces ---------- */
function rulesHtml() {
  var when = S ? esc(fmt(unlockMs())) : "30 minutes before the exchange";
  return '<p class="lead">Buy three gifts, keep three secrets, and score points for knowing your people.</p>'
  + '<h3>The Gifts</h3><ul class="rules">'
  + '<li>You buy for three people: one <b>main</b> ($100) and two <b>subs</b> ($25 each).</li>'
  + '<li>You shop without seeing their lists. Buy what you think they would love.</li>'
  + '<li>Sizes and color preferences are on the <b>Sizes &amp; Colors</b> tab. Add yours so your Santas get it right.</li>'
  + '<li>Put a gift receipt with every gift.</li>'
  + '<li>Tell no one who you drew.</li></ul>'
  + '<h3>Your Two Lists</h3><ul class="rules">'
  + '<li><b>Main list:</b> rank the three gifts you would most like, around $100. Order matters.</li>'
  + '<li><b>Sub list:</b> three smaller ideas, around $25 each. Any order.</li>'
  + '<li>Be specific. Both lists stay hidden from everyone until ' + when + '.</li>'
  + '<li>You can edit your lists until Dec 23, 11:59 PM Central. After that they are locked.</li></ul>'
  + '<h3>How You Score</h3><div class="scroll"><table style="max-width:520px"><thead><tr><th>What you did</th><th style="text-align:right">Points</th></tr></thead><tbody>'
  + '<tr><td>Your main gift is #1 on their main list</td><td class="num">5</td></tr>'
  + '<tr><td>Your main gift is #2 on their main list</td><td class="num">3</td></tr>'
  + '<tr><td>Your main gift is #3 on their main list</td><td class="num">1</td></tr>'
  + '<tr><td>A sub gift is anywhere on their sub list</td><td class="num">1</td></tr>'
  + '<tr><td>Each list you match to its writer</td><td class="num">1</td></tr></tbody></table></div>'
  + '<p>The group votes on close calls. The giver sits out and the recipient breaks a tie.</p>'
  + '<h3>Whose List Is It?</h3><ul class="rules">'
  + '<li>The lists unlock with the names hidden. Match each list to the person who wrote it.</li>'
  + '<li>Lock in your guesses before the first gift is opened.</li></ul>'
  + '<h3>The Jackpot</h3><ul class="rules">'
  + '<li>Most points wins a ' + PRIZE + '. The buy-in is ' + BUYIN + ' each.</li>'
  + '<li>In a tie, whoever matched their main person\'s #1 wins. Otherwise the prize is split.</li></ul>';
}
function both(q) {
  return '<p class="lt">Main list &middot; about $100</p><ol>' + q.main.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("") + '</ol>'
       + '<p class="lt">Sub list &middot; about $25 each</p><ul>' + q.sub.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join("") + '</ul>';
}
function listForm(d, idp) {
  var lab = ["Your #1 (worth 5 points to your main Santa)", "Your #2 (worth 3 points)", "Your #3 (worth 1 point)"], h = "", i;
  h += '<div class="note-box"><b>Be as specific as you can.</b> &ldquo;Socks&rdquo; is too general. &ldquo;Pokemon socks&rdquo; gives your Santa a fair shot at the points.</div>';
  h += '<h3>Main List: Your Top Three</h3><p class="lead">Gifts around $100, for your main Santa. Rank them, because the order sets the score.</p>';
  for (i = 0; i < 3; i++) h += '<div class="rank"><div class="n">' + (i + 1) + '</div><input class="inp" id="' + idp + i + '" data-list="' + i + '" maxlength="80" aria-label="Main list: ' + lab[i] + '" placeholder="' + ["Most wanted gift", "Second choice", "Third choice"][i] + '" value="' + esc(d.list[i]) + '"><small>' + lab[i] + '</small></div>';
  h += '<h3>Sub List: Three Small Gifts</h3><p class="lead">Gifts around $25, for your two sub Santas. Any order. A sub gift that matches any of these scores 1 point.</p>';
  for (i = 0; i < 3; i++) h += '<div class="rank"><div class="n" aria-hidden="true">&bull;</div><input class="inp" id="' + idp + 's' + i + '" data-sub="' + i + '" maxlength="80" aria-label="Sub list gift ' + (i + 1) + '" placeholder="A gift around $25" value="' + esc(d.sub[i]) + '"></div>';
  return h;
}
function errHtml() { return (ui.err ? '<p class="err" role="alert">' + esc(ui.err) + '</p>' : '') + (ui.msg ? '<p class="ok-msg" role="status">' + esc(ui.msg) + '</p>' : ''); }
function pwFields() {
  return '<div class="field"><label for="regPw">Password (8 characters or more)</label><input id="regPw" type="password" autocomplete="new-password" data-draft="pw" value="' + esc(ui.draft.pw) + '"></div>'
       + '<div class="field"><label for="regPw2">Confirm password</label><input id="regPw2" type="password" autocomplete="new-password" data-draft="pw2" value="' + esc(ui.draft.pw2) + '"></div>';
}
function pwErr() { if (ui.draft.pw.length < 8) return "Use a password with at least 8 characters."; if (ui.draft.pw !== ui.draft.pw2) return "The two passwords do not match."; return ""; }

/* ---------- sizes and colors ---------- */
var PREF_KEYS = ["shirt", "pants", "shoe", "c_shirts", "c_socks", "c_pants", "c_accessories", "avoid"];
var PREF_COLORS = [["c_shirts", "T-shirts"], ["c_socks", "Socks"], ["c_pants", "Pants"], ["c_accessories", "Accessories"]];
function prefOf(id) { var a = (S && S.prefs) || []; for (var i = 0; i < a.length; i++) if (a[i].player_id === id) return a[i]; return null; }
function hasPref(f) { return !!f && PREF_KEYS.some(function (k) { return !!f[k]; }); }
/* Turns "navy, forest green, no yellow" into tidy chips, with a color dot when the word is a color the browser knows. */
function colorChips(text) {
  return String(text || "").split(/\s*(?:,|;|\/|\band\b)\s*/i).map(function (t) { return t.trim(); }).filter(Boolean).slice(0, 8).map(function (t) {
    var neg = /^(no|not|never|avoid|anything but)\s+/i.test(t), css = t.replace(/^(no|not|never|avoid|anything but)\s+/i, "").toLowerCase().replace(/[^a-z]/g, "");
    var known = css.length > 2 && ["inherit", "initial", "unset", "revert", "transparent", "currentcolor"].indexOf(css) < 0 && window.CSS && CSS.supports && CSS.supports("color", css);
    return '<span class="chip' + (neg ? " neg" : "") + '">' + (known ? '<i style="background:' + css + '"></i>' : '') + esc(t) + '</span>';
  }).join("");
}
function prefMini(id) {
  var f = prefOf(id); if (!hasPref(f)) return '<span class="lead">No sizes added yet</span>';
  var b = []; if (f.shirt) b.push("T-shirt " + esc(f.shirt)); if (f.pants) b.push("Pants " + esc(f.pants)); if (f.shoe) b.push("Shoe " + esc(f.shoe));
  return (b.length ? b.join(" &middot; ") : "Colors added") + '<br><span class="lead">More on the Sizes &amp; Colors tab</span>';
}
function prefBanner(me) {
  if (hasPref(prefOf(me.id)) || S.prefs_locked) return "";
  return '<div class="note-box" style="margin-top:22px"><b>Add your sizes and colors.</b> Your Santas can check them before they shop, so nothing has to go back.<br><button class="btn small" data-act="goPrefs" style="margin-top:10px">Add my sizes</button></div>';
}
function prefForm() {
  var f = ui.pf, h = '<div class="row" style="align-items:start">'
    + '<div class="field"><label for="pfShirt">T-shirt size</label><select id="pfShirt" data-pref="shirt"><option value="">Choose a size</option>' + ["XS", "S", "M", "L", "XL", "XXL"].map(function (z) { return '<option' + (f.shirt === z ? " selected" : "") + '>' + z + '</option>'; }).join("") + '</select></div>'
    + '<div class="field"><label for="pfPants">Pant size</label><input id="pfPants" data-pref="pants" maxlength="12" inputmode="text" placeholder="32 or 32x30" value="' + esc(f.pants || "") + '"></div>'
    + '<div class="field"><label for="pfShoe">Shoe size</label><input id="pfShoe" data-pref="shoe" maxlength="12" placeholder="10.5" value="' + esc(f.shoe || "") + '"></div></div>'
    + '<h3>Colors You Like</h3><p class="lead">One short line each, such as &ldquo;navy, forest green, no yellow&rdquo;.</p>';
  PREF_COLORS.forEach(function (c) { h += '<div class="field"><label for="pf_' + c[0] + '">' + c[1] + '</label><input id="pf_' + c[0] + '" data-pref="' + c[0] + '" maxlength="60" value="' + esc(f[c[0]] || "") + '"></div>'; });
  h += '<div class="field"><label for="pfAvoid">Please avoid</label><input id="pfAvoid" data-pref="avoid" maxlength="120" placeholder="Wool, scented products, anything you cannot use" value="' + esc(f.avoid || "") + '"></div>';
  return h + errHtml() + '<p><button class="btn" data-act="savePref">Save my sizes</button> <button class="btn ghost" data-act="cancelPref">Cancel</button></p>';
}
function viewPrefs(me) {
  var mine = prefOf(me.id), h = '<h2>Sizes &amp; Colors</h2><p>A cheat sheet for Santas: sizes and colors only. Gift ideas stay secret on your lists.</p>';
  if (ui.editPref) return h + '<h3>My Sizes</h3><p class="lead">Every field is optional. You can change these until Dec 23, 11:59 PM Central.</p>' + prefForm();
  if (S.prefs_locked) h += '<p><span class="pill red">Locked</span> Sizes and colors could be edited until Dec 23, 11:59 PM Central.</p>' + (!mine ? '<p><button class="btn ghost small" data-act="goPrefs">Add mine anyway</button></p>' : '');
  else h += hasPref(mine) ? '<p><span class="pill ok">Yours are in</span> &nbsp;<button class="btn ghost small" data-act="goPrefs">Edit my sizes</button></p>' : '<div class="note-box"><b>You have not added yours yet.</b> It takes a minute.<br><button class="btn small" data-act="goPrefs" style="margin-top:10px">Add my sizes</button></div>';
  h += errHtml() + '<div class="xmas"><div class="lights" aria-hidden="true"></div><table class="xt"><colgroup><col style="width:18%"><col style="width:10%"><col style="width:11%"><col style="width:9%"><col style="width:35%"><col style="width:17%"></colgroup><thead><tr><th>Name</th><th class="ctr">T-Shirt</th><th class="ctr">Pants</th><th class="ctr">Shoe</th><th>Favorite Colors</th><th>Please Avoid</th></tr></thead><tbody>';
  S.players.forEach(function (p) {
    var f = prefOf(p.id), nm = '<td class="nm">' + esc(p.name) + (p.id === me.id ? ' <span class="pill wait">you</span>' : '') + '</td>';
    if (!hasPref(f)) { h += '<tr>' + nm + '<td colspan="5" class="lead">Not filled in yet</td></tr>'; return; }
    var cols = PREF_COLORS.filter(function (c) { return f[c[0]]; }).map(function (c) { return '<div class="cg"><span class="cgl">' + c[1] + '</span><span class="chips">' + colorChips(f[c[0]]) + '</span></div>'; }).join("");
    h += '<tr>' + nm
      + '<td class="ctr" data-l="T-shirt">' + (f.shirt ? '<span class="orn">' + esc(f.shirt) + '</span>' : '<span class="lead">&ndash;</span>') + '</td>'
      + '<td class="ctr" data-l="Pants"><span class="sz">' + (f.pants ? esc(f.pants) : '<span class="lead">&ndash;</span>') + '</span></td>'
      + '<td class="ctr" data-l="Shoe"><span class="sz">' + (f.shoe ? esc(f.shoe) : '<span class="lead">&ndash;</span>') + '</span></td>'
      + '<td data-l="Favorite colors">' + (cols || '<span class="lead">&ndash;</span>') + '</td>'
      + '<td class="av" data-l="Please avoid">' + (f.avoid ? esc(f.avoid) : '<span class="lead">&ndash;</span>') + '</td></tr>';
  });
  return h + '</tbody></table></div>';
}

/* ---------- signed-out screens ---------- */
function viewAuth() {
  if (ui.authView === "link") {
    return '<h2>Get a Link by Email</h2><p>Enter your email. If it is on the player list, you will get a link to register or to reset your password.</p>'
      + '<div class="field"><label for="authEmail">Email</label><input id="authEmail" type="email" autocomplete="email" data-auth="email" value="' + esc(ui.authEmail) + '"></div>'
      + errHtml()
      + '<p style="margin-top:14px"><button class="btn" data-act="emailLink">Email me a link</button> <button class="btn ghost" data-act="authSignin">Back to sign in</button></p>';
  }
  return '<h2>Sign In</h2><p class="lead">Your username is the email address your invitation was sent to.</p>'
    + '<div class="field"><label for="authEmail">Email</label><input id="authEmail" type="email" autocomplete="username" data-auth="email" value="' + esc(ui.authEmail) + '"></div>'
    + '<div class="field"><label for="authPw">Password</label><input id="authPw" type="password" autocomplete="current-password"></div>'
    + errHtml()
    + '<p style="margin-top:14px"><button class="btn" data-act="signIn">Sign in</button></p>'
    + '<p><button class="linkbtn" data-act="authLink">Forgot password, or first time here?</button></p>';
}
function viewNewPassword() {
  return '<h2>Choose a New Password</h2><p class="lead">Pick a new password for ' + esc(session.user.email) + '.</p>' + pwFields() + errHtml()
    + '<p style="margin-top:14px"><button class="btn" data-act="savePassword">Save password</button></p>';
}

/* ---------- signed-in screens ---------- */
function viewRegister(me) {
  var s = ui.step, h = '<h2>Welcome, ' + esc(first(me.name)) + '</h2><p class="lead">Three quick steps and you are in the draw.</p>'
    + '<div class="steps"><span class="' + (s === 1 ? "on" : "") + '">1 &middot; Account</span><span class="' + (s === 2 ? "on" : "") + '">2 &middot; Rules</span><span class="' + (s === 3 ? "on" : "") + '">3 &middot; Your Lists</span></div>';
  if (s === 1) {
    h += '<div class="field"><label for="regUser">Username</label><input id="regUser" value="' + esc(me.email) + '" readonly></div>'
      + (hasPw() ? '<p><span class="pill ok">Password set</span> You can change it later with "Forgot password".</p>' : pwFields());
  } else if (s === 2) {
    h += rulesHtml() + '<p><label><input type="checkbox" id="regRead" data-draft="read"' + (ui.draft.read ? " checked" : "") + '> I have read the rules.</label></p>';
  } else {
    h += '<p>Fill in two lists: your top three for your main Santa, and three smaller ideas for your sub Santas. You can change them until Dec 23, 11:59 PM Central.</p>' + listForm(ui.draft, "regL");
  }
  h += errHtml();
  h += '<p style="margin-top:18px">' + (s > 1 ? '<button class="btn ghost" data-act="regBack">Back</button> ' : '') + '<button class="btn" data-act="regNext">' + (s === 3 ? "Finish and join the exchange" : "Continue") + '</button></p>';
  return h;
}
function hasPw() { return !!(session && session.user && session.user.user_metadata && session.user.user_metadata.pw_set); }
function homeCd() { if (S.game.lists_open) return '<p style="margin-top:18px"><span class="pill ok">Lists are open</span> See the Lists tab.</p>'; return '<h3 style="text-align:center;margin-top:26px">Lists unlock in</h3>' + cdHtml(); }
function viewHome(me) {
  if (!S.game.drawn || !me.in_draw) {
    var late = S.game.drawn, left = S.players.filter(function (p) { return !p.registered; }).length;
    return '<h2>You Are In, ' + esc(first(me.name)) + '</h2><p>' + (late ? 'The draw has already run, so the organizer will redraw everyone to include you. You will get an email when your matches are ready.' : 'Your three Secret Santa assignments will appear here after the organizer runs the draw. You will get an email when they are ready.') + '</p>'
      + '<p>' + (late ? '<span class="pill wait">Waiting for the redraw</span>' : '<span class="pill wait">Waiting for the draw</span>') + ' &nbsp;' + (left ? left + " of " + S.players.length + " players still need to register." : "Everyone is registered.") + '</p>'
      + '<p class="lead">Start thinking: $100 for your main person, $25 each for two more, gift receipts on everything.</p>' + prefBanner(me) + homeCd();
  }
  var h = '<h2>Your Secret Santas</h2><p>Tap each gift to unwrap it. Check that nobody is looking over your shoulder first. The gifts wrap themselves again when you leave this tab.</p><div class="tags">';
  S.my_matches.forEach(function (m, i) {
    var isMain = m.kind === "main", role = isMain ? "Main Secret Santa" : "Sub Secret Santa", open = !!ui.opened[i], who = P(m.recipient_id);
    h += '<div class="tag ' + (isMain ? "main" : "") + (open ? " open" : "") + '"><div class="role">' + role + '</div><div class="who">' + (open && who ? esc(who.name) : "&nbsp;") + '</div><div class="bud">Budget ' + (isMain ? "$100" : "$25") + ' &middot; gift receipt required</div><div class="pf">' + (open && who ? prefMini(who.id) : "") + '</div>'
      + '<button class="wrapb" data-act="unwrap" data-i="' + i + '" aria-label="Unwrap your ' + role + '"' + (open ? ' tabindex="-1" aria-hidden="true"' : '') + '><span>Tap to unwrap</span></button></div>';
  });
  return h + '</div><p class="lead" style="margin-top:18px">You will not see their lists before the exchange, so buy what you think they would love. Their sizes and colors appear once you unwrap them.</p>' + prefBanner(me) + homeCd();
}
function viewMyList(me) {
  var locked = !!S.game.lists_locked, L = S.my_lists || { main: [], sub: [] }, h = '<h2>My Lists</h2>';
  if (locked || !ui.editList) {
    h += both(L);
    h += locked ? '<p><span class="pill red">Locked</span> Lists could be edited until Dec 23, 11:59 PM Central.</p>' : '<p><button class="btn ghost" data-act="editList">Edit my lists</button></p><p class="lead">You can edit your lists until Dec 23, 11:59 PM Central. Only you can see them until 30 minutes before the exchange.</p>';
  } else {
    h += listForm(ui.draft, "myL") + errHtml() + '<p><button class="btn" data-act="saveList">Save my lists</button> <button class="btn ghost" data-act="cancelList">Cancel</button></p>';
  }
  return h;
}
function viewGuess(me) {
  var done = S.my_guess_done, g = done ? (S.my_guesses_by_pos || {}) : ui.g, left = S.guesses_left || 0;
  var h = '<h2>Whose List Is It?</h2><p>The lists are open, but the names are hidden. Match each list to the person you think wrote it. Each correct match is worth 1 point. Names are revealed and points are tallied once everyone\'s guesses are in.</p>'
    + '<p><b>Guessing closes ' + esc(fmt(guessEndMs())) + '</b>, one hour after the lists unlock. Lock in your guesses before the first gift is opened.</p>';
  h += done ? '<p><span class="pill ok">Your guesses are locked in</span> ' + (left ? 'Waiting on ' + left + ' more player' + (left > 1 ? 's' : '') + '.' : '') + '</p>' : '<p class="lead">Your own list is left out. Use each name once. You cannot change your guesses after you lock them in.</p>';
  var names = S.players.filter(function (p) { return p.in_draw && p.id !== me.id; });
  h += '<div class="lists">';
  (S.anon_lists || []).forEach(function (l) {
    var pos = l.pos;
    h += '<div class="lcard"><h4>List ' + String.fromCharCode(64 + pos) + '</h4>' + both(l);
    if (done) { var gp = P(g[pos]); h += '<p style="margin:8px 0 0;font-size:14px">Your guess: <b>' + esc(gp ? first(gp.name) : "none") + '</b></p>'; }
    else h += '<div class="field" style="margin:10px 0 0"><label for="g' + pos + '">Who wrote this?</label><select id="g' + pos + '" data-guess="' + pos + '"><option value="">Choose a name</option>' + names.map(function (n) { return '<option value="' + esc(n.id) + '"' + (g[pos] === n.id ? " selected" : "") + '>' + esc(n.name) + '</option>'; }).join("") + '</select></div>';
    h += '</div>';
  });
  h += '</div>';
  if (!done) h += errHtml() + '<p style="margin-top:16px"><button class="btn" data-act="submitGuesses">Lock in my guesses</button></p>';
  return h;
}
function viewLists(me) {
  if (!S.game.lists_open) {
    return '<h2>Everyone\'s Lists</h2><div class="lockbox"><div class="big">Locked</div><p style="margin:8px auto">The lists open ' + esc(fmt(unlockMs())) + ', 30 minutes before the exchange.' + cdHtml() + '</p><p class="lead" style="margin:8px auto">No peeking. Nobody can see any list until then, including the organizer. The lists open without names first, for the guessing game.</p></div>';
  }
  if (!S.game.revealed) {
    if (!me.in_draw) return '<h2>Whose List Is It?</h2><p>The guessing game is under way for the players in the draw. The names appear here once it closes.</p>';
    return viewGuess(me);
  }
  var mine = S.my_guesses || {}, n = (S.lists || []).length - (me.in_draw ? 1 : 0), my = (S.board.filter(function (b) { return b.id === me.id; })[0] || { guess: 0 }).guess;
  var h = '<h2>Everyone\'s Lists</h2><p>The names are revealed. ' + (me.in_draw ? 'You matched <b>' + my + '</b> of ' + n + ' lists. ' : '') + 'Read yours aloud when it is your turn to open gifts.</p><div class="lists">';
  S.players.forEach(function (p) {
    var l = (S.lists || []).filter(function (x) { return x.player_id === p.id; })[0]; if (!l) return;
    var gp = mine[p.id] ? P(mine[p.id]) : null;
    h += '<div class="lcard' + (p.id === me.id ? " mine" : "") + '"><h4>' + esc(p.name) + '</h4>' + both(l)
      + (p.id !== me.id && gp ? '<p style="margin:8px 0 0;font-size:14px">You guessed ' + esc(first(gp.name)) + ' ' + (mine[p.id] === p.id ? '<span class="pill ok">Correct</span>' : '<span class="pill red">Miss</span>') + '</p>' : '') + '</div>';
  });
  return h + '</div>';
}
function totals() {
  return S.board.map(function (b) { var p = P(b.id) || { name: "?" }; return { id: b.id, name: p.name, gift: +b.gift, guess: +b.guess, pts: +b.gift + +b.guess, top: !!b.top }; })
    .sort(function (a, b) { return b.pts - a.pts || (b.top - a.top) || a.name.localeCompare(b.name); });
}
function viewBoard(me) {
  var t = totals(), h = '<h2>Jackpot Leaderboard</h2><p>Most points wins the ' + PRIZE + '. Gift points are awarded live at the exchange. Guess points are added when the names are revealed.</p>';
  if (!t.length) return h + '<p class="lead">The leaderboard appears after the draw.</p>';
  h += '<div class="scroll"><table><thead><tr><th>Rank</th><th>Player</th><th style="text-align:right">Gifts</th><th style="text-align:right">Guesses</th><th style="text-align:right">Total</th><th>Matched a #1</th></tr></thead><tbody>';
  var any = t.some(function (r) { return r.pts > 0; }), rk = [];
  t.forEach(function (r, i) { var q = t[i - 1]; rk.push(i > 0 && q.pts === r.pts && q.top === r.top ? rk[i - 1] : i + 1); });
  t.forEach(function (r, i) { var tie = rk.filter(function (x) { return x === rk[i]; }).length > 1; h += '<tr class="' + (any && rk[i] === 1 ? "first" : "") + '"><td>' + (any ? (tie ? "T" : "") + rk[i] : "&ndash;") + '</td><td>' + esc(r.name) + '</td><td class="num">' + r.gift + '</td><td class="num">' + r.guess + '</td><td class="num">' + r.pts + '</td><td>' + (r.top ? '<span class="pill ok">Yes</span>' : "") + '</td></tr>'; });
  h += '</tbody></table></div>';
  if (!me.is_scorer) return h + '<p class="lead">' + (S.scorers || []).map(function (id) { return P(id) ? esc(first(P(id).name)) : ""; }).filter(Boolean).join(", ") + ' can enter points as the group votes.</p>';
  h += '<h3>Scorekeeper</h3>';
  if (!S.game.revealed || !S.pairs) return h + '<p class="lead">Scoring opens once the guessing closes and the names are revealed. Until then the pairings stay hidden from you too.</p>';
  h += '<p>Go person by person as gifts are opened. Pick the result the group voted for.</p>' + errHtml();
  S.players.forEach(function (r) {
    var l = (S.lists || []).filter(function (x) { return x.player_id === r.id; })[0]; if (!l) return;
    var rows = "";
    S.pairs.filter(function (a) { return a.recipient_id === r.id; }).sort(function (a, b) { return a.kind.localeCompare(b.kind); }).forEach(function (a) {
      var gname = (P(a.giver_id) || { name: "?" }).name, isMain = a.kind === "main";
      var opts = isMain ? [[0, "No match"], [5, "#1 item (5 pts)"], [3, "#2 item (3 pts)"], [1, "#3 item (1 pt)"]] : [[0, "No match"], [1, "On their sub list (1 pt)"]];
      rows += '<tr><td>' + esc(gname) + '</td><td>' + (isMain ? "Main" : "Sub") + '</td><td><select class="inp score-sel" id="sc-' + esc(a.giver_id) + '-' + esc(r.id) + '" data-giver="' + esc(a.giver_id) + '" data-recipient="' + esc(r.id) + '" aria-label="Result for ' + esc(gname) + '\'s gift to ' + esc(r.name) + '">' + opts.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === a.points ? " selected" : "") + '>' + o[1] + '</option>'; }).join("") + '</select></td></tr>';
    });
    h += '<details><summary>' + esc(r.name) + ' opens gifts</summary><p style="margin:8px 0 4px"><b>Main list:</b> ' + l.main.map(function (x, i) { return (i + 1) + ". " + esc(x); }).join(" &nbsp; ") + '</p><p style="margin:4px 0"><b>Sub list:</b> ' + l.sub.map(function (x) { return esc(x); }).join(" &nbsp;&middot;&nbsp; ") + '</p><div class="scroll"><table><thead><tr><th>Gift from</th><th>Type</th><th>Group vote</th></tr></thead><tbody>' + rows + '</tbody></table></div></details>';
  });
  return h;
}
function viewOrganizer() {
  var G = S.game, drawn = G.drawn, missing = S.players.filter(function (p) { return !p.registered; });
  var h = '<h2>Organizer</h2><p>You can see who has registered and when each person last edited their lists, but never a list or a match. The draw runs without showing you the results.</p>';
  h += '<h3>Start the Game</h3>';
  if (G.started) h += '<p><span class="pill ok">Invitations sent</span> ' + esc(fmt(G.started_at)) + '. Each player registers from the link in their email.</p>';
  else h += '<fieldset class="radio"><legend>Kick-off</legend>'
    + '<label><input type="radio" name="kick" id="kickNo" value="no"' + (ui.kick !== "go" ? " checked" : "") + '><span><b>Not yet</b><small>Nobody has been emailed.</small></span></label>'
    + '<label><input type="radio" name="kick" id="kickGo" value="go"' + (ui.kick === "go" ? " checked" : "") + '><span><b>Kick off the game</b><small>Emails every player their registration link and opens registration.</small></span></label></fieldset>'
    + '<p><button class="btn" data-act="applyKick"' + (ui.kick !== "go" ? " disabled" : "") + '>Send the invitations</button></p>';
  h += '<h3>Players</h3><div class="scroll"><table><thead><tr><th>Player</th><th>Username</th><th>Spouse</th><th>Status</th><th>Lists last edited</th><th></th></tr></thead><tbody>';
  S.players.forEach(function (p) {
    var sp = p.spouse_id ? P(p.spouse_id) : null, status, btns = "";
    if (p.registered) status = drawn && !p.in_draw ? '<span class="pill wait">Registered, waiting for redraw</span>' : '<span class="pill ok">Registered, lists in</span>';
    else status = !G.started ? '<span class="pill red">Not invited yet</span>' : (p.has_account ? '<span class="pill wait">Invited</span>' : '<span class="pill red">Invitation not sent</span>');
    if (G.started && !p.registered && !p.is_organizer) btns += '<button class="btn ghost small" data-act="resendInvite" data-id="' + esc(p.id) + '">Resend invite</button> ';
    if (drawn && p.in_draw) btns += '<button class="btn ghost small" data-act="resendReady" data-id="' + esc(p.id) + '">Resend email</button> ';
    if (!p.in_draw && !p.is_organizer) btns += '<button class="btn ghost small" data-act="remove" data-id="' + esc(p.id) + '">Remove</button>';
    h += '<tr><td>' + esc(p.name) + '</td><td>' + esc(p.email) + '</td><td>' + (sp ? esc(first(sp.name)) : "") + '</td><td>' + status + '</td><td style="white-space:nowrap">' + (p.lists_edited_at ? esc(fmtShort(p.lists_edited_at)) + (drawn && p.in_draw && Date.parse(p.lists_edited_at) > Date.parse(G.drawn_at) ? ' <span class="pill wait">after draw</span>' : '') : '') + '</td><td>' + btns + '</td></tr>';
  });
  h += '</tbody></table></div>';
  if (G.can_add) {
    h += '<h3>Add a Player</h3><p class="lead">Players can be added until Dec 23, 11:59 PM Central.' + (drawn ? ' Adding someone now means redrawing everyone once they register.' : '') + '</p><div class="row"><div class="field"><label for="addName">Full name</label><input id="addName" maxlength="50"></div><div class="field"><label for="addEmail">Email</label><input id="addEmail" type="email" maxlength="80"></div><div class="field"><label for="addSpouse">Spouse (optional)</label><select id="addSpouse"><option value="">None</option>' + S.players.filter(function (p) { return !p.spouse_id; }).map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>'; }).join("") + '</select></div><button class="btn small" data-act="addPlayer" style="margin-bottom:2px">' + (G.started ? "Add and invite" : "Add player") + '</button></div>' + (ui.addErr ? '<p class="err" role="alert">' + esc(ui.addErr) + '</p>' : '');
  } else h += '<h3>Add a Player</h3><p class="lead">Adding players closed on December 24, 2026.</p>';
  h += '<h3>Exchange Date and Time</h3><div class="field"><label for="exAt">When the family meets to exchange gifts (Central Time)</label><input id="exAt" type="datetime-local" value="' + esc(msToCentralInput(Date.parse(G.exchange_at))) + '"></div><p class="lead">Lists unlock for everyone ' + esc(fmt(unlockMs())) + '.</p>';
  h += '<h3>The Draw</h3>';
  if (drawn) {
    h += '<p><span class="pill ok">Draw complete</span> ' + esc(fmt(G.drawn_at)) + '. Every player has one main and two sub assignments.</p><p><button class="btn ghost small" data-act="readyAll">Email everyone their matches link again</button></p>';
    var nReg = S.players.filter(function (p) { return p.registered && !p.in_draw; });
    if (nReg.length || missing.length) {
      var nm = function (a) { return a.map(function (p) { return esc(first(p.name)); }).join(", "); };
      h += '<div class="note-box"><b>New players since the draw.</b> ' + (missing.length ? 'Waiting on ' + nm(missing) + ' to register. ' : '') + (nReg.length ? nm(nReg) + ' registered and need' + (nReg.length === 1 ? 's' : '') + ' matches. ' : '') + 'A redraw gives <b>everyone</b> new matches and sends new emails, so gifts already bought may no longer fit.</div>'
        + '<p><button class="btn" data-act="applyRedraw"' + (missing.length || !nReg.length ? " disabled" : "") + '>Redraw everyone</button></p>';
    }
  } else {
    h += '<fieldset class="radio"><legend>Draw</legend>'
      + '<label><input type="radio" name="mode" id="modeOpen" value="open"' + (ui.mode === "open" ? " checked" : "") + '><span><b>Not yet</b><small>Players can still edit their lists.</small></span></label>'
      + '<label><input type="radio" name="mode" id="modeLock" value="lock"' + (ui.mode === "lock" ? " checked" : "") + '><span><b>Run the draw</b><small>Everyone registered is matched at random and the emails go out. Lists stay editable, and players can still be added, until Dec 23.</small></span></label></fieldset>';
    if (missing.length) h += '<p><span class="pill wait">Not ready</span> Still waiting on ' + missing.map(function (p) { return esc(first(p.name)); }).join(", ") + '. Everyone invited must register before the draw, or be removed above.</p>';
    h += '<p><button class="btn" data-act="applyMode"' + (ui.mode !== "lock" || missing.length ? " disabled" : "") + '>Run the draw</button></p>';
  }
  h += errHtml();
  if (drawn && G.lists_open) {
    var inDraw = S.players.filter(function (p) { return p.in_draw; }), gn = inDraw.filter(function (p) { return p.guess_done; }).length;
    h += '<h3>Guessing Game</h3>' + (G.revealed ? '<p><span class="pill ok">Names revealed</span> Guess points are on the leaderboard.</p>' : '<p>' + gn + ' of ' + inDraw.length + ' players have locked in their guesses. Names are revealed automatically when everyone is in, or one hour after the lists unlock.</p><p><button class="btn ghost" data-act="forceReveal">Close guessing and reveal names now</button></p>');
  }
  return h;
}

/* ---------- drawing the page ---------- */
function syncGuess() {
  var ss = document.querySelectorAll("select[data-guess]"), used = {};
  ss.forEach(function (x) { if (x.value) used[x.value] = x; });
  ss.forEach(function (x) { Array.prototype.forEach.call(x.options, function (o) { o.disabled = !!o.value && !!used[o.value] && used[o.value] !== x; }); });
}
function render() {
  pending = false;
  var key = (session ? session.user.id : "") + "/" + ui.tab, op = [];
  if (key === lastKey) document.querySelectorAll("#panel details").forEach(function (d) { op.push(d.open); });
  renderInner();
  lastKey = (session ? session.user.id : "") + "/" + ui.tab;
  if (op.length) document.querySelectorAll("#panel details").forEach(function (d, i) { if (op[i]) d.open = true; });
  syncGuess();
  $("panel").classList.toggle("busy", ui.busy);
}
function solo(html) { $("tabs").innerHTML = ""; $("panel").className = "card solo"; $("panel").innerHTML = html; }
function tabsHtml(T) { $("tabs").innerHTML = T.map(function (t) { return '<button class="tab" role="tab" aria-selected="' + (ui.tab === t[0]) + '" data-act="tab" data-tab="' + t[0] + '">' + t[1] + (t[2] || "") + '</button>'; }).join(""); }
function renderInner() {
  var meBar = $("me");
  if (!sb) { meBar.innerHTML = ""; return solo('<h2>Almost Ready</h2><p>The site has not been connected to its database yet.</p>'); }
  if (ui.link) { meBar.innerHTML = ""; return solo('<h2>Open Your Secret Santa</h2><p>Tap the button to continue from your email link.</p>' + errHtml() + '<p style="margin-top:14px"><button class="btn" data-act="openLink">Continue</button></p>'); }
  if (!session) { meBar.innerHTML = ""; return solo(viewAuth()); }
  meBar.innerHTML = '<span>Signed in as <b>' + esc(S && S.me ? S.me.name : session.user.email) + '</b></span><span>' + (S ? (S.game.drawn ? "Draw complete" : (S.game.started ? "Registration open" : "Not started")) + ' &nbsp; ' : '') + '<button type="button" data-act="signOut">Sign out</button></span>';
  if (ui.recovery) return solo(viewNewPassword());
  if (!S) return solo(ui.loadErr ? '<h2>Something Went Wrong</h2><p class="err">' + esc(ui.loadErr) + '</p><p><button class="btn" data-act="retry">Try again</button></p>' : '<h2>Loading the workshop&hellip;</h2>');
  var me = S.me;
  if (!me.registered) {
    if (me.is_organizer) {
      if (ui.tab !== "reg" && ui.tab !== "org") ui.tab = S.game.started ? "reg" : "org";
      tabsHtml([["reg", "Register"], ["org", "Organizer"]]);
      $("panel").className = "card"; $("panel").innerHTML = ui.tab === "reg" ? viewRegister(me) : viewOrganizer(); return;
    }
    return solo(viewRegister(me));
  }
  var T = [["home", "My Santas"], ["mylist", "My Lists"], ["prefs", "Sizes &amp; Colors"], ["rules", "Rules"], ["lists", "Lists", !S.game.lists_open ? '<span class="lock">locked</span>' : (!S.game.revealed ? '<span class="lock">guessing</span>' : '')], ["board", "Leaderboard"]];
  if (me.is_organizer) T.push(["org", "Organizer"]);
  if (!T.some(function (t) { return t[0] === ui.tab; })) ui.tab = "home";
  tabsHtml(T);
  $("panel").className = "card";
  $("panel").innerHTML = ui.tab === "home" ? viewHome(me) : ui.tab === "mylist" ? viewMyList(me) : ui.tab === "prefs" ? viewPrefs(me) : ui.tab === "rules" ? '<h2>How the Game Works</h2>' + rulesHtml() : ui.tab === "lists" ? viewLists(me) : ui.tab === "board" ? viewBoard(me) : viewOrganizer();
}
function modal(html) { $("modal").innerHTML = html ? '<div class="modal" role="dialog" aria-modal="true"><div class="box">' + html + '</div></div>' : ""; }
function confirmBox(title, body, yes, act, extra) { modal('<h3>' + title + '</h3><p>' + body + '</p><p style="margin-top:16px"><button class="btn" data-act="' + act + '"' + (extra || "") + '>' + yes + '</button> <button class="btn ghost" data-act="closeModal">Not yet</button></p>'); }

/* ---------- actions ---------- */
function resetDraft() { ui.g = {}; ui.step = hasPw() ? 2 : 1; ui.err = ""; ui.msg = ""; ui.editList = false; ui.draft = { pw: "", pw2: "", read: false, list: ["", "", ""], sub: ["", "", ""] }; }
function clean(a) { return a.map(function (x) { return String(x || "").trim(); }); }
/* Runs an action that talks to the server: shows errors, then refreshes. */
async function run(fn) {
  if (ui.busy) return;
  ui.busy = true; ui.err = ""; ui.msg = ""; ui.addErr = ""; $("panel").classList.add("busy");
  try { await fn(); } catch (e) { ui.err = e.message || String(e); }
  ui.busy = false;
  if (session) { lastJson = ""; await refresh(); } else render();
  if (!S || ui.err) render();
}
var A = {
  tab: function (e) { ui.opened = {}; ui.tab = e.dataset.tab; ui.err = ""; ui.msg = ""; ui.addErr = ""; ui.editList = false; ui.editPref = false; render(); },
  goPrefs: function () { var f = prefOf(S.me.id) || {}; ui.pf = {}; PREF_KEYS.forEach(function (k) { ui.pf[k] = f[k] || ""; }); ui.opened = {}; ui.tab = "prefs"; ui.editPref = true; ui.err = ""; ui.msg = ""; render(); },
  cancelPref: function () { ui.editPref = false; ui.err = ""; render(); },
  savePref: function () { run(async function () { await rpc("save_prefs", { p: ui.pf }); ui.editPref = false; ui.msg = "Saved. Your Santas can see these now."; }); },
  retry: function () { run(async function () {}); },
  openLink: function () {
    var L = ui.link;
    run(async function () {
      var types = L.type === "email" ? ["email", "signup", "magiclink"] : [L.type], r = null;
      for (var i = 0; i < types.length; i++) { r = await sb.auth.verifyOtp({ token_hash: L.token_hash, type: types[i] }); if (!r.error) break; }
      ui.link = null;
      if (r.error) { ui.authView = "link"; throw new Error(friendly(r.error.message || "expired")); }
      if (L.type === "recovery") { ui.recovery = true; ui.draft.pw = ui.draft.pw2 = ""; }
    });
  },
  authLink: function () { ui.authView = "link"; ui.err = ""; ui.msg = ""; render(); },
  authSignin: function () { ui.authView = "signin"; ui.err = ""; ui.msg = ""; render(); },
  signIn: function () {
    var em = ui.authEmail.trim().toLowerCase(), pw = $("authPw").value;
    run(async function () {
      if (!em || !pw) throw new Error("Enter your email and password.");
      var r = await sb.auth.signInWithPassword({ email: em, password: pw });
      if (r.error) throw new Error(friendly(r.error.message));
    });
  },
  emailLink: function () {
    var em = ui.authEmail.trim().toLowerCase();
    run(async function () {
      if (!/^\S+@\S+\.\S+$/.test(em)) throw new Error("Enter a valid email address.");
      await sendLink(em);
      ui.msg = "If that email is on the player list, a link is on its way. Check your spam folder too.";
    });
  },
  signOut: function () { run(async function () { await sb.auth.signOut(); }); },
  savePassword: function () {
    run(async function () {
      var e = pwErr(); if (e) throw new Error(e);
      var r = await sb.auth.updateUser({ password: ui.draft.pw, data: { pw_set: true } });
      if (r.error) throw new Error(friendly(r.error.message));
      if (r.data && r.data.user && session) session.user = r.data.user;
      ui.recovery = false; resetDraft(); ui.msg = "Password saved.";
    });
  },
  regBack: function () { ui.step--; ui.err = ""; render(); },
  regNext: function () {
    if (ui.step === 1) {
      if (hasPw()) { ui.step = 2; ui.err = ""; return render(); }
      return run(async function () {
        var e = pwErr(); if (e) throw new Error(e);
        var r = await sb.auth.updateUser({ password: ui.draft.pw, data: { pw_set: true } });
        if (r.error) throw new Error(friendly(r.error.message));
        if (r.data && r.data.user && session) session.user = r.data.user;
        ui.draft.pw = ui.draft.pw2 = ""; ui.step = 2;
      });
    }
    if (ui.step === 2) { if (!ui.draft.read) ui.err = "Tick the box to confirm you have read the rules."; else { ui.step = 3; ui.err = ""; } return render(); }
    run(async function () { await rpc("save_lists", { p_main: clean(ui.draft.list), p_sub: clean(ui.draft.sub) }); ui.tab = "home"; resetDraft(); });
  },
  editList: function () { var L = S.my_lists || { main: ["", "", ""], sub: ["", "", ""] }; ui.editList = true; ui.draft.list = L.main.slice(); ui.draft.sub = L.sub.slice(); ui.err = ""; render(); },
  cancelList: function () { ui.editList = false; ui.err = ""; render(); },
  saveList: function () { run(async function () { await rpc("save_lists", { p_main: clean(ui.draft.list), p_sub: clean(ui.draft.sub) }); ui.editList = false; }); },
  unwrap: function (e) { ui.opened[e.dataset.i] = true; var m = S.my_matches[+e.dataset.i], who = P(m.recipient_id); e.parentNode.classList.add("open"); e.setAttribute("tabindex", "-1"); e.parentNode.querySelector(".who").textContent = who ? who.name : ""; var pfEl = e.parentNode.querySelector(".pf"); if (pfEl && who) pfEl.innerHTML = prefMini(who.id); },
  submitGuesses: function () {
    var need = (S.anon_lists || []).map(function (l) { return l.pos; }), vals = need.map(function (p) { return ui.g[p] || ""; });
    if (vals.some(function (v) { return !v; })) { ui.err = "Pick a name for every list."; return render(); }
    if (new Set(vals).size < vals.length) { ui.err = "Each name can be used only once."; return render(); }
    var g = {}; need.forEach(function (p) { g[p] = ui.g[p]; });
    run(async function () { await rpc("submit_guesses", { p_guesses: g }); ui.g = {}; });
  },
  applyKick: function () { confirmBox("Kick off the game?", "All " + S.players.length + " players get an invitation email with their registration link.", "Yes, send the invitations", "confirmKick"); },
  confirmKick: function () {
    modal("");
    run(async function () {
      await rpc("kickoff"); await refresh();
      await mailRun("Sending invitations", S.players.filter(function (p) { return !p.registered && !p.is_organizer; }), "invite");
    });
  },
  resendInvite: function (e) { var p = P(e.dataset.id); if (p) run(async function () { await mailRun("Sending invitation", [p], "invite"); }); },
  resendReady: function (e) { var p = P(e.dataset.id); if (p) run(async function () { await mailRun("Sending matches email", [p], "ready"); }); },
  readyAll: function () { confirmBox("Email everyone again?", "Every player in the draw gets a fresh \"your matches are ready\" email with a sign-in link.", "Yes, send them", "confirmReadyAll"); },
  confirmReadyAll: function () { modal(""); run(async function () { await mailRun("Sending matches emails", S.players.filter(function (p) { return p.in_draw; }), "ready"); }); },
  addPlayer: function () {
    var n = $("addName").value.trim(), em = $("addEmail").value.trim().toLowerCase(), sp = $("addSpouse").value || null;
    run(async function () {
      try { await rpc("add_player", { p_name: n, p_email: em, p_spouse: sp }); } catch (e) { ui.addErr = e.message; return; }
      await refresh();
      if (S.game.started) await mailRun("Sending invitation", [{ name: n, email: em }], "invite");
    });
  },
  remove: function (e) { var q = P(e.dataset.id); if (!q) return; modal('<h3>Remove ' + esc(q.name) + '?</h3><p>They will be taken out of this year\'s exchange' + (q.registered ? ' and their lists will be deleted' : '') + '.</p><p style="margin-top:16px"><button class="btn" data-act="confirmRemove" data-id="' + esc(q.id) + '">Remove</button> <button class="btn ghost" data-act="closeModal">Keep</button></p>'); },
  confirmRemove: function (e) { var id = e.dataset.id; modal(""); run(async function () { await rpc("remove_player", { p_id: id }); }); },
  applyMode: function () { confirmBox("Run the draw?", "All " + S.players.length + " players are matched at random. You will not see the results. You can still add players afterwards, which means a redraw.", "Yes, run the draw", "confirmDraw"); },
  applyRedraw: function () { confirmBox("Redraw everyone?", "Every player gets three new matches and a new email. Gifts already bought may no longer fit. This cannot be undone.", "Yes, redraw everyone", "confirmDraw"); },
  confirmDraw: function () {
    modal("");
    run(async function () {
      await rpc("run_draw"); await refresh(); ui.mode = "open";
      await mailRun("The draw is done. Sending matches emails", S.players.filter(function (p) { return p.in_draw; }), "ready");
    });
  },
  forceReveal: function () { confirmBox("Close guessing now?", "The names are revealed to everyone and guess points are tallied. Anyone who has not locked in their guesses scores zero for the guessing game.", "Yes, reveal the names", "confirmReveal"); },
  confirmReveal: function () { modal(""); run(async function () { await rpc("force_reveal"); }); },
  closeModal: function () { modal(""); }
};
document.addEventListener("click", function (ev) {
  var el = ev.target.closest("[data-act]"); if (!el || el.disabled) return;
  var f = A[el.dataset.act]; if (f) f(el);
});
document.addEventListener("input", function (ev) {
  var t = ev.target;
  if (t.dataset.draft) ui.draft[t.dataset.draft] = t.type === "checkbox" ? t.checked : t.value;
  else if (t.dataset.list !== undefined) ui.draft.list[+t.dataset.list] = t.value;
  else if (t.dataset.sub !== undefined) ui.draft.sub[+t.dataset.sub] = t.value;
  else if (t.dataset.auth === "email") ui.authEmail = t.value;
  else if (t.dataset.pref) ui.pf[t.dataset.pref] = t.value;
});
document.addEventListener("change", function (ev) {
  var t = ev.target;
  if (t.name === "mode") { ui.mode = t.value; render(); }
  else if (t.name === "kick") { ui.kick = t.value; render(); }
  else if (t.id === "exAt") { var ms = centralToMs(t.value); if (!isNaN(ms)) run(async function () { await rpc("set_exchange", { p_at: new Date(ms).toISOString() }); }); }
  else if (t.dataset.pref) { ui.pf[t.dataset.pref] = t.value; }
  else if (t.dataset.guess !== undefined) { ui.g[t.dataset.guess] = t.value; syncGuess(); }
  else if (t.dataset.giver) { var g = t.dataset.giver, r = t.dataset.recipient, v = +t.value, id = t.id; run(async function () { await rpc("set_score", { p_giver: g, p_recipient: r, p_points: v }); }).then(function () { var again = document.getElementById(id); if (again) again.focus(); }); }
});
document.addEventListener("keydown", function (ev) {
  if (ev.key !== "Enter" || !ev.target || ev.target.tagName !== "INPUT") return;
  if (ev.target.id === "authPw") A.signIn(); else if (ev.target.id === "authEmail" && ui.authView === "link") A.emailLink();
});
document.addEventListener("focusout", function () { setTimeout(function () { if (pending && !typing() && !ui.busy) render(); }, 50); });
document.addEventListener("visibilitychange", function () { if (!document.hidden) refresh(); });

/* Clock: countdown every second; fresh data every 15 seconds, faster once the lists are open. */
setInterval(function () {
  cdTick();
  if (!session || document.hidden || ui.busy) return;
  var every = S && S.game.lists_open ? 6000 : 15000;
  if (S && !S.game.lists_open && S.game.drawn && nowMs() >= unlockMs()) every = 3000;
  if (S && S.game.lists_open && !S.game.revealed && nowMs() >= guessEndMs()) every = 3000;
  if (Date.now() - lastRefresh >= (CFG.pollMs || every)) refresh();
}, 1000);

/* ---------- start ---------- */
function onAuth(event, s) {
  var was = session ? session.user.id : null;
  session = s || null;
  if (event === "PASSWORD_RECOVERY") { ui.recovery = true; ui.draft.pw = ui.draft.pw2 = ""; }
  if (!session) { S = null; lastJson = ""; ui.recovery = false; ui.tab = "home"; if (event === "SIGNED_OUT") { ui.authView = "signin"; ui.err = ""; ui.msg = ""; } render(); return; }
  if (was !== session.user.id) { S = null; lastJson = ""; ui.opened = {}; resetDraft(); render(); }
  else if (event === "PASSWORD_RECOVERY") render();
  // Never call the database from inside this callback: wait a tick first.
  setTimeout(function () { refresh().then(function () { if (!was) { ui.step = hasPw() ? 2 : 1; render(); } }); }, 0);
}
function start() {
  var mk = window.__mockSupabase || (window.supabase && window.supabase.createClient);
  if (!mk || !CFG.url || !CFG.key) { render(); return; }
  var q = new URLSearchParams(location.search), th = q.get("token_hash"), ty = q.get("type");
  if (th && /^(email|signup|magiclink|recovery|invite)$/.test(ty || "")) { ui.link = { token_hash: th, type: ty }; try { history.replaceState(null, "", location.pathname); } catch (e) {} }
  var h = location.hash || "";
  if (/error_description=/.test(h)) {
    ui.authView = "link";
    ui.err = /expired|invalid/i.test(decodeURIComponent(h)) ? "That link has expired or was already used. Enter your email to get a new one." : decodeURIComponent((/error_description=([^&]*)/.exec(h) || [])[1] || "").replace(/\+/g, " ");
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
  }
  sb = mk(CFG.url, CFG.key, { auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
  sb.auth.onAuthStateChange(onAuth);
  render();
}

/* ---------- snow ---------- */
(function () {
  var c = $("snow"); if (!c || !c.getContext || (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches)) return;
  var x = c.getContext("2d"), W, H, fl = [];
  function size() { W = c.width = innerWidth; H = c.height = innerHeight; }
  size(); addEventListener("resize", size);
  for (var i = 0; i < 70; i++) fl.push({ x: Math.random() * W, y: Math.random() * H, r: Math.random() * 2.2 + .6, v: Math.random() * .5 + .25, d: Math.random() * 6.28 });
  (function tick() { x.clearRect(0, 0, W, H); x.fillStyle = "rgba(255,253,247,.75)"; fl.forEach(function (f) { f.y += f.v; f.d += .01; f.x += Math.sin(f.d) * .35; if (f.y > H + 4) { f.y = -4; f.x = Math.random() * W; } x.beginPath(); x.arc(f.x, f.y, f.r, 0, 6.28); x.fill(); }); requestAnimationFrame(tick); })();
})();

start();
})();
