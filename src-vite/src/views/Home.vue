<template>
  
  <div data-pf-shell class="w-screen h-screen flex flex-col overflow-hidden select-none bg-base-300 text-base-content/70">
    <transition name="fade">
      <div
        v-if="isSwitchingLibrary"
        class="absolute inset-0 z-60 bg-base-300/60 backdrop-blur-sm flex items-center justify-center"
      >
        <span class="loading loading-spinner loading-lg text-primary"></span>
      </div>
    </transition>

    <!-- Title Bar -->
    <TitleBar v-if="showDesktopTitleBar" :titlebar="desktopTitle" viewName="Home" :icon="iconLogo"/>

    <!-- Main Content -->
    <div class="flex-1 flex overflow-hidden">

      <!-- left pane -->
      <div
        v-if="!uiStore.isFullScreen"
        ref="leftPanelRootRef" data-pf-sidebar
        tabindex="-1"
        :class="[
          'relative flex my-1 ml-1 z-10 select-none outline-none',
          !leftPanelLayoutExpanded && isMac ? 'mt-12 mb-8': '',
        ]"
        :style="{ width: leftPanelLayoutExpanded ? leftPanelWidth : '4rem' }"
        data-tauri-drag-region
        @focus="uiStore.setActivePane('left-sidebar')"
      >
          <div
            class="absolute inset-y-0 left-0 bg-base-200 rounded-box"
            :class="isDraggingSplitter ? '' : 'transition-[width] duration-200 ease-in-out'"
            :style="{ width: leftPanelVisualExpanded ? leftPanelWidth : '4rem' }"
          ></div>

          <!-- side bar -->
          <div 
            data-pf-rail class="fixed top-14 min-w-16 bottom-10 z-10 flex flex-col items-center space-y-1"
            data-tauri-drag-region
          >
            <div v-for="item in visibleButtons" :key="item.index" @contextmenu="openLibraryMenu(item.index, $event)">
              <TButton
                :buttonSize="'large'"
                :icon="item.icon"
                text=""
                :tooltip="(item as any).tooltip || item.text"
                tooltipPlacement="right"
                :selected="config.main.sidebarIndex === item.index || (item.index === SIDEBAR.ALBUM && config.main.sidebarIndex === SIDEBAR.LIBRARY) || (item.index === SIDEBAR.TAG && config.main.sidebarIndex === SIDEBAR.SMART_ALBUM)"
                :disabled="item.disabled"
                @click="clickSidebar(item.index)"
              />
            </div>
            <ContextMenu ref="libraryContextMenu" :menuItems="libraryMenuItems">
              <template #trigger><span class="hidden"></span></template>
            </ContextMenu>

            <div class="flex-1"></div>

            <button data-pf-vault type="button" class="text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="打开独立加密的私密相册" @click="openVault">私密相册</button>
            <button class="text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="搜索磁盘中的照片文件夹" :disabled="databaseCorrupted !== false" @click="openDiscovery()">搜索磁盘</button>
            <button class="text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="自动搜索微信和 QQ 图片" :disabled="databaseCorrupted !== false" @click="openDiscovery(true)">聊天图片</button>
            <button class="text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="iPhone 与安卓 USB 原片导入" :disabled="databaseCorrupted !== false" @click="openUsb">手机导入</button>
            <button class="text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="时间线、人脸、搜索、地图、相册与手机" :disabled="databaseCorrupted !== false" @click="openFusion('cloud')">智能图库</button>
            <button class="mb-2 text-xs text-primary cursor-pointer rounded-lg px-2 py-2 hover:bg-base-100" title="整理中心：标签、字段、事件相册与手机连接" :disabled="databaseCorrupted !== false" @click="openFusion">整理中心</button>

            <TButton 
              class="mt-auto"
              :class="showDebugBadge ? 'text-warning': ''"
              :buttonSize="'large'" 
              :icon="IconSettings" 
              text=""
              :tooltip="$t('sidebar.settings')"
              tooltipPlacement="right"
              @click="clickSettings"
            />
          </div>

          <!-- Optional update status; the library-name selector was removed. -->
          <div
            v-if="(leftPanelMounted || databaseCorrupted) && hasUpdateStatus"
            class="absolute top-0 left-[68px] right-0 z-10 h-10 flex items-center"
            data-tauri-drag-region
          >
            <div class="flex-1"></div>
            <button
              v-if="updateAvailable || isInstallingUpdate || isUpdateReadyToRestart || isReleaseNoteVisible"
              class="badge badge-sm border-0 px-2 py-2 font-medium transition-colors shrink-0"
              :class="isUpdateActionEnabled ? 'badge-primary cursor-pointer' : 'badge-neutral/60 cursor-default'"
              :disabled="isInstallingUpdate"
              :title="updateButtonTooltip"
              @click="handleUpdateAction"
            >
              <span v-if="isInstallingUpdate" class="loading loading-spinner loading-xs"></span>
              <span>{{ updateButtonText }}</span>
            </button>
          </div>

          <!-- panel-->
          <div
            v-if="!isPhotosView && (leftPanelMounted || libraryEmpty)"
            class="absolute inset-y-0 left-16 px-1 border-l border-base-content/5 flex flex-col overflow-hidden transition-[transform,opacity] duration-200 ease-in-out"
            :class="[leftPanelVisualExpanded ? 'translate-x-0 opacity-100' : '-translate-x-full opacity-0 pointer-events-none', hasUpdateStatus ? 'pt-10' : 'pt-1']"
            :style="{ width: `calc(${Number(config.leftPanel.width || 260) / 16}rem - 4rem)` }"
          >

            <!-- Component panel (flex-1 to fill remaining space) -->
            <div
              class="min-h-0 flex-1 overflow-hidden"
              :class="libConfig.activePane === 'collection' ? 'sidebar-pane-inactive' : ''"
              @mousedown.capture="activateMainPanel"
            >
              <component v-if="databaseCorrupted === false" ref="panelRef" 
                :key="libraryVersion"
                :is="activeSidebarButton.component"
                :titlebar="activeSidebarButton.text"
                v-bind="activeSidebarButton.props || {}"
              />
            </div>
            <div
              v-if="databaseCorrupted === false && showBottomCollectionTray && config.collectionTray.expanded"
              class="h-1 -mx-1 shrink-0 cursor-row-resize splitter-indicator splitter-horizontal"
              :class="{ 'splitter-dragging': isDraggingCollectionSplitter }"
              @mousedown="startDraggingCollectionSplitter"
            ></div>
            <div v-if="!config.collectionTray.expanded" data-pf-sidebar-art aria-hidden="true"></div>
            <CollectionTray
              v-if="databaseCorrupted === false && showBottomCollectionTray"
              :class="[
                'overflow-hidden -mx-1',
                isDraggingCollectionSplitter ? '' : 'transition-[height] duration-200 ease-out',
                config.collectionTray.expanded ? '' : 'h-10',
              ]"
              :style="collectionTrayStyle"
              :expanded="config.collectionTray.expanded"
              @toggle-expanded="toggleCollectionTray"
            />
          </div>
        </div>
      
      <!-- splitter -->
      <div v-if="!uiStore.isFullScreen"
        class="w-1 shrink-0"
        :class="{
          'cursor-col-resize splitter-indicator splitter-vertical': leftPanelLayoutExpanded,
          'splitter-dragging': leftPanelLayoutExpanded && isDraggingSplitter,
        }" 
        @mousedown="startDraggingSplitter"
        @mouseup="stopDraggingSplitter"
      ></div>
       
      <!-- content area -->
      <div 
        :class="[
          'flex-1 flex relative',
          showDesktopTitleBar ? 'rounded-tl-box' : '',
        ]"
      >
        <div v-if="databaseCorrupted" class="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center" role="alert">
          <h2 class="text-lg font-medium">{{ $t('library.database_corrupted') }}</h2>
          <p class="text-sm text-base-content/60">{{ $t('library.database_corrupted_hint') }}</p>
        </div>
        <div v-else-if="databaseCorrupted === false" v-show="!useCloudSearch" class="flex flex-1 min-w-0 min-h-0" data-local-gallery-content><Content ref="contentRef" :key="libraryVersion" :titlebar="activeSidebarButton.text" :libraryEmpty="libraryEmpty" @startup-ready="finishStartup"/></div>
        <NativeCloudGallery v-if="databaseCorrupted === false && useCloudSearch" :key="'cloud-search-'+libraryVersion" embedded :query="libConfig.search.searchText" @settings="openFusion('connect')" @count="updateCloudSearchCount" />
      </div>
    </div>

    <!-- logo -->
    <div class="fixed bottom-2 left-6 text-[12px] text-base-content/30">
      <span>{{ appName }}</span>
    </div>

    <!-- Manage Libraries Dialog -->
    <PrivateVault v-if="vaultOpen" @close="closeVault" />
    <DiskDiscovery v-if="discoveryLibrary" :open-chat="discoveryChat" :library-id="discoveryLibrary" @close="closeDiscovery" @imported="onDiscoveryImported" />
    <UsbImport v-if="usbLibrary" :library-id="usbLibrary" @close="closeUsb" @network="openFusion('connect')" />
    <div v-if="usbNotice && !usbLibrary" class="fixed bottom-5 right-5 z-[1050] max-w-md rounded-box bg-base-100 border border-primary/30 p-4 text-sm shadow-lg" role="status"><span>{{ usbNotice }}</span><button class="ml-3 text-primary cursor-pointer" @click="openUsb">查看导入</button><button class="ml-3 cursor-pointer" aria-label="关闭导入提示" @click="usbNotice=''">×</button></div>
    <div v-if="fusionAdapter" ref="fusionDialog" tabindex="-1" class="fixed inset-x-0 bottom-0 z-[1000]" :class="showDesktopTitleBar ? 'top-10' : 'top-0'" role="dialog" aria-modal="true" aria-label="整理中心" @keydown.escape.stop="closeFusion" @keydown.tab="trapFusionFocus">
      <FusionWorkspace :adapter="fusionAdapter" @imported="onDiscoveryImported" :initial-selection="fusionSelection" :initial-tab="fusionInitialTab" @close="closeFusion" @usb-import="openUsb" />
    </div>
    <ManageLibraries
      v-if="showManageLibraries"
      @ok="onManageLibrariesOk"
      @updated="onManageLibrariesUpdated"
      @cancel="showManageLibraries = false"
    />
  </div>

