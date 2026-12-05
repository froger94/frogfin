import { addReleaseSigning } from "./withFrogfinReleaseSigning";

jest.mock("expo/config-plugins", () => ({
  withAppBuildGradle: (config: unknown) => config,
}));

const gradle = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            minifyEnabled true
        }
    }
}
`;

describe("addReleaseSigning", () => {
  it("signs release with the Frogfin key when it is configured", () => {
    const result = addReleaseSigning(gradle);
    expect(result).toContain(
      "project.hasProperty('FROGFIN_RELEASE_STORE_FILE')",
    );
    expect(result).toContain("storeFile file(FROGFIN_RELEASE_STORE_FILE)");
    const release = result.slice(result.indexOf("release {"));
    expect(release).toContain(
      "signingConfig(signingConfigs.findByName('frogfinRelease') ?: signingConfigs.debug)",
    );
  });

  it("leaves debug builds on the debug key", () => {
    const result = addReleaseSigning(gradle);
    const debugType = result.slice(
      result.indexOf("buildTypes {"),
      result.indexOf("release {"),
    );
    expect(debugType).toContain("signingConfig signingConfigs.debug");
  });

  it("edits a build file once", () => {
    const once = addReleaseSigning(gradle);
    expect(addReleaseSigning(once)).toBe(once);
  });

  it("fails loudly when the build file no longer looks as expected", () => {
    expect(() => addReleaseSigning("android {}\n")).toThrow(/layout changed/);
  });
});
