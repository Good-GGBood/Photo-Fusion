import scenes from '../../../deployment/librephotos/fusion_scenes.json';

export const SMART_TAG_THRESHOLD = scenes.threshold;
export interface SmartTagDef {
  id: string;
  // CLIP text prompt should stay in English for stable semantic search.
  prompt: string;
  // Override only after calibrating this tag against real library results.
  threshold?: number;
}

export interface SmartTagCategoryDef {
  id: string;
  items: SmartTagDef[];
}

export const SMART_TAG_CATEGORIES: SmartTagCategoryDef[] = scenes.categories.map(
  ({ id, prompt }) => ({ id, items: [{ id, prompt, threshold: SMART_TAG_THRESHOLD }] }),
);

export function getSmartTagById(id: string | null | undefined): SmartTagDef | null {
  if (!id) return null;
  for (const category of SMART_TAG_CATEGORIES) {
    const found = category.items.find(item => item.id === id);
    if (found) return found;
  }
  return null;
}
