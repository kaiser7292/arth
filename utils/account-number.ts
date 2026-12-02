/**
 * An FD saved without a receipt number gets a made-up identifier (letters only, e.g.
 * "FD-QWERTY": services/investment-accounts.ts newFDIdentifier). It's never shown: lists that
 * print "••••1234" print nothing for it.
 */
const GENERATED_FD_ID = /^FD-[A-Z]{6}$/;

/** True for an identifier Arth made up because no receipt number was given. */
export function isGeneratedFDIdentifier(identifier: string | null | undefined): boolean {
  return GENERATED_FD_ID.test(identifier ?? "");
}

/** "••••1234" for an account's number, or "" when it has no real one. */
export function accountNumberTail(identifier: string | null | undefined, dots = "••••"): string {
  if (!identifier || isGeneratedFDIdentifier(identifier)) return "";
  return `${dots}${identifier}`;
}
