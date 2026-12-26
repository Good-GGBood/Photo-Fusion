// Apply the same scanner dependencies to Expo prebuild and the cached offline project.
const capture = "com.journeyapps.barcodescanner.CaptureActivity";
function gradle(source) {
  if (source.includes("com.journeyapps:zxing-android-embedded:4.3.0")) return source;
  return source + `
def qrRepo = System.getenv('PHOTO_FUSION_QR_MAVEN')
if (qrRepo) {
    repositories {
        maven {
            url = uri(qrRepo)
            content { includeModule 'com.google.zxing', 'core'
                      includeModule 'com.journeyapps', 'zxing-android-embedded' }
            metadataSources { artifact() }
        }
    }
}
dependencies {
    implementation 'com.journeyapps:zxing-android-embedded:4.3.0@aar'
    implementation 'com.google.zxing:core:3.5.3@jar'
}
`;
}
const attrs = {
  'android:name': capture,
  'android:screenOrientation': 'portrait',
  'android:exported': 'false',
  'tools:replace': 'android:screenOrientation',
};
function manifest(source) {
  if (source.includes(capture)) return source;
  if (!source.includes('</application>')) throw Error("No Android application");
  const fields = Object.entries(attrs).map(([k,v]) => k + '="' + v + '"').join(' ');
  return source.replace('</application>', '  <activity ' + fields + '/>\n  </application>');
}
module.exports = { gradle, attrs, manifest };
