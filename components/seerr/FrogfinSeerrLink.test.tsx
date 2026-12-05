import { act, render, waitFor } from "@testing-library/react-native";
import { Provider } from "jotai";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { store } from "@/utils/store";
import { FrogfinSeerrLink } from "./FrogfinSeerrLink";

const mockUpdateSettings = jest.fn();
let mockSettings: Record<string, unknown> = {};

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = require("jotai");
  return { apiAtom: atom(null), userAtom: atom(null) };
});
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({
    settings: mockSettings,
    updateSettings: mockUpdateSettings,
  }),
}));

const renderLink = () =>
  render(
    <Provider store={store}>
      <FrogfinSeerrLink />
    </Provider>,
  );

const signIn = (token: string) => {
  store.set(
    apiAtom as never,
    {
      basePath: "https://jellyfin.frogshelf.fyi",
      accessToken: token,
    } as never,
  );
  store.set(userAtom as never, { Id: "user-1" } as never);
};

beforeEach(() => {
  mockUpdateSettings.mockClear();
  mockSettings = {};
  store.set(apiAtom as never, null as never);
  store.set(userAtom as never, null as never);
});

test("points Seerr at the broker with the Jellyfin token", async () => {
  signIn("jf-token");
  renderLink();
  await waitFor(() =>
    expect(mockUpdateSettings).toHaveBeenCalledWith({
      seerrServerUrl: "https://jellyfin.frogshelf.fyi/frogfin/seerr",
      seerrApiKey: "jf-token",
    }),
  );
});

test("does nothing while signed out", async () => {
  renderLink();
  // Let the effect run before checking it did nothing
  await act(async () => {});
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});

test("leaves settings that already match alone", async () => {
  mockSettings = {
    seerrServerUrl: "https://jellyfin.frogshelf.fyi/frogfin/seerr",
    seerrApiKey: "jf-token",
  };
  signIn("jf-token");
  renderLink();
  // Let the effect run before checking it did nothing
  await act(async () => {});
  expect(mockUpdateSettings).not.toHaveBeenCalled();
});
