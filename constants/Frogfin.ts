/**
 * Frogfin fork: where the broker lives. Through the Cloudflare Tunnel it shares
 * the Jellyfin domain under this path, and Seerr is reached through it under
 * FROGFIN_SEERR_PATH, so nobody signs in to Seerr (broker/broker.py).
 */
export const FROGFIN_BROKER_PATH = "/frogfin";
export const FROGFIN_SEERR_PATH = "/seerr";

/**
 * The broker for a Jellyfin server given by IP and port (on the LAN or over
 * Tailscale), where no path is routed to the broker.
 */
export const FROGFIN_DEFAULT_BROKER_URL =
  "https://jellyfin.frogshelf.fyi/frogfin";

/** Storage key of the account request this device is waiting on. */
export const FROGFIN_PENDING_SIGNUP_KEY = "frogfinPendingSignup";

/** How often the sign-up screen asks the broker whether a request was decided. */
export const FROGFIN_SIGNUP_POLL_MS = 15_000;

/** Jellyfin passwords chosen at sign-up; the broker refuses shorter ones too. */
export const FROGFIN_MIN_PASSWORD_LENGTH = 8;

/** The server a new install starts with in the address box. */
export const FROGFIN_DEFAULT_SERVER_URL = "https://jellyfin.frogshelf.fyi";

/**
 * Which of upstream's sign-in extras the screens show, all off in Frogfin,
 * whose users all reach the one server with a username and password. The code
 * stays so upstream merges stay small, and specs turn a switch on to keep
 * covering it.
 * - serverScreen: custom headers, local server discovery, previous servers
 * - loginScreen: Save this account, the Quick Connect code button, and the
 *   SSO / Passkey browser login
 */
export const FROGFIN_SIGN_IN_EXTRAS = {
  serverScreen: false,
  loginScreen: false,
};

/** The push token this device last registered with the broker, to take it back when an admin leaves it. */
export const FROGFIN_PUSH_TOKEN_KEY = "frogfinPushToken";

/**
 * Whether upstream's Expo push registration runs. It mints an Expo token under
 * Streamyfin's EAS project for the Streamyfin Jellyfin plugin, neither of
 * which Frogfin uses: the broker pushes through Frogfin's own Firebase.
 */
export const FROGFIN_UPSTREAM_PUSH = { enabled: false };

/** What a Frogfin notification is about, as the broker puts it in its data. */
export const FROGFIN_PUSH_KINDS = ["signup", "request"] as const;
