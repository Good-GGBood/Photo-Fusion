// Phone traffic is encrypted, including LAN and hotspot traffic. This does
// not change device settings, firewall rules or any other application's policy.
const { withAndroidManifest } = require("@expo/config-plugins");
module.exports = function withLocalNetwork(config) {
  return withAndroidManifest(config, result => {
    const application = result.modResults.manifest.application?.[0];
    if (!application) throw new Error("Android application manifest missing");
    application.$["android:usesCleartextTraffic"] = "false";
    return result;
  });
};
