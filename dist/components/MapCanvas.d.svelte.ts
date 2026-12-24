import type { Component } from "svelte";
import type { GeoBounds } from "../core/types.js";
import type { MapCanvasProps } from "../core/svelteComponentProps.js";

export type { MapCanvasProps };

/** HTML5 2D Canvas 地図コンポーネント（背景画像・XYZ タイル LRU/Overzoom・回転投影・GeoJSON・鉄道・経路・現在地） */
declare const MapCanvas: Component<
  MapCanvasProps,
  { readonly fitToBounds: (bounds: GeoBounds, paddingPx?: number) => void }
>;
export default MapCanvas;
