# Nemry Family Secret Santa

A small web app for the family gift exchange: registration, a private draw (one main and two
sub Secret Santas each), secret gift lists, a "whose list is it?" guessing game and a live
jackpot leaderboard.

- `index.html`, `app.js`, `config.js`: the website, served by GitHub Pages.
- `supabase/setup.sql`: the database tables, access rules and game logic. Run it in the Supabase SQL editor.
- `supabase/email-templates.md`: the three emails the game sends.
- `.github/workflows/keepalive.yml`: a daily call that keeps the free database awake.

No player names, emails, lists or matches are stored in this repository. They live only in the
database, where every table is locked and the site can only call functions that check who is asking.
