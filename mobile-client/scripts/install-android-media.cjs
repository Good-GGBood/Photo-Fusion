// SDK 57's legacy Android provider exposes taken and modified times only.
// Keep the stock permission checks, album constraints and paging. Add the
// MediaStore insertion clock to the same metadata query (Expo MIT).
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(process.argv[2]);
const pkg = path.join(root, "node_modules/expo-media-library");
const config = JSON.parse(fs.readFileSync(path.join(root, "apps/mobile/package.json"), "utf8"));
if (JSON.parse(fs.readFileSync(path.join(pkg, "package.json"), "utf8")).version !== "57.0.5" ||
    !config.expo.autolinking.android.buildFromSource.includes("expo-media-library")) {
  throw Error("Review the Android date-added integration before changing Expo MediaLibrary");
}
function insert(file, line, extra) {
  const target = file === "build.gradle" ? path.join(pkg, "android", file)
    : path.join(pkg, "android/src/main/java/expo/modules/medialibrary", file);
  const original = fs.readFileSync(target, "utf8");
  const updated = line + (original.includes("\r\n") ? "\r\n" : "\n") + extra;
  if (original.includes(updated)) return;
  if (original.split(line).length !== 2) throw Error("Unexpected MediaLibrary source " + file);
  fs.writeFileSync(target, original.replace(line, updated));
}
insert("MediaLibraryEnums.kt", '  CREATION_TIME("creationTime", MediaStore.Images.Media.DATE_TAKEN),',
  '  ADDED_TIME("addedTime", MediaStore.Images.Media.DATE_ADDED),');
insert("MediaLibraryConstants.kt", "  MediaStore.Images.Media.DATE_TAKEN,",
  "  MediaStore.Images.Media.DATE_ADDED,");
insert("assets/AssetUtils.kt", "  val creationDateIndex = cursor.getColumnIndex(MediaStore.Images.Media.DATE_TAKEN)",
  "  val addedDateIndex = cursor.getColumnIndex(MediaStore.Images.Media.DATE_ADDED)");
insert("assets/AssetUtils.kt", '      putLong("creationTime", cursor.getLong(creationDateIndex))',
  '      if (addedDateIndex >= 0) putDouble("addedTime", cursor.getLong(addedDateIndex) * 1000.0)');
// Keep MediaLibrary's standalone release lint classpath aligned with the app.
insert("build.gradle", "dependencies {", [
  '  implementation "androidx.tracing:tracing:1.2.0"',
  '  implementation "org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2"',
  '  implementation "org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2"',
].join("\n"));
insert("build.gradle", '  implementation "androidx.annotation:annotation:1.9.1"',
  '  implementation "androidx.core:core-ktx:1.13.1"');
