import {
  FROGFIN_BROKER_PATH,
  FROGFIN_DEFAULT_BROKER_URL,
  FROGFIN_SEERR_PATH,
} from "@/constants/Frogfin";

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The broker that serves a Jellyfin server. A domain without a port has the
 * broker beside Jellyfin under FROGFIN_BROKER_PATH; an address with a port or
 * a bare IP has no such route, so it gets the public broker.
 */
export const frogfinBrokerUrl = (jellyfinUrl: string | undefined): string => {
  if (!jellyfinUrl) return FROGFIN_DEFAULT_BROKER_URL;
  let url: URL;
  try {
    url = new URL(jellyfinUrl);
  } catch {
    return FROGFIN_DEFAULT_BROKER_URL;
  }
  if (url.port || IPV4.test(url.hostname) || url.hostname === "localhost") {
    return FROGFIN_DEFAULT_BROKER_URL;
  }
  return `${url.protocol}//${url.host}${FROGFIN_BROKER_PATH}`;
};

/** The Seerr address the app uses: Seerr as the broker passes it through. */
export const frogfinSeerrUrl = (jellyfinUrl: string | undefined): string =>
  `${frogfinBrokerUrl(jellyfinUrl)}${FROGFIN_SEERR_PATH}`;
