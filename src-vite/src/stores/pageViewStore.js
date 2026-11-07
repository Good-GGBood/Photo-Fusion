import { defineStore } from 'pinia';

// Only the main gallery instantiates this store. Secondary windows may persist
// their older configStore snapshot without overwriting page view preferences.
export const usePageViewStore = defineStore('pageViewStore', {
  state: () => ({ version: 1, defaults: null, pages: {} }),
  persist: true,
});
