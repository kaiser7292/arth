import { categoryPath } from "@/utils/category-tree";
import { tint } from "@/constants/brand";
import { isPartOn } from "@/services/customise";
import { CREDIT_KIND_LABELS, PICKABLE_CREDIT_KINDS, creditKindOf, creditLook, type CreditKind } from "@/services/expense-types";
import { updateExpense } from "@/services/expense";
import { FormulaTextInput } from "@/components/ui";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Keyboard, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Money, SelectSheet, Sheet, Text } from "@/components/ui";
import { COMPONENTS } from "@/constants/design-tokens";
import { DeckCard } from "@/components/check-in/DeckParts";
import { TYPE_ICONS } from "@/constants/icons";
import type { FooterAction } from "@/components/check-in/DeckParts";
import { useTheme } from "@/hooks/use-theme";
import { SharedWithHome } from "@/components/household/SharedWithHome";
import type { Category } from "@/services/category";
import type { CatchUpCard } from "@/services/catch-up";
import { splitDuplicateGroup } from "@/services/catch-up";
import type { Expense, SplitConfig } from "@/services/expense";
import { computeSplitAmounts } from "@/services/split-math";
import type { HisaabPersonWithBalance } from "@/services/hisaab";
import type { FinancialAccount } from "@/services/financial-account";
import type { PaymentMode } from "@/services/payment-mode";
import { formatDateForDisplay } from "@/utils/expense-validation";
import { formatAmount } from "@/utils/format";
import { MONEY_EVENT_META } from "../money-event-meta";
import { isReadByAi, ReadByAiChip } from "@/components/ai/ReadByAiChip";

interface CatchUpCardViewProps {
  card: CatchUpCard;
  categoryMap: Map<string, Category>;
  accountMap: Map<string, FinancialAccount>;
  paymentModeMap: Map<string, PaymentMode>;
  /** Category the card will apply on a right swipe (pending / uncategorized only). */
  categoryId: string | null;
  /** The category came from on-device AI (no mapping or rule knew the merchant). */
  categoryByAi?: boolean;
  /** On-device AI's idea of what the payment was, with the action it opens. */
  aiHint?: { label: string; onPress: () => void; onDismiss: () => void } | null;
  /** Someone in the household already recorded this as paid by you; approving links it. */
  householdNote?: string | null;
  onPickCategory: () => void;
  /** Edit the merchant right on the card; open the payment mode picker (pending / uncategorized only). */
  onPickMerchant: () => void;
  editingMerchant: boolean;
  /** Merchants used before, for suggestions while typing. */
  merchantNames: string[];
  onSaveMerchant: (name: string) => void;
  onCancelMerchant: () => void;
  onPickPaymentMode: () => void;
  onOpen: (expenseId: string) => void;
  /** Add / change the description right on the card (pending / uncategorized only). */
  onEditDescription: () => void;
  editingDescription: boolean;
  savingDescription: boolean;
  onSaveDescription: (expenseId: string, text: string) => void;
  /** The description being typed, so leaving for the edit screen can save it first. */
  onDescriptionDraft: (expenseId: string, text: string) => void;
  /** Split with a Hisaab person right on the card (spending only). */
  persons: HisaabPersonWithBalance[];
  editingSplit: boolean;
  savingSplit: boolean;
  onEditSplit: () => void;
  onCancelSplit: () => void;
  onSaveSplit: (expenseId: string, config: SplitConfig) => void;
  onRemoveSplit: (expenseId: string) => void;
  /** Adds a person to Hisaab; resolves to the new id, or null if it failed. */
  onAddPerson: (name: string) => Promise<string | null>;
  /** Extra actions (Reject, Already captured, Edit details…) as rows at the bottom of the card. */
  actions: FooterAction[];
}

function accountText(accountMap: Map<string, FinancialAccount>, id: string | null): string | null {
  if (!id) return null;
  const a = accountMap.get(id);
  if (!a) return null;
  const tail = a.account_identifier ? ` ••${a.account_identifier.slice(-4)}` : "";
  return `${a.account_label || a.bank_name}${tail}`;
}

function title(e: Expense): string {
  return e.merchant_name || e.description || "Bank transaction";
}

const KIND_META: Record<CatchUpCard["kind"], { label: string; icon: keyof typeof Ionicons.glyphMap }> = {
  pending: { label: "New transaction", icon: "chatbubble-outline" },
  match: { label: "Matches a forecast", icon: "git-compare-outline" },
  duplicate: { label: "Possible duplicate", icon: "copy-outline" },
  uncategorized: { label: "Needs a category", icon: "help-circle-outline" },
  ai_reply: { label: "Your AI assistant", icon: "chatbox-ellipses-outline" },
  ai_template: { label: "Learn a message format", icon: "sparkles-outline" },
  ai_merge: { label: "Same place?", icon: "sparkles-outline" },
  email_details: { label: "Details from email", icon: "mail-outline" },
};

