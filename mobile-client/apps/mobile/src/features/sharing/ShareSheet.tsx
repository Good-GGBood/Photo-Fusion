import type { FusionShare, FusionShareSource } from "@librephotos/api-client";
import { FusionShareDialog } from "./FusionShareDialog";

/** Native Photo Fusion sharing; no public owner gallery or global library grant. */
export function ShareSheet({ visible, imageHashes = [], albumId, existing, onClose, onSaved }: {
  visible: boolean; imageHashes?: string[]; albumId?: number; existing?: FusionShare;
  onClose: () => void; onSaved?: (share: FusionShare) => void;
}) {
  if (!visible) return null;
  const source: FusionShareSource = albumId !== undefined ? { album_id: albumId } : { photos: imageHashes };
  return <FusionShareDialog source={source} existing={existing} onClose={onClose} onSaved={onSaved} />;
}
