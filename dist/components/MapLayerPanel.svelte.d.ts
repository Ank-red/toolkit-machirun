import type { Component } from "svelte";
import type { MapLayerPanelProps } from "../core/svelteComponentProps.js";

export type { MapLayerPanelProps };

/** レイヤー表示切替・検索・背景（なし／画像／XYZ タイル）・データソース切替パネル */
declare const MapLayerPanel: Component<MapLayerPanelProps>;
export default MapLayerPanel;
