---
name: usage-analyzer
description: Use when asked what people actually do in a product over a date range - which features, screens or buttons are used most or ignored, how people move through it, where they get stuck - or for a usage, adoption, product or marketing analysis, feature-upgrade or new-feature proposals grounded in click and usage logs, or a usage PDF report with charts. Works in any project; asks where the usage data is stored the first time.
---

# usage-analyzer

Turns a product's usage log into a short PDF: the numbers that matter as charts, then what to
improve and how.

**Every chart makes one point, and every proposal names the numbers it rests on.** A proposal with
no evidence goes in as low confidence, or is left out. Nothing goes in the report because it was
available; it goes in because someone would act on it.

`<skill>` below is this skill's own folder. Run folders live in the project at
`reports/usage-insights/<from>_<to>/`; check that path is git-ignored, and add it if it is not.

## 1. Find out where the usage data is

Look for `.claude/usage-analyzer/profile.md` in the project. If it is there, read it, follow it and
skip to step 2: do not ask again what it already answers.

If it is not there, this is the first run here. **Ask the person before touching anything**, in one
go (use the question tool when there is one):

| Ask | Offer |
|---|---|
| Where is your usage data stored? | A data warehouse or database (BigQuery, Snowflake, Postgres...) / a product analytics tool (PostHog, Amplitude, Mixpanel, GA4) / files or logs (CSV or JSON export, server logs) / not sure, look in the code |
| How do I get to it from here? | A command-line tool already signed in on this machine / a connector in this session / a connection string in an environment variable / a file or folder path |
| Which part of the product? | Web app / mobile app / everything |

Do not ask yet who to leave out: nobody can answer that well before seeing who is in the data. That
question comes in step 3, with the list of accounts in front of them.

Then ask in plain text for the specifics the answers need: the project, dataset and table, or the
tool's project name, or the file path. **Never
ask for a password, key or token in chat.** Ask for the name of the environment variable or the
signed-in tool instead, and if sign-in has expired ask the person to sign in themselves.

If they are not sure: search the code for the tracking (`track(`, `analytics`, `posthog`,
`amplitude`, `segment`, `gtag`, an events table, a usage endpoint) and any doc that describes it,
then tell them what you found and ask them to confirm.

**Look before you query.** With read-only access: the columns, twenty sample rows, counts by event
name for the last week, and the date range covered. From that, map the source onto this model.

**If the person exports the data for you** (you cannot reach the source yourself), you cannot look
first, so do it in two hand-offs instead of guessing one big query:

1. Read the schema in the code: the table, the enum or list of event names, and **every place that
   writes a row**. Check what each writer puts in the "who" column; one column often holds several
   kinds of id (user, contact, company, 0 for system), and they must not be merged or joined alike.
2. Give them a small look-first query (`look.sql` beside the profile): counts per event name with
   distinct people, first and last date, and null rates of each column, for the last week. No names
   or emails. Ask them to export **with a header row**.
3. From that result write the real `pull.sql`: one row per day, event and person id, opaque ids
   only, covering the period and the comparison period. Tell them which environment to run it on.
4. The `pull.*` script then takes `--csv <their file>` as well as `--from` and `--to`. It must cope
   with a missing header row and quoted commas, and report how many lines it skipped.

Either way, map the source onto this model:

| The report needs | Find the column or property for |
|---|---|
| When | event time |
| Who | a stable person id (never show names or emails). **Check it is one kind of id**, see below |
| Which customer | account, company or workspace, where the product has them |
| One visit | session id, or infer a visit from gaps over 30 minutes |
| What happened | event name: a view, a click, a save, an error |
| Where | the feature: screen, route, tab or area. Check it is not one page with tabs held in state |
| What was pressed | the control's label or id |
| How it went | success, error, status, how long it took |
| On what | device and app (web, phone browser, mobile app) |
| As whom | role or plan |

**Check what the "who" column really holds, per event.** One column often carries several kinds of
id: a user id for signed-in actions, a contact or invitee id for actions taken from an email link, a
company id, 0 for the system. Find every place in the code that writes a row and note which id each
event gets. Signs in the data: an event whose people match no account, id ranges that differ by
event, an event with exactly as many "people" as accounts. Then:

