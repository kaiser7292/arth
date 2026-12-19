import { LinkRow, RowGroup, RowGroupBody } from "@/components/ui/LinkRow";
import { Toggle } from "@/components/ui/Toggle";
import { ScrollView, View } from "react-native";
import { DragHandle } from "@/components/ui/DragHandle";
import { FocusScope, FocusTarget } from "@/components/ui/FocusTarget";
import { useRef } from "react";
import Ionicons from "@expo/vector-icons/Ionicons";
import { Button, ScreenContainer, Text } from "@/components/ui";
import { useCustomisation } from "@/hooks/use-customisation";
import { isBrokerHistoryOn, setBrokerHistoryOn } from "@/services/broker-history/enabled";
import { syncBrokerCaptureTask } from "@/services/broker-history/background";
import { syncBrokerReminders } from "@/services/broker-history/reminders";
import { getFlag } from "@/services/feature-flags";
import { FEATURES, INNER_TABS, TABS, isPartOn, setPartOn, type PartId } from "@/services/customise";
import {
  HOME_CARDS,
  getHomeCardBlocks,
  getHomeCardOrder,
  isHomeCardSwitchedOn,
  moveHomeCard,
  moveHomeBlock,
  owningPart,
  resetCustomisation,
  setHomeCardVisible,
  type HomeCardId,
} from "@/services/home-card-preferences";

/**
 * Settings → Customise Arth. Switch off what you don't use and it's gone from every screen: tabs,
 * cards, Settings rows and search. Off only hides; nothing is deleted.
 */
/** Each part's icon, as Settings and the tabs show it. */
const PART_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  vault: "lock-closed-outline",
  simulator: "flask-outline",
  insights: "bulb-outline",
  hisaab: "people-outline",
  investments: "trending-up-outline",
  loans: "home-outline",
  retirement: "sunny-outline",
  together: "heart-outline",
  budget: "pie-chart-outline",
  goals: "flag-outline",
  budget_split: "pie-chart-outline",
  budget_monthly: "calendar-outline",
  tx_transfers: "swap-horizontal-outline",
};

export default function CustomiseScreen() {
  const scrollRef = useRef<ScrollView>(null);
  useCustomisation();
  const order = getHomeCardOrder();
  const blocks = getHomeCardBlocks(order);

  // Search's "Vault is switched off · Turn on" lands on that switch (focus=part-<id>).
  const partRow = (p: { id: PartId; label: string; description: string }, first: boolean) => (
    <FocusTarget key={p.id} id={`part-${p.id}`}>
      <LinkRow
        divider={!first}
        icon={PART_ICON[p.id] ?? "apps-outline"}
        title={p.label}
        sub={p.description}
        right={<Toggle value={isPartOn(p.id)} onValueChange={(v) => setPartOn(p.id, v)} accessibilityLabel={p.label} />}
      />
    </FocusTarget>
  );

  // Drag the ⋮⋮ to reorder (board "Customise"); it replaces the up / down arrows.
  const arrows = (label: string, first: boolean, last: boolean, move: (by: -1 | 1) => void, step?: number) => (
    <DragHandle label={label} first={first} last={last} onMove={move} step={step} />
  );

  const cardRow = (id: HomeCardId, place: { first: boolean; last: boolean } | null) => {
    const card = HOME_CARDS.find((c) => c.id === id);
    if (!card) return null;
    const owner = owningPart(id);
    const ownerOff = owner && !isPartOn(owner);
    const ownerLabel = owner ? ([...FEATURES, ...TABS].find((p) => p.id === owner)?.label ?? "") : "";
    return (
      <View key={id} className="flex-row items-center py-2.5 border-b border-border">
        {place ? (
          arrows(card.label, place.first, place.last, (by) => moveHomeCard(id, by))
        ) : (
          <View style={{ width: 40 }} />
        )}
        <View className="flex-1 mr-3">
          <Text className="text-body font-semibold text-foreground">{card.label}</Text>
          <Text className="text-label text-muted-foreground mt-0.5">{ownerOff ? `Off with ${ownerLabel}` : card.description}</Text>
        </View>
        <Toggle value={!ownerOff && isHomeCardSwitchedOn(id)} disabled={!!ownerOff} onValueChange={(v) => setHomeCardVisible(id, v)} accessibilityLabel={card.label} />
      </View>
    );
  };

  return (
    <ScreenContainer padTop={false}>
      <FocusScope scrollRef={scrollRef}>
      <ScrollView ref={scrollRef} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 40, gap: 16 }} showsVerticalScrollIndicator={false}>
        <Text className="text-meta text-muted-foreground px-1">
          Switch off what you don&apos;t use and it&apos;s gone from every screen and from search. Nothing is deleted: switch it back on and it&apos;s all there.
        </Text>

        <RowGroup label="Features">
          {FEATURES.map((f, i) => partRow(f, i === 0))}
          {getFlag("broker_history") && (
            <LinkRow
              icon="document-text-outline"
              title="Broker historic records"
              sub={
                isPartOn("investments")
                  ? "Upload past broker reports, and see gains in demat History and Income setup, with reminders to save trades. What Arth saved and detected stays: a report overwrites it only for its period. Off: just money in and out from detected transfers."
                  : "Off with Investments"
              }
              right={
                <Toggle
                  value={isBrokerHistoryOn()}
                  disabled={!isPartOn("investments")}
                  onValueChange={(v) => {
                    setBrokerHistoryOn(v);
                    syncBrokerCaptureTask().catch(() => {});
                    syncBrokerReminders().catch(() => {});
                  }}
                  accessibilityLabel="Broker historic records"
                />
              }
            />
          )}
        </RowGroup>

        <RowGroup label="Bottom tabs">
          {TABS.map((t, i) => partRow(t, i === 0))}
          <RowGroupBody divider>
            <Text className="text-label text-muted-foreground">Home, Transactions and Settings always stay.</Text>
          </RowGroupBody>
        </RowGroup>

        <RowGroup label="Tabs inside screens">
          {INNER_TABS.map((t, i) => partRow(t, i === 0))}
        </RowGroup>

        <RowGroup label="Home cards">
          <View className="px-3.5 pt-3">
          <Text className="text-label text-muted-foreground mb-1">
            Drag ⋮⋮ to order. Beside a title it moves those cards together; beside a card it moves just that card, anywhere you like. A card moved out of its group brings its title along.
          </Text>
          {blocks.map((b, bi) => (
            <View key={b.cards[0]}>
              <View className="flex-row items-center pt-3 pb-2 border-b border-border">
                {arrows(b.title, bi === 0, bi === blocks.length - 1, (by) => moveHomeBlock(b.cards[0], by), 56 * (b.cards.length + 1))}
                <Text className="text-label font-semibold uppercase tracking-wider text-muted-foreground flex-1">{b.title}</Text>
              </View>
              {b.cards.flatMap((id) => {
                const at = order.indexOf(id);
                const row = cardRow(id, { first: at === 0, last: at === order.length - 1 });
                return id === "my_month" ? [row, cardRow("total_spent", null), cardRow("safe_to_spend", null)] : [row];
              })}
            </View>
          ))}
          <View className="pt-1">{cardRow("min_balance_alert", null)}</View>
          {cardRow("balance_check", null)}
          <Text className="text-label text-muted-foreground mt-2">
            Low-balance alerts and the balance check always sit at the top of Home. "This Month" only shows as a title when those cards aren't first.
          </Text>
          </View>
          <View className="h-3.5" />
        </RowGroup>

        <Button title="Reset to defaults" variant="outline" onPress={resetCustomisation} />
      </ScrollView>
      </FocusScope>
    </ScreenContainer>
  );
}
