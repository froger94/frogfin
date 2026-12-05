import { carryOutFrogfinAction, registerPushDevice } from "./push";

const api = {
  basePath: "https://jellyfin.example.com",
  accessToken: "jellyfin-token",
};
const fetchMock = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
  global.fetch = fetchMock as never;
});

const answer = (actionIdentifier: string, data: Record<string, unknown>) => ({
  actionIdentifier,
  notification: { request: { content: { data } } },
});

describe("carryOutFrogfinAction", () => {
  it("approves an account request at the broker as the admin", async () => {
    const outcome = await carryOutFrogfinAction(
      answer("frogfinApprove", { kind: "signup", id: 7 }),
      api,
    );
    expect(outcome).toEqual({ kind: "signup", decision: "approved" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://jellyfin.example.com/frogfin/api/signups/7/approve",
    );
    expect(init.headers.Authorization).toBe("Bearer jellyfin-token");
  });

  it("declines a media request through the broker's Seerr", async () => {
    const outcome = await carryOutFrogfinAction(
      answer("frogfinDeny", { kind: "request", id: 73 }),
      api,
    );
    expect(outcome).toEqual({ kind: "request", decision: "denied" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://jellyfin.example.com/frogfin/seerr/api/v1/request/73/decline",
    );
    expect(init.headers["X-Api-Key"]).toBe("jellyfin-token");
  });

  it("leaves other buttons and malformed requests alone", async () => {
    expect(
      await carryOutFrogfinAction(
        answer("pause", { kind: "signup", id: 7 }),
        api,
      ),
    ).toBeNull();
    for (const data of [
      { kind: "request", id: "73/../../settings" },
      { kind: "request", id: -1 },
      { kind: "other", id: 3 },
    ]) {
      expect(
        await carryOutFrogfinAction(answer("frogfinApprove", data), api),
      ).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a refused decision", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({}),
    });
    await expect(
      carryOutFrogfinAction(
        answer("frogfinApprove", { kind: "request", id: 5 }),
        api,
      ),
    ).rejects.toThrow();
  });
});

describe("registerPushDevice", () => {
  it("sends the device token to the broker with the Jellyfin session", async () => {
    await registerPushDevice(api.basePath, api.accessToken, "fcm-token-123");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://jellyfin.example.com/frogfin/api/push/devices");
    expect(JSON.parse(init.body)).toEqual({ token: "fcm-token-123" });
  });
});
