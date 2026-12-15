import { clearHealthSnapshot } from "@/services/reports/health-snapshot";
import { backfillCreditKinds, reconcileSettlementKinds } from "@/database/credit-kind-backfill";
import { carryOverOldBalances } from "@/database/carry-over-balances";
import { repairSlidReminderDates } from "@/database/reminder-date-repair";
import { exportSettings, importSettings, type SettingValue } from "@/services/backup-settings";
import { getDatabase } from "@/database";
import { TABLE_SCHEMAS } from "@/database/TABLE_SCHEMAS";
import { bumpDataVersion, setLastBackupAt } from "@/services/settings";
import { invalidateTemplateCache } from "@/services/public-data/sms-template-matcher";
import * as Crypto from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { exportHouseholdKeys, importHouseholdKeys } from "@/services/household/keys";
import * as Sharing from "expo-sharing";
import Aes from "react-native-aes-crypto";
import { shareFile } from "@/services/share-file";

// Must match the constant in services/vault.ts
const VAULT_KEY_STORE = "arth_vault_master_key";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface BackupMetadata {
  version: number;
  appVersion: string;
  createdAt: string;
  tables: string[];
  rowCounts: Record<string, number>;
}

export interface BackupResult {
  success: boolean;
  filePath: string | null;
  metadata: BackupMetadata | null;
  error: string | null;
}

