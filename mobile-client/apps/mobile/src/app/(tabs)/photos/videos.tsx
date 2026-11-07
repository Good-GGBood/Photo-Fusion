import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function VideosRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="videos" title={t("stats.videos")}  />;
}
