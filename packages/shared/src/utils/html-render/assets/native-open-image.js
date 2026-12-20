// Ported from t3code (MIT): packages/shared/src/htmlRender/nativeOpenImage.js at 6e8a3394 (page asset).
import { listenForTappedImage } from "./open-image.js";

listenForTappedImage((message) => {
    if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify(message));
    }
});
