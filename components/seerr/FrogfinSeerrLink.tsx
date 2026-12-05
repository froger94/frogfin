import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import { frogfinSeerrUrl } from "@/utils/frogfin/broker";

/**
 * Frogfin fork: points Seerr at the broker and hands it the Jellyfin token in
 * place of an API key, whenever someone is signed in to Jellyfin. The broker
 * checks the token with Jellyfin and calls Seerr as that user, so the API-key
 * sign-in in JellyfinProvider (its Quick Connect attempt gets a 404 from the
 * broker and falls back to the key) opens Discover with no Seerr sign-in.
 *
 * Renders nothing; it exists purely for the effect.
 */
export const FrogfinSeerrLink: React.FC = () => {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const { settings, updateSettings } = useSettings();

  const token = api?.accessToken;
  const seerrUrl = api?.basePath ? frogfinSeerrUrl(api.basePath) : undefined;

  useEffect(() => {
    if (!user?.Id || !token || !seerrUrl || !settings) return;
    if (
      settings.seerrServerUrl === seerrUrl &&
      settings.seerrApiKey === token
    ) {
      return;
    }
    updateSettings({ seerrServerUrl: seerrUrl, seerrApiKey: token });
  }, [
    user?.Id,
    token,
    seerrUrl,
    settings?.seerrServerUrl,
    settings?.seerrApiKey,
  ]);

  return null;
};
