import Ionicons from "@expo/vector-icons/Ionicons";

import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { Card, ScreenContainer, Text } from "@/components/ui";
import { useAlert } from "@/hooks/use-alert";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useAccountBalances } from "@/hooks/use-account-balances";
import { withPickerBalance } from "@/services/account-picker-balance";
import { getActiveAccounts, type FinancialAccount } from "@/services/financial-account";
import { DEFAULT_USER_ID } from "@/constants/app";
import {
  carryOverWork,
  deleteSession,
  formatStmtRange,
  getOpenSessions,
  getSessionsOverlapping,
  type SessionWithLeft,
} from "@/services/reconciliation/reconciliation-crud";
import { logger } from "@/utils/logger";
import { reconcileStatement } from "@/services/reconciliation/auto-reconcile";
import { parseXlsFile, type ParsedStatement, ParseError, XlsPasswordError } from "@/services/reconciliation/xls-parser";
import { parsePdfStatement, PdfPasswordError } from "@/services/reconciliation/pdf-parser";
import { saveStatementPassword } from "@/services/email/passwords";
import {
  getStatementPasswordForAccount,
  type VaultEntry,
} from "@/services/vault";
import type { AlertButton } from "@/hooks/use-alert";
import { useTheme } from "@/hooks/use-theme";
import { LoadingState } from "@/components/ui";
import { tint } from "@/constants/brand";
import { accountNumberTail } from "@/utils/account-number";

type Step = "account" | "file" | "matching" | "done";