</template>

<script setup lang="ts">
import desktopPackage from '../../../src-tauri/tauri.conf.json';
const desktopTitle = `Photo Fusion ${desktopPackage.version}`;
import { defineAsyncComponent, ref, shallowRef, computed, onBeforeUnmount, onMounted, watch, nextTick } from 'vue';
import { createFusionAdapter } from '@/fusion/adapter';
const FusionWorkspace = defineAsyncComponent(() => import('@/fusion/FusionWorkspace.vue'));
const PrivateVault = defineAsyncComponent(() => import('@/fusion/PrivateVault.vue'));
const DiskDiscovery = defineAsyncComponent(() => import('@/fusion/DiskDiscovery.vue'));
const UsbImport = defineAsyncComponent(() => import('@/fusion/UsbImport.vue'));
const NativeCloudGallery = defineAsyncComponent(() => import('@/fusion/cloud/NativeCloudGallery.vue'));
import { useI18n } from 'vue-i18n';
import { emit, listen } from '@tauri-apps/api/event';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getName } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { config, libConfig } from '@/common/config';
const useCloudSearch=computed(()=>config.main.sidebarIndex===SIDEBAR.SEARCH && config.settings.imageSearch.engine==='librephotos' && libConfig.activePane!=='collection');
function updateCloudSearchCount(result:any){
  const history=libConfig.search.searchHistory as any[];
  const index=history.findIndex(item=>(typeof item==='string'?item:item.text)===result.query);
  if(index>=0)history[index]={text:result.query,count:result.count};
}
import { usePageViewPreferences } from '@/common/pageViews';
import { usePageViewStore } from '@/stores/pageViewStore';
import { useAppUpdater } from '@/common/updater';
import { useUIStore } from '@/stores/uiStore';
import { isWin, isMac, isLinux, SCALE_VALUES } from '@/common/utils';
import { matchesShortcut, ShortcutPlatform } from '@/common/shortcuts';
import { SIDEBAR, SETTINGS_TAB, SETTINGS_BASE_WIDTH, SETTINGS_BASE_HEIGHT, PANEL_ANIMATION_MS } from '@/common/constants';
import { getAppConfig, switchLibrary, cancelIndexing, cancelFaceIndex } from '@/common/api';

