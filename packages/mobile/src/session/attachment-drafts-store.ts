/**
 * The app's composer drafts, wired to the native upload and the local file holds. The logic lives
 * in `attachment-drafts-registry.ts`.
 */
import { createAttachmentDrafts } from "@taskflow/session-ui/core";

import { uploadAttachmentFile } from "../native/attachment-upload";
import { localFileHolds } from "../native/local-file-holds-store";
import { createAttachmentDraftsRegistry } from "./attachment-drafts-registry";

/** Every chat's image drafts; `disposeAll` runs on a machine switch. */
export const attachmentDrafts = createAttachmentDraftsRegistry({
    create: (target) => createAttachmentDrafts({ ...target, upload: uploadAttachmentFile }),
    discardFile: (uri) => localFileHolds().discard(uri),
});
