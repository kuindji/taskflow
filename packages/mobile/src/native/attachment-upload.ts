// Ported from t3code (MIT): apps/mobile/src/lib/attachmentUpload.ts at 9fee7d719e (`uploadFileBytes`:
// the file's bytes as the raw POST body through expo-file-system's native upload, with its
// `Content-Type` and the draft's abort signal).
import { uploadErrorMessage, type UploadFn } from "@taskflow/session-ui/core";
import { File, UploadType } from "expo-file-system";

/** Uploads a draft's local file (`body` is its `file://` URI) to the reservation's URL. */
export const uploadAttachmentFile: UploadFn = async (url, body, mimeType, _sizeBytes, signal) => {
    if (typeof body !== "string" || !body.startsWith("file://")) {
        throw new Error("Nothing to upload");
    }
    if (signal.aborted) throw new Error("Upload cancelled");
    const result = await new File(body).upload(url, {
        httpMethod: "POST",
        uploadType: UploadType.BINARY_CONTENT,
        headers: { "Content-Type": mimeType },
        signal,
        // A background session outlives the JS that awaits it; the drafts can't follow it there.
        sessionType: "foreground",
    });
    if (result.status < 200 || result.status > 299) {
        throw new Error(uploadErrorMessage(result.status));
    }
};
