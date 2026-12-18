import { env } from "../../config/env.js";

export function isPaymentCallbackUrl(url: string | undefined): boolean {
  return /^\/api\/payments\/(?:success|fail|cancel|ipn)\/?$/i.test(
    (url ?? "").split("?")[0],
  );
}

export function paymentRedirectUrl(
  page: "success" | "fail" | "cancel" | "pending",
  orderId?: string,
): string {
  const url = new URL(env.CLIENT_URL);
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new Error("Invalid client redirect configuration");
  }
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/payment/${page}`;
  url.search = "";
  url.hash = "";
  if (orderId && /^[a-f0-9]{24}$/i.test(orderId))
    url.searchParams.set("orderId", orderId);
  return url.toString();
}
