import type { Component } from "svelte";
import type { MapRoutePanelProps } from "../core/svelteComponentProps.js";

export type { MapRoutePanelProps };

/** 出発地→目的地ルート探索・マルチモーダル切替・案内ステップ表示パネル */
declare const MapRoutePanel: Component<MapRoutePanelProps>;
export default MapRoutePanel;
