import { type ConfigPlugin, withAppBuildGradle } from "expo/config-plugins";

const MARKER = "// Frogfin release signing";

/**
 * Signs release builds with the Frogfin key when ~/.gradle/gradle.properties
 * names it (FROGFIN_RELEASE_*), and with the debug key otherwise, so the repo
 * still builds anywhere without the secret. Updates install over an earlier
 * version only when both carry the same key, so every APK given out must be
 * built where the key is.
 */
export const addReleaseSigning = (gradle: string): string => {
  if (gradle.includes(MARKER)) return gradle;
  const withConfig = gradle.replace(
    /signingConfigs \{\n/,
    `signingConfigs {
        ${MARKER}: the key and its passwords stay outside the repo
        if (project.hasProperty('FROGFIN_RELEASE_STORE_FILE')) {
            frogfinRelease {
                storeFile file(FROGFIN_RELEASE_STORE_FILE)
                storePassword FROGFIN_RELEASE_STORE_PASSWORD
                keyAlias FROGFIN_RELEASE_KEY_ALIAS
                keyPassword FROGFIN_RELEASE_KEY_PASSWORD
            }
        }
`,
  );
  const releaseAt = withConfig.indexOf(
    "release {",
    withConfig.indexOf("buildTypes {"),
  );
  const signAt = withConfig.indexOf(
    "signingConfig signingConfigs.debug",
    releaseAt,
  );
  if (releaseAt < 0 || signAt < 0 || withConfig === gradle) {
    throw new Error("withFrogfinReleaseSigning: build.gradle layout changed");
  }
  return (
    withConfig.slice(0, signAt) +
    "signingConfig(signingConfigs.findByName('frogfinRelease') ?: signingConfigs.debug)" +
    withConfig.slice(signAt + "signingConfig signingConfigs.debug".length)
  );
};

const withFrogfinReleaseSigning: ConfigPlugin = (config) =>
  withAppBuildGradle(config, (config) => {
    config.modResults.contents = addReleaseSigning(config.modResults.contents);
    return config;
  });

export default withFrogfinReleaseSigning;
