import { FROGFIN_PUSH_KINDS } from "@/constants/Frogfin";
import { NOTIFICATION_ACTIONS } from "@/constants/Notifications";
import { frogfinBrokerUrl, frogfinSeerrUrl } from "./broker";
import { brokerCall, decideSignup } from "./signup";

/** Tells the broker to send this admin's device the account and media requests. */
export const registerPushDevice = (
  jellyfinUrl: string | undefined,
  jellyfinToken: string,
  pushToken: string,
) =>
  brokerCall(`${frogfinBrokerUrl(jellyfinUrl)}/api/push/devices`, {
    method: "POST",
    token: jellyfinToken,
    body: { token: pushToken },
  });

/** Takes this device off the broker's list, once someone who is not an admin uses it. */
export const removePushDevice = (
  jellyfinUrl: string | undefined,
  jellyfinToken: string,
  pushToken: string,
) =>
  brokerCall(`${frogfinBrokerUrl(jellyfinUrl)}/api/push/devices/remove`, {
    method: "POST",
    token: jellyfinToken,
    body: { token: pushToken },
  });

type ActionResponse = {
  actionIdentifier: string;
  notification: { request: { content: { data?: Record<string, unknown> } } };
};

export type FrogfinActionOutcome = {
  kind: (typeof FROGFIN_PUSH_KINDS)[number];
  decision: "approved" | "denied";
};

/**
 * Carries out Approve or Deny on one of the broker's notifications, as the
 * signed-in admin. Null for any other button. The broker and Seerr check the
 * admin themselves; the notification only says which request.
 */
export const carryOutFrogfinAction = async (
  response: ActionResponse,
  api: { basePath: string; accessToken: string },
): Promise<FrogfinActionOutcome | null> => {
  const approve =
    response.actionIdentifier === NOTIFICATION_ACTIONS.frogfinApprove;
  if (
    !approve &&
    response.actionIdentifier !== NOTIFICATION_ACTIONS.frogfinDeny
  ) {
    return null;
  }
  const data = response.notification.request.content.data ?? {};
  const id = data.id;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  const decision = approve ? "approved" : "denied";

  if (data.kind === "signup") {
    await decideSignup(
      frogfinBrokerUrl(api.basePath),
      api.accessToken,
      id,
      approve ? "approve" : "deny",
    );
    return { kind: "signup", decision };
  }
  if (data.kind === "request") {
    const seerr = frogfinSeerrUrl(api.basePath);
    const response = await fetch(
      `${seerr}/api/v1/request/${id}/${approve ? "approve" : "decline"}`,
      { method: "POST", headers: { "X-Api-Key": api.accessToken } },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return { kind: "request", decision };
  }
  return null;
};
