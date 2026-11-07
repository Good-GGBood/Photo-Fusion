import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function RecentRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="recent" title={t("fusion.recent")}  />;
}
