# Delivery Hold Reporting Design

## Intent

Keep reversible Stripe refund/dispute delivery holds recoverable while making the admin dashboard distinguish them from actionable pending work.

## Approach

Use the same database predicate as the delivery worker to classify Stripe-restricted jobs. The operational summary will exclude held rows from pending and retry totals, add a `deliveryHeld` total, and the admin dashboard will label it "Held by payment restriction."

Deleting the row was rejected because a failed refund or won dispute can restore the purchase and should release the original delivery. Marking it failed was rejected because the job is not a terminal delivery failure.

## Verification

An API integration test will create one ordinary pending job and one held Stripe job, then assert pending `1`, held `1`, and retry `0`. Website checks will confirm the new metric renders without weakening existing summary behavior.
