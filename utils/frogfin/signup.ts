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

const call = async <T>(
  url: string,
  init?: { method?: string; body?: unknown },
): Promise<T> => {
  const response = await fetch(url, {
    method: init?.method ?? "GET",
    headers:
      init?.body !== undefined
        ? { "Content-Type": "application/json" }
        : undefined,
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
  const data = await call<{ id: number; token: string }>(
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
  const data = await call<{ status: SignupStatus }>(
    `${signup.brokerUrl}/api/signup/${signup.id}?token=${encodeURIComponent(signup.token)}`,
  );
  return data.status;
};

export const completeSignup = async (
  signup: PendingSignup,
  password: string,
): Promise<void> => {
  await call(`${signup.brokerUrl}/api/signup/${signup.id}/complete`, {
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
