// Keep the native NSD bridge in prebuild so a clean Expo build matches QA.
const maps = require("./android-map.cjs");
const qr = require("./android-qr.cjs");
const { withAndroidManifest, withAppBuildGradle, withMainApplication } = require("@expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

module.exports = function withLanDiscovery(config) {
  config = withAppBuildGradle(config, result => {
    result.modResults.contents = maps.gradle(qr.gradle(result.modResults.contents));
    return result;
  });
  config = withAndroidManifest(config, result => {
    const root = result.modResults.manifest;
    root.$["xmlns:tools"] = "http://schemas.android.com/tools";
    const activities = root.application[0].activity;
    for (const attrs of maps.activities)
      if (!activities.some(item => item.$["android:name"] === attrs["android:name"]))
        activities.push({ $: attrs });
    if (!activities.some(item => item.$["android:name"] === qr.attrs["android:name"]))
      activities.push({ $: qr.attrs });
    return result;
  });
  return withMainApplication(config, (result) => {
    const app = result.modResults;
    const marker = "PackageList(this).packages.apply {";
    const register = "add(PhotoFusionLanPackage())";
    if (app.language !== "kt" || !app.contents.includes(marker))
      throw new Error("Unexpected Expo Android application template");
    if (!app.contents.includes(register))
      app.contents = app.contents.replace(
        marker,
        marker + "\n          " + register,
      );
    if (!app.contents.includes("PhotoFusionTransport.install(this)")) {
      if (!app.contents.includes("super.onCreate()")) throw new Error("Missing application initialization");
      app.contents = app.contents.replace("super.onCreate()", "super.onCreate()\n    PhotoFusionTransport.install(this)");
    }
    maps.copyBase(result.modRequest.projectRoot);
    for (const file of ["PhotoFusionMap.kt", "PhotoFusionLan.kt", "PhotoFusionTls.kt", "PhotoFusionSend.kt", "MotionMedia.kt", "PhotoFusionAi.kt", "PhoneModels.kt", "PhoneVision.kt", "PrivatePhotos.kt", "PhotoFusionQr.kt"]) {
      fs.copyFileSync(
        path.join(result.modRequest.projectRoot, "plugins", file),
        path.join(path.dirname(app.path), file),
      );
    }
    return result;
  });
};
