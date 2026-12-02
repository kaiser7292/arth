import { useState } from "react";
import { View } from "react-native";
import { BinOther } from "@/components/recycle-bin/BinOther";
import { BinTransactions } from "@/components/recycle-bin/BinTransactions";
import { ScreenContainer, SwipePager } from "@/components/ui";

const PAGES = [
  { key: "deleted", label: "Deleted" },
  { key: "rejected", label: "Rejected" },
  { key: "other", label: "Other" },
];

/**
 * The recycle bin, laid out like the Transactions tab: deleted transactions, ones turned down in
 * review, and everything else. Each tab reads its own list, and only the one on screen is mounted.
 */
export default function RecycleBinScreen() {
  const [active, setActive] = useState(0);
  return (
    <ScreenContainer padTop={false}>
      <SwipePager pages={PAGES} activeIndex={active} onIndexChange={setActive}>
        {PAGES.map((page, i) => (
          <View key={page.key} style={{ flex: 1 }}>
            {i !== active ? null : page.key === "other" ? <BinOther /> : <BinTransactions mode={page.key === "deleted" ? "deleted" : "rejected"} />}
          </View>
        ))}
      </SwipePager>
    </ScreenContainer>
  );
}