- Keep each kind apart in the pull (prefix the id with its kind) and never add them into one
  "people" number without saying so; the same person can appear once per kind.
- Join to accounts only for the kind the join was written for. A join on the wrong kind does not
  fail, it returns wrong companies.
- An event keyed by company counts companies, not people. Say so on the chart.

**The event log is rarely the only source.** Most products also record usage in their ordinary
tables: who-created and when-created columns on the things people make, and status dates on things
that move through stages (sent, viewed, accepted, declined, completed).

Use them to fill gaps, not by default. Where an analytics tool or event log already records the
product's core actions (creating, sending, submitting), that is the source and the tables are not
needed. Go to the tables only for what the main source lacks: list the core actions from the code,
tick the ones the main source has an event for, and pull the rest from the tables. Never count the
same action from both. Then:

- Each created row is an event: "made a <thing>", by that person, on that day. This is usually the
  only record of the product's core work (creating, uploading, submitting), which a log of clicks or
  audited actions often leaves out.
- Check what each who-created column points at (follow the foreign key) and map it to the same
  person id as the event log, so one person is not counted twice. Some tables have two such columns
  for two kinds of actor.
- Status dates on one row give a funnel for free: of the things started in the period, the share
  that reached each later stage. Count things here, not people, and remember the newest ones have
  had less time.
- A single "last updated" or "viewed on" column holds one moment, not a history. Do not count it as
  events.

**Note what the source cannot show.** For each row of the model with no column behind it, write
"not recorded" in the profile. A log of named actions (an audit trail, a table of business events)
has no views, visits, time, flows or errors; that changes what the report can be, see step 2.

Write what you learned to `.claude/usage-analyzer/profile.md`: where the data is, the exact command
or connector that reads it, the mapping, who is left out and how to spot them, how a "feature" is
named in this product and where the list of features lives in the code, display names for raw ids,
and every trap you hit. Put the queries in a script beside it (`pull.*`) that takes `--from` and
`--to` and writes `data.json`. No secrets in either file. Show the person the mapping in five lines
and carry on.

## 2. Pull the numbers

Dates are inclusive. With no dates given, use the last 30 full days and say so. Always pull the
same number of days before as a comparison period.

`data.json` is `{ "params": {...}, "<table>": [ {flat row}, ... ] }`. Aggregates only: no row per
person, no emails, no names. Aim for these tables, under whatever names fit the product:

| Table | Rows |
|---|---|
| overview | one row: people, accounts, sessions, clicks, time, errors, each with its previous-period value |
| daily | per day: people, sessions, clicks. Also per day and role or segment |
| features | per feature: people now and before, opens, minutes, clicks, saves, errors |
| feature daily | per day and feature: clicks, people |
| feature by segment | per feature and role or plan |
| clicks | per feature and control: clicks, people |
| flows | from feature, to feature: moves, people |
| saves | per action that changed something: people, times, failures |
| friction | errors by place; slow requests; one person pressing one control 4+ times in a minute |
| accounts, segments, devices | who the activity comes from |

**When the source is thin**, build only the tables it can fill and leave the rest out; do not
approximate a missing one (logins are not sessions, event counts are not time). With only named
actions and a person id you can still get:

| Table | Rows |
|---|---|
| overview, daily | people and accounts, per kind of id, with the previous period |
| actions | per action: people and times, now and before, grouped into feature areas by name |
| unused | actions in the code's list with no rows |
| breadth | people by how many feature areas they touched, including "signed in and nothing else" |
| retention | people active in both periods, new, and gone |
| concentration | share of activity from the top one and top ten accounts |
| accounts | per account: people and times |

The report then has fewer sections, and its first proposal is usually the specific tracking that is
missing, named concretely (which library call, on which service). Put everything else the source
could not show under `gaps`, not in a chart.

## 3. Clean the audience before reading anything

Look at the accounts table first. Staff, test, demo, QA and sandbox accounts are routinely most of
a raw log.

