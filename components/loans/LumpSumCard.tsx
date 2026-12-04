import { Pressable, View } from "react-native";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Card, ReportAmount, Text } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";
import { monthsText, type LumpSumOption, type LumpSumResult } from "@/services/reports/loan-lump-sum";
import { formatMonthLabel } from "@/utils/date";

interface Props {
  r: LumpSumResult;
  /** The loan this payment saves most on, when there's more than one. */
  best: boolean;
  /** Opens the prepayment form with the amount and choice filled in. */
  onRecord: (strategy: "reduce_tenure" | "reduce_emi") => void;
  onOpenLoan: () => void;
}

/** One loan in the Payoff plan's "If you pay … now": finish sooner against a lower EMI. */
export function LumpSumCard({ r, best, onRecord, onOpenLoan }: Props) {
  const theme = useTheme();
  const fees = r.charge + r.gst;
  return (
    <Card className="mb-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-body font-bold text-foreground flex-1 mr-2">{r.loanName}</Text>
        {best && (
          <View className="px-2 py-0.5 rounded" style={{ backgroundColor: theme.alpha("success", 0.08) }}>
            <Text className="text-label font-semibold" style={{ color: theme.success }}>Saves most here</Text>
          </View>
        )}
      </View>
      <Text className="text-label text-muted-foreground mt-1">
        Today: <ReportAmount value={r.today.outstanding} /> left, EMI <ReportAmount value={r.today.emi} />, {monthsText(r.today.months)} to go
      </Text>

      {r.kind === "options" && (
        <>
          <Text className="text-label text-muted-foreground mt-1">
            After paying: <ReportAmount value={r.newOutstanding} /> left
          </Text>
          <View className="flex-row mt-3" style={{ gap: 8 }}>
            <Option title="Finish sooner" o={r.sooner} emiNote="Same as now" timeNote={sooner(r.today.months - r.sooner.months)} onRecord={r.canRecord ? () => onRecord("reduce_tenure") : undefined} />
            {r.lowerEmi && (
              <Option
                title="Lower EMI"
                o={r.lowerEmi}
                emiNote={<><ReportAmount value={r.today.emi - r.lowerEmi.emi} /> less a month</>}
                timeNote={sooner(r.today.months - r.lowerEmi.months)}
                onRecord={r.canRecord ? () => onRecord("reduce_emi") : undefined}
              />
            )}
          </View>
          <Text className="text-label text-foreground mt-3">
            {!r.lowerEmi ? (
              "Your EMI doesn't clear this loan in the time left, so the last instalment is a big one. This payment can't lower the EMI; it brings that last one down or ends the loan sooner."
            ) : (
              <>
                {r.sooner.saved < 0 && "The bank's charge costs more than the interest this saves. "}
                {r.sooner.saved >= 0 && r.sooner.saved > r.lowerEmi.saved && <>Finishing sooner saves <ReportAmount value={r.sooner.saved - r.lowerEmi.saved} /> more. </>}
                A lower EMI frees <ReportAmount value={r.today.emi - r.lowerEmi.emi} /> a month.
              </>
            )}
          </Text>
        </>
      )}

      {r.kind === "small" && (
        <>
          <Text className="text-label text-foreground mt-2">
            This is less than one EMI, so the bank just takes it off the loan. The EMI stays the same and the last instalment gets smaller.{" "}
            {r.saved > 0 ? <>It saves <ReportAmount value={r.saved} /> in interest.</> : "The charge costs more than the interest it saves."}
          </Text>
          {r.canRecord && <Action label="Record this payment" onPress={() => onRecord("reduce_tenure")} />}
        </>
      )}

      {r.kind === "clears" && (
        <>
          <Text className="text-label text-foreground mt-2">
            This closes the loan. It costs about <ReportAmount value={r.closeCost} /> today, with the interest so far, and leaves you <ReportAmount value={r.leftOver} />.{" "}
            {r.saved > 0 ? <>You save <ReportAmount value={r.saved} /> in interest, and the EMI ends.</> : "The EMI ends, but the charge costs more than the interest it saves."}
          </Text>
          <Action label="Open the loan for a foreclose quote" onPress={onOpenLoan} />
        </>
      )}

      {r.kind === "almost" && (
        <Text className="text-label text-foreground mt-2">
          This nearly closes the loan. Closing it costs about <ReportAmount value={r.closeCost} /> today, with interest and charges: <ReportAmount value={r.short} /> more than this payment.
        </Text>
      )}

      {!r.canRecord && (r.kind === "options" || r.kind === "small") && (
        <Text className="text-label text-muted-foreground mt-2">
          This loan's last EMI date has passed, so there are no EMIs left to change. If you still owe on it, add a manual correction with the bank's balance first.
        </Text>
      )}

      {fees > 0 && r.kind !== "almost" && (
        <Text className="text-label text-muted-foreground mt-2">
          Savings are after the bank's charge and tax of <ReportAmount value={fees} />, from this loan's terms.
        </Text>
      )}
    </Card>
  );
}

const sooner = (n: number) => (n > 0 ? `${monthsText(n)} sooner` : "Same as now");

function Option({ title, o, emiNote, timeNote, onRecord }: { title: string; o: LumpSumOption; emiNote: React.ReactNode; timeNote: string; onRecord?: () => void }) {
  const theme = useTheme();
  return (
    <View className="flex-1 rounded-control p-3" style={{ backgroundColor: theme.alpha("mutedForeground", 0.08) }}>
      <Text className="text-body font-semibold text-foreground mb-2">{title}</Text>
      <Text className="text-label text-muted-foreground">EMI</Text>
      <Text className="text-body font-bold text-foreground"><ReportAmount value={o.emi} /></Text>
      <Text className="text-label text-muted-foreground mb-2">{emiNote}</Text>
      <Text className="text-label text-muted-foreground">Time left</Text>
      <Text className="text-body font-bold text-foreground">{monthsText(o.months)}</Text>
      <Text className="text-label text-muted-foreground">{timeNote}</Text>
      <Text className="text-label text-muted-foreground mb-2">Ends {formatMonthLabel(o.endDate.slice(0, 7))}</Text>
      <Text className="text-label text-muted-foreground">{o.saved >= 0 ? "Interest saved" : "Extra cost"}</Text>
      <Text className="text-body font-bold" style={{ color: o.saved >= 0 ? theme.success : theme.warning }}><ReportAmount value={Math.abs(o.saved)} /></Text>
      {onRecord && <Action label="Record this" hint={title} onPress={onRecord} />}
    </View>
  );
}

function Action({ label, hint, onPress }: { label: string; hint?: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable onPress={onPress} hitSlop={8} className="flex-row items-center mt-3 self-start" accessibilityRole="button" accessibilityLabel={hint ? `${label}: ${hint}` : label}>
      <Text className="text-label font-semibold" style={{ color: theme.primary }}>{label}</Text>
      <Ionicons name="chevron-forward" size={12} color={theme.primary} style={{ marginLeft: 2 }} />
    </Pressable>
  );
}
