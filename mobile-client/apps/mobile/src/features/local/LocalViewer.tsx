import { deviceId, VaultButton, phoneTools } from "./PhoneSearch";
import { useCallback, useState } from "react";
import { FlatList, Modal, Pressable, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { SendPhotos } from "@/features/sharing/SendPhotos";
import { DevicePhotoSlide } from "@/features/viewer/DevicePhotoSlide";
import { VideoSlide } from "@/features/viewer/VideoSlide";
import type { DeviceItem } from "./useDeviceGallery";

function Slide({
  item,
  active,
  width,
  height,
  toggle,
}: {
  item: DeviceItem;
  active: boolean;
  width: number;
  height: number;
  toggle: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const { t } = useTranslation();
  if (failed)
    return (
      <Pressable onPress={toggle} style={{ width, height, padding: 32, justifyContent: "center" }}>
        <Text style={{ textAlign: "center", color: "white" }}>{t("fusion.local.unavailable")}</Text>
      </Pressable>
    );
  return item.type === "video" ? (
    <VideoSlide
      active={active}
      width={width}
      height={height}
      onTap={toggle}
      uri={item.localUri}
      headers={{}}
      posterUri={null}
      onError={fail}
    />
  ) : (
    <DevicePhotoSlide
      key={item.localUri}
      top={76}
      active={active}
      width={width}
      height={height}
      testID="local-photo"
      source={{ uri: item.localUri }}
      onTap={toggle}
    />
  );
}

export function LocalViewer({
  items,
  start,
  dismiss,
  loadMore,
  similar,
}: {
  items: DeviceItem[];
  start: number;
  dismiss: () => void;
  loadMore: () => void;
  similar?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(start);
  const [controls, setControls] = useState(true);
  const toggle = useCallback(() => setControls((show) => !show), []);
  const window = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [{ width, height }, setSize] = useState({ width: window.width, height: window.height });
  const current = items[index];
  const localId = current && deviceId(current);
  return (
    <Modal visible animationType="fade" onRequestClose={dismiss}>
      <GestureHandlerRootView
        style={{ flex: 1, backgroundColor: "#050506" }}
        onLayout={({ nativeEvent: { layout } }) => {
          if (layout.width > 0 && layout.height > 0)
            setSize({ width: layout.width, height: layout.height });
        }}
      >
        <FlatList
          key={width}
          testID="local-viewer"
          data={items}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={index}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          initialNumToRender={2}
          windowSize={5}
          maxToRenderPerBatch={3}
          removeClippedSubviews={false}
          keyExtractor={(item) => item.key}
          onEndReached={loadMore}
          onEndReachedThreshold={2}
          onMomentumScrollEnd={(e) => {
            const i = Math.round(e.nativeEvent.contentOffset.x / width);
            if (items[i]) setIndex(i);
          }}
          renderItem={({ item, index: i }) => (
            <Slide item={item} active={i === index} width={width} height={height} toggle={toggle} />
          )}
        />
        {controls && current ? (
          <View
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              flexDirection: "row",
              alignItems: "center",
              // Edge-to-edge Android modals can receive touches under the system bar.
              paddingTop: insets.top + 7,
              paddingBottom: 7,
              paddingLeft: insets.left + 10,
              paddingRight: insets.right + 10,
              backgroundColor: "#050506a8",
            }}
          >
            <Pressable
              testID="local-close"
              accessibilityRole="button"
              accessibilityLabel={t("fusion.local.close")}
              onPress={dismiss}
              style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="close" size={27} color="white" />
            </Pressable>
            <View style={{ flex: 1, marginHorizontal: 8 }}>
              <Text
                testID="local-filename"
                numberOfLines={1}
                ellipsizeMode="middle"
                style={{ color: "white", fontWeight: "600" }}
              >
                {current.fileName}
              </Text>
              <Text style={{ color: "#ceced2", fontSize: 12 }}>
                {t("fusion.source.local")} · {current.day || t("fusion.local.unknown")}
              </Text>
            </View>
            {phoneTools && !!similar && !!localId && (
              <Pressable testID="phone-similar" accessibilityRole="button" accessibilityLabel={t("fusion.phone.similar")}
                onPress={() => similar(localId)}
                style={{ width: 44, height: 44, justifyContent: "center", alignItems: "center" }}>
                <Ionicons name="search-outline" size={22} color="white" />
              </Pressable>
            )}
            <VaultButton item={current} />
            <SendPhotos items={[current]} iconOnly />
            <Text testID="local-position" style={{ color: "white", fontVariant: ["tabular-nums"] }}>
              {index + 1} / {items.length}
            </Text>
          </View>
        ) : null}
      </GestureHandlerRootView>
    </Modal>
  );
}