export interface RestoreResult {
  success: boolean;
  tablesRestored: string[];
  totalRows: number;
  failedRows: number;
  error: string | null;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BACKUP_VERSION = 1;
export const MIN_PASSWORD_LENGTH = 8;
// Read version dynamically from app.json
// eslint-disable-next-line @typescript-eslint/no-var-requires
const APP_VERSION: string = require("../app.json").expo.version;
const MAGIC_HEADER = "ARTHA_BKP"; // 9 bytes — must stay exactly 9
if (MAGIC_HEADER.length !== 9) {
  throw new Error(`MAGIC_HEADER must be exactly 9 bytes, got ${MAGIC_HEADER.length}`);
}
const SALT_LENGTH = 32; // 32 bytes
const IV_LENGTH = 16; // 16 bytes for AES
const KEY_ITERATIONS = 600000; // PBKDF2 iterations (OWASP 2023 recommendation)
const LEGACY_V2_KEY_ITERATIONS = 100000; // For restoring V2 backups created before v5.1

/** Strip path traversal characters from a filename. */
function sanitizeFilename(name: string): string {
  return name.replace(/\.{2,}/g, "").replace(/[/\\\0]/g, "");
}

// Tables to include in backup (order matters for restore — parents before children)
export const BACKUP_TABLES = [
  // Independent tables (no FK dependencies)
  "users",
  "merchant_mappings",
  // Level 1: depend on users only
  "categories",
  "payment_modes",
  "tags",
  "yearly_plans",
  "life_milestones",
  "hisaab_persons",
  "merchant_aliases",
  "unavoidable_baselines",
  "merchant_corrections",
  "financial_accounts",
  "salary_profiles",
  // Level 2: depend on level 1
  "budgets",
  "pending_sms",
  "recurring_transactions",
  "expense_classifications",
  "expenses",
  "investment_buckets",
  "milestone_contributions",
  "hisaab_entries",
  "account_payment_modes",
  "account_month_balances",
  "balance_checkpoints",
  "account_credits",
  // investment_contributions moved here (was Level 3) so it precedes
  // account_transfers — account_transfers.linked_contribution_id FKs into
  // this table. v15.9.3 fix: pre-v15.9.3, restore put this after transfers,
  // causing every demat-linked transfer to silently fail the FK check and
  // get dropped. Defense in depth alongside the PRAGMA foreign_keys=OFF
  // wrapping in the restore transaction.
  "investment_contributions",
  "account_transfers",
  "demat_portfolio_snapshots",
  "demat_fund_snapshots",
  "expense_splits",
  // Level 3: depend on level 2
  "budget_breakdowns",
  "expense_tags",
  "recurring_expense_rules", // depends on expenses (source_expense_id FK)
  "reminder_fulfillments", // depends on recurring_expense_rules + expenses
  // v15 Phase 1 — public reference data (all independent, additive)
  "ifsc_bank_registry",
  "sms_sender_registry",
  "sms_template_patterns",
  "mcc_codes",
  "merchant_brand_registry",
  "data_bundle_versions",
  "reminder_suggestions",
  // v15.2 — user-authored smart rules (independent table, no FK refs)
  "smart_rules",
  // migration 084 — picture templates (independent table)
  "image_templates",
  // migration 093 — broker records (independent tables)
  "broker_trades",
  "broker_gains",
  "broker_money_moves",
  "broker_capture_days",
  "broker_report_imports",
  // v16.0.0 — cash-flow simulator. scenarios first (parent), entries after
  // (child FK scenario_id → scenarios.id ON DELETE CASCADE).
  "simulation_scenarios",
  "simulation_entries",
  // v16.0.5 — per-scenario hisaab inclusions (FK to scenarios).
  "simulation_hisaab_inclusions",
  // v1.1.0 — multi-link fulfillments (entry → many expenses). FK to simulation_entries.
  "simulation_entry_fulfillments",
  // v17.0.0 — expense→investment-bucket links. Depends on expenses + investment_buckets
  // (both listed earlier). ON DELETE CASCADE means orphans can't survive anyway.
  "expense_investment_links",
  // v17.0.0 — loan management. loan_accounts depends on financial_accounts; the
  // schedule+prepayments depend on loan_accounts. Keep this order.
  "loan_accounts",
  "loan_schedule_entries",
  "loan_prepayments",
  // v17.4.0 — expense→loan payment links. Depends on expenses + loan_accounts
  // + loan_schedule_entries + loan_prepayments (all listed earlier).
  "expense_loan_links",
  // v17.5.1 — manual loan corrections. Depends on loan_accounts.
  "loan_corrections",
  // v17.5.38 — field-level edit history. Depends on expenses.
  "expense_edit_history",
  // v17.6.x — SMS scan run logging. sms_scan_details depends on sms_scan_runs.
  "sms_scan_runs",
  "sms_scan_details",
  // Migration 098 - on-device AI jobs and your answers to them. No FKs (ref_id is free-form).
  "ai_jobs",
  // v18.x — password vault. Independent table, no FK dependencies.
  "vault_entries",
  // v18.x — reconciliation. Sessions before items (FK: items.session_id → sessions.id).
  "reconciliation_sessions",
  "reconciliation_items",
  // Migration 105 - the Arth side of statement match groups. No FKs.
  "reconciliation_group_entries",
  // Migration 104 - bank emails seen and their detail suggestions. No FKs (ids are free-form),
  // so a restored phone doesn't read the same emails or ask the same questions again.
  "email_messages",
  "email_suggestions",
  // v19.x — insurance policies. Independent table, no FK dependencies.
  "insurance_policies",
  // Investment accounts (migration 072). investment_products depends on
  // financial_accounts; schedule entries depend on investment_products
  // (and optionally expenses/account_transfers, both listed earlier).
  "investment_products",
  "investment_schedule_entries",
  // v3.16.x — integration credential store (migration 075). Independent, no FKs.
  "integration_credentials",
  // migration 086 - households (Together). households first; the rest point at it (and at
  // categories / financial_accounts, listed earlier). The keys travel separately (householdKeys).
  "households",
  "household_members",
  "household_categories",
  "household_category_map",
  "household_balance_accounts",
  "household_items",
  "household_outbox",
  "household_cursors",
  "household_events",
  // migration 087 - shared transactions and Hisaab links (after expenses / hisaab_persons)
  "household_expense_shares",
  "household_member_links",
  "household_their_categories", // migration 089 (after categories)
];

// ---------------------------------------------------------------------------
// Key derivation (PBKDF2 via react-native-aes-crypto)
// ---------------------------------------------------------------------------

/**
 * Derive a 256-bit key from a password using PBKDF2 with HMAC-SHA256.
 * Uses react-native-aes-crypto's native PBKDF2 implementation.
 */
async function deriveKey(
  password: string,
  saltHex: string,
  iterations = KEY_ITERATIONS,
): Promise<string> {
  // Returns hex-encoded 256-bit key
  return Aes.pbkdf2(password, saltHex, iterations, 256, "sha256");
}

// ---------------------------------------------------------------------------
// AES-256-GCM encryption (via react-native-aes-crypto)
// ---------------------------------------------------------------------------

/**
 * Encrypt data using AES-256-GCM.
 * Returns base64-encoded ciphertext. GCM provides both confidentiality and integrity.
 */
// The native module supports GCM at runtime, but the shipped .d.ts omits it
// from the Algorithms union. Cast at the boundary so the rest of the codebase
// stays strictly typed. Tracking: upstream react-native-aes-crypto@3.x typings drift.
const AES_256_GCM = "aes-256-gcm" as unknown as Parameters<typeof Aes.encrypt>[3];

async function encryptData(
  plaintext: string,
  keyHex: string,
  ivHex: string,
): Promise<string> {
  return Aes.encrypt(plaintext, keyHex, ivHex, AES_256_GCM);
}

/**
 * Decrypt data using AES-256-GCM.
 */
async function decryptData(
  ciphertext: string,
  keyHex: string,
  ivHex: string,
): Promise<string> {
  return Aes.decrypt(ciphertext, keyHex, ivHex, AES_256_GCM);
}

// ---------------------------------------------------------------------------
// Legacy V1 key derivation + XOR encryption (for backward-compatible restore)
// ---------------------------------------------------------------------------

/**
 * Legacy key derivation: iterated SHA-256 (V1 backup format).
 * @deprecated Only used for restoring V1 backups.
 */
async function legacyDeriveKey(
  password: string,
  salt: Uint8Array,
): Promise<Uint8Array> {
  let data = password + arrayToHex(salt);
  for (let i = 0; i < LEGACY_V2_KEY_ITERATIONS; i++) {
    data = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      data,
    );
  }
  return hexToArray(data.slice(0, 64));
}

