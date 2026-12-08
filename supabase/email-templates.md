# Email templates

Paste these into Supabase under Authentication, Emails. Each link opens the site, and the
player taps Continue there, so mail scanners that open links automatically cannot use them up.

## Confirm sign up (the invitation)

Subject: `You are invited to the Nemry Family Secret Santa`

```html
<h2>Ho ho ho! You are in.</h2>
<p>You are invited to this year's Nemry Family Secret Santa.</p>
<p>Use the button below to register. Your username is this email address, and you will set your own password. You will read the rules and fill in two gift lists, one around $100 and one around $25, so start thinking.</p>
<p><a href="https://nemrya.github.io/secret-santa/?token_hash={{ .TokenHash }}&type=email" style="display:inline-block;background:#b01f2b;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Register for Secret Santa</a></p>
<p style="color:#666666;font-size:13px">This link works once. If it has expired, open https://nemrya.github.io/secret-santa/ and choose "Forgot password, or first time here?" to get a new one.</p>
```

## Magic link (matches are ready)

Subject: `Your Secret Santa matches are ready`

```html
<h2>The draw is done.</h2>
<p>Sign in to unwrap your main Secret Santa and your two sub Secret Santas.</p>
<p>Keep it secret, and remember the gift receipts.</p>
<p><a href="https://nemrya.github.io/secret-santa/?token_hash={{ .TokenHash }}&type=email" style="display:inline-block;background:#b01f2b;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Sign in to see your matches</a></p>
<p style="color:#666666;font-size:13px">No names appear in this email. The link works once; after that, sign in at https://nemrya.github.io/secret-santa/ with your email and password.</p>
```

## Reset password

Subject: `Reset your Secret Santa password`

```html
<h2>Choose a new password</h2>
<p>Someone asked to reset the password for this Secret Santa account. Use the button below to choose a new one.</p>
<p><a href="https://nemrya.github.io/secret-santa/?token_hash={{ .TokenHash }}&type=recovery" style="display:inline-block;background:#b01f2b;color:#ffffff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">Choose a new password</a></p>
<p style="color:#666666;font-size:13px">The link works once and expires in an hour. If this was not you, ignore this email.</p>
```
