import { useEffect, useState } from "react";

/**
 * TRUE ONCE A PENDING REQUEST HAS BEEN PENDING LONG ENOUGH TO WORRY SOMEBODY.
 *
 * A spinner answers "is something happening". It does not answer "should I
 * still be waiting", and past a few seconds that is the only question the
 * person is actually asking. On the public application form — filled in by a
 * prospective tenant with no reason to be patient with us — a first request
 * that takes seven seconds while the API cold-starts looks exactly like a
 * broken button, and the rational response is to leave.
 *
 * So: silence for the first stretch, because most requests finish inside it and
 * a message that flashes up for 200ms is worse than none. After the threshold,
 * the caller shows a line of plain reassurance.
 *
 * The threshold is deliberately longer than a warm request and shorter than a
 * person's patience.
 */
export function useSlowPending(pending: boolean, thresholdMs = 2500): boolean {
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }

    const timer = setTimeout(() => setSlow(true), thresholdMs);
    return () => clearTimeout(timer);
  }, [pending, thresholdMs]);

  return slow;
}
