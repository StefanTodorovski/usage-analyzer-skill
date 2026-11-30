# usage-analyzer

A Claude Code skill that turns a product's usage log into a short PDF report: who uses the
product, which features are used or ignored, where people repeat work or get blocked, and a ranked
list of what to improve or build, each tied to the numbers behind it.

It works in any project. The first time it runs in a project it asks where the usage data is
stored (a database, an analytics tool, an export file), looks at the data, and saves what it
learned to `.claude/usage-analyzer/profile.md` in that project so it does not ask again.

## Install

```
git clone https://github.com/StefanTodorovski/usage-analyzer-skill ~/.claude/skills/usage-analyzer
```

On Windows PowerShell the folder is `$env:USERPROFILE\.claude\skills\usage-analyzer`.

## Use

In Claude Code, inside the project you want analysed:

```
/usage-analyzer
```

or just ask: "what do people actually do in the app this month?"

With no dates given it covers the last 30 full days and compares them with the 30 days before.

## What you get

In `reports/usage-insights/<from>_<to>/` in your project (git-ignored):

- `report.pdf`: cover with the headline and key numbers, three or four sections of charts, five to
  eight proposals with an impact-against-effort map, and a list of what the data could not show
- `report.html`, and one `page-N.png` per PDF page
- `data.json`: the aggregates behind every chart (no rows per person, no names or emails)

## Requirements

- Claude Code
- Node.js 18 or newer
- Chrome or Edge, for the PDF (set `CHROME_PATH` if it is somewhere unusual)
- For page images: Windows, or `pdftoppm` from poppler on macOS and Linux

`render.mjs` has no dependencies. Check it with `node render.mjs selftest`.

## Privacy

The skill never asks for a password, key or token in chat, reports aggregates only, and names no
individual. Run folders hold your usage data, so the skill adds them to `.gitignore`.

## What it cannot do

It shows what people do, not why. It can only see what your product records: a log with no page
views, timings or errors gives a thinner report, and the skill says so in the report instead of
guessing.
