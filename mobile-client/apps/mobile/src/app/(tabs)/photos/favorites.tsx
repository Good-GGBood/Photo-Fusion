import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function FavoritesRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="favorites" title={t("stats.favorites")}  />;
}
