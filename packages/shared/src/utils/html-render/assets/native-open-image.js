// Ported from t3code (MIT): packages/shared/src/htmlRender/nativeOpenImage.js at 6e8a3394 (page asset).
import { listenForImages } from "./open-image.js";

listenForImages((message) => window.ReactNativeWebView.postMessage(JSON.stringify(message)));
