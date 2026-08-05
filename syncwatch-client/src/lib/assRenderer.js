import JASSUB from "jassub";
import workerUrl from "jassub/dist/worker/worker.js?worker&url";
import wasmUrl from "jassub/dist/wasm/jassub-worker.wasm?url";
import modernWasmUrl from "jassub/dist/wasm/jassub-worker-modern.wasm?url";
import wasmWorkerUrl from "jassub/dist/wasm/jassub-worker.js?url";
import modernWasmWorkerUrl from "jassub/dist/wasm/jassub-worker-modern.js?url";
import fontUrl from "jassub/dist/default.woff2?url";

export function createAssRenderer(video, content, delay) {
  return new JASSUB({
    video,
    subContent: content,
    timeOffset: -delay,
    queryFonts: false,
    fonts: [fontUrl],
    availableFonts: { "liberation sans": fontUrl },
    defaultFont: "liberation sans",
    libassMemoryLimit: 32,
    libassGlyphLimit: 1000,
    workerUrl,
    wasmUrl,
    modernWasmUrl,
    wasmWorkerUrl,
    modernWasmWorkerUrl,
  });
}
