import { Pressable, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { FusionTagSelection } from "@librephotos/api-client";
import { Section, Note } from "@/features/viewer/InfoPrimitives";
import { useTheme } from "@/theme";

export type PhotoTagsSectionProps = {
  tags: FusionTagSelection[] | null;
  loading: boolean;
  pending: boolean;
  error: string;
  canEdit: boolean;
  needsReview: boolean;
  onEdit: () => void;
  onReview: () => void;
  onOpenTag: (id: number) => void;
};
export function PhotoTagsSection(props: PhotoTagsSectionProps) {
  const { t } = useTranslation(),
    theme = useTheme();
  return (
    <Section
      title={t("fusion.tags.title")}
      icon="tags"
      testID="viewer-tags-section"
      action={
        <Pressable
          testID="viewer-tags-edit"
          accessibilityRole="button"
          disabled={!props.canEdit && !props.pending}
          onPress={
            props.pending && !props.canEdit ? props.onReview : props.onEdit
          }
          style={{
            padding: 8,
            opacity: !props.canEdit && !props.pending ? 0.4 : 1,
          }}
        >
          <Text style={{ color: theme.brand }}>
            {t(
              props.pending && !props.canEdit
                ? "fusion.tags.review"
                : "fusion.tags.edit",
            )}
          </Text>
        </Pressable>
      }
    >
      {props.loading ? <Note text={t("common.loading")} /> : null}
      {props.error ? <Note text={props.error} /> : null}
      {props.pending ? (
        <Note
          text={t(
            props.needsReview
              ? "fusion.tags.reviewNeeded"
              : "fusion.tags.pending",
          )}
        />
      ) : null}
      {props.tags === null ? (
        <Note text={t("fusion.tags.notRead")} />
      ) : props.tags.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {props.tags.map((tag, index) => (
            <Pressable
              key={
                "id" in tag
                  ? `${tag.id}:${tag.incarnation}`
                  : `${tag.name}:${index}`
              }
              accessibilityRole="button"
              disabled={!("id" in tag) || props.pending}
              onPress={() => {
                if ("id" in tag) props.onOpenTag(tag.id);
              }}
              style={{
                borderColor: theme.border,
                borderWidth: 1,
                borderRadius: 14,
                paddingVertical: 6,
                paddingHorizontal: 10,
              }}
            >
              <Text style={{ color: theme.text }}>{tag.name}</Text>
            </Pressable>
          ))}
        </View>
      ) : (
        <Note text={t("fusion.tags.none")} />
      )}
    </Section>
  );
}
