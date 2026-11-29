/**
 * Timezone utility functions for converting UTC datetimes to user's timezone.
 */

import { getTimezone } from "@/services/locale-preferences";

/**
 * Format a UTC ISO string in the user's timezone.
 * @param isoString - UTC ISO string (e.g., "2024-05-11T14:30:00Z")
 * @param options - Intl.DateTimeFormatOptions
 * @returns Formatted datetime string in user's timezone
 */
export function formatDateTimeInTimezone(
  isoString: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  const timezone = getTimezone();
  const date = new Date(isoString);

  const defaultOptions: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  };

  return date.toLocaleString("en-IN", { ...defaultOptions, ...options, timeZone: timezone });
}

