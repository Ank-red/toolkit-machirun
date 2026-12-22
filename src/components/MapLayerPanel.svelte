<script lang="ts">
  import { resolveCategorySpec } from "../core/layers.ts";
  import type {
    GeoBounds,
    MapBackgroundConfig,
    MapDataSourceOption,
    MapLayerSource,
  } from "../core/types.ts";

  interface Props {
    /** 表示・切替対象のレイヤー一覧 */
    layers: readonly MapLayerSource[];
    /** 現在の地図背景設定 */
    background: MapBackgroundConfig;
    /** レイヤー検索クエリ（`$bindable`） */
    searchQuery?: string;
    /** 任意のデータソース選択肢一覧 */
    dataSourceOptions?: readonly MapDataSourceOption[];
    /** 現在選択中のデータソース ID */
    activeDataSourceId?: string;
    /** レイヤー表示状態変更時のコールバック */
    onToggleLayer?: (layerId: string, visible: boolean) => void;
    /** 背景設定変更時のコールバック */
    onBackgroundChange?: (next: MapBackgroundConfig) => void;
    /** データソース切替時のコールバック */
    onDataSourceChange?: (id: string) => void;
    /** 背景切替・単一データソース選択等の詳細設定を表示するか（既定 `false`） */
    showAdvancedControls?: boolean;
  }

  let {
    layers,
    background,
    searchQuery = $bindable(""),
    dataSourceOptions = [],
    activeDataSourceId = "",
    onToggleLayer = undefined,
    onBackgroundChange = undefined,
    onDataSourceChange = undefined,
    showAdvancedControls = false,
  }: Props = $props();

  const uid = $props.id();

  const DEFAULT_BOUNDS: GeoBounds = {
    minLon: -0.01,
    minLat: -0.01,
    maxLon: 0.01,
    maxLat: 0.01,
  };

  let imageUrlInput = $state("");
  let imageMinLon = $state(String(DEFAULT_BOUNDS.minLon));
  let imageMinLat = $state(String(DEFAULT_BOUNDS.minLat));
  let imageMaxLon = $state(String(DEFAULT_BOUNDS.maxLon));
  let imageMaxLat = $state(String(DEFAULT_BOUNDS.maxLat));
  let xyzUrlInput = $state("");
  let xyzMinZoom = $state("0");
  let xyzMaxZoom = $state("18");

  $effect(() => {
    if (background.kind === "image") {
      imageUrlInput = background.imageUrl;
      imageMinLon = String(background.bounds.minLon);
      imageMinLat = String(background.bounds.minLat);
      imageMaxLon = String(background.bounds.maxLon);
      imageMaxLat = String(background.bounds.maxLat);
    } else if (background.kind === "xyz") {
      xyzUrlInput = background.tileUrlTemplate;
      xyzMinZoom = String(background.minZoom);
      xyzMaxZoom = String(background.maxZoom);
    }
  });

  const filteredLayers = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = !q
      ? layers
      : layers.filter(
          (layer) =>
            layer.entry.name.toLowerCase().includes(q) ||
            layer.entry.id.toLowerCase().includes(q) ||
            layer.entry.category.toLowerCase().includes(q),
        );
    return matched.map((layer) => ({
      layer,
      spec: resolveCategorySpec(layer.entry.category),
    }));
  });

  function selectBackgroundKind(kind: MapBackgroundConfig["kind"]): void {
    if (!onBackgroundChange) return;
    if (kind === "none") {
      onBackgroundChange({ kind: "none" });
      return;
    }
    if (kind === "image") {
      onBackgroundChange({
        kind: "image",
        imageUrl: imageUrlInput.trim(),
        bounds: parseBoundsInputs(),
        opacity: background.kind === "image" ? (background.opacity ?? 1) : 1,
      });
      return;
    }
    onBackgroundChange({
      kind: "xyz",
      tileUrlTemplate: xyzUrlInput.trim(),
      minZoom: parseZoomInput(xyzMinZoom, 0),
      maxZoom: parseZoomInput(xyzMaxZoom, 18),
      opacity: background.kind === "xyz" ? (background.opacity ?? 1) : 1,
    });
  }

  function applyImageBackground(): void {
    onBackgroundChange?.({
      kind: "image",
      imageUrl: imageUrlInput.trim(),
      bounds: parseBoundsInputs(),
      opacity: background.kind === "image" ? (background.opacity ?? 1) : 1,
    });
  }

  function applyXyzBackground(): void {
    const minZ = parseZoomInput(xyzMinZoom, 0);
    const maxZ = Math.max(minZ, parseZoomInput(xyzMaxZoom, 18));
    onBackgroundChange?.({
      kind: "xyz",
      tileUrlTemplate: xyzUrlInput.trim(),
      minZoom: minZ,
      maxZoom: maxZ,
      opacity: background.kind === "xyz" ? (background.opacity ?? 1) : 1,
    });
  }

  function parseBoundsInputs(): GeoBounds {
    const minLon = Number(imageMinLon);
    const minLat = Number(imageMinLat);
    const maxLon = Number(imageMaxLon);
    const maxLat = Number(imageMaxLat);
    if (
      !Number.isFinite(minLon) ||
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLon) ||
      !Number.isFinite(maxLat) ||
      minLon >= maxLon ||
      minLat >= maxLat
    ) {
      return DEFAULT_BOUNDS;
    }
    return { minLon, minLat, maxLon, maxLat };
  }

  function parseZoomInput(raw: string, fallback: number): number {
    const num = Number(raw);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(22, Math.floor(num)));
  }