/**
 * Legacy XOR-based decryption (V1 backup format).
 * @deprecated Only used for restoring V1 backups.
 */
async function legacyDecryptData(
  encrypted: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
): Promise<string> {
  const decrypted = new Uint8Array(encrypted.length);
  const blockSize = 32;
  let keystreamOffset = 0;
  let blockIndex = 0;

  while (keystreamOffset < encrypted.length) {
    const blockInput =
      arrayToHex(key) + arrayToHex(iv) + blockIndex.toString(16).padStart(8, "0");
    const blockHash = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      blockInput,
    );
    const keystreamBlock = hexToArray(blockHash);

    for (
      let j = 0;
      j < blockSize && keystreamOffset < encrypted.length;
      j++, keystreamOffset++
    ) {
      decrypted[keystreamOffset] =
        encrypted[keystreamOffset] ^ keystreamBlock[j];
    }

    blockIndex++;
  }

  return new TextDecoder().decode(decrypted);
}

// ---------------------------------------------------------------------------
// Backup creation
// ---------------------------------------------------------------------------

/**
 * Create a full encrypted backup of all app data.
 * Returns the file path of the created backup.
 */
export async function createBackup(password: string): Promise<BackupResult> {
  // Enforce minimum password length on creation
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      success: false,
      filePath: null,
      metadata: null,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    };
  }

  try {
    const db = getDatabase();

    // 1. Export all tables to JSON
    const tableData: Record<string, unknown[]> = {};
    const rowCounts: Record<string, number> = {};

    for (const table of BACKUP_TABLES) {
      try {
        const rows = await db.getAllAsync(`SELECT * FROM ${table};`);
        tableData[table] = rows;
        rowCounts[table] = rows.length;
      } catch {
        // Table might not exist yet — skip it
        tableData[table] = [];
        rowCounts[table] = 0;
      }
    }

    // 2. Build backup payload
    const metadata: BackupMetadata = {
      version: BACKUP_VERSION,
      appVersion: APP_VERSION,
      createdAt: new Date().toISOString(),
      tables: BACKUP_TABLES,
      rowCounts,
    };

    // Include the vault master key so encrypted vault fields survive restore.
    // Safe: the whole payload is AES-256-GCM encrypted with the backup password.
    let vaultKey: string | null = null;
    try { vaultKey = await SecureStore.getItemAsync(VAULT_KEY_STORE); } catch { /* ignore */ }

    // Settings (preferences and decisions kept outside the database) - see services/backup-settings.ts.
    // Household keys (SecureStore), so a restore continues as the same household member.
    const householdKeys = await exportHouseholdKeys();
    const payload = JSON.stringify({ metadata, data: tableData, vaultKey, settings: exportSettings(), householdKeys });

    // 3. Generate salt and IV (as hex strings)
    const saltHex = arrayToHex(Crypto.getRandomBytes(SALT_LENGTH));
    const ivHex = arrayToHex(Crypto.getRandomBytes(IV_LENGTH));

    // 4. Derive key from password using PBKDF2
    const keyHex = await deriveKey(password, saltHex);

    // 5. Encrypt the payload with AES-256-GCM
    const encryptedBase64 = await encryptData(payload, keyHex, ivHex);

    // 6. Build the backup file: MAGIC + salt + iv + encrypted data
    //    Salt and IV stored as hex (fixed length), encrypted as base64
    const header = new TextEncoder().encode(MAGIC_HEADER);
    const saltBytes = hexToArray(saltHex);
    const ivBytes = hexToArray(ivHex);
    const encryptedBytes = base64ToArray(encryptedBase64);

    const fileData = new Uint8Array(
      header.length + SALT_LENGTH + IV_LENGTH + encryptedBytes.length,
    );
    fileData.set(header, 0);
    fileData.set(saltBytes, header.length);
    fileData.set(ivBytes, header.length + SALT_LENGTH);
    fileData.set(encryptedBytes, header.length + SALT_LENGTH + IV_LENGTH);

    // 7. Write to file
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-")
      .slice(0, 19);
    const fileName = `arth-backup-${sanitizeFilename(timestamp)}.arth`;
    const backupFile = new File(Paths.cache, fileName);
    await backupFile.write(arrayToBase64(fileData));

    setLastBackupAt(metadata.createdAt);

    return {
      success: true,
      filePath: backupFile.uri,
      metadata,
      error: null,
    };
  } catch (e) {
    return {
      success: false,
      filePath: null,
      metadata: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Share a backup file so the user can save it wherever they want.
 */
export async function shareBackup(filePath: string): Promise<void> {
  if (await Sharing.isAvailableAsync()) {
    // The backup's own file type (declared in app.json), so on iPhone "Open with Arth" offers it.
    await shareFile(filePath, { mimeType: "application/octet-stream", uti: "com.souravbaid.arth.backup", dialogTitle: "Save Arth backup" });
  }
}

/** Delete a temporary backup file once the user is done with it. */
export function cleanupBackupFile(filePath: string): void {
  try {
    const f = new File(filePath);
    if (f.exists) f.delete();
  } catch {
    // Non-critical — OS will clean up cache dir eventually
  }
}

/** SAF URI that seeds the picker inside the Downloads folder on Android. */
const ANDROID_DOWNLOADS_INITIAL_URI =
  "content://com.android.externalstorage.documents/document/primary:Download";

/**
 * Result of saveBackupToStorage.
 * - `cancelled`: user dismissed the folder picker without choosing anything.
 * - `unsupported`: SAF only exists on Android; iOS users should use shareBackup instead.
 */
export interface SaveBackupToStorageResult {
  ok: boolean;
  destUri?: string;
  error?: string;
  cancelled?: boolean;
  unsupported?: boolean;
}

/**
 * Save a backup file to a user-picked folder via the Android Storage Access
 * Framework (SAF). Pre-seeds the picker to the Downloads folder — user can
 * still navigate anywhere. Writes the same base64-text content the file
 * already has in cache so the restore path reads it unchanged.
 *
 * Android-only. iOS falls back to shareBackup.
 */
export async function saveBackupToStorage(
  filePath: string,
): Promise<SaveBackupToStorageResult> {
  // v16.0.8 — delegates to the shared `saveToPhone` helper so backup and
  // hisaab exports use the same code path. Backup files are stored as
  // base64-text (see createBackup) and restore reads them as text; reading
  // + writing as utf8 round-trips safely.
  const { saveToPhone } = await import("./save-to-phone");
  return saveToPhone({
    sourcePath: filePath,
    encoding: "utf8",
    mimeType: "application/octet-stream",
    fileName: filePath.split("/").pop() ?? "arth-backup.arth",
  });
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

/** Max file size for backup restore: 50 MB. */
const MAX_BACKUP_FILE_SIZE = 50 * 1024 * 1024;

/**
 * Pick a backup file from the device.
 * Validates file extension (.arth / .artha / .json) and size (max 50 MB).
 */
export interface PickedBackupFile {
  uri: string;
  name: string;
  sizeLabel: string;
  /** True when the file is a plain-JSON scheduled backup (no encryption, no password needed). */
  isAutoBackup?: boolean;
}

/**
 * Pick a backup file, validate extension + content.
 * Accepts .arth/.artha (encrypted manual backup) and .json (plain auto-backup).
 * Returns file info or null if cancelled. Throws on validation failure.
 */
export async function pickAndValidateBackupFile(): Promise<PickedBackupFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: "*/*",
    copyToCacheDirectory: true,
  });

  if (result.canceled || !result.assets?.length) return null;

  const asset = result.assets[0];

  // Validate extension
  const ext = asset.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
  if (ext !== ".arth" && ext !== ".artha" && ext !== ".json") {
    throw new Error(`Unsupported file type "${ext}". Select a .arth or .json Arth backup file.`);
  }
  return validateBackupAt(asset.uri, asset.name, asset.size ?? null, ext === ".json");
}

