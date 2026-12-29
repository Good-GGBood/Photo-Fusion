const fs = require("node:fs");
const path = require("node:path");
const activities = [
  { "android:name": "local.photofusion.mobile.PrivatePhotos", "android:exported": "false",
    "android:theme": "@android:style/Theme.Material.NoActionBar", "android:excludeFromRecents": "true" },
  { "android:name": "local.photofusion.mobile.PhotoFusionMapActivity", "android:exported": "false",
    "android:theme": "@android:style/Theme.Material.Light.NoActionBar", "android:screenOrientation": "portrait" },
];

// Keep cached -SkipPrebuild builds and fresh Expo builds in sync.
function gradle(source) {
  const text = source.replace(/\/\/ Photo Fusion AMap Android\.[^\n]*\n[\s\S]*?\n\}\r?\n/, "")
    .replace(/\/\/ Photo Fusion vector maps\n[\s\S]*?\/\/ End vector maps\n/, "");
  return text.trimEnd() + `

// Photo Fusion vector maps
def mapRepo = System.getenv('PHOTO_FUSION_VECTOR_MAVEN')
if (mapRepo) {
    repositories {
        maven {
            url = uri(mapRepo)
            content { includeGroup 'org.maplibre.gl'
                      includeGroup 'com.jakewharton.timber' }
            metadataSources { artifact() }
        }
    }
}
dependencies {
    implementation 'org.maplibre.gl:android-sdk-opengl:13.8.1@aar'
    implementation 'org.maplibre.gl:android-sdk-geojson:6.0.1@jar'
    implementation 'org.maplibre.gl:android-sdk-turf:6.0.1@jar'
    implementation 'org.maplibre.gl:maplibre-android-gestures:0.0.4@aar'
    implementation 'com.jakewharton.timber:timber:5.0.1@aar'
    implementation 'com.google.code.gson:gson:2.11.0'
    def runtime = System.getenv('PHOTO_FUSION_AI_AAR')
    if (runtime) {
        implementation files(runtime)
    } else {
        implementation 'com.microsoft.onnxruntime:onnxruntime-android:1.22.0'
    }
}
// End vector maps
`;
}
const permission = "android.permission.ACCESS_MEDIA_LOCATION";
function manifest(source) {
  source = source.replace(/\s*<activity\s+android:name="com\.amap\.api\.maps\.offlinemap\.OfflineMapActivity"[^>]*\/>/g, "");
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
  fs.copyFileSync(path.join(mobile, "plugins/phone-models.json"), path.join(dir, "phone-models.json"));
  fs.rmSync(path.join(dir, "base.pmtiles"), {force:true});
  for (const asset of ["base.mbtiles","china.json","atlas-style.json"])
    fs.copyFileSync(path.join(mobile, "assets/atlas", asset), path.join(dir, asset));
}
module.exports = { gradle, manifest, copyBase, activities };
