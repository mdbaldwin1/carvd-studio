import { sql } from "drizzle-orm";
import { licenses } from "../database/schema";

// A provider correction can restore the current key, including a manually issued successor.
export const heldByStripe = sql<boolean>`${licenses.status}<>'active'
  and ${licenses.adminRevokedAt} is null and ${licenses.replacedByLicenseId} is null
  and exists (select 1 from entitlements e join purchases p on p.id=e.source_id
    where e.id=${licenses.entitlementId} and e.source_type='purchase'
      and e.status<>'active' and p.provider='stripe')`;
