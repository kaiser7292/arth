import { resetLocaleCache } from "@/services/locale-preferences";
import { duplicateDismissalsStorage, minBalanceAcksStorage, settingsStorage } from "@/services/storage";

/**
 * Settings (MMKV) in backups.
 *
 * Every key the app writes to device storage is listed here, either as backed up or as
 * device-only with a reason. __tests__/integration/settings-backup-coverage.test.ts scans the
 * code for every storage write and fails if a key is missing from this list (or its type
 * disagrees with how the code reads it) - so a new setting can't be silently left out.
 *
 * Types are declared rather than detected: MMKV can't report a value's type.
 */

export type SettingsStoreId = "settings" | "duplicateDismissals" | "minBalanceAcks";
export type SettingType = "string" | "number" | "boolean";

export interface SettingSpec {
  store: SettingsStoreId;
  /** Exact key, or a prefix when `prefix` is true (e.g. "home_card_hidden__"). */
  key: string;
  prefix?: boolean;
  type: SettingType;
  /** false = stays on this device; `why` says why. */
  backup: boolean;
  why?: string;
}

const S = (key: string, type: SettingType, extra: Partial<SettingSpec> = {}): SettingSpec => ({
  store: "settings",
  key,
  type,
  backup: true,
  ...extra,
});
const P = (key: string, type: SettingType, extra: Partial<SettingSpec> = {}): SettingSpec =>
  S(key, type, { prefix: true, ...extra });
const DEVICE = (why: string): Partial<SettingSpec> => ({ backup: false, why });

const SESSION = DEVICE("broker session / cache - tied to credentials in secure storage; re-synced on the device");
const PROGRESS = DEVICE("per-device progress marker");
const REVIEW = DEVICE("when to ask for a Play rating; Play limits the prompt per install, so a new phone starts fresh");