// vue components
import LibrarySidebar from '@/components/LibrarySidebar.vue';
const OrganizeSidebar = defineAsyncComponent(() => import('@/components/OrganizeSidebar.vue'));
const ImageSearch = defineAsyncComponent(() => import('@/components/ImageSearch.vue'));
const Calendar = defineAsyncComponent(() => import('@/components/Calendar.vue'));
const Location = defineAsyncComponent(() => import('@/components/Location.vue'));
const Person = defineAsyncComponent(() => import('@/components/Person.vue'));
const Camera = defineAsyncComponent(() => import('@/components/Camera.vue'));

import TitleBar from '@/components/TitleBar.vue';
import TButton from '@/components/TButton.vue';
import Content from '@/components/Content.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import CollectionTray from '@/components/CollectionTray.vue';
const ManageLibraries = defineAsyncComponent(() => import('@/components/ManageLibraries.vue'));
import iconLogo from '@/assets/images/icon.png';

import {
  IconTag,
  IconLocation,
  IconPerson,
  IconCamera,
  IconSearch,
  IconSettings,
  IconDot,
  IconPhotoAll,
  IconArrowDown,
  IconCalendarDay,
  IconFolders,
  IconFolderCog
} from '@/common/icons';

const isSwitchingLibrary = ref(false);
const libraryVersion = ref(0);
const libraryEmpty = ref(false);
// Mount library components only after the startup corruption check has completed.
const databaseCorrupted = ref<boolean | null>(null);

const checkLibraryEmpty = async () => {
  // Guard the corruption probe so this function never rejects: it is called fire-and-forget from
  // onMounted / the albums-refreshed listener, and awaited before the switching lock is released
  // and before emit('library-switched'). An unhandled rejection there would stick the overlay or
  // skip the switch notification. On IPC failure, keep the previous (non-corrupt) behaviour.
  try {
    databaseCorrupted.value = await invoke<boolean>('is_database_corrupted');
  } catch {
    databaseCorrupted.value = false;
  }
  if (databaseCorrupted.value) {
    libraryEmpty.value = false;
    // Note: do NOT force showPanel here — it writes the persisted config.leftPanel.show and would
    // leave the panel expanded after switching back to a healthy library. The library menu is kept
    // reachable while corrupt via `v-if="leftPanelMounted || databaseCorrupted"` in the template.
    return;
  }
  try {
    const albums = await invoke<any[]>('get_all_albums', { refreshAccessibility: false });
    libraryEmpty.value = (albums?.length ?? 0) === 0;
    if (libraryEmpty.value) {
      config.main.sidebarIndex = SIDEBAR.ALBUM;
    }
  } catch {
    libraryEmpty.value = false;
  }
};

/// i18n
const { locale, messages } = useI18n();
const localeMsg = computed(() => messages.value[locale.value] as any);