export default function NewReconciliationScreen() {
  const router = useRouter();
  const alert = useAlert();
  const { colors } = useColorScheme();
  const theme = useTheme();

  // shared_uri / shared_name: a statement shared to Arth from another app (services/incoming-file.ts).
  const params = useLocalSearchParams<{ prefill_account_id?: string; shared_uri?: string; shared_name?: string }>();
  const shared = params.shared_uri ? { uri: params.shared_uri, name: params.shared_name || "statement.pdf" } : null;
  const sharedOpened = useRef(false);
  const [fileOrigin, setFileOrigin] = useState<"manual" | "share">("manual");

  const [step, setStep] = useState<Step>(params.prefill_account_id ? "file" : "account");
  const [accounts, setAccounts] = useState<FinancialAccount[]>([]);
  const accountBalances = useAccountBalances(accounts, step === "account");
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(
    params.prefill_account_id ?? null,
  );
  const [parsed, setParsed] = useState<ParsedStatement | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [mismatchWarning, setMismatchWarning] = useState<string | null>(null);
  const [matchingAccount, setMatchingAccount] = useState(false);
  const [progress, setProgress] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [underWay, setUnderWay] = useState<SessionWithLeft[]>([]);

  // PDF password prompt state
  const [pdfPasswordVisible, setPdfPasswordVisible] = useState(false);
  const [pdfPassword, setPdfPassword] = useState("");
  const [pdfPasswordError, setPdfPasswordError] = useState("");
  const pendingPdfRef = useRef<{ uri: string; name: string } | null>(null);

  // XLS/XLSX password prompt state
  const [xlsPasswordVisible, setXlsPasswordVisible] = useState(false);
  const [xlsPassword, setXlsPassword] = useState("");
  const [xlsPasswordError, setXlsPasswordError] = useState("");
  const pendingXlsRef = useRef<{ buffer: ArrayBuffer; name: string } | null>(null);

  useEffect(() => {
    getActiveAccounts(DEFAULT_USER_ID).then(setAccounts).catch(() => {});
  }, []);

  // What's under way for the chosen account, so it can be continued instead of starting blind.
  useEffect(() => {
    let live = true;
    if (!selectedAccountId) { setUnderWay([]); return; }
    getOpenSessions(selectedAccountId)
      .then((list) => { if (live) setUnderWay(list); })
      .catch(() => { if (live) setUnderWay([]); });
    return () => { live = false; };
  }, [selectedAccountId]);

  const applyParsed = useCallback((p: ParsedStatement, name: string) => {
    setParsed(p);
    setFilename(name);

    if (p.detectedAccountSuffix && selectedAccountId) {
      const account = accounts.find((a) => a.id === selectedAccountId);
      const ident = account?.account_identifier ?? "";
      if (!ident.includes(p.detectedAccountSuffix) && !p.detectedAccountSuffix.includes(ident)) {
        setMismatchWarning(
          `This statement appears to be for account ****${p.detectedAccountSuffix}` +
          (account
            ? `, but you selected "${account.account_label || account.bank_name}" (identifier: ${ident || "not set"}).`
            : ".") +
          " Please confirm this is the right account.",
        );
      } else {
        setMismatchWarning(null);
      }
    } else {
      setMismatchWarning(null);
    }

    setStep("file");
  }, [selectedAccountId, accounts]);

  /** Reads a statement file: from the picker, or shared to Arth. */
  const openStatementFile = useCallback(async (uri: string, name: string) => {
    const asset = { uri };
    const nameLower = name.toLowerCase();
    try {
      if (nameLower.endsWith(".xls") || nameLower.endsWith(".xlsx")) {
        const fileObj = new File(asset.uri);
        const bytes = await fileObj.bytes();
        const buffer = bytes.buffer as ArrayBuffer;
        try {
          const p = parseXlsFile(buffer, name);
          applyParsed(p, name);
        } catch (e) {
          if (e instanceof XlsPasswordError) {
            pendingXlsRef.current = { buffer, name };
            setXlsPassword("");
            setXlsPasswordError("");
            setXlsPasswordVisible(true);
          } else {
            alert(
              "Couldn't read file",
              e instanceof ParseError ? e.message : "An unexpected error occurred while reading the file.",
            );
          }
        }
        return;
      }

      if (nameLower.endsWith(".pdf")) {
        try {
          const p = await parsePdfStatement(asset.uri, name);
          applyParsed(p, name);
        } catch (e) {
          if (e instanceof PdfPasswordError) {
            pendingPdfRef.current = { uri: asset.uri, name };

            // Check vault for a saved statement password linked to this account
            if (selectedAccountId) {
              const savedPwd = await getStatementPasswordForAccount(selectedAccountId).catch(() => null);
              if (savedPwd) {
                const buttons: AlertButton[] = [
                    {
                      text: "Use saved password",
                      onPress: async () => {
                        try {
                          const p2 = await parsePdfStatement(asset.uri, name, savedPwd);
                          pendingPdfRef.current = null;
                          applyParsed(p2, name);
                        } catch (err) {
                          if (err instanceof PdfPasswordError) {
                            // Saved password is wrong — fall back to manual
                            setPdfPassword("");
                            setPdfPasswordError("Saved password didn't work. Enter it manually.");
                            setPdfPasswordVisible(true);
                          } else if (err instanceof ParseError) {
                            alert("Couldn't read PDF", (err as Error).message);
                          }
                        }
                      },
                    },
                    {
                      text: "Enter manually",
                      style: "cancel" as const,
                      onPress: () => {
                        setPdfPassword("");
                        setPdfPasswordError("");
                        setPdfPasswordVisible(true);
                      },
                    },
                  ];
                  alert(
                    "Use saved password?",
                    `A statement password for this account is saved in your vault. Use it?`,
                    buttons,
                  );
                  return;
              }
            }

            // No saved password — show manual prompt
            setPdfPassword("");
            setPdfPasswordError("");
            setPdfPasswordVisible(true);
          } else if (e instanceof ParseError) {
            alert("Couldn't read PDF", (e as Error).message);
          } else {
            alert("Couldn't read PDF", "An unexpected error occurred. Please try exporting the statement again.");
          }
        }
        return;
      }

      alert(
        "Unsupported format",
        "Please upload an XLS, XLSX, or PDF bank statement.",
      );
    } catch (e) {
      alert("Couldn't read file", "An unexpected error occurred while reading the file.");
    }
  }, [selectedAccountId, alert, applyParsed]);

  const handlePickFile = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: [
          "application/vnd.ms-excel",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/pdf",
          "application/octet-stream",
          "*/*",
        ],
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      setFileOrigin("manual");
      await openStatementFile(asset.uri, asset.name ?? "statement");
    } catch (e) {
      alert("Error", "Could not open the file picker.");
    }
  }, [alert, openStatementFile]);

  // A shared statement opens once the account is chosen.
  useEffect(() => {
    if (!shared || sharedOpened.current || step !== "file" || !selectedAccountId) return;
    sharedOpened.current = true;
    setFileOrigin("share");
    openStatementFile(shared.uri, shared.name);
  }, [shared, step, selectedAccountId, openStatementFile]);

  const offerSavePasswordToVault = useCallback((pwd: string, name: string) => {
    if (!selectedAccountId) return;
    const buttons: AlertButton[] = [
      {
        text: "Save to vault",
        onPress: async () => {
          try {
            // Replaces the one already saved for this account, wherever it's kept.
            await saveStatementPassword(selectedAccountId, pwd, name);
          } catch {
            // Best-effort — silent failure is fine
          }
        },
      },
      { text: "Not now", style: "cancel" as const },
    ];
    alert(
      "Save password to vault?",
      "Store this statement password in your vault so Arth can auto-fill it next time.",
      buttons,
    );
  }, [selectedAccountId, alert]);

  const handlePdfPasswordSubmit = useCallback(async () => {
    const pending = pendingPdfRef.current;
    if (!pending) return;
    setPdfPasswordError("");

    try {
      const p = await parsePdfStatement(pending.uri, pending.name, pdfPassword);
      setPdfPasswordVisible(false);
      pendingPdfRef.current = null;
      applyParsed(p, pending.name);
      // Offer to save the successful password to vault (for future auto-fill)
      offerSavePasswordToVault(pdfPassword, p.detectedBank ?? pending.name);
    } catch (e) {
      if (e instanceof PdfPasswordError) {
        setPdfPasswordError(e.message);
      } else if (e instanceof ParseError) {
        setPdfPasswordVisible(false);
        pendingPdfRef.current = null;
        alert("Couldn't read PDF", (e as Error).message);
      } else {
        setPdfPasswordVisible(false);
        pendingPdfRef.current = null;
        alert("Error", "An unexpected error occurred.");
      }
    }
  }, [pdfPassword, applyParsed, alert, offerSavePasswordToVault]);

  const handleXlsPasswordSubmit = useCallback(() => {
    const pending = pendingXlsRef.current;
    if (!pending) return;
    setXlsPasswordError("");
    try {
      const p = parseXlsFile(pending.buffer, pending.name, xlsPassword);
      setXlsPasswordVisible(false);
      pendingXlsRef.current = null;
      applyParsed(p, pending.name);
    } catch (e) {
      if (e instanceof XlsPasswordError) {
        setXlsPasswordError(e.message);
      } else if (e instanceof ParseError) {
        setXlsPasswordVisible(false);
        pendingXlsRef.current = null;
        alert("Couldn't read file", (e as Error).message);
      } else {
        setXlsPasswordVisible(false);
        pendingXlsRef.current = null;
        alert("Error", "An unexpected error occurred.");
      }
    }
  }, [xlsPassword, applyParsed, alert]);

  /** Match the statement. replaceId: an unfinished one it replaces; carryFromId: a finished one it overlaps. */
  const runMatching = useCallback(async (opts: { replaceId?: string; carryFromId?: string } = {}) => {
    if (!selectedAccountId || !parsed) return;

    setMatchingAccount(true);
    setStep("matching");

    try {
      const { sessionId: sid } = await reconcileStatement({
        accountId: selectedAccountId,
        parsed,
        filename,
        origin: fileOrigin,
        onProgress: setProgress,
      });
      // The owner's matches and exclusions come across to the lines both statements have.
      const from = opts.replaceId ?? opts.carryFromId;
      if (from) {
        setProgress("Bringing your earlier work across…");
        try {
          await carryOverWork(from, sid);
          // The old one goes only once its work is safely across.
          if (opts.replaceId) await deleteSession(opts.replaceId);
        } catch (e) {
          logger.warn("Carry-over failed (non-fatal):", e);
          if (opts.replaceId) {
            alert("Both kept", "Your earlier work couldn't be copied across, so the reconciliation under way was kept as well. Finish or discard either one.");
          }
        }
      }

      setSessionId(sid);
      setStep("done");
    } catch (e) {
      alert("Error", "Something went wrong while matching. Please try again.");
      setStep("file");
    } finally {
      setMatchingAccount(false);
    }
  }, [selectedAccountId, parsed, filename, fileOrigin, alert]);

  const handleStartMatching = useCallback(async () => {
    if (!selectedAccountId || !parsed) return;
    if (!parsed.startDate || !parsed.endDate) {
      runMatching();
      return;
    }
    let overlaps: Awaited<ReturnType<typeof getSessionsOverlapping>> = [];
    try {
      overlaps = await getSessionsOverlapping(selectedAccountId, parsed.startDate, parsed.endDate);
    } catch (e) {
      logger.warn("Overlap check failed (non-fatal):", e);
    }
    const newRange = formatStmtRange(parsed.startDate, parsed.endDate);

    // At most one unfinished reconciliation for any day of an account: continue it, or replace it.
    const open = overlaps.find((s) => s.status === "in_progress");
    if (open) {
      const total = open.total_stmt_count ?? 0;
      alert(
        "You're already reconciling these days",
        `${formatStmtRange(open.stmt_start_date, open.stmt_end_date)} is under way (${Math.max(0, total - open.left)} of ${total} done). ` +
          `This statement covers ${newRange}.\n\nReplacing keeps your matches and exclusions for the lines in both.`,
        [
          { text: "Continue the one under way", onPress: () => router.replace(`/settings/reconciliation/${open.id}`) },
          { text: "Replace with this statement", onPress: () => runMatching({ replaceId: open.id }) },
          { text: "Cancel", style: "cancel" },
        ],
      );
      return;
    }

    // Already reconciled: the lines matched there come across.
    const done = overlaps.find((s) => s.status === "completed");
    if (done && done.stmt_start_date === parsed.startDate && done.stmt_end_date === parsed.endDate) {
      alert(
        "Already reconciled",
        `${newRange} was reconciled. Open it, or start again with this file (your matches come across).`,
        [
          { text: "Open it", onPress: () => router.replace(`/settings/reconciliation/${done.id}`) },
          { text: "Start again", onPress: () => runMatching({ carryFromId: done.id }) },
          { text: "Cancel", style: "cancel" },
        ],
      );
      return;
    }
    runMatching({ carryFromId: done?.id });
  }, [selectedAccountId, parsed, alert, router, runMatching]);

  // Navigate when matching completes — must be above any early returns (Rules of Hooks)
  useEffect(() => {
    if (step === "done" && sessionId) {
      router.replace(`/settings/reconciliation/${sessionId}`);
    }
  }, [step, sessionId, router]);

  // ─── Render steps ──────────────────────────────────────────────────────────

  if (step === "matching") {
    return (
      <ScreenContainer padTop={false}>
        <View className="flex-1 items-center justify-center px-8">
          <LoadingState />
          <Text className="text-body font-semibold text-foreground mt-5 text-center">
            Matching transactions…
          </Text>
          <Text className="text-meta text-muted-foreground mt-2 text-center">
            {progress}
          </Text>
        </View>
      </ScreenContainer>
    );
  }

  // ─── Password modals (shared between steps) ────────────────────────────────

  const passwordModals = (
    <>
      <Modal
        visible={pdfPasswordVisible}
        transparent
        animationType="fade"
        onRequestClose={() => { setPdfPasswordVisible(false); pendingPdfRef.current = null; }}
      >
        <View className="flex-1 justify-center items-center px-8" style={{ backgroundColor: "#00000066" }}>
          <View className="w-full rounded-card p-6" style={{ backgroundColor: theme.card }}>
            <Text className="text-body font-bold text-foreground mb-1">
              Password-protected PDF
            </Text>
            <Text className="text-meta text-muted-foreground mb-4">
              Enter the password to unlock this statement.
            </Text>
            <TextInput
              value={pdfPassword}
              onChangeText={setPdfPassword}
              secureTextEntry
              placeholder="Statement password"
              placeholderTextColor={theme.mutedForeground}
              returnKeyType="done"
              onSubmitEditing={handlePdfPasswordSubmit}
              className="border rounded-card px-4 py-3 text-body text-foreground mb-2"
              style={{ borderColor: pdfPasswordError ? theme.danger : theme.border }}
              autoFocus
            />
            {pdfPasswordError ? (
              <Text className="text-label text-red-500 mb-2">{pdfPasswordError}</Text>
            ) : null}
            <View className="flex-row gap-3 mt-2">
              <Pressable
                onPress={() => { setPdfPasswordVisible(false); pendingPdfRef.current = null; }}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: tint(theme.border, 0.33) }}
              >
                <Text className="text-body font-medium text-foreground">Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handlePdfPasswordSubmit}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: theme.primary }}
              >
                <Text className="text-body font-semibold text-primary-foreground">Unlock</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={xlsPasswordVisible}
        transparent
        animationType="fade"
        onRequestClose={() => { setXlsPasswordVisible(false); pendingXlsRef.current = null; }}
      >
        <View className="flex-1 justify-center items-center px-8" style={{ backgroundColor: "#00000066" }}>
          <View className="w-full rounded-card p-6" style={{ backgroundColor: theme.card }}>
            <Text className="text-body font-bold text-foreground mb-1">
              Password-protected file
            </Text>
            <Text className="text-meta text-muted-foreground mb-4">
              Enter the password to unlock this Excel statement.
            </Text>
            <TextInput
              value={xlsPassword}
              onChangeText={setXlsPassword}
              secureTextEntry
              placeholder="File password"
              placeholderTextColor={theme.mutedForeground}
              returnKeyType="done"
              onSubmitEditing={handleXlsPasswordSubmit}
              className="border rounded-card px-4 py-3 text-body text-foreground mb-2"
              style={{ borderColor: xlsPasswordError ? theme.danger : theme.border }}
              autoFocus
            />
            {xlsPasswordError ? (
              <Text className="text-label text-red-500 mb-2">{xlsPasswordError}</Text>
            ) : null}
            <View className="flex-row gap-3 mt-2">
              <Pressable
                onPress={() => { setXlsPasswordVisible(false); pendingXlsRef.current = null; }}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: tint(theme.border, 0.33) }}
              >
                <Text className="text-body font-medium text-foreground">Cancel</Text>
              </Pressable>
              <Pressable
                onPress={handleXlsPasswordSubmit}
                className="flex-1 py-3 rounded-card items-center"
                style={{ backgroundColor: theme.primary }}
              >
                <Text className="text-body font-semibold text-primary-foreground">Unlock</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );

  // ─── Step: account ────────────────────────────────────────────────────────

  if (step === "account") {
    return (
      <ScreenContainer padTop={false}>
        <View className="px-4 pt-5 pb-3">
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            Step 1 of 2
          </Text>
          <Text className="text-title font-bold text-foreground">
            Which account?
          </Text>
          <Text className="text-meta text-muted-foreground mt-1">
            {shared ? `Select the account ${shared.name} belongs to.` : "Select the account this statement belongs to."}
          </Text>
        </View>

        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }}>
          <Card className="mb-4">
            {accounts.map((acc, i) => (
              <Pressable
                key={acc.id}
                onPress={() => {
                  setSelectedAccountId(acc.id);
                  setMismatchWarning(null);
                  setParsed(null);
                  setFilename(null);
                  setStep("file");
                }}
                className={`flex-row items-center py-3.5 ${i < accounts.length - 1 ? "border-b border-border" : ""}`}
              >
                <View className="flex-1">
                  <Text className="text-body font-medium text-foreground">
                    {acc.account_label || acc.bank_name}
                  </Text>
                  {(acc.account_identifier || accountBalances[acc.id] != null) && (
                    <Text className="text-label text-muted-foreground mt-0.5">
                      {withPickerBalance(accountNumberTail(acc.account_identifier, "****"), accountBalances[acc.id])}
                    </Text>
                  )}
                </View>
                <Ionicons name="chevron-forward" size={16} color={theme.mutedForeground} />
              </Pressable>
            ))}
          </Card>
        </ScrollView>
      </ScreenContainer>
    );
  }

  // ─── Step: file ───────────────────────────────────────────────────────────

  const selectedAccount = accounts.find((a) => a.id === selectedAccountId);

  return (
    <ScreenContainer padTop={false}>
      {passwordModals}

      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 120 }}>

        {/* Step header + selected account */}
        <View className="pt-5 pb-4">
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1">
            Step 2 of 2
          </Text>
          <View className="flex-row items-center justify-between">
            <Text className="text-title font-bold text-foreground">
              Import statement
            </Text>
            <Pressable
              onPress={() => setStep("account")}
              className="flex-row items-center"
            >
              <Ionicons name="swap-horizontal-outline" size={14} color={theme.primary} />
              <Text className="text-label font-semibold ml-1" style={{ color: theme.primary }}>
                Change account
              </Text>
            </Pressable>
          </View>
          {selectedAccount && (
            <View
              className="mt-2 flex-row items-center px-3 py-2 rounded-card self-start"
              style={{ backgroundColor: theme.alpha("primary", 0.09) }}
            >
              <Ionicons name="wallet-outline" size={13} color={theme.primary} />
              <Text className="text-label font-semibold ml-1.5" style={{ color: theme.primary }}>
                {selectedAccount.account_label || selectedAccount.bank_name}
                {accountNumberTail(selectedAccount.account_identifier, " ····")}
              </Text>
            </View>
          )}
        </View>

        {/* Under way for this account: one tap to carry on */}
        {!parsed && underWay.length > 0 && (
          <View className="mb-5">
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2">
              Under way
            </Text>
            {underWay.map((u) => {
              const total = u.total_stmt_count ?? 0;
              const done = Math.max(0, total - u.left);
              return (
                <View key={u.id} className="mb-2 rounded-card bg-card p-5" style={{ borderWidth: 1.5, borderColor: theme.alpha("primary", 0.45) }}>
                  <View className="flex-row items-baseline justify-between">
                    <Text className="text-heading font-semibold text-foreground">
                      {formatStmtRange(u.stmt_start_date, u.stmt_end_date)}
                    </Text>
                    <Text className="text-meta font-semibold" style={{ color: theme.primary }}>
                      {u.left > 0 ? `${u.left} left` : "All matched"}
                    </Text>
                  </View>
                  {u.import_filename ? (
                    <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={1}>{u.import_filename}</Text>
                  ) : null}
                  <View className="h-2 rounded-pill bg-border mt-3 overflow-hidden">
                    <View className="h-full rounded-pill" style={{ width: `${total ? Math.min(100, (done / total) * 100) : 0}%`, backgroundColor: theme.primary }} />
                  </View>
                  <Text className="text-meta text-muted-foreground mt-2">{done} of {total} done</Text>
                  <Pressable
                    onPress={() => router.replace(`/settings/reconciliation/${u.id}`)}
                    className="mt-3 py-3 rounded-pill items-center"
                    style={{ backgroundColor: theme.primary }}
                    accessibilityRole="button"
                  >
                    <Text className="text-body font-semibold text-primary-foreground">Continue</Text>
                  </Pressable>
                </View>
              );
            })}
            <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-3">
              Or a new statement
            </Text>
          </View>
        )}

        {/* File upload zone */}
        <Pressable
          onPress={handlePickFile}
          className="border-2 border-dashed rounded-card py-10 items-center mb-3"
          style={{ borderColor: theme.primary }}
        >
          <Ionicons name="cloud-upload-outline" size={36} color={theme.primary} />
          <Text className="text-body font-semibold mt-2" style={{ color: theme.primary }}>
            {filename ?? "Upload XLS, XLSX, or PDF"}
          </Text>
          <Text className="text-label text-faint-foreground mt-1">
            Digital statements only — scanned images not supported
          </Text>
        </Pressable>

        {/* Mismatch warning */}
        {mismatchWarning && (
          <View className="mb-3 px-4 py-3 rounded-card flex-row items-start" style={{ backgroundColor: "#F59E0B22" }}>
            <Ionicons name="warning-outline" size={18} color={theme.warning} />
            <Text className="text-label text-foreground ml-2 flex-1">
              {mismatchWarning}
            </Text>
          </View>
        )}

        {/* Parsed summary */}
        {parsed && (
          <Card className="mb-4">
            <View className="flex-row items-center mb-2">
              <Ionicons name="document-text-outline" size={18} color={theme.primary} />
              <Text className="text-body font-semibold text-foreground ml-2 flex-1" numberOfLines={1}>
                {filename}
              </Text>
            </View>
            {parsed.detectedBank && (
              <Text className="text-label text-muted-foreground">
                Bank: {parsed.detectedBank}
                {parsed.detectedAccountSuffix ? ` · ****${parsed.detectedAccountSuffix}` : ""}
              </Text>
            )}
            <Text className="text-label text-muted-foreground mt-0.5">
              {parsed.rows.length === 0 ? "No transactions in this period" : `${parsed.rows.length} transactions`}
              {parsed.startDate && parsed.endDate
                ? ` · ${parsed.startDate} to ${parsed.endDate}`
                : ""}
            </Text>
            {parsed.closingBalance !== null && (
              <Text className="text-label text-muted-foreground mt-0.5">
                Closing balance: ₹{parsed.closingBalance.toLocaleString("en-IN")}
              </Text>
            )}
          </Card>
        )}
      </ScrollView>

      {/* Pinned bottom button */}
      <View
        className="absolute bottom-0 left-0 right-0 px-4 pb-6 pt-3"
        style={{ backgroundColor: theme.background }}
      >
        <Pressable
          onPress={handleStartMatching}
          disabled={!parsed}
          className="py-4 rounded-card items-center"
          style={{ backgroundColor: parsed ? theme.primary : theme.border, opacity: parsed ? 1 : 0.5 }}
        >
          <Text className="text-body font-semibold text-white">
            Start matching
          </Text>
        </Pressable>
      </View>
    </ScreenContainer>
  );
}