export const SETTINGS_REGISTRY: SettingSpec[] = [
  // ── Preferences & decisions (backed up) ──
  S("theme", "string"),
  S("app_font", "string"),
  S("fix_my_data_ignored", "string"),
  S("fiscal_year_start_month", "number"),
  S("budget_category_sort", "string"),
  S("budget_widgets_visible", "string"),
  S("budget_category_trend_collapsed", "boolean"),
  S("onboarding_completed_version", "string"),
  S("locale_currency", "string"),
  S("locale_number_grouping", "string"),
  S("locale_short_amounts", "string"),
  S("locale_report_amounts", "string"),
  S("locale_decimals", "string"),
  S("insights_snoozed", "string"),
  S("insights_kinds_off", "string"),
  S("locale_date_format", "string"),
  S("locale_timezone", "string"),
  S("privacy_hide_amounts", "boolean"),
  S("voice_input_settings", "string"),
  S("saved_filter_views", "string"),
  S("default_filter_view_id", "string"),
  S("expenses.sortBy", "string"),
  S("budget.transactions.sortBy", "string"),
  S("budget.category.sortBy", "string"),
  S("insights.filtered.sortBy", "string"),
  P("portfolio_sort:", "string"),
  P("collapsible_", "boolean"),
  P("home_card_hidden__", "boolean"),
  P("customise_off__", "boolean"),
  P("group_by__", "string"),
  S("home_card_order", "string"),
  S("report_loan_payoff_inputs", "string"),
  S("report_retirement_inputs", "string"),
  S("recon_account_suffix_map", "string"),
  S("recon_dismissed_combos", "string"),
  S("recon_match_rules", "string"),
  S("reminder_dismissed_matches", "string"),
  S("self_names", "string"),
  S("self_names_dismissed", "string"),
  S("form_last_account_spent", "string"),
  S("form_last_account_received", "string"),
  S("form_last_account_transfer_from", "string"),
  S("form_last_account_transfer_to", "string"),
  S("template_backlog_days", "number"),
  S("scheduled_backup_enabled", "boolean"),
  S("scheduled_backup_frequency_hours", "number"),
  S("notif_overdue", "boolean"),
  S("notif_upcoming", "boolean"),
  S("notif_scheduled_backup", "boolean"),
  S("notif_new_transaction", "boolean"),
  // Bank emails over IMAP (docs/EMAIL_IMAP_PROPOSAL.md 13.5). The app password is in secure storage, never here.
  S("notif_bank_emails", "boolean"),
  S("email_connected_address", "string"),
  S("email_kinds", "string"),
  S("email_read_from", "string"),
  S("email_vault_entry_id", "string"),
  S("email_last_check_at", "number", DEVICE("belongs to this phone's checks")),
  S("email_check_lock", "number", DEVICE("the one-check-at-a-time lock, with its expiry")),
  S("email_auth_broken", "boolean", DEVICE("the app password is in this phone's secure storage")),
  S("email_reading_file", "string", DEVICE("crash marker: the email whose file was being read on this phone")),
  S("sms_detection_enabled", "boolean"),
  S("sms_auto_mode_enabled", "boolean"),
  S("sms_start_date", "string"),
  S("sms_end_date", "string"),
  S("sms_scan_range_days", "number"),
  S("sms_scan_account_ids", "string"),
  // Check-ins, rule suggestions, subscriptions, settle-up, month-end
  P("check_in_snoozed_until__", "number"),
  S("rule_suggestions_dismissed", "string"),
  P("subscription_reviewed__", "number"),
  P("hisaab_reminded__", "number"),
  S("upi_receive_id", "string"),
  // Safe to spend: kept aside, bills unticked this cycle, payments that aren't bills, looked at once
  S("safe_to_spend_keep", "number"),
  S("safe_to_spend_skipped", "string"),
  S("safe_to_spend_dismissed", "string"),
  S("safe_to_spend_seen", "boolean"),
  S("upi_pay_pending", "string", DEVICE("a UPI payment being made on this phone right now; expires in 3 days")),
  S("upi_pay_awaiting_sms", "string", DEVICE("recorded UPI payments whose bank SMS is due on this phone; expires in 3 days")),
  P("month_end_confirmed__", "string"),
  // Broker links point at Arth accounts (restored with the database)
  S("kite_linked_account_id", "string"),
  S("angel_linked_account_id", "string"),
  S("zebpay_linked_account_id", "string"),
  S("upstox_linked_account_id", "string"),
  S("dhan_linked_account_id", "string"),
  S("groww_linked_account_id", "string"),
  S("broker_terms_accepted_kite", "string"),
  S("broker_terms_accepted_angel", "string"),
  S("broker_terms_accepted_zebpay", "string"),
  S("broker_terms_accepted_upstox", "string"),
  S("broker_terms_accepted_dhan", "string"),
  S("kite_login_vault_entry_id", "string"),
  P("broker_vault_entry__", "string"),
  S("year_review_card_dismissed_fy", "number"),
  S("year_review_music", "boolean"),
  S("duplicate_accounts_dismissed", "string"),
  S("opening_balance_banner_dismissed", "string"),
  P("broker_reminder_off__", "boolean"),
  S("broker_history_on", "boolean"),
  P("broker_autosync_off__", "boolean"),
  P("broker_autosync_done__", "string", DEVICE("per-device progress marker")),
  S("ignored_accounts", "string"),
  S("ignore_before_date", "string"),
  S("settings_needs_ignored", "string"),
  // Other stores
  { store: "duplicateDismissals", key: "dismissed_groups", type: "string", backup: true },
  { store: "minBalanceAcks", key: "min_balance_ack_", prefix: true, type: "boolean", backup: true },

  // ── Device-only ──
  S("biometric_lock_enabled", "boolean", DEVICE("app lock is set up per device; restoring it onto a phone without biometrics could lock you out")),
  S("biometric_lock_timeout_seconds", "number", DEVICE("belongs with the device's app-lock setup")),
  S("ai_setup_pending", "boolean", PROGRESS),
  S("ai_request_focus", "string", PROGRESS),
  S("ai_nano_enabled", "boolean"),
  S("ai_jobs_off", "string"),
  S("ai_read_from", "string"),
  S("sms_swallowed_reread_done", "boolean", DEVICE("one-time: this phone's wrongly ignored messages were re-read; the messages are this phone's")),
  S("ai_older_queued", "boolean", DEVICE("one-time: this phone's older unread messages were given to the AI; the messages are this phone's")),
  S("ai_unavailable_logged", "string", DEVICE("the last day Scan history noted the AI couldn't read; this phone's model only")),
  S("household_notes_notice_seen", "boolean", DEVICE("the one-time notice that notes and payment mode are now shared, answered on this phone")),
  S("health_report_last", "string", DEVICE("the last Financial Health report, shown while a fresh one is worked out; rebuilt from data")),
  S("diag_load_timings", "string", DEVICE("how long this phone's screens took to load; diagnostics for this device only")),
  S("ai_merge_searched_at", "number", DEVICE("when this phone last looked for merchant names that may be one place; a timer, rebuilt on its own")),
  S("biometric_last_unlock_at", "number", PROGRESS),
  S("biometric_app_start_time", "number", PROGRESS),
  S("biometric_home_screen_landed", "boolean", PROGRESS),
  S("biometric_pending_deep_link", "string", PROGRESS),
  S("review_prompt_approved_count", "number", REVIEW),
  S("review_prompt_first_approved_at", "number", REVIEW),
  S("review_prompt_ask_count", "number", REVIEW),
  S("review_prompt_last_asked_at", "number", REVIEW),
  S("calendar_sync_prefs", "string", DEVICE("names a calendar on this phone")),
  S("calendar_sync_events", "string", DEVICE("event ids in this phone's calendar store")),
  S("calendar_sync_last", "string", PROGRESS),
  S("first_scan_summary_pending", "string", PROGRESS),
  S("iphone_messages_last_arrival", "string", PROGRESS),
  S("iphone_messages_stats", "string", DEVICE("counts what this iPhone's Shortcut handed over")),
  S("iphone_messages_notify", "boolean", DEVICE("mirrored to a file the Shortcuts action on this iPhone reads")),
  S("iphone_messages_setup_card_dismissed", "boolean", DEVICE("the Shortcuts automation is set up per iPhone")),
  S("setup_checklist_closed", "boolean"),
  S("global_search_recent", "string", DEVICE("recent searches stay on the phone they were made on")),
  S("investment_projection_assumptions", "string"),
  S("investment_projection_plan", "string"),
  P("salary_check_dismissed__", "boolean"),
  S("household_device_id", "string", DEVICE("identifies this phone to its household; a restored copy must get its own")),
  S("household_relay_url", "string", DEVICE("only set when testing against a local relay")),
  S("household_paid_bills_skipped", "string"),
  S("app_update_check_enabled", "boolean"),
  S("app_update_dismissed_version", "string", DEVICE("which version this phone said Not now to")),
  S("patterns_rebuilt_on", "string", PROGRESS),
  S("duplicate_scan_cache_v1", "string", DEVICE("cache, rebuilt from the database")),
  S("data_version", "number", DEVICE("in-memory cache invalidation counter")),
  S("last_backup_at", "string", DEVICE("when THIS device last backed up")),
  S("backup_warning_dismissed_until", "string", PROGRESS),
  S("scheduled_backup_last_run_at", "string", PROGRESS),
  S("merchant_mappings_seeded", "boolean", DEVICE("seeding marker for this install")),
  S("merchant_mappings_version", "number", DEVICE("which built-in rule set this install has seeded")),
  S("legacy_sms_task_cleaned", "boolean", DEVICE("one-time cleanup marker for this install")),
  S("notif_last_schedule_sync_ts", "number", PROGRESS),
  S("sms_permission_asked", "boolean", DEVICE("Android permission state is per device")),
  S("sms_disclosure_accepted_at", "string", DEVICE("Play policy: SMS disclosure is shown again before the permission prompt on a new device")),
  S("last_sms_check_timestamp", "number", DEVICE("how far THIS phone's SMS inbox has been read")),
  S("last_auto_scan_run_timestamp", "number", PROGRESS),
  S("kite_token_expiry", "string", SESSION),
  S("kite_holdings_cache", "string", SESSION),
  S("kite_mf_holdings_cache", "string", SESSION),
  S("amfi_nav_cache", "string", DEVICE("public mutual fund NAVs, fetched again on the next sync")),
  S("fix_my_data_last", "string", DEVICE("legacy: replaced by fix_my_data_history, read once and deleted")),
  S("fix_my_data_history", "string", DEVICE("this phone's record of Fix my data fixes; its undo copy lives only on this phone")),
  S("balance_nudge_dismissed_for", "string", DEVICE("the Home balance check was closed for this quiet spell, on this phone")),
  S("kite_portfolio_total", "string", SESSION),
  S("kite_funds_total", "string", SESSION),
  S("kite_positions_cache", "string", SESSION),
  S("kite_day_orders_cache", "string", SESSION),
  S("kite_sips_cache", "string", SESSION),
  S("kite_orders_cache", "string", SESSION),
  S("kite_mf_orders_cache", "string", SESSION),
  S("kite_last_synced", "string", SESSION),
  S("angel_token_expiry", "string", SESSION),
  S("angel_holdings_cache", "string", SESSION),
  S("angel_positions_cache", "string", SESSION),
  S("angel_orders_cache", "string", SESSION),
  S("angel_funds_cache", "string", SESSION),
  S("angel_last_synced", "string", SESSION),
  S("angel_portfolio_total", "string", SESSION),
  S("zebpay_connected", "string", SESSION),
  S("zebpay_balances_cache", "string", SESSION),
  S("zebpay_orders_cache", "string", SESSION),
  S("zebpay_portfolio_total", "string", SESSION),
  S("zebpay_inr_balance", "string", SESSION),
  S("zebpay_last_synced", "string", SESSION),
  // Upstox and Dhan: the login and the last sync. Details move phones through the Vault.
  S("upstox_connected", "string", SESSION),
  S("upstox_token_expiry", "string", SESSION),
  S("upstox_user_id", "string", SESSION),
  S("upstox_last_synced", "string", SESSION),
  S("upstox_holdings_cache", "string", SESSION),
  S("upstox_funds_cache", "string", SESSION),
  S("dhan_connected", "string", SESSION),
  S("dhan_token_expiry", "string", SESSION),
  S("dhan_client_name", "string", SESSION),
  S("dhan_last_synced", "string", SESSION),
  S("dhan_holdings_cache", "string", SESSION),
  S("dhan_funds_cache", "string", SESSION),
  S("groww_holdings_cache", "string", SESSION),
  S("groww_last_synced", "string", SESSION),
];

