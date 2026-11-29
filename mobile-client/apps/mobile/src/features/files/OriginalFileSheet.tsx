import { useCallback, useEffect, useRef, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useRouter } from "expo-router";
import {
  endpoints,
  ApiError,
  type FusionFilePreview,
  type FusionFileRequest,
  type FusionFileSource,
  type FusionFileFolderListing,
} from "@librephotos/api-client";
import { useDb, useReactiveQuery } from "@/db/provider";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import {
  fileSource,
  fileFolders,
  rememberFileSource,
  rememberFileFolders,
  newFileOperationId,
  queueFileOperation,
  pendingFileOperation,
  fileJobs,
} from "@/mutations/files";
import { useTheme } from "@/theme";
import { notifyOutboxWrite } from "@/sync/triggers";
import { useAuthStore } from "@/stores/auth";
import { useOnlineStatus } from "@/hooks/use-online-status";

/** Mounted only on demand, so no file requests compete with first-frame photo decoding. */
export function OriginalFileSheet({
  photoId,
  imageHash,
  onClose,
}: {
  photoId: string;
  imageHash: string;
  onClose: () => void;
}) {
  const { t } = useTranslation(),
    theme = useTheme(),
    db = useDb(),
    router = useRouter();
  const online = useOnlineStatus();
  const [scope] = useState(currentFileScope);
  const [source, setSource] = useState<FusionFileSource | null>(() =>
    scope ? fileSource(db, scope, photoId) : null,
  );
  const [listing, setListing] = useState<FusionFileFolderListing | null>(null);
  const [trail, setTrail] = useState<{ path: string; name: string }[]>([]);
  const [mode, setMode] = useState<"home" | "rename" | "folders" | "confirm">(
    "home",
  );
  const [name, setName] = useState("");
  const [onConflict, setOnConflict] = useState<"rename" | "skip">("rename");
  const [plan, setPlan] = useState<{
    request: FusionFileRequest;
    preview: FusionFilePreview | null;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const pending = useReactiveQuery(
    (d) => pendingFileOperation(d, photoId),
    [photoId],
    ["outbox"],
  );
  const receipts = useReactiveQuery(
    (d) =>
      scope
        ? fileJobs(d, scope)
            .map((j) => `${j.id}:${j.state}`)
            .join("|")
        : "",
    [scope?.apiRoot, scope?.ownerId],
    ["app_meta"],
  );
  const path = trail.at(-1)?.path ?? null;
  const pendingId = pending?.id;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abort.current?.abort();
    };
  }, []);
  const message = useCallback(
    (err: unknown) => {
      const text =
        err instanceof ApiError
          ? (err.serverMessage ?? "fusion.files.requestFailed")
          : err instanceof Error
            ? err.message
            : "fusion.files.requestFailed";
      return t(text, { defaultValue: text });
    },
    [t],
  );
  // A fresh source is mandatory for online work. Offline work may use only a
  // snapshot the phone has actually read; server preconditions still decide.
  useEffect(() => {
    if (!scope || !online || pendingId !== undefined) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    void endpoints
      .fetchFusionFileSource(
        fusionFileClient(scope),
        photoId,
        controller.signal,
      )
      .then((s) => {
        if (controller.signal.aborted) return;
        rememberFileSource(db, scope, s);
        setSource(s);
        setError("");
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [db, scope, photoId, online, message, pendingId, receipts]);
  useEffect(() => {
    if (mode !== "folders" || !scope) return;
    const cached = fileFolders(db, scope, photoId, path);
    setListing(cached);
    if (!online) {
      setBusy(false);
      if (!cached) setError(t("fusion.files.refreshFolders"));
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    void endpoints
      .fetchFusionFileFolders(
        fusionFileClient(scope),
        photoId,
        path,
        controller.signal,
      )
      .then((folders) => {
        if (controller.signal.aborted) return;
        rememberFileFolders(db, scope, photoId, folders);
        setListing(folders);
        setError("");
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [db, scope, mode, photoId, path, online, message, t]);
  async function prepare(request: FusionFileRequest) {
    if (!scope) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    const signal = controller.signal;
    setBusy(true);
    setError("");
    try {
      const preview = online
        ? await endpoints.previewFusionFile(
            fusionFileClient(scope),
            request,
            signal,
          )
        : null;
      if (!signal.aborted) {
        setPlan({ request, preview });
        setMode("confirm");
      }
    } catch (err) {
      if (!signal.aborted) setError(message(err));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function request(operation: "rename" | "move" | "delete") {
    if (!source) return;
    const base = {
      operation_id: newFileOperationId(db),
      photo_id: photoId,
      base: source.position,
    };
    if (operation === "rename")
      void prepare({ ...base, operation, name: name.trim() });
    else if (operation === "move" && path)
      void prepare({
        ...base,
        operation,
        target_folder: path,
        on_conflict: onConflict,
      });
    else if (operation === "delete")
      void prepare({ ...base, operation, permanent: true });
  }
  function submit() {
    if (!plan || !scope || !mounted.current) return;
    try {
      queueFileOperation(db, scope, imageHash, plan.request);
      notifyOutboxWrite({
        db,
        getUserId: () => useAuthStore.getState().userId,
      });
      setMode("home");
      setPlan(null);
      setError("");
    } catch (err) {
      setError(message(err));
    }
  }

  return (
    <Modal visible animationType="slide" onRequestClose={onClose} transparent>
      <View
        style={{
          flex: 1,
          justifyContent: "flex-end",
          backgroundColor: "rgba(0,0,0,0.5)",
        }}
      >
        <View
          testID="original-file-sheet"
          style={{
            maxHeight: "88%",
            backgroundColor: theme.background,
            borderTopLeftRadius: 18,
            borderTopRightRadius: 18,
            padding: 20,
            paddingBottom: 32,
            gap: 12,
          }}
        >
          <View
            style={{ flexDirection: "row", justifyContent: "space-between" }}
          >
            <Text
              style={{ color: theme.text, fontSize: 18, fontWeight: "700" }}
            >
              {t("fusion.files.title")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("common.close")}
              onPress={onClose}
            >
              <Text style={{ color: theme.brand }}>{t("common.close")}</Text>
            </Pressable>
          </View>
          <ScrollView
            contentContainerStyle={{ gap: 12 }}
            keyboardShouldPersistTaps="handled"
          >
            <Text style={{ color: theme.muted }}>{t("fusion.files.help")}</Text>
            {!online ? (
              <Text style={{ color: theme.muted }}>
                {t("fusion.files.offline")}
              </Text>
            ) : null}
            {error ? (
              <Text accessibilityRole="alert" style={{ color: theme.text }}>
                {error}
              </Text>
            ) : null}
            {busy ? (
              <Text style={{ color: theme.muted }}>{t("common.loading")}</Text>
            ) : null}
            {pending ? (
              <>
                <Text
                  testID="original-file-pending"
                  style={{ color: theme.text }}
                >
                  {t("fusion.files.pending")}
                </Text>
                {
                  <FileActionButton
                    key={"original-file-tasks"}
                    label={t("fusion.files.tasks")}
                    onPress={() => {
                      onClose();
                      router.push("/(tabs)/profile/sync");
                    }}
                    testID={"original-file-tasks"}
                    disabled={busy}
                  />
                }
              </>
            ) : mode === "home" ? (
              <>
                <Text testID="original-file-name" style={{ color: theme.text }}>
                  {source?.position.name ?? t("fusion.files.refreshSource")}
                </Text>
                {
                  <FileActionButton
                    key={"original-file-rename"}
                    label={t("fusion.files.rename")}
                    onPress={() => {
                      setName(source?.position.name ?? "");
                      setMode("rename");
                    }}
                    testID={"original-file-rename"}
                    disabled={busy || !source}
                  />
                }
                {
                  <FileActionButton
                    key={"original-file-move"}
                    label={t("fusion.files.move")}
                    onPress={() => {
                      setTrail([]);
                      setMode("folders");
                    }}
                    testID={"original-file-move"}
                    disabled={busy || !source}
                  />
                }
                {source?.position.trashed ? (
                  <FileActionButton
                    key={"original-file-delete"}
                    label={t("fusion.files.delete")}
                    onPress={() => request("delete")}
                    testID={"original-file-delete"}
                    disabled={busy}
                  />
                ) : (
                  <Text style={{ color: theme.muted }}>
                    {t("fusion.files.trashFirst")}
                  </Text>
                )}
              </>
            ) : mode === "rename" ? (
              <>
                <TextInput
                  testID="original-file-name-input"
                  accessibilityLabel={t("fusion.files.newName")}
                  value={name}
                  onChangeText={setName}
                  autoCapitalize="none"
                  style={{
                    color: theme.text,
                    padding: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.border,
                  }}
                />
                {
                  <FileActionButton
                    key={"original-file-preview"}
                    label={t("fusion.files.preview")}
                    onPress={() => request("rename")}
                    testID={"original-file-preview"}
                    disabled={busy || !name.trim()}
                  />
                }
              </>
            ) : mode === "folders" ? (
              <>
                <Text style={{ color: theme.text }}>
                  {[t("fusion.files.roots"), ...trail.map((f) => f.name)].join(
                    " / ",
                  )}
                </Text>
                {trail.length ? (
                  <FileActionButton
                    key={"original-folder-parent"}
                    label={t("fusion.files.parent")}
                    onPress={() => setTrail(trail.slice(0, -1))}
                    testID={"original-folder-parent"}
                    disabled={busy}
                  />
                ) : null}
                {listing?.folders.map((folder) => (
                  <FileActionButton
                    key={`original-folder-${folder.path}`}
                    label={folder.name}
                    onPress={() => setTrail([...trail, folder])}
                    testID={`original-folder-${folder.path}`}
                    disabled={busy}
                  />
                ))}
                {listing?.truncated ? (
                  <Text style={{ color: theme.muted }}>
                    {t("fusion.files.truncated")}
                  </Text>
                ) : null}
                <Text style={{ color: theme.muted }}>
                  {t("fusion.files.collision")}
                </Text>
                {
                  <FileActionButton
                    key={"original-folder-collision"}
                    label={t(
                      onConflict === "rename"
                        ? "fusion.files.collisionRename"
                        : "fusion.files.collisionSkip",
                    )}
                    onPress={() =>
                      setOnConflict(onConflict === "rename" ? "skip" : "rename")
                    }
                    testID={"original-folder-collision"}
                    disabled={busy}
                  />
                }
                {
                  <FileActionButton
                    key={"original-folder-select"}
                    label={t("fusion.files.useFolder")}
                    onPress={() => request("move")}
                    testID={"original-folder-select"}
                    disabled={busy || !path || !listing}
                  />
                }
              </>
            ) : plan ? (
              <>
                <Text
                  testID="original-file-confirmation"
                  style={{ color: theme.text, fontWeight: "600" }}
                >
                  {plan.request.operation === "delete"
                    ? t("fusion.files.deleteConfirm")
                    : t("fusion.files.confirm")}
                </Text>
                <Text style={{ color: theme.text }}>
                  {source?.position.name} →{" "}
                  {plan.request.operation === "rename"
                    ? plan.request.name
                    : plan.request.operation === "move"
                      ? trail.map((f) => f.name).join(" / ")
                      : t("fusion.files.delete")}
                </Text>
                {plan.preview ? (
                  <Text style={{ color: theme.muted }}>
                    {plan.preview.skipped
                      ? t("fusion.files.willSkip")
                      : plan.preview.unchanged
                        ? t("fusion.files.unchanged")
                        : t("fusion.files.resources", {
                            count: plan.preview.resources,
                          })}
                    {plan.preview.position
                      ? ` · ${plan.preview.position.name}`
                      : ""}
                  </Text>
                ) : (
                  <Text style={{ color: theme.muted }}>
                    {t("fusion.files.offlineConfirm")}
                  </Text>
                )}
                {
                  <FileActionButton
                    key={"original-file-submit"}
                    label={t(
                      plan.request.operation === "delete"
                        ? "fusion.files.delete"
                        : "fusion.files.submit",
                    )}
                    onPress={submit}
                    testID={"original-file-submit"}
                    disabled={busy}
                  />
                }
              </>
            ) : null}
            {!pending && mode !== "home" ? (
              <FileActionButton
                key={"original-file-back"}
                label={t("common.cancel")}
                onPress={() => {
                  setMode("home");
                  setPlan(null);
                  setError("");
                }}
                testID={"original-file-back"}
                disabled={busy}
              />
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function FileActionButton({
  label,
  onPress,
  testID,
  disabled,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      style={{
        padding: 13,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.border,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <Text style={{ color: theme.brand }}>{label}</Text>
    </Pressable>
  );
}
