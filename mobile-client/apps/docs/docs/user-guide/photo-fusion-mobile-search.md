---
title: Photo Fusion mobile search status
---

# Photo Fusion mobile search status

Photo Fusion fork release: Android 0.6.25 with Windows 0.48.0. This is a fork-specific release, not an upstream LibrePhotos release number.

**What's new for you:**

- **Search** explains whether your computer used its local AI for this request.
- If the model does not support your search language, its index is not ready, or the computer AI is temporarily unavailable, text, Tag and Place matches remain visible with an explanation.
- These messages follow your Chinese/English and theme choices. Offline results remain separately labelled.

**After you update:**

- **Nothing to do:** existing connections and accounts remain in place. Open **Search**, enter a term and read the status above the photo results.
- **AI search is not ready for this library:** on your Photo Fusion computer, open **Smart Library → Tasks** and run photo analysis, then retry the search.
- **This AI model does not support the search language:** optionally configure a compatible multilingual model on the computer. The phone does not change the computer's model automatically.
- **Your computer’s AI is temporarily unavailable:** keep Photo Fusion running on the computer, check its AI engine and try again.

Older servers without a status extension still show photos. Unknown extensions are ignored. A failed HTTP request uses the existing retry screen; a successful text fallback is not reported as a connection failure. Changing the term or search mode hides the previous status while the next request is pending. The existing per-server and per-account caches stay independent.

**Upstream:**

This adapts the existing LibrePhotos Mobile search and shared API client. No new model, index or runtime dependency is installed. The status comes from Photo Fusion's optional `fusion_search` response field. Valid photo data remains required even if an optional status field is malformed.
