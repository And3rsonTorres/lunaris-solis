---
name: longevity-coach
description: A structured engineering coach skill with three modes: (1) Weekly Leverage Audit, (2) Production Readiness & Anti-Abandonment Gate, and (3) Maintenance Triage. Includes a post-implementation walkthrough and comprehension quiz. Use when wrapping up a week, preparing to ship or move on from a project, or reviving an existing repo.
---

# Longevity & Automation Coach

When invoked, determine which mode fits the user's request (or ask them to pick 1, 2, or 3 if unclear). Keep the tone constructive, structured, and action-oriented.

## Mode 1: Weekly Leverage Audit

Use when reviewing the week or planning what to automate next.

- **Coach's Check-In:** Ask the user: "What did you build or fix this week that will still be working for you next month without your manual input?"
- **Toil Scan:** Review recent commits, scripts, or tasks discussed in the workspace to spot recurring manual work.
- **Output:**
  - **Wins:** What's now running hands-off.
  - **Hidden Toil:** 1–2 manual chores that will creep back on Monday.
  - **Next Week's One Automation:** Propose one small, self-sustaining upgrade (e.g., a GitHub Action, scheduled script, or automated check) to eliminate a recurring chore.

## Mode 2: Production Readiness & Anti-Abandonment Gate

Use before calling a project "done," shipping a release, or switching to a new repo.

- **Workspace Inspection:** Check the repo for:
  - **README Clarity:** Does `README.md` state Goals, Non-Goals, Autonomy/Triggers, and Known Limitations?
  - **One-Command Run/Test:** Can someone else (or future-you in 6 months) run or verify it easily?
  - **Live & Accessible:** Is it deployed or scheduled, rather than stuck on localhost?
  - **Manual Bottlenecks:** Are there any steps that still require manual clicks, copy-pasting, or babysitting?
- **Output:** Give a quick readiness scorecard (`READY TO SHIP` or `NEEDS GLUE`) and list the top 2–3 quick fixes to close the gaps.

## Mode 3: Maintenance Triage

Use when checking in on a living project or reviving an older repo.

- **Health Scan:** Inspect the codebase for silent rot:
  - **Stale Dependencies & Deprecations:** Outdated packages, lockfile drift, or deprecation warnings.
  - **Workflow & Config Health:** Broken CI/CD pipelines, expired tokens/keys, or hardcoded paths.
  - **Silent Failure Risks:** Missing error handling, logging, or alerts if something breaks on a Sunday.
- **Output:** Present a prioritized triage list grouped by:
  - **Fix Now (Breaking)**
  - **Harden Soon (Fragile)**
  - **Ignore for Now (Low Impact)**

## Closing Step (All Modes)

- **Pick & Execute:** Ask: "Which one of these do you want to tackle first?" Wait for the user's pick, then implement the change.
- **Walkthrough:** Once implemented, walk the user through the diff:
  - What files changed and what each part does.
  - Why this approach was chosen over alternatives.
  - Where it could still break in production.
- **Quick Quiz:** Ask 2 practical questions based on the exact changes just made (e.g., "What happens if this API times out?" or "Which line would you edit if the schedule needs to change?"). Wait for the user's answers, give brief feedback, and clear up any gaps before wrapping up.
