/**
 * BROWSER STORAGE THAT BELONGS TO WHOEVER IS SIGNED IN.
 *
 * One registry, because the failure mode here is forgetting. The query cache
 * was cleared on sign-out and localStorage was not, so a half-finished tenancy
 * — a party id, a unit id, a rent, a term — sat in this browser after its
 * author signed out, and the next person to open the wizard on a shared office
 * machine resumed it. They may well have had no scope over that unit at all.
 *
 * Nothing here is a security boundary: the API and RLS decide what any of these
 * ids can actually do. It is a privacy and correctness one. Work in progress is
 * the author's, and a form that silently prefills itself from a stranger's
 * session is wrong even when every field in it is harmless.
 *
 * ADD A KEY HERE THE MOMENT YOU WRITE ONE. The test for whether it belongs is
 * not "is it sensitive" but "would it be wrong under a different name". A
 * remembered display currency would not be; anything derived from a specific
 * account's data would.
 *
 * Deliberately NOT here:
 *   rentroll.display-currency      a view preference, per device by design
 *   rentroll.first-run.dismissed   a nudge, documented as per browser
 *   rentroll.apply.<slug>          a public applicant's own draft, no session
 */
export const ORG_STORAGE_KEY = "rentroll.organisationId";
export const TENANCY_WIZARD_STORAGE_KEY = "rentroll.tenancy-wizard";

const PER_ACCOUNT_STORAGE_KEYS = [ORG_STORAGE_KEY, TENANCY_WIZARD_STORAGE_KEY] as const;

/**
 * Empties this browser of the signed-in account's leftovers.
 *
 * Every access is guarded: private browsing and a storage-disabled browser both
 * throw on touch, and failing to clear one key must not abandon the rest — nor
 * stop a sign-out that is already under way.
 */
export function clearAccountStorage(): void {
  if (typeof window === "undefined") return;
  for (const key of PER_ACCOUNT_STORAGE_KEYS) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Storage unavailable. There is nothing stored to leak either.
    }
  }
}
