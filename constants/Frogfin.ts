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
