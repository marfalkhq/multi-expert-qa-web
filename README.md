# Multi-expert Q&A — the browser edition

A static, single-page version of the multi-expert Q&A system: a **router** picks specialists, each **specialist** fetches from its own public source, and an **aggregator** returns one answer with the source links. It runs entirely in the browser. No Python, no install, no API key, no backend, no build step.

This is the "anyone can open it from a link" companion to the Python CLI/web version of the same system: same router, same specialists, same aggregator, but nothing to install.

**Live demo:** https://marfalkhq.github.io/multi-expert-qa-web/

## What it does

1. **Router** — keyword rules (Arabic and English, no model) classify the question, split compound questions at "and" / "و", and pick the specialists plus the part of the question each one gets.
2. **Specialists** — five of them, each calling its own public API directly from your browser:
   | Specialist | Source | Endpoint |
   |---|---|---|
   | General knowledge | Wikipedia (Arabic / English) | `ar.wikipedia.org` / `en.wikipedia.org` `w/api.php` |
   | Country statistics | World Bank Open Data | `api.worldbank.org/v2` |
   | Exchange rates | Frankfurter (ECB reference rates) | `api.frankfurter.dev/v1` |
   | Exchange rates, fallback | open.er-api.com (ExchangeRate-API free tier) | `open.er-api.com/v6` |
   | World Cup football | openfootball | `raw.githubusercontent.com/openfootball/worldcup.json` |
   | Research | PubMed E-utilities | `eutils.ncbi.nlm.nih.gov` |
3. **Aggregator** — keeps only grounded answers, merges them into one answer, lists which specialists contributed, and links every source. If nothing is grounded it says so in plain language instead of guessing.

## Screenshots

Phone-viewport screenshots were taken on the deployed page at https://marfalkhq.github.io/multi-expert-qa-web/ :

- Arabic, RTL: "كم عدد سكان مصر؟" answered from the World Bank with 118,365,995 people for 2025, plus the contributor chip and the source link.
- English, LTR: "What is the capital of Japan?" answered from Wikipedia.

## Every source was tested from a browser before it was used

Each endpoint was called with a browser `Origin` header and had to return `Access-Control-Allow-Origin` before it went into the page. What that test changed:

- **`api.frankfurter.app` is dead for browsers** — it 301-redirects to `api.frankfurter.dev` and the old host answers `404 {"message":"not found"}`. The page uses `api.frankfurter.dev/v1` directly.
- **The ECB does not publish every currency.** `?base=USD&symbols=EGP` returns no `EGP` rate (the ECB covers ~30 currencies, not the Egyptian pound, riyal or dirham). Rather than refuse the most likely Arabic question, the currency specialist falls back to `open.er-api.com`, a free keyless source that is CORS-enabled, and the answer says so in the text and in the source link.
- **PubMed works client-side** (`eutils.ncbi.nlm.nih.gov` sends `Access-Control-Allow-Origin: *`), so the research specialist stayed. Nothing had to be dropped for CORS.
- **openfootball is served from `raw.githubusercontent.com`**, which also sends `Access-Control-Allow-Origin: *`. The `github.com` HTML pages do not, so the page always reads the raw JSON.

`README` note: if a source is unreachable at request time (offline, rate limit, 5xx) the specialist reports "could not reach the source" and the answer card says so, instead of pretending there was no data.

## Refusing instead of guessing

The page refuses, in the question's language, when:

- no specialist matches the question (opinions, recommendations, weather, writing requests, "who will win", anything about tomorrow);
- the specialists ran but none returned a grounded answer (e.g. a Wikipedia page that matched only loosely, or a country/indicator the World Bank has no value for);
- the sources could not be reached at all (a separate message, so you know it was the network, not the data).

Example of the second case: ask *"من هو مؤسس مايكروسوفت؟"* and, unless a Wikipedia sentence actually covers both "مؤسس" and "مايكروسوفت", you get "no grounded answer" rather than a plausible-sounding paragraph from an unrelated page.

## Run it locally

```bash
git clone https://github.com/marfalkhq/multi-expert-qa-web
cd multi-expert-qa-web
python3 -m http.server 8000    # or just open index.html
```

Then open http://localhost:8000.

## How it maps to the Python project

| Python (`multi-expert-qa`) | This page (`app.js`) |
|---|---|
| `router.py` — `route()`, `classify_clause()`, Arabic normalisation | `routeQuestion()`, `classifyClause()`, `normAr()`, `splitArabicWaw()` |
| `specialists.py` — `WikipediaSpecialist`, `WorldBankSpecialist`, `CurrencySpecialist`, `SportsSpecialist`, `ScienceSpecialist` | `wikipediaAnswer()`, `worldbankAnswer()`, `currencyAnswer()`, `sportsAnswer()`, `scienceAnswer()` |
| `aggregator.py` — `ask()`, `aggregate()` | `ask()` |
| `web.py` — the HTML page | `index.html` + `app.css` + `app.js` |
| `fetcher.py` — cache + retry | `getJSON()` (timeout + abort; no cache) |

The scoring, the Arabic normalisation and the routing rules are ports of the Python logic, not a rewrite: same stop words, same Arabic prefix stripping, same "accept a page only if its sentence covers the question" rule, plus a search-rank prior and a penalty for pages about future/proposed things.

## Known limits

- **Wikipedia** is the only general-knowledge source, so questions whose answer is not in a Wikipedia lead section will often be refused.
- **Arabic morphology** is handled with light prefix stripping and a small synonym table (مؤسس/أسس, اخترع/اختراع...), not a stemmer. Some phrasings will be refused that a human would answer.
- **World Bank** covers four indicators (population, GDP, life expectancy, surface area) and ~55 countries by name.
- **Football** is the World Cup only; there is no free, keyless source for league data.
- **PubMed** returns paper titles, which is evidence of research activity, not a medical answer. The Arabic→English topic mapping is a small glossary.
- The router is keyword-based by design (same as the Python project): a question phrased far from these keywords gets refused.

## Files

```
index.html   the page shell (Arabic-first, RTL, language toggle)
app.css      styles (mobile-first, light/dark, RTL-aware)
app.js       router + five specialists + aggregator + UI
README.md    this file
README.ar.md Arabic version
LICENSE      MIT
docs/        screenshots
```

MIT licensed. No tracking, no cookies, no analytics; the only network calls are the source APIs listed above.