/**
 * A backup opened from another app ("Open with Arth"). Android hands over a content:// or
 * file:// address, often without the file's name, so it's copied into Arth's cache and checked by
 * what's inside rather than its name: an encrypted backup's header, else a plain auto-backup.
 */
export async function importIncomingBackup(incomingUri: string): Promise<PickedBackupFile> {
  const { cacheDirectory, copyAsync } = await import("expo-file-system/legacy");
  const dest = `${cacheDirectory}incoming-backup-${Date.now()}`;
  try {
    await copyAsync({ from: incomingUri, to: dest });
  } catch {
    throw new Error("Couldn't open that file. Save it to your phone first, then choose it from Restore.");
  }
  const name = decodeURIComponent(incomingUri.split("/").pop() ?? "").split("?")[0] || "Backup file";
  const size = new File(dest).size ?? null;
  try {
    return await validateBackupAt(dest, name, size, false);
  } catch (e) {
    // Not an encrypted backup: it may be a plain auto-backup (.json).
    try {
      return await validateBackupAt(dest, name, size, true);
    } catch {
      throw e;
    }
  }
}

/** Checks shared by a picked file and an incoming one: size, then what's inside. */
async function validateBackupAt(uri: string, name: string, size: number | null, isJson: boolean): Promise<PickedBackupFile> {
  const asset = { uri, name, size };
  const ext = isJson ? ".json" : ".arth";

  // Validate file size
  if (asset.size && asset.size > MAX_BACKUP_FILE_SIZE) {
    const sizeMB = (asset.size / (1024 * 1024)).toFixed(1);
    throw new Error(`File is too large (${sizeMB} MB). Maximum allowed size is 50 MB.`);
  }

  const sizeKB = asset.size ? (asset.size / 1024).toFixed(0) : "?";
  const sizeLabel = asset.size && asset.size >= 1024 * 1024
    ? `${(asset.size / (1024 * 1024)).toFixed(1)} MB`
    : `${sizeKB} KB`;

  // .json — plain auto-backup format: validate it has the expected structure.
  if (ext === ".json") {
    try {
      const file = new File(asset.uri);
      const raw = await file.text();
      const parsed = JSON.parse(raw) as { data?: Record<string, unknown[]> };
      if (!parsed?.data) throw new Error("missing data field");
    } catch {
      throw new Error("This JSON file is not a valid Arth auto-backup.");
    }
    return { uri: asset.uri, name: asset.name, sizeLabel, isAutoBackup: true };
  }

  // .arth / .artha — encrypted backup: validate magic header.
  const file = new File(asset.uri);
  const base64Content = await file.text();
  const fileData = base64ToArray(base64Content);

  if (fileData.length < MAGIC_HEADER.length + SALT_LENGTH + IV_LENGTH + 1) {
    throw new Error("File is too small to be a valid Arth backup.");
  }

  const headerBytes = fileData.slice(0, MAGIC_HEADER.length);
  const header = new TextDecoder().decode(headerBytes);
  if (header !== MAGIC_HEADER) {
    throw new Error("This file is not a valid Arth backup. It may be corrupted or not created by Arth.");
  }

  return { uri: asset.uri, name: asset.name, sizeLabel };
}

