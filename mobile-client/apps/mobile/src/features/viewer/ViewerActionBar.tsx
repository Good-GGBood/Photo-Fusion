import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { FusionAccountPermissions } from "@librephotos/api-client";
import { Icon, type IconName } from "@/components/Icon";
import {
  isViewerActionAvailable,
  type ViewerAction,
} from "@/features/mutations/offline";

/**
 * The full-screen viewer's bottom action bar: favorite, hide, trash/restore,
 * and native Photo Fusion sharing. Photo Fusion does not expose photo ratings.
 *
 * Everything here except sharing goes through the outbox, so it works
 * offline (doc 07 §4). Sharing has no offline creation representation, so it renders
 * disabled with the standard "needs a connection" label rather than as a control
 * that silently does nothing.
 *
 * Presentational — the screen owns the mirror row and the mutation wiring.
 *
 * Like `ViewerChrome`, this sits on a scrim over an arbitrary photo and so uses
 * fixed on-scrim colours rather than theme text colours.
 */

const ON_SCRIM = "#ffffff";
const ACTIVE_ON_SCRIM = "#fbbf24";

export type ViewerActionBarProps = {
  permissions: FusionAccountPermissions;
  isFavorite: boolean;
  hidden: boolean;
  inTrashcan: boolean;
  isPublic: boolean;
  rating: number;
  isOnline: boolean;
  bottomInset: number;
  onToggleFavorite: () => void;
  onToggleHide: () => void;
  onToggleTrash: () => void;
  onShare: () => void;
  onRate: (rating: number) => void;
};

export function ViewerActionBar(props: ViewerActionBarProps) {
  const { t } = useTranslation();
  if (
    !props.permissions.edit &&
    !props.permissions.delete &&
    !props.permissions.share
  )
    return null;

  return (
    <View
      testID="viewer-action-bar"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        paddingTop: 6,
        paddingBottom: props.bottomInset + 6,
        paddingHorizontal: 8,
        gap: 2,
        backgroundColor: "rgba(0,0,0,0.45)",
      }}
    >
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-around",
          alignItems: "flex-start",
        }}
      >
        {props.permissions.edit ? (
          <BarAction
            testID="viewer-favorite"
            icon={props.isFavorite ? "star" : "starOutline"}
            label={
              props.isFavorite
                ? t("selection.unfavorite")
                : t("selection.favorite")
            }
            active={props.isFavorite}
            onPress={props.onToggleFavorite}
          />
        ) : null}
        {props.permissions.edit ? (
          <BarAction
            testID="viewer-hide"
            icon={props.hidden ? "unhide" : "hide"}
            label={props.hidden ? t("selection.unhide") : t("selection.hide")}
            active={props.hidden}
            onPress={props.onToggleHide}
          />
        ) : null}
        {props.permissions.delete ? (
          <BarAction
            testID="viewer-trash"
            icon={props.inTrashcan ? "restore" : "trash"}
            label={
              props.inTrashcan ? t("selection.restore") : t("selection.trash")
            }
            active={props.inTrashcan}
            onPress={props.onToggleTrash}
          />
        ) : null}
        {props.permissions.share ? (
          <BarAction
            testID="viewer-share"
            icon="public"
            label={t("sharing.share")}
            active={false}
            action="makePublic"
            isOnline={props.isOnline}
            onPress={props.onShare}
          />
        ) : null}
      </View>
    </View>
  );
}

function BarAction({
  icon,
  label,
  onPress,
  active,
  action,
  isOnline = true,
  testID,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  active?: boolean;
  /** When given, availability is decided by the offline policy. */
  action?: ViewerAction;
  isOnline?: boolean;
  testID: string;
}) {
  const { t } = useTranslation();
  const available = action ? isViewerActionAvailable(action, isOnline) : true;
  return (
    <Pressable
      testID={testID}
      onPress={available ? onPress : undefined}
      disabled={!available}
      accessibilityRole="button"
      accessibilityState={{ disabled: !available, selected: !!active }}
      style={{
        minWidth: 64,
        minHeight: 48,
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        opacity: available ? 1 : 0.4,
      }}
    >
      <Icon name={icon} size={22} color={active ? ACTIVE_ON_SCRIM : ON_SCRIM} />
      <Text
        numberOfLines={1}
        style={{ color: ON_SCRIM, fontSize: 10, fontWeight: "600" }}
      >
        {available ? label : t("offline.needsConnection")}
      </Text>
    </Pressable>
  );
}
