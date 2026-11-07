import {
  FlatList,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/theme";
import { Icon } from "@/components/Icon";
import { useTagEditor } from "./useTagEditor";

export function TagEditor({
  photoId,
  imageHash,
  reviewId,
  onClose,
}: {
  photoId: string;
  imageHash: string;
  reviewId?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation(),
    theme = useTheme(),
    insets = useSafeAreaInsets();
  const state = useTagEditor(photoId, imageHash, reviewId);
  const button = (
    label: string,
    onPress: () => void,
    id: string,
    disabled = false,
  ) => (
    <Pressable
      key={id}
      accessibilityRole="button"
      testID={id}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderWidth: 1,
        borderColor: theme.border,
        borderRadius: 9,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text style={{ color: theme.brand }}>{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View
        testID="tag-editor"
        style={{
          flex: 1,
          backgroundColor: theme.background,
          paddingTop: insets.top + 12,
          paddingBottom: insets.bottom + 12,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 18,
            marginBottom: 12,
          }}
        >
          <Text style={{ color: theme.text, fontSize: 21, fontWeight: "700" }}>
            {t("fusion.tags.edit")}
          </Text>
          {button(t("common.close"), onClose, "tag-editor-close")}
        </View>
        <FlatList
          data={state.choices}
          keyExtractor={(tag) => `${tag.id}:${tag.incarnation}`}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: 18, gap: 14 }}
          ListHeaderComponent={
            <View style={{ gap: 14 }}>
              <Text style={{ color: theme.muted }}>
                {t("fusion.tags.help")}
              </Text>
              {!state.online ? (
                <Text style={{ color: theme.muted }}>
                  {t("fusion.tags.offline")}
                </Text>
              ) : null}
              {state.sourceLoading ? (
                <Text style={{ color: theme.muted }}>
                  {t("common.loading")}
                </Text>
              ) : null}
              {state.error ? (
                <Text
                  accessibilityRole="alert"
                  testID="tag-editor-error"
                  style={{ color: theme.text }}
                >
                  {state.error}
                </Text>
              ) : null}
              {state.blocked ? (
                <Text style={{ color: theme.text }}>{state.blocked}</Text>
              ) : null}
              {state.replacing ? (
                <View
                  style={{
                    padding: 12,
                    backgroundColor: theme.card,
                    borderRadius: 8,
                    gap: 8,
                  }}
                >
                  <Text style={{ color: theme.text }}>
                    {t("fusion.tags.replacing")}
                  </Text>
                  <Text style={{ color: theme.muted }}>
                    {t("fusion.tags.computer")}:{" "}
                    {state.base?.tags.map((tag) => tag.name).join("、") ||
                      t("fusion.tags.none")}
                  </Text>
                </View>
              ) : null}
              <Text style={{ color: theme.text, fontWeight: "700" }}>
                {t("fusion.tags.selected")}
              </Text>
              <View
                testID="tag-editor-selected"
                style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
              >
                {state.selected.map((tag, index) => (
                  <Pressable
                    key={
                      "id" in tag
                        ? `${tag.id}:${tag.incarnation}`
                        : `${tag.name}:${index}`
                    }
                    testID={`tag-selected-${index}`}
                    accessibilityRole="button"
                    accessibilityLabel={t("fusion.tags.remove", {
                      name: tag.name,
                    })}
                    onPress={() => state.toggle(tag)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 7,
                      borderWidth: 1,
                      borderColor: theme.border,
                      borderRadius: 15,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                    }}
                  >
                    <Text style={{ color: theme.text }}>{tag.name}</Text>
                    <Icon name="clear" size={17} color={theme.muted} />
                  </Pressable>
                ))}
                {!state.selected.length ? (
                  <Text style={{ color: theme.muted }}>
                    {t("fusion.tags.none")}
                  </Text>
                ) : null}
              </View>
              <TextInput
                testID="tag-editor-search"
                accessibilityLabel={t("fusion.tags.search")}
                value={state.query}
                onChangeText={state.setQuery}
                maxLength={150}
                placeholder={t("fusion.tags.search")}
                placeholderTextColor={theme.muted}
                autoCapitalize="none"
                style={{
                  padding: 12,
                  borderWidth: 1,
                  borderColor: theme.border,
                  borderRadius: 9,
                  color: theme.text,
                }}
              />
              {state.query.trim()
                ? button(
                    t("fusion.tags.byName", { name: state.query.trim() }),
                    state.byName,
                    "tag-editor-by-name",
                    state.selected.some(
                      (tag) => tag.name === state.query.trim(),
                    ),
                  )
                : null}
              <Text style={{ color: theme.muted }}>
                {t("fusion.tags.byNameHelp")}
              </Text>
            </View>
          }
          renderItem={({ item: tag }) => (
            <Pressable
              testID={`tag-choice-${tag.id}`}
              accessibilityRole="checkbox"
              accessibilityState={{
                checked: state.selected.some(
                  (selected) =>
                    "id" in selected &&
                    selected.id === tag.id &&
                    selected.incarnation === tag.incarnation,
                ),
              }}
              onPress={() => state.choose(tag)}
              style={{
                padding: 12,
                flexDirection: "row",
                alignItems: "center",
                gap: 10,
                borderWidth: 1,
                borderColor: theme.border,
                borderRadius: 9,
              }}
            >
              <Icon
                name={
                  state.selected.some(
                    (selected) =>
                      "id" in selected &&
                      selected.id === tag.id &&
                      selected.incarnation === tag.incarnation,
                  )
                    ? "checkboxChecked"
                    : "checkboxBlank"
                }
                size={20}
                color={theme.brand}
              />
              <Text style={{ color: theme.text, flex: 1 }}>
                {tag.name}
                {tag.group_name && tag.group_name !== "Default"
                  ? ` · ${tag.group_name}`
                  : ""}
              </Text>
            </Pressable>
          )}
          ListFooterComponent={
            <View style={{ gap: 14 }}>
              {state.choicesLoading ? (
                <Text style={{ color: theme.muted }}>
                  {t("common.loading")}
                </Text>
              ) : null}
              {state.next !== null
                ? button(
                    t("fusion.tags.more"),
                    () => {
                      void state.more();
                    },
                    "tag-editor-more",
                    state.choicesLoading || !state.online,
                  )
                : null}
              {state.error
                ? button(
                    t("common.retry"),
                    state.refresh,
                    "tag-editor-refresh",
                    !state.online,
                  )
                : null}
            </View>
          }
        />
        <View style={{ paddingHorizontal: 18, paddingTop: 12 }}>
          {button(
            t(
              state.replacing
                ? "fusion.tags.confirmNewRequest"
                : "fusion.tags.save",
            ),
            () => {
              if (state.save()) onClose();
            },
            "tag-editor-save",
            !state.canSave,
          )}
        </View>
      </View>
    </Modal>
  );
}
