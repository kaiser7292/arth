import { markDrawerOpened } from "@/components/motion/drawer-motion";
import { useEffect, useMemo, useState } from "react";

export interface DrawerFlags {
  /** On a heading: the drawer is open; tap onToggle to flip it. */
  open?: boolean;
  onToggle?: () => void;
  /** On a row: it sits inside its drawer; the last one closes the card. */
  inDrawer?: boolean;
  last?: boolean;
  /** On a row: its drawer's key, so it can fade in when that drawer was just opened. */
  groupKey?: string;
}

/**
 * Turns a grouped list (headings followed by their rows) into drawers, as on the Transactions tab:
 * the first group starts open, a tap flips one, a closed group's rows are left out. Flips reset
 * when `resetKey` (the grouping) changes. A list without headings comes back unchanged.
 *
 * `startOpen` opens every group from the start, for short lists you look things up in (Accounts,
 * Reminders). `allClosed` starts every group closed, the first too, for lists read by heading first
 * (Vault, Accounts, owner Dec 2026). `openKey` names the one group that starts open instead of the first
 * (a list by date opens its latest day, whichever way it's sorted). While `search` has text every group starts open too, so a match is never
 * hidden in a closed one; what was folded before the search is as it was when the search is cleared.
 */
export function useGroupDrawers<R extends object>(
  rows: readonly R[],
  {
    isHeading,
    keyOf,
    resetKey,
    startOpen = false,
    allClosed = false,
    search = "",
    openKey,
  }: { isHeading: (r: R) => boolean; keyOf: (r: R) => string; resetKey: unknown; startOpen?: boolean; allClosed?: boolean; search?: string; openKey?: string | null },
): (R & DrawerFlags)[] {
  const [flipped, setFlipped] = useState<Set<string>>(new Set());
  useEffect(() => setFlipped(new Set()), [resetKey]);
  const query = search.trim();
  const allOpen = startOpen || query !== "";
  return useMemo(() => {
    const first = rows.find(isHeading);
    if (!first) return rows as (R & DrawerFlags)[];
    const firstKey = openKey ?? keyOf(first);
    const out: (R & DrawerFlags)[] = [];
    let open = false;
    let currentKey = "";
    let lastRow = -1;
    const closeCard = () => {
      if (lastRow >= 0) out[lastRow] = { ...out[lastRow], last: true };
      lastRow = -1;
    };
    for (const r of rows) {
      if (isHeading(r)) {
        closeCard();
        const key = keyOf(r);
        currentKey = key;
        const flipKey = `${query}\u0000${key}`;
        const isOpen = (allOpen || (!allClosed && key === firstKey)) !== flipped.has(flipKey);
        open = isOpen;
        out.push({
          ...r,
          open,
          onToggle: () => {
            if (!isOpen) markDrawerOpened(key);
            setFlipped((prev) => {
              const next = new Set(prev);
              if (next.has(flipKey)) next.delete(flipKey);
              else next.add(flipKey);
              return next;
            });
          },
        });
      } else if (open) {
        out.push({ ...r, inDrawer: true, last: false, groupKey: currentKey });
        lastRow = out.length - 1;
      }
    }
    closeCard();
    return out;
    // isHeading / keyOf are pure at each call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, flipped, allOpen, allClosed, query, openKey]);
}
