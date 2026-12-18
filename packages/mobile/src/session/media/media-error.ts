import { MediaFileError } from "../../native/media-file-cache";

/** A sentence for an alert about media that could not be opened, saved or shared. */
export function mediaErrorText(error: unknown): string {
    if (error instanceof MediaFileError) {
        switch (error.reason) {
            case "too-large":
                return "The file is larger than 50 MB.";
            case "unavailable":
            case "no-machine":
            case "machine-changed":
                return "The file is not available.";
            default:
                return "The file could not be loaded.";
        }
    }
    return error instanceof Error ? error.message : String(error);
}