export function CatchUpCardView({
  card,
  categoryMap,
  accountMap,
  paymentModeMap,
  categoryId,
  categoryByAi,
  aiHint,
  householdNote,
  onPickCategory,
  onPickMerchant,
  editingMerchant,
  merchantNames,
  onSaveMerchant,
  onCancelMerchant,
  onPickPaymentMode,
  onOpen,
  onEditDescription,
  editingDescription,
  savingDescription,
  onSaveDescription,
  onDescriptionDraft,
  persons,
  editingSplit,
  savingSplit,
  onEditSplit,
  onCancelSplit,
  onSaveSplit,
  onRemoveSplit,
  onAddPerson,
  actions,
}: CatchUpCardViewProps) {
  const theme = useTheme();
  const meta = KIND_META[card.kind];
  const isCredit = (card.kind === "pending" || card.kind === "uncategorized") && card.expense.nature === "credit";
  const moneyEvent = card.kind === "pending" ? card.expense.money_event ?? null : null;
  const eventMeta = moneyEvent ? MONEY_EVENT_META[moneyEvent] : null;
  const kindLabel = eventMeta ? eventMeta.tag : card.kind === "pending" && isCredit ? "Money received" : meta.label;
  const kindColor = eventMeta ? theme[eventMeta.tone] : theme.mutedForeground;

  return (
    <DeckCard actions={actions}>
      <View className="flex-row items-center justify-center mb-3">
        <Ionicons name={eventMeta?.icon ?? meta.icon} size={14} color={kindColor} />
        <Text
          className="text-label font-semibold uppercase tracking-wider ml-1.5"
          style={{ color: kindColor }}
        >
          {kindLabel}
        </Text>
      </View>

      {(card.kind === "pending" || card.kind === "uncategorized") && isReadByAi(card.expense) && <ReadByAiChip />}

      {householdNote && card.kind === "pending" && (
        <View className="flex-row items-center rounded-control px-3 py-2 mb-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
          <Ionicons name="people-outline" size={14} color={theme.primary} />
          <Text className="text-label font-semibold flex-1 ml-2" style={{ color: theme.primary }}>
            {householdNote}
          </Text>
        </View>
      )}

      {aiHint && (card.kind === "pending" || card.kind === "uncategorized") && (
        <View className="flex-row items-center rounded-control px-3 py-2 mb-3" style={{ backgroundColor: theme.alpha("primary", 0.08) }}>
          <Ionicons name="sparkles-outline" size={14} color={theme.primary} />
          <Pressable onPress={aiHint.onPress} className="flex-1 mx-2" accessibilityRole="button">
            <Text className="text-label font-semibold" style={{ color: theme.primary }}>
              {aiHint.label}
            </Text>
          </Pressable>
          <Pressable onPress={aiHint.onDismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Not this">
            <Ionicons name="close" size={16} color={theme.mutedForeground} />
          </Pressable>
        </View>
      )}

      {(card.kind === "pending" || card.kind === "uncategorized") && (
        <SingleExpenseBody
          expense={card.expense}
          isCredit={isCredit}
          categoryMap={categoryMap}
          accountMap={accountMap}
          paymentModeMap={paymentModeMap}
          categoryId={categoryId}
          categoryByAi={categoryByAi}
          onPickCategory={onPickCategory}
          onPickMerchant={onPickMerchant}
          editingMerchant={editingMerchant}
          merchantNames={merchantNames}
          onSaveMerchant={onSaveMerchant}
          onCancelMerchant={onCancelMerchant}
          onPickPaymentMode={onPickPaymentMode}
          onOpen={onOpen}
          onEditDescription={onEditDescription}
          editingDescription={editingDescription}
          savingDescription={savingDescription}
          onSaveDescription={onSaveDescription}
          onDescriptionDraft={onDescriptionDraft}
          persons={persons}
          editingSplit={editingSplit}
          savingSplit={savingSplit}
          onEditSplit={onEditSplit}
          onCancelSplit={onCancelSplit}
          onSaveSplit={onSaveSplit}
          onRemoveSplit={onRemoveSplit}
          onAddPerson={onAddPerson}
        />
      )}

      {card.kind === "match" && <MatchBody card={card} accountMap={accountMap} />}

      {card.kind === "duplicate" && <DuplicateBody card={card} accountMap={accountMap} />}

      {card.kind === "ai_reply" && <AiReplyBody />}

      {card.kind === "ai_template" && <AiTemplateBody card={card} />}

      {card.kind === "ai_merge" && <AiMergeBody card={card} />}

      {card.kind === "email_details" && <EmailDetailsBody card={card} />}
    </DeckCard>
  );
}

function SingleExpenseBody({
  expense,
  isCredit,
  categoryMap,
  accountMap,
  paymentModeMap,
  categoryId,
  categoryByAi,
  onPickCategory,
  onPickMerchant,
  editingMerchant,
  merchantNames,
  onSaveMerchant,
  onCancelMerchant,
  onPickPaymentMode,
  onOpen,
  onEditDescription,
  editingDescription,
  savingDescription,
  onSaveDescription,
  onDescriptionDraft,
  persons,
  editingSplit,
  savingSplit,
  onEditSplit,
  onCancelSplit,
  onSaveSplit,
  onRemoveSplit,
  onAddPerson,
}: {
  expense: Expense;
  isCredit: boolean;
  categoryMap: Map<string, Category>;
  accountMap: Map<string, FinancialAccount>;
  paymentModeMap: Map<string, PaymentMode>;
  categoryId: string | null;
  categoryByAi?: boolean;
  onPickCategory: () => void;
  onPickMerchant: () => void;
  editingMerchant: boolean;
  merchantNames: string[];
  onSaveMerchant: (name: string) => void;
  onCancelMerchant: () => void;
  onPickPaymentMode: () => void;
  onOpen: (id: string) => void;
  onEditDescription: () => void;
  editingDescription: boolean;
  savingDescription: boolean;
  onSaveDescription: (expenseId: string, text: string) => void;
  onDescriptionDraft: (expenseId: string, text: string) => void;
  persons: HisaabPersonWithBalance[];
  editingSplit: boolean;
  savingSplit: boolean;
  onEditSplit: () => void;
  onCancelSplit: () => void;
  onSaveSplit: (expenseId: string, config: SplitConfig) => void;
  onRemoveSplit: (expenseId: string) => void;
  onAddPerson: (name: string) => Promise<string | null>;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState(expense.description ?? "");
  // A fresh card starts from its own description.
  useEffect(() => {
    setDraft(expense.description ?? "");
  }, [expense.id, expense.description]);
  const category = categoryId ? categoryMap.get(categoryId) : undefined;
  const paymentMode = expense.payment_mode_id ? paymentModeMap.get(expense.payment_mode_id) : undefined;
  const account = accountText(accountMap, expense.account_id);
  const description = expense.description?.trim() || null;
  // With no merchant the title already IS the description — don't repeat it below.
  const showDescriptionText = description != null && !!expense.merchant_name;
  // Once split, `amount` is your share; the card keeps showing what was actually paid.
  const isSplit = expense.split_original_amount != null;
  const total = expense.split_original_amount ?? expense.amount;
  const canSplit = !isCredit && expense.nature === "realized" && !expense.money_event && isPartOn("hisaab");
  const splitPerson = expense.split_person_id ? persons.find((p) => p.id === expense.split_person_id) : undefined;
  // The card covers "I paid": half each, they owe it all, or an amount. Anything else
  // (they paid, a percentage, several people) is edited on the full screen.
  const splitOnCard =
    !isSplit ||
    (expense.split_person_id != null && INLINE_SPLIT_MODES.some((m) => m.mode === expense.split_mode));

  return (
    <View>
      <Pressable onPress={() => onOpen(expense.id)} accessibilityRole="button" accessibilityLabel="Open full details">
        <Money
          value={total}
          showPlus={isCredit}
          className={`text-title font-bold text-center ${isCredit ? "text-success" : "text-foreground"}`}
        />
        <Text className="text-body font-bold text-foreground text-center mt-1" numberOfLines={2}>
          {title(expense)}
        </Text>
        <Text className="text-meta text-muted-foreground text-center mt-1">
          {[account, formatDateForDisplay(expense.date), expense.source === "email_auto" ? "From email" : null].filter(Boolean).join(" · ")}
        </Text>
        {isSplit && (
          <Text className="text-meta text-muted-foreground text-center mt-1">
            Your share {formatAmount(expense.amount)}
          </Text>
        )}
      </Pressable>

      <View className="flex-row flex-wrap justify-center mt-4" style={{ gap: 8 }}>
      {isCredit ? (
        <CreditTypeChip expense={expense} />
      ) : (
      <Pressable
        onPress={onPickCategory}
        className="flex-row items-center px-4 rounded-full border"
        style={{
          minHeight: 40,
          borderColor: category ? category.color : theme.border,
          backgroundColor: category ? tint(category.color, 0.08) : "transparent",
        }}
        accessibilityRole="button"
        accessibilityLabel={category ? `Category ${categoryPath(category, categoryMap)}, tap to change` : "Choose a category"}
      >
        <Ionicons
          name={(category?.icon as keyof typeof Ionicons.glyphMap) ?? "pricetag-outline"}
          size={16}
          color={category?.color ?? theme.mutedForeground}
        />
        <Text
          className="text-body font-semibold ml-1.5"
          style={{ color: category?.color ?? theme.mutedForeground }}
        >
          {category ? categoryPath(category, categoryMap) : "Choose category"}
        </Text>
        <Ionicons name="chevron-down" size={14} color={category?.color ?? theme.mutedForeground} style={{ marginLeft: 4 }} />
      </Pressable>
      )}
      {!isCredit && categoryByAi && category && (
        <Text className="text-label text-muted-foreground mt-1">Suggested by on-device AI · tap to change</Text>
      )}

      <FieldChip
        icon="storefront-outline"
        text={expense.merchant_name?.trim() || (isCredit ? "Add who paid" : "Add merchant")}
        set={!!expense.merchant_name?.trim()}
        onPress={onPickMerchant}
        accessibilityLabel={
          expense.merchant_name ? `${isCredit ? "Received from" : "Paid to"} ${expense.merchant_name}, tap to change` : "Add merchant"
        }
      />

      {!isCredit && (
        <FieldChip
          icon={paymentMode ? TYPE_ICONS[paymentMode.type] : "card-outline"}
          text={paymentMode?.name ?? "Payment mode"}
          set={!!paymentMode}
          onPress={onPickPaymentMode}
          accessibilityLabel={paymentMode ? `Payment mode ${paymentMode.name}, tap to change` : "Choose payment mode"}
        />
      )}

      {canSplit && (
        <FieldChip
          icon="people-outline"
          text={splitPerson ? `Split · ${splitPerson.name}` : "Split"}
          set={isSplit}
          onPress={splitOnCard ? (editingSplit ? onCancelSplit : onEditSplit) : () => onOpen(expense.id)}
          accessibilityLabel={isSplit ? "Split, tap to change" : "Split with someone"}
        />
      )}
      </View>

      {editingMerchant && (
        <MerchantField
          title={isCredit ? "Received from" : "Paid to"}
          initial={expense.merchant_name ?? ""}
          names={merchantNames}
          onSave={onSaveMerchant}
          onCancel={onCancelMerchant}
        />
      )}

      {/* In a sheet rather than on the card: the card can't scroll, so a panel opened inline pushed
          the description off the bottom and the keyboard covered what was being typed. */}
      {canSplit && splitOnCard && (
        <Sheet visible={editingSplit} onClose={onCancelSplit} page>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8 }}>
            <Text className="text-body font-bold text-foreground">Split {formatAmount(total)}</Text>
            <Text className="text-meta text-muted-foreground mt-0.5" numberOfLines={1}>{title(expense)}</Text>
            <SplitPanel
              expense={expense}
              total={total}
              persons={persons}
              saving={savingSplit}
              onSave={(config) => onSaveSplit(expense.id, config)}
              onRemove={() => onRemoveSplit(expense.id)}
              onCancel={onCancelSplit}
              onAddPerson={onAddPerson}
            />
          </ScrollView>
        </Sheet>
      )}

      {/* Together: shared with the household, and how it's split. Hidden outside a household. */}
      {canSplit && <SharedWithHome expenseId={expense.id} categoryId={categoryId} total={total} />}

      {/* The description is typed right on the card, not in a sheet or a bar over the screen (owner). */}
      {editingDescription ? (
        <View className="mt-3 flex-row items-center rounded-control border px-3" style={{ borderColor: theme.primary, minHeight: 44 }}>
          <Ionicons name="create-outline" size={16} color={theme.mutedForeground} />
          <TextInput
            value={draft}
            onChangeText={(t) => {
              setDraft(t);
              onDescriptionDraft(expense.id, t);
            }}
            placeholder="Dinner with team, Mom's medicines"
            placeholderTextColor={theme.mutedForeground}
            autoFocus
            maxLength={200}
            returnKeyType="done"
            blurOnSubmit
            onBlur={() => onSaveDescription(expense.id, draft)}
            className="flex-1 text-meta text-foreground py-2 ml-2"
            accessibilityLabel="Description"
          />
          {savingDescription ? (
            <ActivityIndicator size="small" color={theme.primary} />
          ) : (
            <Pressable onPress={() => onSaveDescription(expense.id, draft)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Save description">
              <Ionicons name="checkmark" size={22} color={theme.primary} />
            </Pressable>
          )}
        </View>
      ) : (
        <Pressable
          onPress={onEditDescription}
          className="flex-row items-center self-center mt-3 px-3"
          style={{ minHeight: 40, maxWidth: "100%" }}
          accessibilityRole="button"
          accessibilityLabel={description ? `Description ${description}, tap to change` : "Add a description"}
        >
          <Ionicons
            name={description ? "create-outline" : "add-circle-outline"}
            size={16}
            color={theme.primary}
          />
          <Text className="text-body font-medium ml-1.5 flex-shrink" style={{ color: theme.primary }} numberOfLines={2}>
            {showDescriptionText ? description : description ? "Edit description" : "Add description"}
          </Text>
        </Pressable>
      )}

    </View>
  );
}


type InlineSplitMode = "equal" | "they_owe_full" | "exact";

const INLINE_SPLIT_MODES: { mode: InlineSplitMode; label: string }[] = [
  { mode: "equal", label: "Half each" },
  { mode: "they_owe_full", label: "They owe full" },
  { mode: "exact", label: "Amount" },
];

/** Split with one Hisaab person, set up in place: who, how, and what each side ends up with. */
function SplitPanel({
  expense,
  total,
  persons,
  saving,
  onSave,
  onRemove,
  onCancel,
  onAddPerson,
}: {
  expense: Expense;
  total: number;
  persons: HisaabPersonWithBalance[];
  saving: boolean;
  onSave: (config: SplitConfig) => void;
  onRemove: () => void;
  onCancel: () => void;
  onAddPerson: (name: string) => Promise<string | null>;
}) {
  const theme = useTheme();
  const [personId, setPersonId] = useState<string | null>(expense.split_person_id ?? null);
  const [mode, setMode] = useState<InlineSplitMode>(
    expense.split_mode === "they_owe_full" || expense.split_mode === "exact" ? expense.split_mode : "equal",
  );
  const [exact, setExact] = useState(expense.split_exact_amount != null ? String(expense.split_exact_amount) : "");
  const [addingPerson, setAddingPerson] = useState(persons.length === 0);
  const [newName, setNewName] = useState("");
  const [savingPerson, setSavingPerson] = useState(false);

  const exactValue = parseFloat(exact) || 0;
  const person = persons.find((p) => p.id === personId);
  const config: SplitConfig | null =
    personId && (mode !== "exact" || (exactValue > 0 && exactValue <= total))
      ? { paidBy: "me", splitMode: mode, personId, exactAmount: mode === "exact" ? exactValue : undefined }
      : null;
  const preview = config ? computeSplitAmounts(total, config) : null;

  const addPerson = async () => {
    const name = newName.trim();
    if (!name || savingPerson) return;
    setSavingPerson(true);
    const id = await onAddPerson(name);
    setSavingPerson(false);
    if (!id) return;
    setPersonId(id);
    setNewName("");
    setAddingPerson(false);
  };

  return (
    <View className="mt-3 rounded-control border px-3 py-3" style={{ borderColor: theme.primary }}>
      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-2">Split with</Text>
      <View className="flex-row flex-wrap" style={{ gap: 8 }}>
        {persons.map((p) => (
          <ChoiceChip key={p.id} label={p.name} selected={p.id === personId} onPress={() => setPersonId(p.id)} />
        ))}
        {!addingPerson && <ChoiceChip label="New person" icon="add" selected={false} onPress={() => setAddingPerson(true)} />}
      </View>
      {addingPerson && (
        <View className="flex-row items-center mt-2 rounded-control border border-border px-3" style={{ minHeight: 44 }}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder="Their name"
            placeholderTextColor={theme.mutedForeground}
            autoFocus
            maxLength={60}
            returnKeyType="done"
            onSubmitEditing={() => void addPerson()}
            className="flex-1 text-meta text-foreground py-2"
            accessibilityLabel="New person's name"
          />
          {savingPerson ? (
            <ActivityIndicator size="small" color={theme.primary} />
          ) : (
            <Pressable onPress={() => void addPerson()} hitSlop={8} accessibilityRole="button">
              <Text className="text-body font-semibold" style={{ color: newName.trim() ? theme.primary : theme.mutedForeground }}>
                Add
              </Text>
            </Pressable>
          )}
        </View>
      )}

      <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mt-4 mb-2">How</Text>
      <View className="flex-row flex-wrap" style={{ gap: 8 }}>
        {INLINE_SPLIT_MODES.map((m) => (
          <ChoiceChip key={m.mode} label={m.label} selected={m.mode === mode} onPress={() => setMode(m.mode)} />
        ))}
      </View>
      {mode === "exact" && (
        <View className="flex-row items-center mt-2 rounded-control border border-border px-3" style={{ minHeight: 44 }}>
          <Text className="text-meta text-muted-foreground mr-1">{"\u20B9"}</Text>
          <FormulaTextInput
            value={exact}
            onChangeText={setExact}
            placeholder="How much do they owe?"
            placeholderTextColor={theme.mutedForeground}
            keyboardType="decimal-pad"
            className="flex-1 text-meta text-foreground py-2"
            accessibilityLabel="Amount they owe"
          />
        </View>
      )}

      {preview ? (
        <Text className="text-meta text-foreground mt-3">
          Your share {formatAmount(preview.myBudgetAmount)} · {person?.name ?? "They"} owes{" "}
          {formatAmount(preview.hisaabAmount)}
        </Text>
      ) : mode === "exact" && exactValue > total ? (
        <Text className="text-meta mt-3" style={{ color: theme.danger }}>
          That is more than the {formatAmount(total)} paid.
        </Text>
      ) : null}

      <View className="flex-row gap-3 mt-3">
        <View className="flex-1">
          <Button title="Cancel" variant="outline" onPress={onCancel} disabled={saving} />
        </View>
        <View className="flex-1">
          <Button title="Save split" onPress={() => config && onSave(config)} disabled={!config || saving} />
        </View>
      </View>
      {expense.split_original_amount != null && (
        <Pressable
          onPress={onRemove}
          disabled={saving}
          className="items-center justify-center mt-1"
          style={{ minHeight: 40 }}
          accessibilityRole="button"
        >
          <Text className="text-body font-medium" style={{ color: theme.danger }}>Remove split</Text>
        </Pressable>
      )}
    </View>
  );
}

function ChoiceChip({
  label,
  icon,
  selected,
  onPress,
}: {
  label: string;
  icon?: keyof typeof Ionicons.glyphMap;
  selected: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  const color = selected ? theme.primary : theme.mutedForeground;
  return (
    <Pressable
      onPress={onPress}
      className="flex-row items-center px-4 rounded-full border"
      style={{
        minHeight: 40,
        maxWidth: "100%",
        borderColor: selected ? theme.primary : theme.border,
        backgroundColor: selected ? theme.alpha("primary", 0.1) : "transparent",
      }}
      accessibilityRole="button"
      accessibilityState={{ selected }}
    >
      {icon ? <Ionicons name={icon} size={16} color={color} style={{ marginRight: 4 }} /> : null}
      <Text className="text-body font-semibold flex-shrink" style={{ color }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A tappable field on the card (merchant, payment mode): outlined, muted until it has a value. */
function FieldChip({
  icon,
  text,
  set,
  onPress,
  accessibilityLabel,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  text: string;
  set: boolean;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  const theme = useTheme();
  const color = set ? theme.foreground : theme.mutedForeground;
  return (
    <Pressable
      onPress={onPress}
      className="flex-row items-center px-4 rounded-full border"
      style={{ minHeight: 40, maxWidth: "100%", borderColor: theme.border }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      <Ionicons name={icon} size={16} color={color} />
      <Text className="text-body font-semibold ml-1.5 flex-shrink" style={{ color }} numberOfLines={1}>
        {text}
      </Text>
      <Ionicons name="chevron-down" size={14} color={color} style={{ marginLeft: 4 }} />
    </Pressable>
  );
}

function MiniRow({
  expense,
  label,
  labelColor,
  accountMap,
}: {
  expense: Expense;
  label: string;
  labelColor: string;
  accountMap: Map<string, FinancialAccount>;
}) {
  const theme = useTheme();
  const date = expense.nature === "forecast" && expense.due_date ? `Due ${formatDateForDisplay(expense.due_date)}` : formatDateForDisplay(expense.date);
  const account = accountText(accountMap, expense.account_id);
  return (
    <View className="rounded-control px-4 py-3 mb-2" style={{ backgroundColor: theme.alpha("foreground", 0.04) }}>
      <Text className="text-label font-bold uppercase" style={{ color: labelColor }}>{label}</Text>
      <View className="flex-row items-center justify-between mt-1">
        <View className="flex-1 mr-3">
          <Text className="text-body font-semibold text-foreground" numberOfLines={1}>{title(expense)}</Text>
          <Text className="text-label text-muted-foreground mt-0.5" numberOfLines={1}>
            {[account, date].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <Money value={expense.amount} className="text-body font-bold text-foreground" />
      </View>
    </View>
  );
}

function MatchBody({
  card,
  accountMap,
}: {
  card: Extract<CatchUpCard, { kind: "match" }>;
  accountMap: Map<string, FinancialAccount>;
}) {
  const theme = useTheme();
  const { forecast, realized } = card.pair;
  return (
    <View>
      <Text className="text-body font-bold text-foreground text-center mb-3">
        Is this the payment you were expecting?
      </Text>
      <MiniRow expense={forecast} label="Expected" labelColor={theme.warning} accountMap={accountMap} />
      <MiniRow expense={realized} label="Actual (from SMS)" labelColor={theme.primary} accountMap={accountMap} />
      <Text className="text-label text-muted-foreground text-center mt-2">
        Swipe right if it's the same payment. The forecast is marked paid and the SMS copy is dropped.
      </Text>
    </View>
  );
}

function DuplicateBody({
  card,
  accountMap,
}: {
  card: Extract<CatchUpCard, { kind: "duplicate" }>;
  accountMap: Map<string, FinancialAccount>;
}) {
  const theme = useTheme();
  const { keep, reject } = splitDuplicateGroup(card.group);
  return (
    <View>
      <Text className="text-body font-bold text-foreground text-center mb-1">
        These look like the same transaction
      </Text>
      <Text className="text-label text-muted-foreground text-center mb-4">{card.group.reason}</Text>
      <MiniRow expense={keep} label="Keep (newest)" labelColor={theme.success} accountMap={accountMap} />
      {reject.map((e) => (
        <MiniRow key={e.id} expense={e} label="Reject" labelColor={theme.danger} accountMap={accountMap} />
      ))}
    </View>
  );
}

/** The three AI cards (docs/AI_HUB_PROPOSAL.md §3): a question, what it's about, what each answer does. */
function AiBody({ icon, title, children, note }: { icon: keyof typeof Ionicons.glyphMap; title: string; children?: ReactNode; note: string }) {
  const theme = useTheme();
  return (
    <View className="items-center">
      <View className="rounded-card items-center justify-center mb-4" style={{ width: 56, height: 56, backgroundColor: theme.alpha("primary", 0.1) }}>
        <Ionicons name={icon} size={26} color={theme.primary} />
      </View>
      <Text className="text-heading font-bold text-foreground text-center mb-3">{title}</Text>
      {children}
      <Text className="text-meta text-muted-foreground text-center mt-3 leading-5">{note}</Text>
    </View>
  );
}

function AiReplyBody() {
  return (
    <AiBody
      icon="clipboard-outline"
      title="Your assistant's reply is waiting"
      note="You shared a file with ChatGPT, Gemini or Claude. Copy its reply there, then swipe right to paste it. You check every change before anything is saved."
    />
  );
}

function AiTemplateBody({ card }: { card: Extract<CatchUpCard, { kind: "ai_template" }> }) {
  const theme = useTheme();
  return (
    <AiBody
      icon="school-outline"
      title={card.offer.label}
      note="You approved two of these that on-device AI read. Arth can read this format by itself from now on, instantly, and read any waiting ones too."
    >
      <View className="self-stretch rounded-control px-3 py-2" style={{ backgroundColor: theme.alpha("foreground", 0.05) }}>
        <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground mb-1">{card.offer.bank || card.offer.address}</Text>
        <Text className="text-meta text-foreground leading-5" numberOfLines={5}>
          {card.offer.sample}
        </Text>
      </View>
    </AiBody>
  );
}

const EMAIL_FIELD_LABELS: Record<string, string> = {
  transaction_time: "Time",
  merchant_name: "Merchant",
  reference_no: "Reference number",
  payee_vpa: "Payee's UPI ID",
};

/** "18:08:00" → "6:08 pm"; anything else as it is. */
function showDetail(field: string, value: string | null): string {
  if (!value) return "—";
  if (field !== "transaction_time") return value;
  const m = /^(\d{2}):(\d{2})/.exec(value);
  if (!m) return value;
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? "am" : "pm"}`;
}

function EmailDetailsBody({ card }: { card: Extract<CatchUpCard, { kind: "email_details" }> }) {
  const theme = useTheme();
  const { item } = card;
  return (
    <View className="items-center">
      <Money value={item.amount} showPlus={item.nature === "credit"} className={`text-title font-bold text-center ${item.nature === "credit" ? "text-success" : "text-foreground"}`} />
      <Text className="text-body font-bold text-foreground text-center mt-1" numberOfLines={2}>
        {item.title}
      </Text>
      <Text className="text-meta text-muted-foreground text-center mt-1 mb-3">
        {[formatDateForDisplay(item.date), item.status === "pending_review" ? "Waiting for review" : null].filter(Boolean).join(" · ")}
      </Text>
      {item.suggestions.map((s) => (
        <View key={s.id} className="self-stretch rounded-control px-3 py-2 mb-2" style={{ backgroundColor: theme.alpha("foreground", 0.05) }}>
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">{EMAIL_FIELD_LABELS[s.field] ?? s.field}</Text>
          {s.old_value ? (
            <Text className="text-meta text-muted-foreground" numberOfLines={1} style={{ textDecorationLine: "line-through" }}>
              {showDetail(s.field, s.old_value)}
            </Text>
          ) : null}
          <Text className="text-body font-semibold text-foreground" numberOfLines={2}>
            {showDetail(s.field, s.new_value)}
          </Text>
        </View>
      ))}
      <Text className="text-meta text-muted-foreground text-center mt-1 leading-5">
        {"Your bank's email has these details. Nothing changes unless you add them."}
      </Text>
    </View>
  );
}

function AiMergeBody({ card }: { card: Extract<CatchUpCard, { kind: "ai_merge" }> }) {
  const theme = useTheme();
  const { keep, other } = card.offer;
  const row = (name: string, n: number, label: string, color: string) => (
    <View className="self-stretch flex-row items-center rounded-control px-3 py-2 mb-2" style={{ backgroundColor: theme.alpha("foreground", 0.05) }}>
      <View className="flex-1 mr-2">
        <Text className="text-label font-semibold uppercase tracking-wider" style={{ color }}>{label}</Text>
        <Text className="text-body font-semibold text-foreground" numberOfLines={1}>{name}</Text>
      </View>
      <Text className="text-meta text-muted-foreground">
        {n} transaction{n === 1 ? "" : "s"}
      </Text>
    </View>
  );
  return (
    <AiBody icon="git-merge-outline" title="Are these one place?" note="On-device AI thinks so. Merging changes the names only, and the kept name is the one with more transactions.">
      {row(other.name, other.txCount, "Shows as", theme.mutedForeground)}
      {row(keep.name, keep.txCount, "Keep", theme.success)}
    </AiBody>
  );
}

/**
 * The merchant, edited right on the card: a text field with up to three merchants you've used
 * before as chips underneath. A chip or Done saves; the cross puts it back as it was.
 */
function MerchantField({
  title,
  initial,
  names,
  onSave,
  onCancel,
}: {
  title: string;
  initial: string;
  names: string[];
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(initial);
  const q = text.trim().toLowerCase();
  const matches = (q ? names.filter((n) => n.toLowerCase().includes(q) && n.toLowerCase() !== q) : names)
    // Names that start with what's typed first.
    .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)))
    .slice(0, 3);
  const exact = names.some((n) => n.toLowerCase() === q);

  return (
    <View className="mt-3">
      <Text className="text-label text-muted-foreground mb-1">{title}</Text>
      <View className="flex-row items-center rounded-control border px-3" style={{ borderColor: theme.primary, minHeight: 44 }}>
        <Ionicons name="storefront-outline" size={16} color={theme.mutedForeground} />
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Swiggy, rent, Mom"
          placeholderTextColor={theme.mutedForeground}
          autoFocus
          maxLength={100}
          returnKeyType="done"
          onSubmitEditing={() => onSave(text)}
          className="flex-1 text-meta text-foreground py-2 ml-2"
          accessibilityLabel={title}
        />
        <Pressable onPress={onCancel} hitSlop={8} accessibilityRole="button" accessibilityLabel="Cancel">
          <Ionicons name="close" size={18} color={theme.mutedForeground} />
        </Pressable>
        <Pressable onPress={() => onSave(text)} hitSlop={8} style={{ marginLeft: 10 }} accessibilityRole="button" accessibilityLabel="Save merchant">
          <Ionicons name="checkmark" size={20} color={theme.primary} />
        </Pressable>
      </View>
      {(matches.length > 0 || (q.length > 0 && !exact)) && (
        <View className="flex-row flex-wrap mt-2" style={{ gap: 6 }}>
          {matches.map((m) => (
            <Pressable
              key={m}
              onPress={() => onSave(m)}
              className="flex-row items-center rounded-full border border-border px-3 py-1.5"
              accessibilityRole="button"
              accessibilityLabel={`Use ${m}`}
            >
              <Ionicons name="time-outline" size={12} color={theme.mutedForeground} />
              <Text className="text-label text-foreground ml-1" numberOfLines={1}>{m}</Text>
            </Pressable>
          ))}
          {q.length > 0 && !exact && (
            <Pressable onPress={() => onSave(text)} className="rounded-full px-3 py-1.5" accessibilityRole="button">
              <Text className="text-label font-medium" style={{ color: theme.primary }}>Use "{text.trim()}"</Text>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

/** A credit has a type instead of a category. Saved as it's picked. */
function CreditTypeChip({ expense }: { expense: Expense }) {
  const [kind, setKind] = useState(expense.credit_kind ?? null);
  const [open, setOpen] = useState(false);
  useEffect(() => setKind(expense.credit_kind ?? null), [expense.id, expense.credit_kind]);
  const look = creditLook(kind);
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        disabled={kind === "settlement"}
        className="flex-row items-center px-4 rounded-full border"
        style={{ minHeight: 40, borderColor: look.color, backgroundColor: tint(look.color, 0.08) }}
        accessibilityRole="button"
        accessibilityLabel={kind === "settlement" ? `Type ${look.name}` : `Type ${look.name}, tap to change`}
      >
        <Ionicons name={look.icon as keyof typeof Ionicons.glyphMap} size={16} color={look.color} />
        <Text className="text-body font-semibold ml-1.5" style={{ color: look.color }}>{look.name}</Text>
        {kind !== "settlement" && <Ionicons name="chevron-down" size={14} color={look.color} style={{ marginLeft: 4 }} />}
      </Pressable>
      <SelectSheet<CreditKind>
        visible={open}
        title="What is this money?"
        value={creditKindOf(kind)}
        options={PICKABLE_CREDIT_KINDS.map((k) => ({ value: k, label: CREDIT_KIND_LABELS[k] }))}
        onChange={(k) => {
          setKind(k);
          void updateExpense(expense.id, { credit_kind: k });
        }}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
