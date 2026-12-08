import { expect, it } from "vitest";
import { issueToken, referralHash } from "./referral-token.service";
it("issues independent opaque credentials and hashes them in a distinct keyed domain", () => {
  const token = issueToken();
  expect(token).toMatch(/^[\w-]{43}$/);
  expect(issueToken()).not.toBe(token);
  expect(referralHash("one", token)).toMatch(/^[0-9a-f]{64}$/);
  expect(referralHash("one", token)).not.toBe(referralHash("two", token));
});
