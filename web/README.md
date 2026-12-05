# Design Bible (React)

A React + TypeScript single-page app for learning design patterns. Design
patterns, best practices, and a quiz for engineers — it includes a searchable
index of the 23 Gang of Four patterns, a best-practices knowledge hub, and a
set of modern Who Wants to Be a Millionaire-style quizzes covering design
patterns, algorithms & data structures, and engineering best practices.

![Index page](docs/screenshots/index-page.png)
![Quiz page](docs/screenshots/quiz-page.png)
![Quiz win celebration](docs/screenshots/quiz-win.png)
![Algorithms quiz page](docs/screenshots/algorithms-quiz-page.png)
![Best practices quiz page](docs/screenshots/best-practices-quiz-page.png)

## Pattern detail pages

Every card in the catalog links to `#/patterns/<slug>`, a detail page with the
pattern's participants, trade-offs, common pitfalls and related patterns. Every
page also shows code examples in C#, Java, React, Python, Go and Rust. The
snippets live in
[`src/data/pattern-examples.ts`](src/data/pattern-examples.ts) and are also
rendered into the root `README.md` by `scripts/generate-readme.ts`, so the site
and the README cannot drift. Some snippets are also compiled and run by the
[code example tests](#testing). The deep-dive prose lives in
[`src/data/pattern-details.ts`](src/data/pattern-details.ts).

Search and category filters are mirrored in the URL (`#/?q=undo&category=Behavioral`),
so a filtered view can be shared or reloaded. The navigation bar also carries a
theme toggle that defaults to the operating system colour scheme and stores an
explicit choice in `localStorage`.

![Observer pattern detail page](docs/screenshots/pattern-detail-observer.png)
![Light theme with deep-linked filters](docs/screenshots/light-theme-index.png)

## Best-practice skills

Each best-practices section links to a matching Copilot agent skill in
[`.github/skills`](../.github/skills), so the same guidance can be applied while
writing or reviewing code:

- [Front-End](../.github/skills/frontend-best-practices/SKILL.md)
- [Backend](../.github/skills/backend-best-practices/SKILL.md)
- [Database Design](../.github/skills/database-design-best-practices/SKILL.md)
- [AI First](../.github/skills/ai-first-best-practices/SKILL.md)
- [SOLID Principles](../.github/skills/solid-principles/SKILL.md)

![Backend best practices with skill link](docs/screenshots/best-practices-backend.png)
![SOLID principles best practices](docs/screenshots/best-practices-solid-principles.png)
![Algorithms and data structures with code examples](docs/screenshots/algorithms-data-structures.png)

## Tough interview questions

`#/interview-questions` collects the hardest design pattern and system design
interview questions (thread-safe Singleton, undo/redo, Visitor, URL shortener,
distributed rate limiter, news feed, chat, Dynamo-style key-value store,
payments, crawler, ride matching and more). Each question explains why it is
tough and hides a complete solution — design notes, a working code sample and
likely follow-ups — behind a "Show complete solution" toggle. The content lives
in [`src/data/interview-questions.ts`](src/data/interview-questions.ts).

![Tough interview questions page](docs/screenshots/interview-questions.png)
![Expanded rate limiter solution](docs/screenshots/interview-questions-solution.png)

## System design interview questions

`#/system-design` collects 36 system design prompts that candidates have
publicly reported at Google, Amazon, Microsoft, Meta, OpenAI, Anthropic, Apple
and other companies, grouped into **Easy**, **Medium** and **Hard**. Difficulty
and company filters are mirrored in the URL (for example
`#/system-design?difficulty=Hard&company=OpenAI`), so filtered views can be
shared and survive a reload.

Each question lists what interviewers look for and hides a detailed solution
that follows a 45-minute interview: requirements, back-of-the-envelope
estimates, API, data model, an architecture diagram with its request flow, deep
dives, trade-offs, failure modes, reference code and follow-up questions with
answers. The page also includes an answer framework and an estimation cheat
sheet.

Company tags are a guide, not a guarantee. Companies do not publish their
interview questions, so the tags reflect public candidate reports and
interview-prep compilations, and prompts vary by team and over time.

The page is code-split, so its content is only downloaded when it is opened.
Each question lives in its own file under
[`src/data/system-design/`](src/data/system-design/) and is listed in
[`src/data/system-design-questions.ts`](src/data/system-design-questions.ts).

![System design questions grouped by difficulty](docs/screenshots/system-design.png)
![Expanded URL shortener solution](docs/screenshots/system-design-solution.png)

## Getting started

```bash
cd web
npm install
npm run dev
```

## Deployment

- Production builds use `VITE_BASE_PATH` so the app can be deployed under the
  repository GitHub Pages path. The deploy workflow takes it from the Pages URL
  reported by `actions/configure-pages`, so it follows repository renames.
- Pushes to `main` automatically build `web/dist` and deploy it to GitHub
  Pages.
- Each deployment writes `build-info.json` (commit SHA, ref and build time) into
  the published site, and the workflow fails if the live site does not serve the
  commit that was just deployed. Check
  https://charles2ke.github.io/Open-Design-Patterns/build-info.json to confirm what
  is currently live.
- Default production URL: https://charles2ke.github.io/Open-Design-Patterns/

## Scripts

| Script | Description |
| --- | --- |
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Type-check and build for production |
| `npm run preview` | Serve the production build |
| `npm run lint` | Lint with oxlint |
| `npm test` | Run unit + scenario tests (Vitest) |
| `npm run test:coverage` | Run tests with coverage (100% thresholds enforced) |
| `npm run test:e2e` | Run Playwright end-to-end scenarios |

## Folder structure

```
web/
├── index.html
├── playwright.config.ts      # E2E test configuration
├── vite.config.ts            # Vite + Vitest (unit test) configuration
├── docs/screenshots/         # UI screenshots
├── src/
│   ├── components/           # Presentational components (+ __tests__)
│   ├── data/                 # Static GoF pattern catalog (+ __tests__)
│   ├── hooks/                # Reusable state logic (+ __tests__)
│   ├── pages/                # Page-level composition (+ __tests__)
│   ├── styles/               # Global stylesheet
│   ├── test/                 # Test setup files
│   ├── types/                # Shared TypeScript types
│   ├── utils/                # Pure helpers (+ __tests__)
│   ├── App.tsx
│   └── main.tsx
└── tests/e2e/                # Playwright scenario tests
```

## Testing

- **Unit tests** (`src/**/__tests__`) cover every component, hook, util, the
  data set and the app entry point. Coverage thresholds are set to 100% for
  statements, branches, functions and lines.
- **Scenario tests** cover complete user journeys across index, best-practices,
  quiz and system design flows both at the component level with Testing Library
  and end-to-end in a real browser with Playwright.
- **Code example tests** in [`../snippet-tests`](../snippet-tests) run Go, Python
  and C# regression tests against snippets copied out of
  `src/data/pattern-examples.ts` by `scripts/extract-snippets.ts`. Run
  `scripts/test-snippets.sh` from the repository root (it needs Node.js, Go,
  Python 3 and the .NET SDK). CI runs the same script in the
  **Code Example Tests** job. To test another snippet, add it to the targets in
  `scripts/extract-snippets.ts` and put its test next to the generated file.
