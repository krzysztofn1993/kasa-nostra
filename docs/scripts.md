# Scripts

| Command                        | What it does                                                          |
| ------------------------------ | --------------------------------------------------------------------- |
| `npm run dev`                  | Start the development server                                          |
| `npm run build`                | Create a production build                                             |
| `npm run start`                | Serve the production build                                            |
| `npm run lint`                 | Check the code with ESLint                                            |
| `npm test`                     | Run the unit and database tests once                                  |
| `npm run test:watch`           | Rerun the unit and database tests on every change                     |
| `npm run test:e2e`             | Run the browser tests on the production build                         |
| `npm run verify`               | Run lint, build, unit, database and browser tests in order            |
| `npm run db:migrate`           | Apply pending migrations to `DATABASE_URL`                            |
| `npm run db:generate`          | Write a migration for changes in the schema                           |
| `npm run db:chat-role`         | Create or update the read-only role of the chat after `db:migrate`    |
| `npm run legacy:migrate`       | Move the data of the old version, budgets, fixed items and rules too  |
| `npm run report:months`        | Print the month totals of `DATABASE_URL` as CSV                       |
| `npm run catalog:unify-labels` | Give each label of a category one spelling, once after an update      |
| `npm run bank:scheduler`       | Download from the banks at 8:00, 15:30 and 23:00 until stopped        |
| `npm run e2e:manual`           | Start the made-up E2E data, fake bank and app for manual checks       |
| `npm run chat:check`           | Ask the model the control questions of the chat on made-up data       |
| `npm run tags:check`           | Ask the model about tags on made-up lists of transactions             |
| `npm run auth:hash-password`   | Print the `ADMIN_PASSWORD_HASH` line                                  |

`npm run test:e2e` starts the production build on port 3100 (or the port in
`E2E_PORT`) with a test-only account and the `kasa_nostra_e2e` database filled
with made-up accounts, categories, transactions and a connection to a made-up
bank, so run `npm run build` first and keep PostgreSQL running. It also starts a
fake bank intermediary on 127.0.0.1, 100 ports above the app (or on
`FAKE_BANK_PORT`), and points the app at it with made-up `ENABLE_BANKING_*`
values and a made-up key written to `test-results/`. Outside CI a server
already listening on either port is reused, so when another app holds port
3100, set `E2E_PORT` to a free one. `npm run e2e:manual` (after
`npm run build`) starts the same database, fake bank and app for manual checks
and stops them on Ctrl+C.
The first run needs the browser: `npx playwright install chromium`.

`npm run report:months` prints CSV with one line per reporting view (all,
personal, business), month and currency that has transactions: income,
expense, business tax, savings and investment, expense without them, and net
in minor units, then the approved and total transaction counts, the
completeness in basis points, and the count and sum of the transactions not
approved yet. It counts with the one month totals query that the month overview
page uses as well, and writes nothing; the amounts go only to the terminal.
`npm run -s report:months` drops npm's header, so the output is the CSV alone.

`npm run catalog:unify-labels` runs once on a database with data, after the
update that gave every label of a category one spelling: a label is one
whatever its case, a new label gets a capital first letter, and a part takes
the spelling its category already uses. The command gives the labels written
before that one spelling each, with a capital first letter, the spelling of the
most parts winning and upper case going first on a tie; the parts, the old
classification results and the version of every changed transaction change in
one database transaction, with one entry in the history of decisions for each
category that changed. It prints how many categories, labels and parts
changed, never the labels, and a second run changes nothing.

`npm run bank:scheduler` is the process of the automatic downloads from
banks. Run it all the time next to the app, with `DATABASE_URL` and the
`ENABLE_BANKING_*` variables of the app (from the environment or
`.env.local`): it waits for the next of 8:00, 15:30 and 23:00 in Poland
(Europe/Warsaw, following the change of time), downloads every active
connection in turn, as "Pobierz teraz" does but without the headers that say
the user is present, then gives the transactions without a category their
suggestions from the rules and the approved history once, suggests tags to
transactions whose description had them near these days, and waits again.
A failure of the suggestions leaves the downloads as they were; the next hour
tries again. When a bank refuses more downloads for
now (HTTP 429), that connection waits for the next hour and the others go on;
an hour the process missed is not made up for. Each download that changed the
data is one entry of the history of decisions with the source "Bank". A
missing or invalid variable stops it at once, before it connects to the
database, with a message that names the variable. On stdout it logs only
times, the number of connections, the numbers of each download, the numbers
of the suggestions (`suggestions: created=… replaced=… …`, or `failed` with a
code), those of the suggestions of tags (`tag suggestions: created=…
withdrawn=… unchanged=… skipped_changed=…`, or `failed code=…`), the numbers
of the model passes (below) and codes of errors, never descriptions, amounts, names of banks or IDs. `SIGTERM` or
Ctrl+C ends it after the current run and stops a model pass at once (a second one ends it at once).