type Store = {
  getAllKeys(): string[];
  getString(k: string): string | undefined;
  getNumber(k: string): number | undefined;
  getBoolean(k: string): boolean | undefined;
  set(k: string, v: string | number | boolean): void;
  delete(k: string): void;
};

const STORES: Record<SettingsStoreId, Store> = {
  settings: settingsStorage as unknown as Store,
  duplicateDismissals: duplicateDismissalsStorage as unknown as Store,
  minBalanceAcks: minBalanceAcksStorage as unknown as Store,
};

export interface SettingValue {
  store: SettingsStoreId;
  key: string;
  type: SettingType;
  value: string | number | boolean;
}

/** The registry entry that owns `key`, if any (exact match wins over prefix). */
export function specFor(store: SettingsStoreId, key: string, registry: SettingSpec[] = SETTINGS_REGISTRY): SettingSpec | undefined {
  return (
    registry.find((s) => s.store === store && !s.prefix && s.key === key) ??
    registry.find((s) => s.store === store && s.prefix && key.startsWith(s.key))
  );
}

function read(store: Store, key: string, type: SettingType): string | number | boolean | undefined {
  return type === "string" ? store.getString(key) : type === "number" ? store.getNumber(key) : store.getBoolean(key);
}

/** Everything backed-up that's currently set, with its type, for the backup file. */
export function exportSettings(): SettingValue[] {
  const out: SettingValue[] = [];
  for (const id of Object.keys(STORES) as SettingsStoreId[]) {
    const store = STORES[id];
    for (const key of store.getAllKeys()) {
      const spec = specFor(id, key);
      if (!spec?.backup) continue;
      const value = read(store, key, spec.type);
      if (value !== undefined) out.push({ store: id, key, type: spec.type, value });
    }
  }
  return out;
}

/**
 * Restore backed-up settings. Replaces what's on the device for backed-up keys (like the
 * database restore replaces tables); device-only keys are never touched. Values whose key
 * isn't backed up by this version of the app, or whose type doesn't match, are ignored.
 */
export function importSettings(values: SettingValue[] | undefined | null): number {
  if (!Array.isArray(values)) return 0;
  for (const id of Object.keys(STORES) as SettingsStoreId[]) {
    const store = STORES[id];
    for (const key of store.getAllKeys()) {
      if (specFor(id, key)?.backup) store.delete(key);
    }
  }
  let restored = 0;
  for (const v of values) {
    const store = STORES[v.store];
    const spec = store ? specFor(v.store, v.key) : undefined;
    if (!spec?.backup || spec.type !== v.type || typeof v.value !== v.type) continue;
    store.set(v.key, v.value);
    restored++;
  }
  // Amounts and dates read the currency, grouping and date format from a cache: drop it so the
  // restored ones show at once, not only after Arth is closed and opened again.
  resetLocaleCache();
  return restored;
}
