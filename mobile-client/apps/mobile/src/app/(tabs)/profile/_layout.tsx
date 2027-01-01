import { Stack } from "expo-router";
import { useAuthStore } from "@/stores/auth";

export const unstable_settings = { initialRouteName: "index" };

// Local settings and backup help are safe without a mirror. Keep database
// consumers behind the same account boundary even on a cold deep link.
export default function ProfileLayout() {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="backup" />
      <Stack.Screen name="settings" />
      <Stack.Protected guard={connected}>
        <Stack.Screen name="sync" />
        <Stack.Screen name="faces" />
        <Stack.Screen name="server" />
      </Stack.Protected>
    </Stack>
  );
}
