# Delivery Hold Reporting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Report reversible Stripe delivery holds separately from actionable pending delivery work.

**Architecture:** Share one SQL predicate between the delivery worker and operational summary. Preserve held outbox rows, exclude them from pending/retry counts, add a held metric, and render it in the existing admin delivery section.

**Tech Stack:** NestJS, Drizzle/PostgreSQL, React, Vitest

**Spec:** `docs/superpowers/plans/2026-12-04-delivery-hold-reporting-design.md`

## Global Constraints

- Preserve reversible Stripe refund/dispute recovery behavior.
- Do not expose customer, license-key, or provider identifiers in summary output.
- Update `[Unreleased]` in `CHANGELOG.md` because admin reporting changes are user-visible.

## Review Focus

- Ordinary pending jobs remain actionable pending work.
- Held jobs are not counted as pending retries even if attempts are nonzero.
- Admin-revoked and replaced licenses are not classified as reversible holds.
- Non-Stripe revoked purchases are not classified as Stripe holds.
- The UI remains tolerant of partial/older summary payloads.

---

### Task 1: Shared hold classification and API summary

**Files:**

- Create: `packages/api/src/delivery/delivery-restrictions.ts`
- Modify: `packages/api/src/delivery/delivery.service.ts`
- Modify: `packages/api/src/admin/operational-summary.ts`
- Test: `packages/api/src/admin/admin.e2e-spec.ts`

**Interfaces:**

- Produces: exported `heldByStripe` SQL predicate used by worker and summary.
- Produces: summary field `deliveryHeld: number`.

- [ ] Add an integration test with one ordinary pending job and one held Stripe job; assert `deliveryPending: 1`, `deliveryHeld: 1`, and `deliveryRetrying: 0`.
- [ ] Run the focused test and confirm it fails because `deliveryHeld` is absent and pending is `2`.
- [ ] Extract the existing worker predicate and update the summary counts.
- [ ] Run the focused API test and full API checks.

### Task 2: Admin dashboard and release note

**Files:**

- Modify: `packages/website/src/pages/admin/AdminDashboardPage.tsx`
- Modify: `CHANGELOG.md`

**Interfaces:**

- Consumes: summary field `deliveryHeld`.

- [ ] Add "Held by payment restriction" to the License delivery section.
- [ ] Update the changelog.
- [ ] Run website lint, typecheck, and tests.
