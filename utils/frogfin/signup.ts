import { FROGFIN_PENDING_SIGNUP_KEY } from "@/constants/Frogfin";
import { storage } from "@/utils/mmkv";

/** An account request this device sent, kept until it ends. */
export type PendingSignup = {
  brokerUrl: string;
  id: number;
  /** The requester's secret: only this device can check or finish the request. */
  token: string;
  username: string;
};

export type SignupStatus =
  | "pending"
  | "approved"
  | "denied"
  | "completed"
  | "expired";

/** The broker's own error text when it gave one, the HTTP status otherwise. */
export class SignupError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const brokerCall = async <T>(
  url: string,
  init?: { method?: string; body?: unknown; token?: string },
): Promise<T> => {
  const headers: Record<string, string> = {};
  if (init?.body !== undefined) headers["Content-Type"] = "application/json";
  // The admin calls prove who is asking with the Jellyfin session token
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    // An HTML error page from the tunnel or a proxy: the status says enough
  }
  if (!response.ok) {
    const message =
      data && typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : `HTTP ${response.status}`;
    throw new SignupError(message, response.status);
  }
  return data as T;
};

export const requestAccount = async (
  brokerUrl: string,
  details: { username: string; displayName: string; note: string },
): Promise<PendingSignup> => {
  const data = await brokerCall<{ id: number; token: string }>(
    `${brokerUrl}/api/signup`,
    { method: "POST", body: details },
  );
  return {
    brokerUrl,
    id: data.id,
    token: data.token,
    username: details.username,
  };
};

export const fetchSignupStatus = async (
  signup: PendingSignup,
): Promise<SignupStatus> => {
  const data = await brokerCall<{ status: SignupStatus }>(
    `${signup.brokerUrl}/api/signup/${signup.id}?token=${encodeURIComponent(signup.token)}`,
  );
  return data.status;
};

export const completeSignup = async (
  signup: PendingSignup,
  password: string,
): Promise<void> => {
  await brokerCall(`${signup.brokerUrl}/api/signup/${signup.id}/complete`, {
    method: "POST",
    body: { token: signup.token, password },
  });
};

export const loadPendingSignup = (): PendingSignup | undefined =>
  storage.get<PendingSignup>(FROGFIN_PENDING_SIGNUP_KEY) ?? undefined;

export const savePendingSignup = (signup: PendingSignup | undefined) => {
  if (signup) storage.setAny(FROGFIN_PENDING_SIGNUP_KEY, signup);
  else storage.remove(FROGFIN_PENDING_SIGNUP_KEY);
};

/** An account request waiting for an admin, as the broker lists it. */
export type WaitingSignup = {
  id: number;
  username: string;
  displayName: string;
  note: string;
  createdAt: number;
};

/** Account requests waiting for a decision. Jellyfin admins only. */
export const listWaitingSignups = async (
  brokerUrl: string,
  jellyfinToken: string,
): Promise<WaitingSignup[]> => {
  const data = await brokerCall<{ signups: WaitingSignup[] }>(
    `${brokerUrl}/api/signups`,
    { token: jellyfinToken },
  );
  return data.signups;
};

export const decideSignup = async (
  brokerUrl: string,
  jellyfinToken: string,
  id: number,
  decision: "approve" | "deny",
): Promise<void> => {
  await brokerCall(`${brokerUrl}/api/signups/${id}/${decision}`, {
    method: "POST",
    token: jellyfinToken,
  });
};
