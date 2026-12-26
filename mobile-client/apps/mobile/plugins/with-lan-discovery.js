// Keep the native NSD bridge in prebuild so a clean Expo build matches QA.
const { withMainApplication } = require("@expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

module.exports = function withLanDiscovery(config) {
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
    fs.copyFileSync(
      path.join(result.modRequest.projectRoot, "plugins", "PhotoFusionTls.kt"),
      path.join(path.dirname(app.path), "PhotoFusionTls.kt"),
    );
    fs.copyFileSync(
      path.join(result.modRequest.projectRoot, "plugins", "PhotoFusionLan.kt"),
      path.join(path.dirname(app.path), "PhotoFusionLan.kt"),
    );
    return result;
  });
};
