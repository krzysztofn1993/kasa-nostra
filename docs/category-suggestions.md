# Rules and suggestions of categories and tags

The page "Reguły" (`/rules`) lists the classification rules. A rule matches
the description of a transaction ("opis zawiera", "opis jest równy" or a
regular expression) or the exact name of its other party ("kontrahent jest
równy"), and suggests a category, a label in a labeled category and a
reporting class, with a priority and optionally a direction and an account.
"Sprawdź dopasowania" shows what a new rule would match before it is saved.
"Zapamiętaj jako regułę" on an approved transaction fills the form from it.
A rule whose category no longer fits it is marked "Do poprawy". A regular
expression that could run for very long on a long description (repeated
groups with alternatives or quantifiers inside, more than two unbounded
quantifiers) is refused.

A transaction without a category gets one suggestion at a time: from the
rules, else from approved transactions with the same or a similar
description, else, when a model is set up, from the local model. The scheduler
asks the model at its hours, and the app asks it in the background right after
a transaction is added by hand without a category, "Dodaj" on an operation of
a bank, a download with "Pobierz teraz" and a change of the categories. A suggestion is never a part: it changes no total until it is
approved, one at a time in the details of a transaction or many at once from
the list with the filter "Podpowiedź". A rejected suggestion does not come
back. Suggestions are worked out again after a rule is added or deleted,
with "Zastosuj reguły", after a download from a bank and after any change
of a transaction without a category.

"Propozycje z historii" (`/rules/proposals`) lists descriptions approved at
least twice with one category and never with another, which no rule covers
yet. "Utwórz regułę" adds the rule "opis jest równy" for that description and
direction; "Odrzuć" hides the proposal for good.

## Suggestions of tags

A tag marks a whole transaction, such as one of a trip, and a transaction can
have several. The app suggests tags too. A suggestion puts no tag on by itself
and changes no total and no state: you accept it with one click. In the list of
transactions a row shows up to two suggested tags as buttons that add them; the
panel "Tagi" of the row and the page of the transaction show every one with
"Dodaj" and "Odrzuć". Only an accepted tag is written to the history of
decisions, with the source of its suggestion.

There are two sources:

- **The history.** A tag is suggested when a transaction with the same or a
  similar description, in the same currency and direction, has it. A similar
  description must share most of its words, and at least two.
- **The local model**, when one is set up. It gets short lists of transactions
  and names those of one event, such as a trip. It may point at an existing tag
  or propose a new one. What it gets and when it is asked is in
  [Scripts](scripts.md).

A tag is suggested only near the days it is used on: as many days before its
first use and after its last one as lie between the two, at least 7 and at most
90. For example, a tag used from 3 to 7 May reaches to 14 May, and one used from
January to April reaches 90 days further. So the tag of a trip does not come
back a year later. A tag no transaction has yet can only be suggested by the
model.

A rejected tag is not suggested for that transaction again, and taking a tag off
counts as a rejection. You can still put it on by hand. When a description has
at least as many rejections of a tag as uses, the history stops suggesting that
tag for it.

### Proposals of tags

The page "Propozycje tagów" (`/tags/proposals`, linked from "Tagi") decides
about whole groups. It has a card for each new tag the model proposes, for at
least 3 transactions, and a card for each existing tag with waiting suggestions.
A transaction in a proposal of a new tag shows "nowy tag?" with a link to the
card.

- "Zatwierdź" puts the tag on the ticked transactions, and makes it first when it
  is new; you can change the name of a new tag before. For the unticked ones the
  tag is rejected.
- "Odrzuć" on a new tag makes no tag, and the group does not come back, also
  under another name. On an existing tag it rejects the tag for every
  transaction of the card.
- A card that waits grows when the model finds more transactions of the same
  event. When it changed since you opened the page, nothing is saved and the page
  shows the new card.
- A card of an existing tag shows its 50 newest transactions and decides about
  those only; the others come after.

The app adds the months to the name the model gives, such as "05.2026", unless
the name already has a year.

### Search in a chosen period

By itself the model looks at the last 90 days only. "Szukaj w okresie" on the same
page asks it about any period of at most 12 months, also about transactions it
has seen before. The search runs in the background: the page shows how far it is
and then the new cards, and you may leave the page. One search runs at a time and
ends after 30 minutes at the latest; what it found until then stays. Groups you
rejected stay away. The page remembers how the last search ended for 10 minutes,
and a restart of the app ends a running search. When the model gives no answer
for a part of the period, the page says so, and you can search it again.