Unless the profile already says who is left out, **show the person the top twenty accounts** by
people, with people and activity for each, mark the ones that look like staff, test or demo (the
owner's own company name, "test", "demo", "QA", "sandbox", one account with implausible volume), and
ask once: leave out the marked ones / leave out nobody / I will say which. Write the answer and how
to spot those accounts into the profile so the next run does not ask.

Leave them out, pull again, and say in the report how many were dropped. If the answer was
"nobody", say in the report's scope which likely-internal accounts are still in. If one customer carries most of what is left, pull the others
separately as well so they are not drowned out.

## 4. List what exists, so "nobody uses it" is visible

A feature with no use has no rows. Get the list of features from the code (the profile says where)
and compare. A visible feature that is missing, or opened and left, is a finding. A hidden or
switched-off one is not.

Check the tracking the same way, in both directions. An event that is defined but that no code
writes is dead tracking, not an unused feature: search for where each event name is written before
calling a feature ignored. A feature with no event at all cannot appear in the data however much it
is used: list those under `gaps`.

## 5. Read it

- **Rank by people, then time and saves, never by raw event counts.** Polling screens and chatty
  events make huge counts with two people behind them.
- **Under 5 people is an anecdote.** Write "3 people", not a percentage or a trend.
- **Looked at is not used.** Many opens and little time is a hallway; readers and no saves is
  checking, not working.
- **Split by role and device before concluding.** An average across different kinds of user
  describes none of them.
- **A generic label with many clicks is a tracking gap**, not a popular button.
- **Repeated presses are a question, not a finding.** Open the component: is it a pager, a stepper,
  an add-row button?
- **An error with no status never got a response.** Count it apart from errors the server returned.
- **No rows does not prove no problem.** Check what the pipeline drops.
- **"Active" means did the thing the product is for**, not signed in or loaded a page. Pick the one
  or two actions that deliver the value (sent, submitted, published, downloaded) and count people
  who did them. Report sign-ins beside that number, never in place of it.
- **A flat total can hide two opposite moves.** Before writing "no change", split it: one segment
  growing while another shrinks is the finding.
- **Say what else changed in the period**: a release, an outage, a holiday week, a big customer
  onboarding. Put it next to the comparison it distorts.

Measures worth pulling when the data allows, and how to read them:

| Measure | How | Read it as |
|---|---|---|
| New, returning, back, gone | people in this period only / in both / in this one and an older one but not the last / in the last only | who the audience is made of; a stable total with high turnover is not a stable audience |
| Retention by cohort | group people by the week of their **first ever** event (pull that date; first seen inside the window is not it), then the share active 1, 4 and 12 weeks later | the shape before the numbers: falls then flattens is a core that stays; falls to zero is curiosity; a straight decline is a leak |
| Activation | among new people, the share who did the value action in their first week, and how long it took | the step that most separates those who came back from those who did not is where to work |
| Frequency | active days per person in the period, as a distribution, not an average | daily tool, weekly task, or once-a-project; judge a feature against the rhythm of its job, not against daily use |
| Step-to-step | of the people who did step A, the share who did step B, in order, per segment | the biggest drop, then which segment causes it, then whether that segment is new |

Do not quote a benchmark from elsewhere as a verdict. Compare the product with its own previous
period and say what rhythm the job itself would predict.

**Test every chart and number before it goes in: if this moved 10% next month, what would anyone do
differently?** With no answer, leave it out. Totals that only ever grow (all-time sign-ups, total
events) fail this test every time.

## 6. Write `report.json` in the run folder

Short: a cover, three or four sections with two to four widgets each, five to eight proposals.
Leave out anything nobody would act on. A widget's `title` states the finding ("Most people only ever open
Search"), not the measure ("Clicks by control").

```json
{
  "product": "Your product", "title": "How people use the web app", "period": "1-30 Nov 2026",
  "scope": "120 people in 14 accounts. Staff and 6 test accounts left out.",
  "headline": "One or two sentences: the single most important thing.",
  "labels": { "team-settings": "Team settings" },
  "kpis": [
    { "label": "People", "value": { "from": "overview", "field": "users" }, "prev": { "from": "overview", "field": "users_prev" } },
    { "label": "Slowest feature", "value": "8", "unit": " s", "note": "Search, slowest 5%" }
  ],
  "findings": ["Three to five numbered sentences, each with its number."],
  "sections": [
    { "title": "Who uses it", "lead": "One or two sentences.", "widgets": [
      { "type": "line", "title": "...", "takeaway": "...", "from": "daily", "x": "day", "series": [{ "field": "users", "name": "People" }] },
      { "type": "bars", "span": 1, "title": "...", "from": "tabs", "label": "tab", "value": "minutes", "note": "{users} people", "top": 8, "highlight": ["team-settings"] }
    ] }
  ],
  "proposalsLead": "One sentence on how the list is ordered.",
  "proposals": [
    { "title": "...", "problem": "What people run into.", "evidence": "The numbers, and which tables.",
      "who": "Who it helps, how many.", "how": ["First step", "Second step"], "measure": "The number that should move.",
      "impact": "high", "effort": "small", "confidence": "high" }
  ],
  "method": "One paragraph: source, dates, filters.",
  "gaps": ["What the data could not show."]
}
```

Widgets (`span: 1` is half width; `**bold**` is the only markup in text):

| `type` | Shows | Fields |
|---|---|---|
| `bars` | a ranking: features by people, controls by clicks | `from`, `label`, `value`, `note` template, `unit`, `where`, `exclude`, `top`, `highlight` |
| `line` | change over time, one axis | `from`, `x`, then `series: [{field, name}]` or `group` + `value` + `only` |
| `sparks` | one small trend card per feature | `from`, `group`, `x`, `value`, `unit`, `also: {field, unit}`, `only`, `top` |
| `split` | one whole in up to 4 parts: roles, devices | `from` or `data`, `label`, `value` |
| `stats` | two to four big numbers with a sentence | `items: [{value, label, note}]` |
| `table` | at most six rows of words, such as what is ignored | `columns`, `rows` |

Point at `data.json` with `from` wherever you can, so numbers are not retyped. Use inline
`data: [{label, value, note}]` only for something you had to add up or rename yourself, and
`where: { "tab": "team-settings" }` to chart one feature's controls. `labels` turns raw ids into the
names people see on screen, everywhere.

Proposals: `impact` and `confidence` are low, medium or high; `effort` is small, medium or large.
Confidence is high only with 5 or more people and more than one table agreeing. `how` is concrete
enough to hand to a developer: what changes on which screen. Order them by evidence, strongest
first; the renderer draws the impact-against-effort map from them.

Name no individual. If a label in a chart would show a person or one of a customer's own clients,
rename it with `labels`, add the rows up under a plain name, or leave them out with `exclude`.
Naming a customer company is fine where the finding is about that company; say the report is
internal when you hand it over.

## 7. Render, look, hand over

```bash
node <skill>/render.mjs reports/usage-insights/<from>_<to>
```

It writes `report.html` and `report.pdf`, and prints a `warning:` line for anything that drew but
is wrong: a field name that matches no row, a filter that matches nothing, a split with more than
four parts, a raw id shown as a label. Fix every warning before looking. It also writes one
`page-N.png` per PDF page; read those images, they are the real page breaks. **Open the PDF and look at every page** for overlapping
labels, a chart that says nothing, an empty half page; fix `report.json` and render again. Then
give the person the file with the three most important findings in the message.

## Common mistakes

| Mistake | Instead |
|---|---|
| Querying before asking where the data is, or guessing the source | Step 1, then write the profile so nobody is asked twice |
| Asking for a key or password in chat | An environment variable name or a signed-in tool |
| Analysing the raw pull | Leave out staff and test accounts first |
| A chart per table | Only charts someone would act on, each titled with its finding |
| Ranking by event count | People, then time and saves |
| One average across every kind of user | Split by role and device |
| "Improve onboarding" as a proposal | What changes, on which screen, and the number that should move |
| Proposing to add tracking the product already has | Read the profile; name the specific control that is missing a label |
| "Add analytics" as a proposal | Name each event, what triggers it and its properties; follow the naming the product already uses; carry the person id and the account id; no names, emails or free text in properties; one wrapper, not calls scattered through components |
| Counting sign-ins as active users | Count people who did the value action; show sign-ins beside it |
| Saying something is "not recorded" after checking only the event log | Search the tables for who-created, when-created and status-date columns first |
| Calling a feature unused when its event is never written | Search for the writer first; dead tracking goes under gaps |
