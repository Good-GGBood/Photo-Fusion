import { TabStack } from "@/features/local/LibraryTab";

/** Profile tab stack: the hub (index) plus the Sync status screen. */
export default function ProfileLayout() {
  return <TabStack page="profile" />;
}
