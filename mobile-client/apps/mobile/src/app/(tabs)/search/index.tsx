import { LibraryTab } from "@/features/local/LibraryTab";
import { SearchScreen } from "@/features/search/SearchScreen";

export default function SearchRoute() {
  return <LibraryTab page="search">{onPhone => <SearchScreen onPhone={onPhone} />}</LibraryTab>;
}