</script>

<article class="border no-elevate ank-layer-panel">
  <h6 class="small">
    {showAdvancedControls ? "レイヤーと背景" : "表示レイヤー"}
  </h6>

  {#if showAdvancedControls ? dataSourceOptions.length > 0 : dataSourceOptions.length > 1}
    <div class="field label suffix border small">
      <select
        id={`${uid}-datasource`}
        value={activeDataSourceId}
        onchange={(event) => onDataSourceChange?.(event.currentTarget.value)}
      >
        {#each dataSourceOptions as opt (opt.id)}
          <option value={opt.id}>{opt.label}</option>
        {/each}
      </select>
      <label for={`${uid}-datasource`}>データソース</label>
      <i>arrow_drop_down</i>
    </div>
  {/if}

  <div class="field prefix border small">
    <i>search</i>
    <input
      type="search"
      placeholder="レイヤーを検索"
      bind:value={searchQuery}
    />
  </div>

  <div class="list border">
    {#if filteredLayers.length === 0}
      <p class="padding small-text">該当するレイヤーはありません。</p>
    {:else}
      {#each filteredLayers as item (item.layer.entry.id)}
        <label class="row padding checkbox">
          <input
            type="checkbox"
            checked={item.layer.visible}
            onchange={(event) =>
              onToggleLayer?.(item.layer.entry.id, event.currentTarget.checked)}
          />
          <span></span>
          <i
            class="small"
            style={`color: ${item.layer.entry.color ?? item.spec.defaultColor};`}
            >{item.spec.icon}</i
          >
          <span class="max ank-layer-name">{item.layer.entry.name}</span>
          <span class="small-text ank-layer-count"
            >({item.layer.collection.features.length})</span
          >
        </label>
      {/each}
    {/if}
  </div>

  {#if showAdvancedControls}
    <div class="space"></div>

    <fieldset class="ank-bg-fieldset">
      <legend>背景レイヤー</legend>
      <nav class="group connected ank-bg-group">
        <button
          type="button"
          class={background.kind === "none" ? "fill" : "border"}
          onclick={() => selectBackgroundKind("none")}
        >
          なし
        </button>
        <button
          type="button"
          class={background.kind === "image" ? "fill" : "border"}
          onclick={() => selectBackgroundKind("image")}
        >
          画像
        </button>
        <button
          type="button"
          class={background.kind === "xyz" ? "fill" : "border"}
          onclick={() => selectBackgroundKind("xyz")}
        >
          XYZ タイル
        </button>
      </nav>

      {#if background.kind === "image"}
        <div class="space"></div>
        <div class="field label border small">
          <input
            id={`${uid}-img-url`}
            type="url"
            bind:value={imageUrlInput}
            placeholder="https://..."
          />
          <label for={`${uid}-img-url`}>画像 URL</label>
        </div>
        <div class="grid">
          <div class="s12 m6">
            <div class="field label border small">
              <input
                id={`${uid}-min-lon`}
                type="number"
                step="any"
                bind:value={imageMinLon}
              />
              <label for={`${uid}-min-lon`}>西端経度 (minLon)</label>
            </div>
          </div>
          <div class="s12 m6">
            <div class="field label border small">
              <input
                id={`${uid}-max-lon`}
                type="number"
                step="any"
                bind:value={imageMaxLon}
              />
              <label for={`${uid}-max-lon`}>東端経度 (maxLon)</label>
            </div>
          </div>
          <div class="s12 m6">
            <div class="field label border small">
              <input
                id={`${uid}-min-lat`}
                type="number"
                step="any"
                bind:value={imageMinLat}
              />
              <label for={`${uid}-min-lat`}>南端緯度 (minLat)</label>
            </div>
          </div>
          <div class="s12 m6">
            <div class="field label border small">
              <input
                id={`${uid}-max-lat`}
                type="number"
                step="any"
                bind:value={imageMaxLat}
              />
              <label for={`${uid}-max-lat`}>北端緯度 (maxLat)</label>
            </div>
          </div>
        </div>
        <button type="button" class="small" onclick={applyImageBackground}>
          <i>check</i>
          <span>境界を適用</span>
        </button>
      {:else if background.kind === "xyz"}
        <div class="space"></div>
        <div class="field label border small">
          <input
            id={`${uid}-xyz-url`}
            type="text"
            bind:value={xyzUrlInput}
            placeholder={"https://tiles.example/{z}/{x}/{y}.png"}
          />
          <label for={`${uid}-xyz-url`}>タイル URL テンプレート</label>
        </div>
        <div class="grid">
          <div class="s6">
            <div class="field label border small">
              <input
                id={`${uid}-xyz-min`}
                type="number"
                min="0"
                max="22"
                bind:value={xyzMinZoom}
              />
              <label for={`${uid}-xyz-min`}>最小ズーム</label>
            </div>
          </div>
          <div class="s6">
            <div class="field label border small">
              <input
                id={`${uid}-xyz-max`}
                type="number"
                min="0"
                max="22"
                bind:value={xyzMaxZoom}
              />
              <label for={`${uid}-xyz-max`}>最大ズーム</label>
            </div>
          </div>
        </div>
        <button type="button" class="small" onclick={applyXyzBackground}>
          <i>check</i>
          <span>タイル設定を適用</span>
        </button>
      {/if}
    </fieldset>
  {/if}
</article>

<style>
  .ank-layer-panel {
    box-sizing: border-box;
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-layer-panel :global(.list),
  .ank-layer-panel :global(.field),
  .ank-layer-panel select,
  .ank-layer-panel :global(label.row) {
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-layer-panel :global(.field > label) {
    max-inline-size: calc(100% - 1.5rem);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-layer-name {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-layer-count {
    flex-shrink: 0;
    white-space: nowrap;
  }

  .ank-bg-fieldset {
    box-sizing: border-box;
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-bg-group {
    inline-size: 100%;
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-bg-group > button {
    flex: 1 1 0;
    min-inline-size: 0;
    overflow: hidden;
    padding-inline: 0.4rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