With `MODEL_BASE_URL` and `MODEL_NAME` (see
[Model on a home computer](chat.md#model-on-a-home-computer)) in its environment,
the scheduler then asks the local model about the transactions that neither
a rule nor the history caught and that some category it may choose fits, the
newest first, at most 50 an hour, one
question at a time with a pause of 5 seconds between two, each under the lock
it shares with the chat (it waits at most 10 minutes for a question of the
chat). The model gets only the description with every run of 8 or more
digits and every IBAN masked, the name of the other party, the direction,
the currency and the categories it may choose; never an account number, an
amount, an ID or a comment. Its answer becomes a suggestion only when it
names a category of that list and is at least 70 % sure, and the model is
asked about a transaction once: an answer, with or without a suggestion, is
kept. It is asked again only when the categories it may choose for that
transaction change, for example after a category is added. When the model is off, cannot be reached or stays
busy, the pass ends without an error of the downloads and the transactions
wait for the next hour. The log line is `model: candidates=… asked=…
suggested=… no_suggestion=… invalid_answer=… skipped_changed=…`, with
`stopped code=…` when the pass ended early; `model: off` without the
setting, and `model: not configured variables=…` when it has a problem. The
rules page shows when the model last answered and how many transactions wait
for it.

After that the scheduler asks the same model about tags, over the last 90 days,
whatever the category or state of the transactions: at most 20 questions an
hour, 5 seconds apart, each under the same lock. One question holds a list of up
to 30 transactions in the order of days, and neighbouring lists share 10, so a
trip on the border of two is seen whole. "Pobierz teraz" does the same in the
background for the lists with a new transaction, at most 5 questions. The
model gets the day of each transaction, its description and the name of the other
party, both with every run of 8 or more digits and every IBAN masked and cut at
120 characters, the direction and the currency, and the names of the existing
tags used near these days or not used yet, at most 100; never an amount, an
account number, an ID or a comment. A transaction with an amount of zero, or with
neither a description nor another party, is left out. The model names the
transactions of one event, such as a trip. When the name is that of one of these
tags, or at least half of the group already has the tag of one event (used over
at most 90 days), that tag is suggested for the others; otherwise at least 3
transactions become a proposal of a new tag, or join the one that waits. Nothing
gets a tag without your click, and a group you rejected does not come back (see
[Suggestions of tags](category-suggestions.md#suggestions-of-tags)). A list is
asked about again only when it holds a transaction the model has not seen.
"Szukaj" on the page "Propozycje tagów" sends the same data for a period you
choose, at most 12 months, about every list in it, also one the model has seen,
for at most 30 minutes; the app does that, not the scheduler. A list
the model answers with an error is left for the next hour and the pass goes
on; two errors in a row, or a model that cannot be reached or stays busy, end
it. The log line is `tag model: questions=… suggested=… proposals=… extended=…
dropped=… invalid_answer=… failed=…`, with `stopped code=…` when the pass ended
early, and `tag model: off` or `tag model: not configured variables=…` as above.
`npm run bank:scheduler -- --once` downloads once at once and ends, with a
non-zero exit code when a download ended in an error of the app or the
database (a failure of the suggestions does not change it).

`npm run tags:check` asks the configured model about tags on three made-up
lists, five times each: a trip among other expenses, ordinary expenses alone,
and late expenses of a trip that has its tag. It uses the question of the app,
so run it before you change the model or that question. It prints each answer
with its time, and ends with a non-zero exit code when a trip misses or adds a
transaction, ordinary expenses give a group, the late expenses do not get the
name of the existing tag, or the model does not answer. It needs only
`MODEL_BASE_URL` and `MODEL_NAME`, from the environment or `.env.local`, touches
no database, and never runs in CI. It asks without the lock of the scheduler, so
do not run it while a pass of the model runs.
