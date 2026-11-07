// Signing credentials live in the machine's private Gradle user home. Neither
// credentials nor the keystore are copied into the source or APK packages.
const { withAppBuildGradle } = require("@expo/config-plugins");

module.exports = function withLocalSigning(config) {
  return withAppBuildGradle(config, result => {
    if (result.modResults.language !== "groovy") throw new Error("Expected Groovy Android app build");
    if (result.modResults.contents.includes('// Photo Fusion: fail closed')) return result;
    result.modResults.contents += `
// Photo Fusion: fail closed for release builds without the persistent local key.
def fusionStore = providers.gradleProperty('FUSION_STORE_FILE').orNull
def fusionPassword = providers.gradleProperty('FUSION_STORE_PASSWORD').orNull
if (gradle.startParameter.taskNames.any { it.toLowerCase().contains('release') } && (!fusionStore || !fusionPassword)) {
    throw new GradleException('Photo Fusion release signing key is not configured')
}
if (fusionStore && fusionPassword) {
    android {
        signingConfigs {
            fusionRelease {
                storeFile file(fusionStore)
                storePassword fusionPassword
                keyAlias 'photo-fusion-mobile'
                keyPassword fusionPassword
            }
        }
        buildTypes.release.signingConfig = signingConfigs.fusionRelease
    }
}
`;
    return result;
  });
};
