<div align="center">

<img src="artifacts/agency-os/public/logo.svg" alt="Agency OS logo" width="88" height="88" />

# Agency OS

**One place to run a creative agency, from the first lead to the paid invoice.**

Clients, projects, content approvals, GST invoicing and payroll in a single self-hosted app.

[![CI](https://github.com/Amaann190/sem-8/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Amaann190/sem-8/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-20232A?logo=react&logoColor=61DAFB)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-5FA04E?logo=nodedotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-14%2B-4169E1?logo=postgresql&logoColor=white)

[Quick start](#quick-start) · [Features](#features) · [Documentation](#documentation) · [Contributing](#contributing)

</div>

<img src="docs/images/dashboard.png" alt="Agency OS dashboard with revenue, outstanding payments, clients, projects and tasks" width="100%" />

## About

Agencies often run on a mix of spreadsheets, chat threads and separate billing tools. Agency OS keeps that work in one app, so the team, the finances and the client all look at the same data. It works on desktop and mobile, and local development needs only Node.js.

## Features

| Area | What you get |
| --- | --- |
| **Clients and sales** | Client records with contract status and health, a sales funnel, proposals with share links, and a client portal |
| **Projects and tasks** | Projects, subprojects and milestones, task dependencies, team workload and meetings |
| **Content** | Ideation, a content calendar, scripts and shot lists, and two-step approval by the manager and the client |
| **Finance** | GST invoices, quotations, purchase orders, expenses, vendors, a GST ledger, an overview of late payments, and Excel and PDF export |
| **People** | Attendance with corrections, leave, holidays, overtime, payroll with payslips, work reports and performance reports |
| **AI (optional)** | An AI command centre that runs on Ollama, OpenRouter or OpenAI, content calendar drafts, and daily reports on Telegram or WhatsApp |
| **Access control** | Roles and per-module permissions, enforced by the API. Nobody can give out access they don't have |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/content.png" alt="Content calendar showing scheduled posts by day" /><br /><sub><b>Content calendar</b></sub></td>
    <td width="50%"><img src="docs/images/sales.png" alt="Sales funnel with leads grouped by stage" /><br /><sub><b>Sales funnel</b></sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/invoices.png" alt="Invoices page with the monthly GST ledger" /><br /><sub><b>Invoices and GST ledger</b></sub></td>
    <td width="50%"><img src="docs/images/projects.png" alt="Projects page with status, priority and progress for each project" /><br /><sub><b>Projects</b></sub></td>
  </tr>
</table>

<sub>All names and figures in the screenshots are sample data.</sub>

## Quick start

You need [Node.js 22 or newer](https://nodejs.org) with npm 10 or newer. You don't need Docker or your own database: a local PostgreSQL comes with the npm packages.

**1. Install**

```bash
git clone https://github.com/Amaann190/sem-8.git
cd sem-8
npm ci
cp .env.example .env
```

**2. Choose your admin password**

Open `.env` and set `DEFAULT_ADMIN_PASSWORD`. The other values already work for local development.

**3. Start the database** and leave it running

```bash
npm run db:dev
```

**4. Start the app** in a second terminal

```bash
npm run dev
```

The first start builds the app and creates the tables, so it takes longer. Then open <http://localhost:3000> and sign in with the `DEFAULT_ADMIN_EMAIL` from `.env` and your password. The dashboard then lists the first steps, from your company details to the first quotation, until all of them are done.

To look around with sample data instead, fill the empty database with `npm run db:demo` (see [Demo data](docs/development.md#demo-data)).

## Architecture

```mermaid
flowchart LR
    Web["Web app<br/>React, Vite"] -->|"/api"| API["API server<br/>Express"]
    API --> DB[("PostgreSQL<br/>Drizzle ORM")]
    API --> Disk["Upload disk"]
    API -.->|optional| AI["Ollama, OpenRouter<br/>or OpenAI"]
    API -.->|optional| Chat["Telegram, WhatsApp"]
```

| Layer | Built with |
| --- | --- |
| Web | React 19, Vite 7, Tailwind CSS 4, Radix UI, TanStack Query |
| API | Node.js 22, Express 5, OpenAPI, Zod, JWT with refresh cookies |
| Data | PostgreSQL, Drizzle ORM, SQL migrations |
| Quality | TypeScript, ESLint, Vitest, Testing Library, Supertest, Playwright, GitHub Actions |

The repository is an npm workspaces monorepo:

```
artifacts/agency-os     Web app
artifacts/api-server    API server
lib/                    Database schema, API contract, money and permission rules
tests/                  Unit, frontend, integration, security, authorization and browser tests
docs/                   Guides
```

## Documentation

| Guide | Read it to |
| --- | --- |
| [Development](docs/development.md) | Set up hot reload and demo data, run scripts and tests, change the API contract, and find your way around the code |
| [Configuration](docs/configuration.md) | Look up the environment variables that matter |
| [Deployment](docs/deployment.md) | Deploy with Render, Docker or Vercel, upgrade an existing database, set up alerts and backups, and learn the one-server limit |
| [API notes](docs/api.md) | Send request bodies the API accepts, and use paging, filters, exports and password resets |
| [Security](docs/security.md) | See how sign-in and uploads are protected, who may call each API route, and what to rotate before going live |
| [Data model](docs/data-model.md) | See the tables, how they connect, and the content approval and sign-in flows |
| [Decision log](docs/decisions.md) | Learn why the project works the way it does, and look up ids cited in code comments |
| [Known limitations](docs/known-limitations.md) | Check what the app does not do, and what to do about it |

## Contributing

1. Create a branch from `main`.
2. Make your change and add a test for it.
3. Run the same checks as CI:

   ```bash
   npm run codegen    # only after a change to lib/api-spec/openapi.yaml; commit the result too
   npm run typecheck
   npm run lint
   npm test
   npm run test:e2e   # builds the app, then runs the browser tests (needs Edge or Chrome)
   ```

4. Open a pull request that says what changed and why.

`npm test` starts its own temporary database and never uses the one in your `.env`. Use npm only: the repository has a single `package-lock.json`.

Found a security problem? Tell a maintainer privately instead of opening a public issue.

## Team

Built as a semester team project by [Ashita-no-Kaushar](https://github.com/Ashita-no-Kaushar), who created the [original repository](https://github.com/Ashita-no-Kaushar/sem-8), and [Amaann190](https://github.com/Amaann190).
