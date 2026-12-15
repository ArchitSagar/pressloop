# PressLoop agent team

Ten Claude Code subagents live in `.claude/agents/`. Each is written as a senior with about ten years of experience in its field.

| Agent | Job | Writes code |
|---|---|---|
| ceo | Orchestrates, routes work, enforces done | no |
| architect | HLD, LLD, ADRs | docs only |
| developer | Implements with tests first | yes |
| reviewer | Reviews every diff | no |
| tester | Unit, time zone, repeat-run, live and end-to-end tests | tests |
| designer | Researches references, designs, polishes UI and motion | UI |
| devops | CI/CD, hosting, migrations rollout, backups | infra |
| operations | Daily workflow fit, runbooks, data quality | docs |
| security | Threat model, RLS, headers, secrets, audits | fixes |
| lawyer | Indian law risk register and draft policies | docs |

## How to run it
Run the CEO as the main agent, because only the main agent can delegate (subagents cannot spawn subagents):

```
claude --agent ceo
```

Then describe the work in plain words. You can also call any agent directly, for example "use the tester agent to check the sheet sync".

## Flow
1. **Architect** produces HLD and LLD in `docs/design/` (skip for a one-file bug fix).
2. **Developer** writes tests first, then code. Runs tests, typecheck and build.
3. **Reviewer, tester and security** run in parallel on the result.
4. **Gates, only when touched:** designer (any visible change), devops (build, deploy, migrations, secrets), operations (daily workflow, reminders, sync, emails), lawyer (personal data, retention, contracts, new third party, email or WhatsApp sending).
5. A gate failure goes back to the developer. Repeat until all gates pass.
6. **CEO** checks the evidence, commits and pushes to `main`.

Small fix: developer, reviewer, tester. Schema or infra change: all gates.

## Definition of done
- Design exists for anything non-trivial and the code matches it.
- `npm test`, `npm run typecheck` and the web build pass, with output seen.
- New logic has tests, and every bug fixed has a regression test.
- Anything with dates passes under UTC, Asia/Kolkata and a negative-offset zone.
- Anything that syncs, imports, sends or reminds was run at least three times in a row and changed nothing after the first run.
- It was exercised in the real environment (live Supabase test tenant, real Apps Script run on a sheet copy, real browser). A mock-only pass is reported as "not verified live" and is not done.
- RLS proven: tenant A cannot read tenant B and anon gets nothing. No secret in the web bundle.
- UI changes have desktop and phone screenshots, hover and focus states, reduced-motion support.
- Reviewer approved, security has no open critical or high findings, and operations and lawyer risks are fixed or accepted by the owner in writing.
- Docs and runbooks updated. Commit message is plain, with no AI attribution.

## Limits, said plainly
- The lawyer agent drafts and flags risk. It is not a lawyer. Have an Indian advocate review the privacy notice, terms and data processing agreement before a second client or any paid launch.
- "Unhackable" does not exist. The security agent aims at defence in depth: RLS, no secrets in the client, service key only in Apps Script, CSP and headers, dependency and secret scanning, audit logs, tested restore.
- Agents can be wrong and can claim success they did not earn. The CEO must ask for evidence, and you should spot-check live.
- Every added agent costs tokens. Use the small-fix path for small work.
