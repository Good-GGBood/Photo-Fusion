import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function HiddenRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="hidden" title={t("fusion.hidden")}  />;
}
