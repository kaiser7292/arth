

export type Classification = "fixed" | "variable" | "semi_fixed";

export type ConfidenceLevel = "learning" | "low" | "moderate" | "high" | "confirmed";

export interface InsightNode {
  id: string;
  type: "insight" | "dimension" | "group" | "transaction";
  label: string;
  amount: number;
  count: number;
  percentOfParent?: number;
  children?: InsightNode[];
  transactionIds: string[];
  metadata?: Record<string, unknown>;
}

export interface RealisticForecast {
  month: string;
  fixedDone: { total: number; items: FixedForecastItem[] };
  fixedPending: { total: number; items: FixedForecastItem[] };
  variable: VariableForecast;
  projectedTotal: number;
  budget: number | null;
  breathingRoom: number | null;
  confidence: ConfidenceLevel;
  dataMonths: number;
}

export interface FixedForecastItem {
  classificationId: string;
  merchant: string;
  expectedAmount: number;
  expectedDay: number;
  frequency: string;
  categoryId: string | null;
  arrived: boolean;
  actualExpenseId?: string;
  actualAmount?: number;
  actualDate?: string;
}

export interface VariableForecast {
  spentSoFar: number;
  dailyPace: number;
  daysElapsed: number;
  daysLeft: number;
  projected: number;
  historicalAvg: number;
  categoryPaces: CategoryPace[];
}

export interface CategoryPace {
  categoryId: string;
  categoryName: string;
  dailyPace: number;
  projected: number;
  budget: number | null;
  breachDriver?: "fixed_costs_exceed_budget" | "variable_pace_too_high";
}

export interface CategoryForecast {
  categoryId: string;
  categoryName: string;
  fixedTotal: number;
  variableProjected: number;
  totalProjected: number;
  budget: number | null;
  breachDriver?: "fixed_costs_exceed_budget" | "variable_pace_too_high";
}

export interface YearEndForecast {
  fyYear: number;
  monthsElapsed: number;
  monthsRemaining: number;
  actualSpent: number;
  projectedRemaining: number;
  projectedTotal: number;
  monthlyAvgActual: number;
  monthlyAvgProjected: number;
  annualBudget: number | null;
  breathingRoom: number | null;
  confidence: ConfidenceLevel;
}