const uiStore = useUIStore();
usePageViewPreferences(config, libConfig, usePageViewStore());
const fusionAdapter = shallowRef<ReturnType<typeof createFusionAdapter> | null>(null);
const fusionDialog = ref<HTMLElement | null>(null);
const fusionSelection = ref<number[]>([]);
const vaultOpen = ref(false);
function openVault() {
  if (vaultOpen.value) return;
  closeFusion(); closeUsb(); closeDiscovery();
  vaultOpen.value = true;
  uiStore.pushInputHandler('MessageBox');
}
function closeVault() {
  vaultOpen.value = false;
  uiStore.removeInputHandler('MessageBox');
  void contentRef.value?.focusContent?.();
}
const discoveryLibrary = ref('');
const discoveryChat = ref(false);
const usbLibrary = ref('');
const usbNotice = ref('');
const fusionInitialTab = ref('organize');
let unlistenUsbImported: (() => void) | null = null;
let unlistenUsbFinished: (() => void) | null = null;
let unlistenCloudImported: (() => void) | null = null;
let cloudPollCounter = 0;
function openUsb() {
  if (!libConfig._libraryId || usbLibrary.value || databaseCorrupted.value !== false) return;
  closeDiscovery(); closeFusion(); usbNotice.value='';
  usbLibrary.value=libConfig._libraryId; uiStore.pushInputHandler('MessageBox');
}
function closeUsb() {
  if (!usbLibrary.value) return;
  usbLibrary.value=''; uiStore.removeInputHandler('MessageBox');
  void contentRef.value?.focusContent?.();
}
function openDiscovery(chat = false) {
  if (!libConfig._libraryId || discoveryLibrary.value || databaseCorrupted.value !== false) return;
  closeFusion(); closeUsb();
  discoveryChat.value = chat;
  discoveryLibrary.value = libConfig._libraryId;
  uiStore.pushInputHandler('MessageBox');
}
function closeDiscovery() {
  if (!discoveryLibrary.value) return;
  discoveryLibrary.value = '';
  uiStore.removeInputHandler('MessageBox');
  void contentRef.value?.focusContent?.();
}
let mobileImportTimer: ReturnType<typeof setInterval> | null = null;
let mobileImportPolling = false;
const mobileCatalogStamps = new Map<string, string>();
async function pollMobileInbox() {
  if (!libConfig._libraryId || mobileImportPolling) return;
  mobileImportPolling = true;
  try {
    const pending: { libraryId: string; albumIds: number[]; jobId: string }[] = await invoke('mobile_pending', { libraryId: libConfig._libraryId });
    for (const job of pending) {
      await onDiscoveryImported(job);
      await invoke('mobile_ack', { libraryId: job.libraryId, jobId: job.jobId });
    }
    if (++cloudPollCounter % 5 === 0) {
      try {
        const libraryId = libConfig._libraryId;
        const update: { changed?: number | string } | null = await invoke('cloud_catalog_poll', { libraryId });
        if (libraryId === libConfig._libraryId && update?.changed && mobileCatalogStamps.get(libraryId) !== String(update.changed)) {
          mobileCatalogStamps.set(libraryId, String(update.changed));
          await emit('albums-refreshed', { libraryId, reloadCatalog: true, refreshCounts: true });
          await emit('library-total-refreshed', { libraryId, source: 'phone' });
        }
      } catch { /* Offline service resumes on the next poll. */ }
    }
  } catch (error) { console.warn('手机投递入库待重试', error); }
  finally { mobileImportPolling = false; }
}
onBeforeUnmount(() => { if (mobileImportTimer) clearInterval(mobileImportTimer); });
async function onDiscoveryImported(result: { libraryId: string; albumIds: number[] }) {
  if (result.libraryId !== libConfig._libraryId) return;
  config.leftPanel.show = true;
  config.main.sidebarIndex = SIDEBAR.ALBUM;
  const keepPaused = Number(libConfig.index.status) === 2 && libConfig.index.albumQueue.length > 0;
  for (const id of result.albumIds) {
    if (!(libConfig.index.albumQueue as number[]).includes(id)) libConfig.index.albumQueue.push(id);
  }
  if (result.albumIds.length && !keepPaused && Number(libConfig.index.status) !== 1) libConfig.index.status = 1;
  await emit('albums-refreshed');
  await emit('library-total-refreshed');
}
function openFusion(initialTab: unknown = 'organize') {
  if (!libConfig._libraryId || fusionAdapter.value) return;
  closeUsb(); closeDiscovery();
  fusionInitialTab.value = initialTab === 'cloud' ? 'cloud' : initialTab === 'connect' ? 'connect' : 'organize';
  fusionSelection.value = contentRef.value?.getFusionSelection?.() || [];
  fusionAdapter.value = createFusionAdapter(libConfig._libraryId);
  uiStore.pushInputHandler('MessageBox');
  void nextTick(() => fusionDialog.value?.focus());
}
function trapFusionFocus(event: KeyboardEvent) {
  const controls = fusionDialog.value?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]');
  if (!controls?.length) { event.preventDefault(); return; }
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && (document.activeElement === first || document.activeElement === fusionDialog.value)) {
    event.preventDefault(); last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault(); first.focus();
  }
}
function closeFusion() {
  if (!fusionAdapter.value) return;
  fusionAdapter.value?.dispose();
  fusionAdapter.value = null;
  uiStore.removeInputHandler('MessageBox');
  void contentRef.value?.focusContent?.();
}
onBeforeUnmount(closeFusion);
onBeforeUnmount(closeDiscovery);
onBeforeUnmount(closeUsb);
watch(() => libConfig._libraryId, closeFusion);
watch(() => libConfig._libraryId, closeDiscovery);

