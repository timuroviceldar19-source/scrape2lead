import { formatMoney } from "../format.js";
import type {
  HunterCommercialSummary,
  HunterDebtBucket,
  HunterPeriodActivities,
  HunterPriorityAction
} from "./types.js";

function formatShortDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

export interface HunterChatReportInput {
  asOfDate: string;
  managerName: string;
  commercial: HunterCommercialSummary;
  dayActivities: HunterPeriodActivities;
  debts: readonly HunterDebtBucket[];
  top3: readonly HunterPriorityAction[];
}

export function buildHunterChatReport(input: HunterChatReportInput): string {
  const { asOfDate, managerName, commercial, dayActivities, debts, top3 } = input;
  const lines: string[] = [];

  lines.push(`Отчёт за ${formatShortDate(asOfDate)} — ${managerName}`);

  if (commercial.revenuePlan > 0) {
    const planPart = `${formatMoney(commercial.revenueFact)} / ${formatMoney(commercial.revenuePlan)} (${commercial.planPct ?? 0}% плана`;
    const pacePart = commercial.pacePct !== null ? `, темп ${commercial.pacePct}%` : "";
    lines.push(`Месяц: ${planPart}${pacePart}) · дог.: ${commercial.contractsFact}/${commercial.contractsPlan}${commercial.partnerContracts > 0 ? ` (+${commercial.partnerContracts} партн.)` : ""}`);
  } else {
    lines.push(`Месяц: ${formatMoney(commercial.revenueFact)} · дог.: ${commercial.contractsFact}${commercial.partnerContracts > 0 ? ` (+${commercial.partnerContracts} партн.)` : ""}`);
  }

  const byKey = Object.fromEntries(dayActivities.metrics.map((m) => [m.key, m]));
  const todayParts: string[] = [];
  const calls = byKey.calls;
  if (calls?.tracked) {
    todayParts.push(`дозвоны ${calls.fact}/${calls.target} (${calls.attempts ?? 0} поп., ${calls.durationMinutes ?? 0} мин)`);
  }
  const kp = byKey.proposals;
  if (kp?.tracked) {
    todayParts.push(`КП ${kp.fact}/${kp.target}`);
  }
  const meetings = byKey.meetings;
  if (meetings?.tracked) {
    todayParts.push(`встречи ${meetings.fact}/${meetings.target}`);
  }
  const contracts = byKey.contracts;
  if (contracts) {
    todayParts.push(`договоры ${contracts.fact}/${contracts.target}`);
  }
  if (todayParts.length > 0) {
    lines.push(`Сегодня: ${todayParts.join(" · ")}`);
  }

  const activeDebts = debts.filter((b) => b.count > 0);
  if (activeDebts.length > 0) {
    lines.push(`Долги: ${activeDebts.map((b) => `${b.label.toLowerCase()} — ${b.count}`).join(", ")}`);
  } else {
    lines.push("Долги: нет ✓");
  }

  if (top3.length > 0) {
    lines.push("Фокус:");
    for (const item of top3) {
      const sumPart = item.amount > 0 ? ` (${formatMoney(item.amount)})` : "";
      lines.push(`${item.rank}. ${item.categoryLabel}: ${item.title}${sumPart}`);
    }
  }

  return lines.join("\n");
}
