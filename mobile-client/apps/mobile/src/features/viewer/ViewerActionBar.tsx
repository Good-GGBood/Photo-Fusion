import { Pressable, Text, View } from "react-native";
import { useTheme } from "@/theme";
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
 * The viewer footer owns the safe area and the common background.
 */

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
      style={{ flex: 1, minWidth: 0 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-around" }}>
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
  const theme = useTheme();
  const available = action ? isViewerActionAvailable(action, isOnline) : true;
  return (
    <Pressable
      testID={testID}
      onPress={available ? onPress : undefined}
      disabled={!available}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !available, selected: !!active }}
      style={{
        flex: 1,
        minHeight: 44,
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        opacity: available ? 1 : 0.4,
      }}
    >
      <View style={{ width: 32, height: 30, alignItems: "center", justifyContent: "center",
        borderRadius: 12, backgroundColor: active ? theme.brand : "transparent" }}>
        <Icon name={icon} size={22} color={active ? theme.onBrand : theme.brand} />
      </View>
      {(!available || icon === "restore") && <Text numberOfLines={1} adjustsFontSizeToFit
        style={{ color: theme.brand, fontSize: 10 }}>{available ? label : t("offline.needsConnection")}</Text>}
    </Pressable>
  );
}
