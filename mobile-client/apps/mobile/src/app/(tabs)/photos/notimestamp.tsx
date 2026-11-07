import { useTranslation } from "react-i18next";
import { FilterScreen } from "@/features/photos/FilterScreen";

export default function NotimestampRoute() {
  const { t } = useTranslation();
  return <FilterScreen filter="notimestamp" title={t("fusion.undated")}  />;
}
