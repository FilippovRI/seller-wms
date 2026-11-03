import { HttpError } from "../http.js";
import { logHttp } from "../logger.js";
import { wbRequest } from "./wb-limiter.js";
import {
  buildOzonStockBody,
  buildWbStockBody,
  buildYmStockBody,
  parseOzonPostings,
  parseWbOrders,
  parseYmOrders,
  type RemoteOrder,
} from "./payloads.js";

export interface LiveAccount {
  platform: "ozon" | "wildberries" | "yandex_market";
  credentials?: Record<string, string>;
}

export async function pullLiveOrders(account: LiveAccount): Promise<RemoteOrder[]> {
  if (account.platform === "ozon") {
    const clientId = secret(account, "clientId", "OZON_CLIENT_ID");
    const apiKey = secret(account, "apiKey", "OZON_API_KEY");
    const body = await requestJson("https://api-seller.ozon.ru/v3/posting/fbs/list", {
      headers: { "Client-Id": clientId, "Api-Key": apiKey },
      body: {
        dir: "ASC",
        filter: {
          since: new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString(),
          to: new Date().toISOString(),
          status: "awaiting_packaging",
        },
        limit: 100,
        offset: 0,
      },
    });
    return parseOzonPostings(body);
  }
  if (account.platform === "wildberries") {
    const token = secret(account, "token", "WB_API_TOKEN");
    const body = await wbRequest("https://marketplace-api.wildberries.ru/api/v3/orders/new", { method: "GET", token });
    return parseWbOrders(body);
  }
  const token = secret(account, "apiKey", "YM_API_KEY");
  const campaignId = secret(account, "campaignId", "YM_CAMPAIGN_ID");
  const body = await requestJson(`https://api.partner.market.yandex.ru/campaigns/${campaignId}/orders?status=PROCESSING`, {
    method: "GET",
    headers: { "Api-Key": token },
  });
  return parseYmOrders(body);
}

export async function pushLiveStock(
  account: LiveAccount,
  rows: { sku: string; available: number }[],
): Promise<unknown> {
  if (account.platform === "ozon") {
    const warehouseId = secret(account, "warehouseId", "OZON_WAREHOUSE_ID");
    return requestJson("https://api-seller.ozon.ru/v2/products/stocks", {
      headers: { "Client-Id": secret(account, "clientId", "OZON_CLIENT_ID"), "Api-Key": secret(account, "apiKey", "OZON_API_KEY") },
      body: buildOzonStockBody(warehouseId, rows),
    });
  }
  if (account.platform === "wildberries") {
    const warehouseId = secret(account, "warehouseId", "WB_WAREHOUSE_ID");
    return wbRequest(`https://marketplace-api.wildberries.ru/api/v3/stocks/${warehouseId}`, {
      method: "PUT",
      token: secret(account, "token", "WB_API_TOKEN"),
      body: buildWbStockBody(rows),
    });
  }
  const campaignId = secret(account, "campaignId", "YM_CAMPAIGN_ID");
  return requestJson(`https://api.partner.market.yandex.ru/campaigns/${campaignId}/offers/stocks`, {
    method: "PUT",
    headers: { "Api-Key": secret(account, "apiKey", "YM_API_KEY") },
    body: buildYmStockBody(rows),
  });
}

function secret(account: LiveAccount, field: string, envName: string): string {
  const value = account.credentials?.[field] || process.env[envName];
  if (!value) throw new HttpError(400, `Для живого обмена не задано ${envName}`);
  return value;
}

async function requestJson(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown },
): Promise<unknown> {
  const t0 = Date.now();
  const response = await fetch(url, {
    method: init.method ?? "POST",
    headers: { "Content-Type": "application/json", ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
  });
  logHttp("marketplace", init.method ?? "POST", url, response.status, t0);
  const text = await response.text();
  const parsed = text ? JSON.parse(text) : {};
  if (!response.ok) {
    throw new HttpError(502, `Площадка ответила ${response.status}`);
  }
  return parsed;
}
