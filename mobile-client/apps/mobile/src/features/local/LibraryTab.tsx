import type { ReactNode } from "react";
import { Stack } from "expo-router";
import { useAuthStore } from "@/stores/auth";
import { LocalGallery, type Page } from "./LocalGallery";
import { useSource } from "./SourceSwitch";
export { SourceProvider } from "./SourceSwitch";

// Never mount a DB consumer (even via a deep link) without the account gate.
export function TabStack({ page }: { page: Page }) {
  const connected = useAuthStore(s => s.status === "authenticated" && s.userId !== null);
  return connected ? <Stack screenOptions={{ headerShown: false }} /> : <LocalGallery page={page} />;
}

export function LibraryTab({ page, children }: { page: "photos" | "albums" | "search"; children: ReactNode | ((searchPhone: (term: string) => void) => ReactNode) }) {
  const source = useSource();
  if (!source || (source.scope === "phone" && page !== "photos")) {
    return <LocalGallery key={page === "search" ? source?.similar ?? source?.term : undefined} page={page} initialSearch={page === "search" ? source?.term : undefined} />;
  }
  return typeof children === "function" ? children(term => source.choose("phone", term)) : children;
}
