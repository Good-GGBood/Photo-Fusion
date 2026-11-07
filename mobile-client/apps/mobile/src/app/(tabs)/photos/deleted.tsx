import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function DeletedRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="deleted" title={t("selection.trash")}  />;
}