// Panel component ref
const panelRef = ref<any>(null);
const contentRef = ref<any>(null);
const leftPanelRootRef = ref<HTMLElement | null>(null);
const isPhotosView = computed(() => config.main.sidebarIndex === SIDEBAR.PHOTOS);
const showPanel = computed({
  get: () => !isPhotosView.value && config.leftPanel.show,
  set: (value: boolean) => { if (!isPhotosView.value) config.leftPanel.show = value; },
});

const leftPanelMounted = ref(showPanel.value);
const leftPanelVisualExpanded = ref(showPanel.value);
const leftPanelLayoutExpanded = ref(showPanel.value);
let leftPanelAnimationTimer: ReturnType<typeof setTimeout> | null = null;
let leftPanelAnimationVersion = 0;

function clearLeftPanelAnimationTimer() {
  if (leftPanelAnimationTimer) {
    clearTimeout(leftPanelAnimationTimer);
    leftPanelAnimationTimer = null;
  }
}

async function commitLeftPanelLayout(expanded: boolean) {
  leftPanelLayoutExpanded.value = expanded;
  await nextTick();
  await contentRef.value?.refreshCenteredGridLayout?.();
}

watch(showPanel, async (expanded) => {
  clearLeftPanelAnimationTimer();
  const animationVersion = ++leftPanelAnimationVersion;

  if (isPhotosView.value) {
    leftPanelVisualExpanded.value = false;
    leftPanelMounted.value = false;
    void commitLeftPanelLayout(false);
    return;
  }

  if (expanded) {
    leftPanelMounted.value = true;
    await nextTick();
    if (animationVersion !== leftPanelAnimationVersion) return;
    leftPanelVisualExpanded.value = true;
    leftPanelAnimationTimer = setTimeout(() => {
      if (animationVersion !== leftPanelAnimationVersion) return;
      leftPanelAnimationTimer = null;
      void commitLeftPanelLayout(true);
    }, PANEL_ANIMATION_MS);
    return;
  }

  leftPanelVisualExpanded.value = false;
  leftPanelAnimationTimer = setTimeout(() => {
    if (animationVersion !== leftPanelAnimationVersion) return;
    leftPanelAnimationTimer = null;
    void commitLeftPanelLayout(false).then(() => {
      if (animationVersion !== leftPanelAnimationVersion) return;
      leftPanelMounted.value = false;
    });
  }, PANEL_ANIMATION_MS);
});

// Library state
interface Library {
  id: string;
  name: string;
  created_at: number;
  hidden: boolean;
}

interface AppConfig {
  current_library_id: string;
  libraries: Library[];
}

const appConfig = ref<AppConfig | null>(null);

// Manage Libraries dialog state
const showManageLibraries = ref(false);
const libraryContextMenu = ref<any>(null);
function openLibraryMenu(index: number, event: MouseEvent) {
  if (index !== SIDEBAR.ALBUM) return;
  event.preventDefault();
  libraryContextMenu.value?.open(event.clientX, event.clientY);
}
const showDesktopTitleBar = isWin || isLinux;

/// Splitter for resizing the left pane
const isDraggingSplitter = ref(false);
const isDraggingCollectionSplitter = ref(false);

const appName = ref('');
const showDebugBadge = import.meta.env.DEV;
let unlistenOpenPreferences: (() => void) | null = null;
let unlistenOpenAbout: (() => void) | null = null;
let unlistenAlbumsRefreshed: (() => void) | null = null;
let unlistenAddAlbumRequested: (() => void) | null = null;
let unlistenDiscoveryRequested: (() => void) | null = null;
let unlistenEditAlbumRequested: (() => void) | null = null;
const shortcutPlatform: ShortcutPlatform = isMac ? 'mac' : (isLinux ? 'linux' : 'windows');
const {
  updateAvailable,
  isCheckingUpdate,
  isInstallingUpdate,
  isUpdateReadyToRestart,
  isReleaseNoteVisible,
  updateButtonTooltip,
  updateButtonText,
  isUpdateActionEnabled,
  checkForUpdates,
  handleUpdateAction,
} = useAppUpdater(localeMsg);
const hasUpdateStatus = computed(() => updateAvailable.value || isInstallingUpdate.value || isUpdateReadyToRestart.value || isReleaseNoteVisible.value);

// buttons
const buttons = computed(() =>  [
  { index: SIDEBAR.PHOTOS, order: -2, icon: IconPhotoAll, component: null, text: localeMsg.value.sidebar.album },
  { index: SIDEBAR.ALBUM, order: -1, icon: IconFolders, component: LibrarySidebar, text: localeMsg.value.sidebar.library },
  { index: SIDEBAR.LIBRARY, icon: IconFolders, component: LibrarySidebar, text: localeMsg.value.sidebar.library, hidden: true },
  { index: SIDEBAR.SMART_ALBUM, icon: IconTag, component: OrganizeSidebar, text: `${localeMsg.value.sidebar.tag} · ${localeMsg.value.album.smart_album_list}`, hidden: true },
  { index: SIDEBAR.SEARCH, icon: IconSearch, component: ImageSearch, text: localeMsg.value.sidebar.search },
  { index: SIDEBAR.CALENDAR, icon: IconCalendarDay, component: Calendar, text: localeMsg.value.sidebar.calendar },
  { index: SIDEBAR.TAG, icon: IconTag, component: OrganizeSidebar, text: `${localeMsg.value.sidebar.tag} · ${localeMsg.value.album.smart_album_list}` },
  { index: SIDEBAR.PERSON, icon: IconPerson, component: Person, text: localeMsg.value.sidebar.people, hidden: !config.settings.face.enabled },
  { index: SIDEBAR.LOCATION, icon: IconLocation, component: Location, text: localeMsg.value.sidebar.location },
  { index: SIDEBAR.CAMERA, icon: IconCamera, component: Camera, text: localeMsg.value.sidebar.camera },
]);

