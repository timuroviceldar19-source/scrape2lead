import type { MarketConfig, MarketView } from "./types.js";
import { loadMarketConfig } from "./config.js";
import { DEFAULT_MARKET_UNITS_PATH, loadStoredMarketData } from "./fetchMarket.js";
import { buildMarketGroupView, buildMarketView } from "./aggregate.js";
import { applyEducationVerdicts, loadEducationVerdicts } from "./educationVerdicts.js";
import { loadPanelPrices } from "./panelShare.js";

export interface LoadMarketOptions {
  unitsFilePath?: string;
  todayAlmaty: string;
  cfg?: MarketConfig;
  educationVerdictsFilePath?: string;
  panelPricesFilePath?: string;
}

export function loadMarketView(options: LoadMarketOptions): MarketView {
  const {
    unitsFilePath = DEFAULT_MARKET_UNITS_PATH,
    todayAlmaty,
    cfg = loadMarketConfig()
  } = options;

  // Даже пустой кэш не должен скрывать ошибку обязательных файлов решений и цен панелей.
  const verdicts = loadEducationVerdicts(options.educationVerdictsFilePath);
  const prices = loadPanelPrices(options.panelPricesFilePath);

  const { units: storedUnits, updatedAt } = loadStoredMarketData(unitsFilePath);

  if (storedUnits.length === 0) {
    console.log(`[Рынок] Кэш ${unitsFilePath} не найден или пуст`);
    return {
      asOf: todayAlmaty,
      ip: null,
      kt: null,
      educationPending: {},
      months: [],
      error: "Данные рынка ещё собираются."
    };
  }

  const hiddenKinds = new Set(cfg.hiddenKinds ?? []);
  const shown = hiddenKinds.size ? storedUnits.filter((u) => !hiddenKinds.has(u.kind)) : storedUnits;
  const filtered = applyEducationVerdicts(shown, verdicts, prices);
  const view = buildMarketView(filtered.units, todayAlmaty, cfg, undefined, updatedAt, filtered.educationPending);
  // Кэш был прочитан: если отфильтровано всё, показываем нулевой рынок, а не ошибку сбора.
  view.ip ??= buildMarketGroupView("ИП", [], todayAlmaty, cfg);
  view.kt ??= buildMarketGroupView("КТ", [], todayAlmaty, cfg);
  console.log(`[Рынок] Комплекты и мультимедийные системы: панели посчитаны в договорах: ${filtered.countedContracts}, без панели: ${filtered.excludedContracts}, на проверке: ${filtered.pendingContracts}`);
  if (hiddenKinds.size) console.log(`[Рынок] Скрыто позиций (${[...hiddenKinds].join(", ")}): ${storedUnits.length - shown.length}`);
  return view;
}
