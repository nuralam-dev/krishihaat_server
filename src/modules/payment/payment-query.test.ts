import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../config/env.js", () => ({
  env: {
    SSLCOMMERZ_STORE_ID: "test-store",
    SSLCOMMERZ_STORE_PASSWORD: "secret-password",
    SSLCOMMERZ_IS_SANDBOX: "true",
    SSLCOMMERZ_CALLBACK_BASE_URL: "https://api.example.com",
  },
}));
import { queryTransaction } from "./payment.gateway.js";

const fetchMock = vi.fn<typeof fetch>();
const entry = {
  tran_id: "checkout-1",
  status: "FAILED",
  amount: "125.50",
  currency: "BDT",
};
function response(data: unknown) {
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(data)));
}
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("official sandbox transaction query", () => {
  it.each(["FAILED", "CANCELLED", "PENDING", "VALID", "VALIDATED"])(
    "validates and allowlists %s responses",
    async (status) => {
      response({
        APIConnect: "DONE",
        no_of_trans_found: 1,
        element: [
          {
            ...entry,
            status,
            val_id: "val-1",
            store_passwd: "secret-password",
            card_no: "private",
          },
        ],
      });
      expect(await queryTransaction("checkout-1")).toEqual([
        {
          tranId: "checkout-1",
          status,
          amount: 125.5,
          currency: "BDT",
          valId: "val-1",
        },
      ]);
      const [target, options] = fetchMock.mock.calls[0];
      const url = new URL(String(target));
      expect(url.origin + url.pathname).toBe(
        "https://sandbox.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php",
      );
      expect(url.searchParams.get("tran_id")).toBe("checkout-1");
      expect(url.searchParams.get("store_passwd")).toBe("secret-password");
      expect(options).toMatchObject({
        method: "GET",
        redirect: "error",
        cache: "no-store",
      });
    },
  );

  it("returns zero transactions as uncertainty", async () => {
    response({ APIConnect: "DONE", no_of_trans_found: 0, element: [] });
    expect(await queryTransaction("checkout-1")).toEqual([]);
  });

  it("uses the original currency and amount when provided", async () => {
    response({
      APIConnect: "DONE",
      no_of_trans_found: "1",
      element: [
        {
          ...entry,
          currency_type: "USD",
          currency_amount: "10.00",
        },
      ],
    });
    expect(await queryTransaction("checkout-1")).toMatchObject([
      { currency: "USD", amount: 10 },
    ]);
  });

  it.each([
    {},
    { APIConnect: "FAILED", no_of_trans_found: 1, element: [entry] },
    { APIConnect: "DONE", no_of_trans_found: 2, element: [entry] },
    ...[
      { tran_id: "another" },
      { status: "UNKNOWN" },
      { amount: "NaN" },
      { currency: undefined },
    ].map((patch) => ({
      APIConnect: "DONE",
      no_of_trans_found: 1,
      element: [{ ...entry, ...patch }],
    })),
  ])("rejects invalid query evidence %j", async (data) => {
    response(data);
    await expect(queryTransaction("checkout-1")).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("sanitizes request errors", async () => {
    fetchMock.mockRejectedValueOnce(
      new Error("https://provider?store_passwd=secret-password"),
    );
    await expect(queryTransaction("checkout-1")).rejects.toMatchObject({
      code: "REQUEST_FAILED",
      message: "Payment gateway request failed",
    });
  });

  it("enforces timeout and aborts the request", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    const check = expect(queryTransaction("checkout-1")).rejects.toMatchObject({
      code: "TIMED_OUT",
    });
    await vi.advanceTimersByTimeAsync(10_000);
    await check;
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
