import { getDatabase } from "@/database";
import { settingsStorage } from "@/services/storage";
import { createVaultEntry, decryptField, deleteVaultEntry, hardDeleteVaultEntry, updateVaultEntry, type VaultEntry } from "@/services/vault";

/**
 * "Save in Vault" for the Bank emails app password. Off unless you turn it on.
 *
 * Normally the app password lives only in this phone's secure storage (services/email/settings.ts).
 * With this on, a copy is kept as a Vault entry (category Email, fields encrypted with the Vault
 * key). Vault entries are in backups, so after a restore the connect screen can offer it again
 * instead of asking for a new app password. The entry's id is remembered so a new password updates
 * it rather than adding another; when that id is lost (another phone), the entry is found by
 * category, address and the app-password link.
 */

const ENTRY_ID = "email_vault_entry_id";
export const APP_PASSWORD_URL = "https://myaccount.google.com/apppasswords";
const TITLE = "Bank emails inbox (Arth)";
const NOTES =
  "The app password Arth uses to read this inbox, read-only. To stop all access, delete it in your Google Account under App passwords.";

async function findEntry(address: string | null): Promise<VaultEntry | null> {
  const db = getDatabase();
  const id = settingsStorage.getString(ENTRY_ID);
  if (id) {
    const byId = await db.getFirstAsync<VaultEntry>(`SELECT * FROM vault_entries WHERE id = ? AND deleted_at IS NULL;`, id);
    // The remembered entry counts only for its own address: after switching inboxes it belongs to
    // the old one, which must never be read, updated or deleted for the new one.
    if (byId && (!address || byId.email?.toLowerCase() === address.trim().toLowerCase())) return byId;
  }
  if (!address) return null;
  return db.getFirstAsync<VaultEntry>(
    `SELECT * FROM vault_entries
      WHERE category = 'email' AND LOWER(email) = ? AND url = ? AND password_enc IS NOT NULL AND deleted_at IS NULL
      ORDER BY COALESCE(updated_at, created_at) DESC LIMIT 1;`,
    address.trim().toLowerCase(),
    APP_PASSWORD_URL,
  );
}

/** Whether a Vault copy exists for this address. */
export async function hasVaultCopy(address: string | null): Promise<boolean> {
  try {
    return (await findEntry(address)) != null;
  } catch {
    return false;
  }
}

/** The app password saved in the Vault for this address, or null. */
export async function getVaultedAppPassword(address: string | null): Promise<string | null> {
  try {
    const entry = await findEntry(address);
    if (!entry?.password_enc || (address && entry.email?.toLowerCase() !== address.trim().toLowerCase())) return null;
    const password = await decryptField(entry.password_enc);
    return password || null;
  } catch {
    return null;
  }
}

/** Saves (or updates) the Vault copy. */
export async function saveAppPasswordToVault(address: string, appPassword: string): Promise<void> {
  const email = address.trim().toLowerCase();
  const password = appPassword.replace(/\s+/g, "");
  const entry = await findEntry(email);
  if (entry) {
    // updateVaultEntry blanks text fields left out, so everything you may have edited is passed back.
    await updateVaultEntry(entry.id, {
      email,
      password,
      url: APP_PASSWORD_URL,
      username: entry.username ?? undefined,
      phone: entry.phone ?? undefined,
      notes: entry.notes ?? undefined,
      renewal_date: entry.renewal_date ?? undefined,
      linked_account_id: entry.linked_account_id ?? undefined,
    });
    settingsStorage.set(ENTRY_ID, entry.id);
    return;
  }
  const id = await createVaultEntry({ title: TITLE, category: "email", login_method: "email_password", email, password, url: APP_PASSWORD_URL, notes: NOTES });
  settingsStorage.set(ENTRY_ID, id);
}

/**
 * Deletes the Vault copy for good. Not the recycle bin: backups include deleted Vault entries, and
 * the point of removing it is that later backups no longer hold the password. Returns whether there was one.
 */
export async function removeAppPasswordFromVault(address: string | null): Promise<boolean> {
  try {
    const entry = await findEntry(address);
    if (!entry) return false;
    if (settingsStorage.getString(ENTRY_ID) === entry.id) settingsStorage.delete(ENTRY_ID);
    await deleteVaultEntry(entry.id);
    await hardDeleteVaultEntry(entry.id);
    return true;
  } catch {
    return false;
  }
}
