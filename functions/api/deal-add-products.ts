// Cloudflare Pages Function: добавление выбранных товаров поставщиков в сделку Bitrix24.
// Проверяет токен Cloudflare Access + PULT_ROLES и дописывает позиции с НДС 16% (PRODUCT_ID: 0),
// не засоряя каталог товаров и не передавая закупочную цену в Bitrix24.

import { handleAddProductsToDeal } from "../../src/bitrix/suppliers/addToDeal.js";
import type { PultGateConfig } from "../../src/bitrix/salesPult/gate/config.js";
import config from "../../exports/pult-gate/config.json";

interface Env {
  BITRIX24_WEBHOOK_URL?: string;
}

export const onRequest = (context: { request: Request; env: Env }): Promise<Response> =>
  handleAddProductsToDeal(context.request, {
    gateConfig: config as PultGateConfig | null,
    webhookUrl: context.env.BITRIX24_WEBHOOK_URL
  });
