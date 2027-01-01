import { Redirect } from "expo-router";

/** Keep previously shared /backup links working without adding a fifth tab. */
export default function LegacyBackup() {
  return <Redirect href="/profile/backup" />;
}
