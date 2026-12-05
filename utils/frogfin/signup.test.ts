import "@/augmentations/mmkv";
import {
  completeSignup,
  decideSignup,
  fetchSignupStatus,
  listWaitingSignups,
  loadPendingSignup,
  requestAccount,
  SignupError,
  savePendingSignup,
} from "./signup";

const BROKER = "https://jellyfin.frogshelf.fyi/frogfin";
const mockFetch = jest.fn();

const respond = (status: number, body: unknown) =>
  mockFetch.mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("not json");
      return body;
    },
  });

beforeEach(() => {
  mockFetch.mockReset();
  global.fetch = mockFetch as unknown as typeof fetch;
  savePendingSignup(undefined);
});

test("an account request keeps what is needed to finish it", async () => {
  respond(200, { id: 4, token: "secret", status: "pending" });
  const signup = await requestAccount(BROKER, {
    username: "pal",
    displayName: "Pal",
    note: "",
  });
  expect(signup).toEqual({
    brokerUrl: BROKER,
    id: 4,
    token: "secret",
    username: "pal",
  });
  const [url, init] = mockFetch.mock.calls[0];
  expect(url).toBe(`${BROKER}/api/signup`);
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toEqual({
    username: "pal",
    displayName: "Pal",
    note: "",
  });
});

test("the broker's own error message is shown", async () => {
  respond(409, { error: "That username is already taken" });
  await expect(
    requestAccount(BROKER, { username: "pal", displayName: "", note: "" }),
  ).rejects.toEqual(new SignupError("That username is already taken", 409));
});

test("a non-JSON error page still fails with its status", async () => {
  respond(502, undefined);
  await expect(
    fetchSignupStatus({ brokerUrl: BROKER, id: 1, token: "t", username: "p" }),
  ).rejects.toMatchObject({ status: 502, message: "HTTP 502" });
});

test("status checks and completion carry the requester's token", async () => {
  const signup = { brokerUrl: BROKER, id: 7, token: "a b", username: "pal" };
  respond(200, { status: "approved" });
  expect(await fetchSignupStatus(signup)).toBe("approved");
  expect(mockFetch.mock.calls[0][0]).toBe(`${BROKER}/api/signup/7?token=a%20b`);

  respond(200, { status: "completed" });
  await completeSignup(signup, "longenough");
  const [url, init] = mockFetch.mock.calls[1];
  expect(url).toBe(`${BROKER}/api/signup/7/complete`);
  expect(JSON.parse(init.body)).toEqual({
    token: "a b",
    password: "longenough",
  });
});

test("a pending request survives until it is forgotten", () => {
  const signup = { brokerUrl: BROKER, id: 7, token: "t", username: "pal" };
  savePendingSignup(signup);
  expect(loadPendingSignup()).toEqual(signup);
  savePendingSignup(undefined);
  expect(loadPendingSignup()).toBeUndefined();
});

test("admin calls carry the Jellyfin token as a bearer token", async () => {
  respond(200, { signups: [{ id: 3, username: "pal" }] });
  expect(await listWaitingSignups(BROKER, "jf-admin")).toEqual([
    { id: 3, username: "pal" },
  ]);
  expect(mockFetch.mock.calls[0][0]).toBe(`${BROKER}/api/signups`);
  expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe(
    "Bearer jf-admin",
  );

  respond(200, { status: "approved" });
  await decideSignup(BROKER, "jf-admin", 3, "approve");
  const [url, init] = mockFetch.mock.calls[1];
  expect(url).toBe(`${BROKER}/api/signups/3/approve`);
  expect(init.method).toBe("POST");
  expect(init.headers.Authorization).toBe("Bearer jf-admin");
});

test("requesters' calls send no token", async () => {
  respond(200, { status: "pending" });
  await fetchSignupStatus({
    brokerUrl: BROKER,
    id: 1,
    token: "t",
    username: "p",
  });
  expect(mockFetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
});
