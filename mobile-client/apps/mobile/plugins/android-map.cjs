const fs = require("node:fs");
const path = require("node:path");

const activities = [
  { "android:name": "local.photofusion.mobile.PhotoFusionMapActivity", "android:exported": "false",
    "android:theme": "@android:style/Theme.Material.Light.NoActionBar", "android:screenOrientation": "portrait" },
  { "android:name": "com.amap.api.maps.offlinemap.OfflineMapActivity", "android:exported": "false",
    "android:configChanges": "orientation|keyboardHidden|screenSize", "android:screenOrientation": "portrait" },
];
function gradle(text) {
  if (text.includes("// Photo Fusion AMap Android")) return text;
  return text + `
// Photo Fusion AMap Android. Do not float to the 11.x offline service.
def offlineMapJar = System.getenv('PHOTO_FUSION_AMAP_JAR')
dependencies {
    if (offlineMapJar) {
        def jarFile = file(offlineMapJar)
        def digest = java.security.MessageDigest.getInstance("SHA-256").digest(jarFile.bytes).encodeHex().toString()
        if (digest != "d4768dba1b4b65415761f054d5babed5ec9df002c6fd7dd870acbfe1cabf12d4")
            throw new GradleException("Unexpected AMap SDK")
        implementation files(jarFile)
    } else {
        implementation 'com.amap.api:3dmap-location-search:10.1.700_loc6.5.1_sea9.7.4'
    }
}
`;
}
const permission = "android.permission.ACCESS_MEDIA_LOCATION";
function manifest(source) {
  for (const attrs of activities) {
    if (source.includes(attrs["android:name"])) continue;
    if (!source.includes("</application>")) throw Error("Missing Android application");
    const fields = Object.entries(attrs).map(([k,v]) => k + '="' + v + '"').join(" ");
    source = source.replace("</application>", "  <activity " + fields + "/>\n  </application>");
  }
  if (!source.includes(permission))
    source = source.replace("<application ", '<uses-permission android:name="' + permission + '" />\n  <application ');
  return source;
}
function copyBase(mobile) {
  const dir = path.join(mobile, "android/app/src/main/assets");
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(mobile, "assets/atlas/base.pmtiles"), path.join(dir, "base.pmtiles"));
}
module.exports = { gradle, manifest, copyBase, activities };
