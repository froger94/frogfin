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
 * Whether the server screen shows upstream's extras: custom headers, local
 * server discovery and the previous servers list. Off in Frogfin, whose users
 * all reach the one server; kept in the code so upstream merges stay small.
 */
export const FROGFIN_SERVER_SCREEN_EXTRAS = false;