const activeSidebarButton = computed(() =>
  buttons.value.find(item => item.index === config.main.sidebarIndex) || buttons.value[0]
);

const leftPanelWidth = computed(() =>
  `${(Number(config.leftPanel.width || 260) / 16).toFixed(2)}rem`
);

const visibleButtons = computed(() =>
  buttons.value
    .map((item) => ({ ...item, disabled: libraryEmpty.value && item.index !== SIDEBAR.ALBUM }))
    .filter(item => !item.hidden)
    .sort((a, b) => (a.order ?? a.index) - (b.order ?? b.index))
);

watch(() => config.settings.face.enabled, (enabled) => {
  if (!enabled && config.main.sidebarIndex === SIDEBAR.PERSON) {
    config.main.sidebarIndex = SIDEBAR.ALBUM;
  }
});

watch(() => config.libraryChangedVersion, async () => {
  appConfig.value = await getAppConfig();
});

const libraryMenuItems = computed(() => {
  const items: any[] = [];
  
  // Add all libraries for switching
  if (appConfig.value?.libraries) {
    for (const lib of appConfig.value.libraries) {
      if (lib.hidden) continue; // Skip hidden libraries
      const isSelected = lib.id === appConfig.value.current_library_id;
      items.push({
        label: lib.name,
        icon: isSelected ? IconDot : null,
        action: () => {
          if (!isSelected) {
            doSwitchLibrary(lib.id);
          }
        }
      });
    }
  }
  items.push({
    label: "-",
    action: () => {}
  });
  items.push({
    label: localeMsg.value.menu.library.manage,
    // icon: IconEdit,
    action: () => {
      showManageLibraries.value = true;
    }
  });
  return items;
});

let startupFinished = false;
async function finishStartup() {
  if (startupFinished) return;
  startupFinished = true;
  uiStore.startupReady = true;
  performance.mark('startup-first-content-ready');
  void invoke('finish_startup', { model: config.settings.imageSearch.model || 0 }).catch(console.error);
  if (config.settings.autoCheckUpdates !== false) void checkForUpdates(false);
}
watch(databaseCorrupted, corrupted => {
  if (corrupted) void nextTick(() => requestAnimationFrame(() => requestAnimationFrame(() => finishStartup())));
});

onMounted(async () => {
  window.addEventListener('keydown', handleHomeKeyDown);
  unlistenOpenPreferences = await listen('app-open-preferences', () => {
    void clickSettings();
  });
  unlistenOpenAbout = await listen('app-open-about', () => {
    void clickSettings(SETTINGS_TAB.ABOUT);
  });

  appConfig.value = await getAppConfig();

  void checkLibraryEmpty();

  unlistenAddAlbumRequested = await listen('add-album-requested', async () => {
    if (config.main.sidebarIndex !== SIDEBAR.ALBUM) config.main.sidebarIndex = SIDEBAR.ALBUM;
    showPanel.value = true;
    await nextTick();
    (panelRef.value as any)?.clickNewAlbum?.();
  });
  unlistenDiscoveryRequested = await listen('disk-discovery-requested', event => openDiscovery(event.payload === 'chat'));
  unlistenUsbImported = await listen('usb-imported', (event: any) => { void onDiscoveryImported(event.payload); });
  unlistenCloudImported = await listen('cloud-library-imported', (event: any) => { void onDiscoveryImported(event.payload); });
  mobileImportTimer = setInterval(() => { void pollMobileInbox(); }, 3000);
  unlistenUsbFinished = await listen('usb-job-finished', (event: any) => {
    if (event.payload?.request?.op !== 'import') return;
    usbNotice.value = event.payload?.result?.phase === 'verified' ? '手机导入已结束，可访问文件已校验。' : '手机导入已结束，有失败或待核对项目，请查看导入报告。';
  });

  unlistenEditAlbumRequested = await listen('edit-album-requested', async (event: any) => {
    const albumId = Number(event.payload?.albumId || 0);
    if (albumId <= 0) return;
    if (config.main.sidebarIndex !== SIDEBAR.ALBUM) config.main.sidebarIndex = SIDEBAR.ALBUM;
    showPanel.value = true;
    await nextTick();
    (panelRef.value as any)?.openAlbumEdit?.(albumId);
  });

  unlistenAlbumsRefreshed = await listen('albums-refreshed', () => {
    void checkLibraryEmpty();
  });

  try {
    const name = await getName();
    if (name) appName.value = name;
  } catch (e) {
    console.error('Failed to get app name:', e);
  }

});

