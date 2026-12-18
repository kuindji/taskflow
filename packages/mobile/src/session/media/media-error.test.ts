import { describe, expect, test } from "bun:test";

import { MediaFileError } from "../../native/media-file-cache";
import { mediaErrorText } from "./media-error";

describe("mediaErrorText", () => {
    test("names a too-large file", () => {
        expect(mediaErrorText(new MediaFileError("too-large"))).toBe(
            "The file is larger than 50 MB.",
        );
    });

    test("an unavailable or failed file", () => {
        expect(mediaErrorText(new MediaFileError("unavailable"))).toBe(
            "The file is not available.",
        );
        expect(mediaErrorText(new MediaFileError("failed"))).toBe("The file could not be loaded.");
    });

    test("other errors keep their message", () => {
        expect(mediaErrorText(new Error("Allow Taskflow to add photos in Settings."))).toBe(
            "Allow Taskflow to add photos in Settings.",
        );
        expect(mediaErrorText("boom")).toBe("boom");
    });
});
