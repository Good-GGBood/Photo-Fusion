import { getDocumentAsync } from "expo-document-picker";
import * as FS from "expo-file-system/legacy";

/** Android WebView can lose access to the document URI after the picker closes. */
export async function pickMap(send: (offset: number, bytes: string) => void): Promise<number> {
  const result = await getDocumentAsync({ type: "*/*", multiple: false, copyToCacheDirectory: true });
  if (result.canceled) return 0;
  const file = result.assets[0];
  if (!FS.cacheDirectory || !file?.uri.startsWith(FS.cacheDirectory)) throw Error("Missing picker copy");
  try {
    const info = await FS.getInfoAsync(file.uri);
    if (!info.exists || info.isDirectory || info.size < 127 || info.size > 96 * 1048576) {
      throw Error("Invalid offline map size");
    }
    for (let offset = 0; offset < info.size; offset += 196608) {
      const length = Math.min(196608, info.size - offset);
      const bytes = await FS.readAsStringAsync(file.uri, {
        encoding: FS.EncodingType.Base64, position: offset, length,
      });
      if (offset === 0 && !/^UEZPU00xDQ[o-r]/.test(bytes)) throw Error("Invalid OSM region header");
      send(offset, bytes);
    }
    return info.size;
  } finally {
    // Only the picker-created app cache copy is disposable.
    await FS.deleteAsync(file.uri, { idempotent: true }).catch(() => undefined);
  }
}