onBeforeUnmount(() => {
  clearLeftPanelAnimationTimer();
  window.removeEventListener('keydown', handleHomeKeyDown);
  document.removeEventListener('mousemove', handleCollectionMouseMove);
  document.removeEventListener('mouseup', stopDraggingCollectionSplitter);
  unlistenOpenPreferences?.();
  unlistenOpenPreferences = null;
  unlistenOpenAbout?.();
  unlistenOpenAbout = null;
  unlistenAlbumsRefreshed?.();
  unlistenAlbumsRefreshed = null;
  unlistenAddAlbumRequested?.();
  unlistenAddAlbumRequested = null;
  unlistenDiscoveryRequested?.();
  unlistenDiscoveryRequested = null;
  unlistenUsbImported?.(); unlistenUsbImported = null;
  unlistenCloudImported?.(); unlistenCloudImported = null;
  unlistenUsbFinished?.(); unlistenUsbFinished = null;
  unlistenEditAlbumRequested?.();
  unlistenEditAlbumRequested = null;
});

function handleHomeKeyDown(event: KeyboardEvent) {
  if (vaultOpen.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable) {
    return;
  }

  if (event.key === 'Tab' && uiStore.inputStack.length === 0) {
    event.preventDefault();
    event.stopPropagation();
    if (uiStore.activePane === 'left-sidebar' || !leftPanelRootRef.value) {
      contentRef.value?.focusContent?.();
    } else {
      uiStore.setActivePane('left-sidebar');
      const albumListRoot = leftPanelRootRef.value.querySelector<HTMLElement>('[data-album-list-root="true"]');
      const folderTreeRoot = albumListRoot?.querySelector<HTMLElement>(
        '[data-selected-album-folder="true"] [data-folder-tree-root="true"]',
      );
      (folderTreeRoot || albumListRoot || leftPanelRootRef.value).focus({ preventScroll: true });
    }
    return;
  }

  if (matchesShortcut('app.search', event, shortcutPlatform)) {
    event.preventDefault();
    event.stopPropagation();
    if (!libraryEmpty.value && !databaseCorrupted.value) {
      if (config.main.sidebarIndex === SIDEBAR.SEARCH && showPanel.value) {
        nextTick(() => (panelRef.value as any)?.focusSearchInput?.());
      } else {
        config.main.sidebarIndex = SIDEBAR.SEARCH;
        showPanel.value = true;
      }
    }
    return;
  }

  if (!matchesShortcut('app.sidebar.toggle', event, shortcutPlatform)) {
    return;
  }

  event.preventDefault();
  event.stopPropagation();
  showPanel.value = !showPanel.value;
}

const doSwitchLibrary = async (libraryId: string) => {
  try {
    isSwitchingLibrary.value = true;
    databaseCorrupted.value = null;

    // Save current library state before switching (preserves the indexing queue)
    await libConfig.save();

    // Prevent auto-save during shutdown of the current library's background work.
    libConfig._initialized = false;

    // Cancel any running indexing before switching
    if (libConfig.index.status > 0 && libConfig.index.albumQueue.length > 0) {
      const queueCopy = [...libConfig.index.albumQueue];
      for (const albumId of queueCopy) {
        await cancelIndexing(albumId);
      }
    }
    
    // Cancel face indexing if running
    await cancelFaceIndex();
    
    await switchLibrary(libraryId);

    // Reload library state in-place (no page reload)
    await libConfig.reload();
    appConfig.value = await getAppConfig();
    libraryVersion.value++;
    // Settle the corruption/empty state before notifying, so `library-switched` listeners see a
    // resolved databaseCorrupted (matches onManageLibrariesOk's ordering).
    await checkLibraryEmpty();
    await emit('library-switched');
  } catch (error) {
    libConfig._initialized = true;
    console.error('Failed to switch library:', error);
    // Still settle state after a failed switch so the UI reflects the current library.
    await checkLibraryEmpty();
  } finally {
    isSwitchingLibrary.value = false;
  }
};

const onManageLibrariesOk = async () => {
  const oldLibId = appConfig.value?.current_library_id;
  appConfig.value = await getAppConfig();
  showManageLibraries.value = false;

  if (oldLibId && appConfig.value?.current_library_id !== oldLibId) {
    isSwitchingLibrary.value = true;
    databaseCorrupted.value = null;
    try {
      // The backend has already switched; reload in-place.
      await libConfig.reload();
      libraryVersion.value++;
      await checkLibraryEmpty();
      await emit('library-switched');
    } finally {
      isSwitchingLibrary.value = false;
    }
  }
};

const onManageLibrariesUpdated = async () => {
  appConfig.value = await getAppConfig();
};

// click sidebar
// Retain each query's existing numeric index so old libraries and Content's
// query/count routing keep working behind the single visible entry.
const lastOrganizeIndex = ref(config.main.sidebarIndex === SIDEBAR.SMART_ALBUM ? SIDEBAR.SMART_ALBUM : SIDEBAR.TAG);
watch(() => config.main.sidebarIndex, (index) => {
  if (index === SIDEBAR.TAG || index === SIDEBAR.SMART_ALBUM) lastOrganizeIndex.value = index;
});
function clickSidebar(index: number) {
  // While the library is corrupt the panel <component> is unmounted; ignore navigation so we don't
  // silently mutate the persisted sidebarIndex and dead-end in a blank pane.
  if (databaseCorrupted.value) return;
  activateMainPanel();
  if (libraryEmpty.value && index !== SIDEBAR.ALBUM) return;
  if (index === SIDEBAR.PHOTOS) {
    config.main.sidebarIndex = SIDEBAR.PHOTOS;
    return;
  }
  if (config.main.sidebarIndex === index || (index === SIDEBAR.ALBUM && config.main.sidebarIndex === SIDEBAR.LIBRARY) || (index === SIDEBAR.TAG && config.main.sidebarIndex === SIDEBAR.SMART_ALBUM)) {
    showPanel.value = !showPanel.value;
  } else {
    config.main.sidebarIndex = index === SIDEBAR.TAG ? lastOrganizeIndex.value : index;
    showPanel.value = true;
  }
}