/**
 * Restore tables from a parsed data dictionary (the inner JSON from any backup).
 * Shared by both the encrypted backup restore and auto-backup restore paths.
 */
export async function restoreFromData(
  data: Record<string, unknown[]>,
  vaultKey?: string | null,
  settings?: SettingValue[] | null,
  householdKeys?: Record<string, string> | null,
): Promise<RestoreResult> {
  const db = getDatabase();
  const tablesRestored: string[] = [];
  let totalRows = 0;
  let failedRows = 0;

  await db.execAsync("PRAGMA foreign_keys = OFF;");
  try {
    await db.withTransactionAsync(async () => {
      for (const table of [...BACKUP_TABLES].reverse()) {
        try { await db.runAsync(`DELETE FROM ${table};`); } catch { /* table may not exist */ }
      }

      const BATCH_SIZE = 50;
      for (const table of BACKUP_TABLES) {
        const rows = data[table];
        if (!rows || rows.length === 0) continue;

        const allowedColumns = TABLE_SCHEMAS[table];
        if (!allowedColumns) continue;
        const allowedSet = new Set(allowedColumns);
        const firstRecord = rows[0] as Record<string, unknown>;
        const columns = Object.keys(firstRecord).filter((col) => allowedSet.has(col));
        if (columns.length === 0) continue;

        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
          const batch = rows.slice(i, i + BATCH_SIZE);
          const valueSets: string[] = [];
          const allValues: (string | number | null)[] = [];

          for (const row of batch) {
            const record = row as Record<string, unknown>;
            valueSets.push(`(${columns.map(() => "?").join(", ")})`);
            for (const col of columns) {
              const val = record[col];
              if (val === null || val === undefined) allValues.push(null);
              else if (typeof val === "string" || typeof val === "number") allValues.push(val);
              else allValues.push(String(val));
            }
          }

          try {
            await db.runAsync(
              `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES ${valueSets.join(", ")};`,
              ...allValues,
            );
          } catch {
            for (const row of batch) {
              const record = row as Record<string, unknown>;
              const vals = columns.map((col) => {
                const val = record[col];
                if (val === null || val === undefined) return null;
                if (typeof val === "string" || typeof val === "number") return val;
                return String(val);
              });
              try {
                await db.runAsync(
                  `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")});`,
                  ...vals,
                );
              } catch (rowErr) {
                failedRows++;
                console.warn(`[backup] restore: skipped 1 row in "${table}" —`, rowErr);
              }
            }
          }
        }
        tablesRestored.push(table);
        totalRows += rows.length;
      }

      // Post-restore: migration-005 semantics for legacy account_credits
      try {
        await db.execAsync(`
          INSERT OR IGNORE INTO expenses (
            id, user_id, amount, currency, description,
            date, source, status, nature,
            account_id, deleted_at, created_at, updated_at,
            transaction_time
          )
          SELECT
            id, user_id, amount, 'INR', description,
            date,
            CASE WHEN source = 'sms_auto' THEN 'sms_auto' ELSE 'manual' END,
            'approved', 'credit',
            account_id, deleted_at, created_at, updated_at,
            '00:00:00'
          FROM account_credits;
        `);
        await db.execAsync(`
          UPDATE expenses SET nature = 'credit', updated_at = datetime('now')
          WHERE refund_of_expense_id IS NOT NULL AND nature = 'realized';
        `);
        await db.execAsync(`
          UPDATE hisaab_entries
          SET linked_expense_id = linked_account_credit_id, updated_at = datetime('now')
          WHERE linked_account_credit_id IS NOT NULL AND linked_expense_id IS NULL;
        `);
      } catch { /* account_credits may not exist */ }

      // Post-restore: repair hisaab↔expense links via expense_splits bridge
      try {
        await db.execAsync(`
          UPDATE hisaab_entries
          SET linked_expense_id = (
            SELECT es.expense_id FROM expense_splits es
            WHERE es.hisaab_entry_id = hisaab_entries.id LIMIT 1
          ), updated_at = datetime('now')
          WHERE linked_expense_id IS NULL
            AND id IN (SELECT hisaab_entry_id FROM expense_splits WHERE hisaab_entry_id IS NOT NULL);
        `);
      } catch { /* expense_splits may not exist */ }

      // Post-restore: credits from older backups get the type they show (migration 091).
      await backfillCreditKinds(db);
      await reconcileSettlementKinds(db);

      // Post-restore: month-end reminders that slid to the 1st in an older backup (migration 100).
      try {
        await repairSlidReminderDates(db);
      } catch (e) {
        console.warn("[backup] restore: couldn't check reminder dates", e);
      }

      // Post-restore: sub-categories (migration 095). A backup from before 095 has no parent_id,
      // so every category comes back top-level, which is right. One from after it is kept as is,
      // except a sub-category whose parent didn't come back, or whose parent is itself a
      // sub-category (one level only): those move up rather than point at nothing.
      try {
        await db.runAsync(
          `UPDATE categories SET parent_id = NULL
            WHERE parent_id IS NOT NULL
              AND (parent_id = id
                OR parent_id NOT IN (SELECT id FROM categories WHERE parent_id IS NULL))`,
        );
      } catch { /* older schema without parent_id */ }

      // Post-restore: Phase 2 investment-account conversion (docs/INVESTMENT_ACCOUNTS_PROPOSAL.md
      // section 4). A backup taken before this shipped still has account_type='demat'/'pension'
      // rows — restoring it reintroduces the legacy shape into an already-migrated schema, exactly
      // the "migration ordering caveat" this project's numbered migrations can't self-heal (they
      // only run once, tracked in schema_migrations, and this data-conversion runs on-app-open
      // instead of as a numbered migration for that reason). Done here too, not just on next
      // cold start, so the ledger/balance-sheet screens are correct immediately after restore.
      // Raw SQL rather than calling the JS convertLegacyAccountToInvestment() helper — that
      // function opens its own transaction, and this whole block already runs inside one.
      try {
        await db.execAsync(`
          INSERT INTO investment_products (id, financial_account_id, instrument, valuation, status, created_at, updated_at)
          SELECT lower(hex(randomblob(16))), id, 'equity', 'market', 'active', datetime('now'), datetime('now')
          FROM financial_accounts
          WHERE account_type = 'demat'
            AND id NOT IN (SELECT financial_account_id FROM investment_products);

          INSERT INTO investment_products (id, financial_account_id, instrument, valuation, status, created_at, updated_at)
          SELECT lower(hex(randomblob(16))), id, 'epf', 'contribution', 'active', datetime('now'), datetime('now')
          FROM financial_accounts
          WHERE account_type = 'pension'
            AND id NOT IN (SELECT financial_account_id FROM investment_products);

          UPDATE financial_accounts SET account_type = 'investment', updated_at = datetime('now')
          WHERE account_type IN ('demat', 'pension');
        `);
      } catch { /* investment_products may not exist on a very old backup — fine, next app-open pass catches it once the schema migration has run */ }

      // Post-restore: a backup from before balance checkpoints (migration 102) holds the old saved
      // month openings. Keep the figures it showed where working them out afresh gives another one.
      if (!data.balance_checkpoints) {
        try {
          await carryOverOldBalances(db);
        } catch (e) {
          console.warn("[backup] restore: couldn't carry the old balances over", e);
        }
      }
    });
  } finally {
    await db.execAsync("PRAGMA foreign_keys = ON;");
  }

  // Restore vault master key so encrypted vault fields (passwords, card numbers,
  // CVVs, PINs) can be decrypted after restore. Only present in backups created
  // from v2.4.3 onwards; absent in older backups — silently skipped.
  if (vaultKey) {
    try { await SecureStore.setItemAsync(VAULT_KEY_STORE, vaultKey); } catch { /* ignore */ }
  }

  // Household keys: absent in backups made before households - nothing to restore then.
  if (householdKeys) {
    try { await importHouseholdKeys(householdKeys); } catch { /* ignore */ }
  }

  // Settings kept outside the database. Absent in backups made before they were included -
  // then the device's current settings are left as they are.
  if (settings) {
    try {
      importSettings(settings);
    } catch (e) {
      console.warn("[backup] restore: settings could not be restored", e);
    }
  }

  if (failedRows > 0) {
    console.warn(`[backup] restore: ${failedRows} row(s) across the backup failed to restore and were skipped.`);
  }

  // A backup from before a built-in rule update lacks the newer built-in merchant rules; add them
  // back without touching the restored (user-edited) ones.
  try {
    const { insertBuiltInMerchantMappings } = await import("@/services/smart-categorizer");
    await insertBuiltInMerchantMappings();
  } catch (e) {
    console.warn("[backup] restore: built-in merchant rules could not be topped up", e);
  }

  invalidateTemplateCache(); // restored templates replace the cached ones
  clearHealthSnapshot(); // the saved Financial Health was this phone's old data
  // Loan schedules in an older backup can miss a prepayment or correction.
  try {
    const { repairLoanSchedules } = await import("./loan-accounts");
    await repairLoanSchedules();
  } catch (e) {
    console.warn("[backup] restore: couldn't check loan schedules", e);
  }

  await bumpDataVersion();
  return { success: true, tablesRestored, totalRows, failedRows, error: null };
}

