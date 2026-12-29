// Idempotent integration for Expo SDK 57. Fail the build when upstream changes
// an expected networking call site rather than shipping a partially pinned app.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(process.argv[2]);
const mobile = path.join(root, "apps/mobile");
function replace(file, from, to) {
  const full = path.resolve(root,file);
  const original = fs.readFileSync(full, "utf8");
  if (original.includes(to)) return;
  if (original.split(from).length !== 2) throw Error("Unexpected Expo networking source: " + file);
  fs.writeFileSync(full,original.replace(from,to));
}
// Expo otherwise links the stock AARs and skips all SDK source edits.
const built = JSON.parse(fs.readFileSync(path.join(mobile, "package.json"), "utf8"))
  .expo.autolinking.android.buildFromSource;
for (const pkg of ["expo-file-system", "expo-video"]) {
  if (!built.includes(pkg)) throw Error("TLS needs a native source build of " + pkg);
}
// Use the Commons IO version already present in the Android toolchain.
replace("node_modules/expo-file-system/android/build.gradle",
  "api 'commons-io:commons-io:1.4'", "api 'commons-io:commons-io:2.16.1'");
// Align Media3's isolated runtime configuration with the app's ExifInterface.
replace("node_modules/expo-video/android/build.gradle",
  'dependencies {', 'dependencies {\n  implementation "androidx.exifinterface:exifinterface:1.4.1"');
const rn = "com.facebook.react.modules.network.OkHttpClientProvider";
const base = "node_modules/expo-file-system/android/src/main/java/expo/modules/filesystem/";
replace(base+"legacy/FileSystemLegacyModule.kt", "val builder = OkHttpClient.Builder()", "val builder = "+rn+".createClient().newBuilder()");
replace(base+"FileSystemDownload.kt","private val sharedHttpClient = OkHttpClient()", "private val sharedHttpClient = "+rn+".createClient()");
for (const file of ["FileSystemDownloadTask.kt","FileSystemUploadTask.kt"])
  replace(base+file,"OkHttpClientProvider.createClientBuilder()", "OkHttpClientProvider.createClient().newBuilder()");
replace("node_modules/expo-video/android/src/main/java/expo/modules/video/utils/DataSourceUtils.kt",
  "val client = OkHttpClient.Builder().build()", "val client = "+rn+".createClient()");
const src=path.join(mobile,"android/app/src/main");
const java=path.join(src,"java/local/photofusion/mobile");
for(const name of ["PhotoFusionMap.kt","PhotoFusionLan.kt","PhotoFusionTls.kt","PhotoFusionSend.kt", "MotionMedia.kt", "PhotoFusionAi.kt", "PhoneModels.kt", "PhoneVision.kt", "PrivatePhotos.kt", "PhotoFusionQr.kt"])
  fs.copyFileSync(path.join(mobile,"plugins",name),path.join(java,name));
replace(path.join(java,"MainApplication.kt"),"super.onCreate()", "super.onCreate()\n    PhotoFusionTransport.install(this)");
replace(path.join(src,"AndroidManifest.xml"),'android:usesCleartextTraffic="true"', 'android:usesCleartextTraffic="false"');

const maps = require(path.join(mobile,"plugins/android-map.cjs"));
maps.copyBase(mobile);
const qr = require(path.join(mobile, "plugins/android-qr.cjs"));
for (const [file, apply] of [[path.join(src, "AndroidManifest.xml"), s => maps.manifest(qr.manifest(s))],
  [path.join(mobile, "android/app/build.gradle"), s => maps.gradle(qr.gradle(s))]]) {
  const previous = fs.readFileSync(file, "utf8");
  const next = apply(previous);
  if (previous !== next) fs.writeFileSync(file, next);
}
