// Cloudflare Pages catch-all Function для отдельного проекта f3-b24-suppliers (вкладка «Поставщики» в Bitrix24).
// Принимает POST от Bitrix24 с AUTH_ID, проверяет сотрудника на ft3.bitrix24.kz и отдаёт /suppliers без email-входа.

import { handleB24SuppliersRequest, type B24EmbedAssets } from "../../../src/bitrix/suppliers/b24Embed.js";

interface Env {
  ASSETS: B24EmbedAssets;
  BITRIX24_WEBHOOK_URL?: string;
  B24_APP_SESSION_SECRET?: string;
  B24_ALLOWED_DOMAIN?: string;
}

export const onRequest = (context: { request: Request; env: Env }): Promise<Response> => {
  const allowedDomain = context.env.B24_ALLOWED_DOMAIN?.trim() || "ft3.bitrix24.kz";
  const sessionSecret = context.env.B24_APP_SESSION_SECRET?.trim() || context.env.BITRIX24_WEBHOOK_URL?.trim() || "";
  if (!sessionSecret) {
    return Promise.resolve(new Response("Сервис не настроен (нет секрета сессии)", { status: 503 }));
  }
  return handleB24SuppliersRequest(context.request, {
    allowedDomain,
    sessionSecret,
    webhookUrl: context.env.BITRIX24_WEBHOOK_URL,
    assets: context.env.ASSETS
  });
};