function activateMainPanel() {
  libConfig.activePane = 'main';
}

// Dragging the splitter
function startDraggingSplitter(event: MouseEvent) {
  if(!leftPanelLayoutExpanded.value) return; // no expanded left pane

  isDraggingSplitter.value = true;
  document.addEventListener('mousemove', handleMouseMove);
  document.addEventListener('mouseup', stopDraggingSplitter);
}

// Stop dragging the splitter
function stopDraggingSplitter(event: MouseEvent) {
  isDraggingSplitter.value = false;
  document.removeEventListener('mousemove', handleMouseMove);
  document.removeEventListener('mouseup', stopDraggingSplitter);
}

// Handle mouse move event
function handleMouseMove(event: MouseEvent) {
  if (isDraggingSplitter.value) {
    const pointerX = event.clientX;
    const maxLeftPaneWidth = window.innerWidth / 2;
    const scale = Number(config.settings.scale || 1);
    config.leftPanel.width = Math.round(Math.max(160, Math.min(pointerX, maxLeftPaneWidth)) / scale) - 5;
  }
}

const collectionTrayStyle = computed(() => {
  if (!config.collectionTray.expanded) return {};
  return { height: `${config.collectionTray.height}px` };
});

const showBottomCollectionTray = computed(() =>
  showPanel.value &&
  !libraryEmpty.value
);

function toggleCollectionTray() {
  config.collectionTray.expanded = !config.collectionTray.expanded;
}

function startDraggingCollectionSplitter(event: MouseEvent) {
  if (!config.collectionTray.expanded) return;
  event.preventDefault();
  isDraggingCollectionSplitter.value = true;
  document.addEventListener('mousemove', handleCollectionMouseMove);
  document.addEventListener('mouseup', stopDraggingCollectionSplitter);
}

function stopDraggingCollectionSplitter() {
  isDraggingCollectionSplitter.value = false;
  document.removeEventListener('mousemove', handleCollectionMouseMove);
  document.removeEventListener('mouseup', stopDraggingCollectionSplitter);
}

function handleCollectionMouseMove(event: MouseEvent) {
  if (!isDraggingCollectionSplitter.value || !leftPanelRootRef.value) return;
  const rect = leftPanelRootRef.value.getBoundingClientRect();
  const headerHeight = 52;
  const minMainPanelHeight = 160;
  const minTrayHeight = 120;
  const maxTrayHeight = Math.max(minTrayHeight, rect.height - headerHeight - minMainPanelHeight);
  const nextHeight = rect.bottom - event.clientY - 2;
  config.collectionTray.height = Math.max(minTrayHeight, Math.min(nextHeight, maxTrayHeight));
}

/// click settings icon
async function clickSettings(tabIndex?: number) {
  if (typeof tabIndex === 'number') {
    config.settings.tabIndex = tabIndex;
    await emit('settings-settingsTabIndex-changed', tabIndex);
  }

  // Reuse an existing settings window if it can be shown; otherwise destroy it
  // and create a fresh one. Re-showing a closed transparent window can fail
  // silently on Windows, so never swallow the failure.
  let settingsWindow: WebviewWindow | null = null;
  try {
    settingsWindow = await WebviewWindow.getByLabel('settings');
  } catch (error) {
    console.error('Failed to look up settings window:', error);
  }

  if (settingsWindow) {
    try {
      if (isWin && await settingsWindow.isMinimized()) {
        await settingsWindow.unminimize();
      }
      await settingsWindow.show();
      if (isWin) {
        await settingsWindow.setFocus();
      }
      return;
    } catch (error) {
      console.error('Failed to show existing settings window, recreating:', error);
      try {
        await settingsWindow.destroy();
      } catch (destroyError) {
        console.error('Failed to destroy stale settings window:', destroyError);
      }
    }
  }

  const options: any = {
    url: '/settings',
    title: 'Settings',
    width: Math.round(SETTINGS_BASE_WIDTH * getSettingsWindowScale()),
    height: Math.round(SETTINGS_BASE_HEIGHT * getSettingsWindowScale()),
    minWidth: Math.round(SETTINGS_BASE_WIDTH * getSettingsWindowScale()),
    minHeight: Math.round(SETTINGS_BASE_HEIGHT * getSettingsWindowScale()),
    resizable: true,
    maximizable: false,
    visible: false, // Start hidden, will show after mount
    transparent: true, // Prevent white flash on show (Tauri 2.x workaround)
    decorations: isMac, // true for macOS, false for Windows
    ...(isMac && {
      titleBarStyle: 'Overlay',
      hiddenTitle: true,
      minimizable: false,
    }),
  };

  // create a new settings window
  const newSettingsWindow = new WebviewWindow('settings', options);
  
  newSettingsWindow.once('tauri://created', () => {
    console.log('settings window created');
  });
}

function getSettingsWindowScale() {
  return SCALE_VALUES.find((item) => item === Number(config.settings.scale)) ?? 1;
}

</script>