/**
 * Restore from an encrypted backup file.
 */
export async function restoreBackup(
  fileUri: string,
  password: string,
): Promise<RestoreResult> {
  try {
    const db = getDatabase();

    // 1. Read the file (written as base64 text, so read as text)
    const file = new File(fileUri);
    const base64Content = await file.text();
    const fileData = base64ToArray(base64Content);

    // 2. Validate magic header
    const headerBytes = fileData.slice(0, MAGIC_HEADER.length);
    const header = new TextDecoder().decode(headerBytes);
    if (header !== MAGIC_HEADER) {
      return {
        success: false,
        tablesRestored: [],
        totalRows: 0,
        failedRows: 0,
        error: "Invalid backup file. This doesn't appear to be an Artha backup.",
      };
    }

    // 3. Extract salt, IV, and encrypted data
    const offset = MAGIC_HEADER.length;
    const salt = fileData.slice(offset, offset + SALT_LENGTH);
    const iv = fileData.slice(offset + SALT_LENGTH, offset + SALT_LENGTH + IV_LENGTH);
    const encrypted = fileData.slice(offset + SALT_LENGTH + IV_LENGTH);

    // 4. Derive key and decrypt
    //    Try AES-256-GCM (600k iterations) first, then AES-256-GCM (100k — pre-v5.1),
    //    then legacy XOR (V1 format)
    let payload: string;
    const saltHex = arrayToHex(salt);
    const ivHex = arrayToHex(iv);
    const encryptedBase64 = arrayToBase64(encrypted);
    try {
      const keyHex = await deriveKey(password, saltHex);
      payload = await decryptData(encryptedBase64, keyHex, ivHex);
    } catch {
      // Fall back to V2 legacy (100k iterations) for backups created before v5.1
      try {
        const keyHex = await deriveKey(password, saltHex, LEGACY_V2_KEY_ITERATIONS);
        payload = await decryptData(encryptedBase64, keyHex, ivHex);
      } catch {
        // Fall back to legacy V1 XOR decryption for backward compatibility
        try {
          const legacyKey = await legacyDeriveKey(password, salt);
          payload = await legacyDecryptData(encrypted, legacyKey, iv);
        } catch {
          return {
            success: false,
            tablesRestored: [],
            totalRows: 0,
            failedRows: 0,
            error: "Decryption failed. Wrong password or corrupted file.",
          };
        }
      }
    }

    // 5. Parse JSON
    let parsed: {
      metadata: BackupMetadata;
      data: Record<string, unknown[]>;
      vaultKey?: string | null;
      settings?: SettingValue[] | null;
      householdKeys?: Record<string, string> | null;
    };
    try {
      parsed = JSON.parse(payload);
    } catch {
      return {
        success: false,
        tablesRestored: [],
        totalRows: 0,
        failedRows: 0,
        error: "Wrong password or corrupted backup.",
      };
    }

    // 6. Validate backup version
    if (!parsed.metadata || !parsed.data) {
      return {
        success: false,
        tablesRestored: [],
        totalRows: 0,
        failedRows: 0,
        error: "Invalid backup format.",
      };
    }

    // 7. Restore tables via shared restoreFromData helper
    return await restoreFromData(parsed.data, parsed.vaultKey, parsed.settings, parsed.householdKeys);
  } catch (e) {
    try { await getDatabase().execAsync("PRAGMA foreign_keys = ON;"); } catch { /* ignore */ }
    return {
      success: false,
      tablesRestored: [],
      totalRows: 0,
      failedRows: 0,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function arrayToHex(arr: Uint8Array): string {
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function hexToArray(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function arrayToBase64(arr: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < arr.length; i++) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

function base64ToArray(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
