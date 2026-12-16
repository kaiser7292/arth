import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { ScreenContainer, Segmented, Text } from "@/components/ui";
import { FormGroup } from "@/components/ui/FormParts";
import { Toggle } from "@/components/ui/Toggle";
import { useTheme } from "@/hooks/use-theme";
import {
  AMOUNT_TOLERANCE_CHOICES,
  AUTO_DAYS_CHOICES,
  SUGGEST_DAYS_CHOICES,
  getMatchRules,
  isDefaultMatchRules,
  resetMatchRules,
  setMatchRules,
  type EmailMatching,
  type MatchRules,
} from "@/services/reconciliation/match-rules";

/**
 * Settings → Reconcile → Matching rules: how close a statement line and an Arth entry must be to
 * match, how emailed statements are matched, and which kinds of line are set aside. New statements
 * and "Match again" use them; matches already made stay.
 */

const rupees = (n: number) => (n === 0 ? "Exact" : `₹${n}`);
const days = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

function SwitchRow({ title, sub, value, onChange }: { title: string; sub: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <View className="flex-row items-center" style={{ minHeight: 44 }}>
      <View className="flex-1 mr-3">
        <Text className="text-body text-foreground">{title}</Text>
        <Text className="text-meta text-muted-foreground mt-0.5">{sub}</Text>
      </View>
      <Toggle value={value} onValueChange={onChange} accessibilityLabel={title} />
    </View>
  );
}

export default function MatchingRulesScreen() {
  const theme = useTheme();
  const [rules, setRules] = useState<MatchRules>(() => getMatchRules());
  const save = useCallback((patch: Partial<MatchRules>) => setRules(setMatchRules(patch)), []);

  return (
    <ScreenContainer padTop={false}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 16 }}>
        <Text className="text-meta text-muted-foreground">
          How Arth pairs statement lines with your entries. New statements and Match again use these; matches already made stay as they are.
        </Text>

        <FormGroup icon="swap-horizontal-outline" title="How close is a match" hint="Card lines can post a day or two after you pay">
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">Amount can differ by</Text>
          <Segmented<string>
            options={AMOUNT_TOLERANCE_CHOICES.map((n) => ({ value: String(n), label: rupees(n) }))}
            value={String(rules.amountTolerance)}
            onChange={(v) => save({ amountTolerance: Number(v) })}
          />
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">Sure match within</Text>
          <Segmented<string>
            options={AUTO_DAYS_CHOICES.map((n) => ({ value: String(n), label: days(n) }))}
            value={String(rules.autoDays)}
            onChange={(v) => {
              const autoDays = Number(v);
              save({ autoDays, suggestDays: Math.max(autoDays, rules.suggestDays) });
            }}
          />
          <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground">Suggest a match within</Text>
          <Segmented<string>
            options={SUGGEST_DAYS_CHOICES.map((n) => ({ value: String(n), label: days(n) }))}
            value={String(rules.suggestDays)}
            onChange={(v) => {
              const suggestDays = Number(v);
              save({ suggestDays, autoDays: Math.min(rules.autoDays, suggestDays) });
            }}
          />
          <Text className="text-meta text-muted-foreground">
            A line matches the entry closest to it. When two different entries are equally close, Arth leaves the line for you.
          </Text>
        </FormGroup>

        <FormGroup icon="mail-outline" title="Statements from email" hint="Matched while you're not looking">
          <Segmented<EmailMatching>
            options={[
              { value: "clear_only", label: "Only clear pairs" },
              { value: "as_import", label: "Like an import" },
            ]}
            value={rules.emailMatching}
            onChange={(v) => save({ emailMatching: v })}
          />
          <Text className="text-meta text-muted-foreground">
            {rules.emailMatching === "clear_only"
              ? `Only sure matches are saved: a line and an entry within ${days(rules.autoDays)} that are each other's closest. The rest wait for you.`
              : `Matched the way a statement you import yourself is, including suggestions up to ${days(rules.suggestDays)} apart. Check them before you finish.`}
          </Text>
        </FormGroup>

        <FormGroup icon="remove-circle-outline" title="Set aside without asking" hint="Lines Arth can't match that read as these go to Excluded">
          <SwitchRow title="Cashback" sub="Cashback and rewards credited to the card or account" value={rules.skipCashback} onChange={(v) => save({ skipCashback: v })} />
          <SwitchRow title="Bank charges" sub="Fees, GST on fees, penalties" value={rules.skipCharges} onChange={(v) => save({ skipCharges: v })} />
          <SwitchRow title="Interest" sub="Interest the bank pays you" value={rules.skipInterest} onChange={(v) => save({ skipInterest: v })} />
          <Text className="text-meta text-muted-foreground">You can bring any of them back from the Excluded tab.</Text>
        </FormGroup>

        {!isDefaultMatchRules(rules) && (
          <Pressable onPress={() => setRules(resetMatchRules())} className="items-center py-3" accessibilityRole="button">
            <Text className="text-body font-semibold" style={{ color: theme.primary }}>Back to the usual rules</Text>
          </Pressable>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
