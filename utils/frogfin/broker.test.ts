import { FROGFIN_DEFAULT_BROKER_URL } from "@/constants/Frogfin";
import { frogfinBrokerUrl, frogfinSeerrUrl } from "./broker";

describe("frogfinBrokerUrl", () => {
  test("puts the broker beside a Jellyfin domain", () => {
    expect(frogfinBrokerUrl("https://jellyfin.frogshelf.fyi")).toBe(
      "https://jellyfin.frogshelf.fyi/frogfin",
    );
    expect(frogfinBrokerUrl("https://jellyfin.frogshelf.fyi/")).toBe(
      "https://jellyfin.frogshelf.fyi/frogfin",
    );
  });

  test("uses the public broker for IP and port addresses", () => {
    for (const url of [
      "http://192.168.2.43:30013",
      "http://100.80.21.5",
      "http://frogjellyfin.ddns.net:30013",
      "http://localhost",
    ]) {
      expect(frogfinBrokerUrl(url)).toBe(FROGFIN_DEFAULT_BROKER_URL);
    }
  });

  test("falls back to the public broker without a usable address", () => {
    expect(frogfinBrokerUrl(undefined)).toBe(FROGFIN_DEFAULT_BROKER_URL);
    expect(frogfinBrokerUrl("not a url")).toBe(FROGFIN_DEFAULT_BROKER_URL);
  });

  test("Seerr is reached through the broker", () => {
    expect(frogfinSeerrUrl("https://jellyfin.frogshelf.fyi")).toBe(
      "https://jellyfin.frogshelf.fyi/frogfin/seerr",
    );
  });
});
