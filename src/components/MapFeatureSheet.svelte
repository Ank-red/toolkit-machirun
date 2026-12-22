<script lang="ts">
  import { resolveCategorySpec } from "../core/layers.ts";
  import type { MapFeatureHit } from "../core/types.ts";

  interface Props {
    /** 選択中の地物ヒット情報（未選択時は `null`） */
    hit: MapFeatureHit | null;
    /** シートを閉じる時のコールバック */
    onClose?: () => void;
    /** 選択地物を出発地へ設定する時のコールバック */
    onSetRouteStart?: (hit: MapFeatureHit) => void;
    /** 選択地物を目的地へ設定する時のコールバック */
    onSetRouteGoal?: (hit: MapFeatureHit) => void;
    /** ジオメトリ種別・レイヤー ID 等の技術メタ情報を表示するか（既定 `false`） */
    showTechnicalMeta?: boolean;
  }

  let {
    hit,
    onClose = undefined,
    onSetRouteStart = undefined,
    onSetRouteGoal = undefined,
    showTechnicalMeta = false,
  }: Props = $props();

  const RESERVED_KEYS = new Set([
    "name",
    "description",
    "category",
    "color",
    "strokeWidth",
    "icon",
    "tags",
  ]);

  const TECHNICAL_KEYS = new Set([
    "id",
    "fid",
    "layerId",
    "oneWay",
    "widthM",
    "featureKind",
    "targetCategory",
  ]);

  const PROPERTY_LABELS: Record<string, string> = {
    targetFeatureName: "対象施設",
    sampleCount: "観測数",
    confidence: "信頼度",
  };

  function formatPropertyValue(key: string, value: unknown): string {
    if (
      key === "confidence" &&
      typeof value === "number" &&
      Number.isFinite(value)
    ) {
      if (value >= 0 && value <= 1) {
        return `${Math.round(value * 100)}%`;
      }
    }
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  }

  const title = $derived(
    hit?.feature.properties.name ??
      String(
        hit?.feature.id ?? hit?.feature.properties.id ?? "名称未設定の地物",
      ),
  );

  const spec = $derived(resolveCategorySpec(hit?.feature.properties.category));

  const extraEntries = $derived.by(() => {
    if (!hit) return [] as Array<{ key: string; label: string; value: string }>;
    return Object.entries(hit.feature.properties)
      .filter(
        ([key, value]) =>
          !RESERVED_KEYS.has(key) &&
          (showTechnicalMeta || !TECHNICAL_KEYS.has(key)) &&
          value !== undefined &&
          value !== null &&
          value !== "",
      )
      .map(([key, value]) => ({
        key,
        label: PROPERTY_LABELS[key] ?? key,
        value: formatPropertyValue(key, value),
      }));
  });
</script>

{#if hit}
  <article class="border no-elevate ank-feature-sheet">
    <div class="row ank-sheet-header">
      <i class="primary-text ank-sheet-icon">{spec.icon}</i>
      <h6 class="small max ank-sheet-title">{title}</h6>
      {#if onClose}
        <button
          type="button"
          class="transparent circle small ank-sheet-close"
          aria-label="閉じる"
          onclick={onClose}
        >
          <i>close</i>
        </button>
      {/if}
    </div>

    <div class="row wrap ank-sheet-chips">
      <span class="chip small ank-sheet-chip"
        ><span class="ank-chip-text">{spec.label}</span></span
      >
      {#if showTechnicalMeta}
        <span class="chip small border ank-sheet-chip"
          ><span class="ank-chip-text">{hit.geometryType}</span></span
        >
        <span class="chip small border ank-sheet-chip"
          ><span class="ank-chip-text">{hit.layerId}</span></span
        >
      {/if}
      {#if hit.feature.properties.tags}
        {#each hit.feature.properties.tags as tag (tag)}
          <span class="chip small ank-sheet-chip"
            ><span class="ank-chip-text">{tag}</span></span
          >
        {/each}
      {/if}
    </div>

    {#if hit.feature.properties.description}
      <p class="ank-sheet-desc">{hit.feature.properties.description}</p>
    {/if}

    {#if extraEntries.length > 0}
      <table class="border small ank-sheet-table">
        <tbody>
          {#each extraEntries as row (row.key)}
            <tr>
              <th>{row.label}</th>
              <td class="ank-sheet-value">{row.value}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}

    {#if onSetRouteStart || onSetRouteGoal}
      <nav class="row wrap">
        {#if onSetRouteStart}
          <button
            type="button"
            class="border small"
            onclick={() => onSetRouteStart(hit)}
          >
            <i>trip_origin</i>
            <span>出発地に指定</span>
          </button>
        {/if}
        {#if onSetRouteGoal}
          <button
            type="button"
            class="small"
            onclick={() => onSetRouteGoal(hit)}
          >
            <i>flag</i>
            <span>目的地に指定</span>
          </button>
        {/if}
      </nav>
    {/if}
  </article>
{/if}

<style>
  .ank-feature-sheet {
    box-sizing: border-box;
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-sheet-header {
    align-items: flex-start;
    min-inline-size: 0;
  }

  .ank-sheet-icon,
  .ank-sheet-close {
    flex-shrink: 0;
  }

  .ank-sheet-title {
    line-height: 1.35;
    min-inline-size: 0;
    overflow-wrap: anywhere;
    white-space: normal;
  }

  .ank-sheet-chips {
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-sheet-chip {
    max-inline-size: 100%;
    min-inline-size: 0;
  }

  .ank-chip-text {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-sheet-desc {
    overflow-wrap: anywhere;
  }

  .ank-sheet-table {
    inline-size: 100%;
    table-layout: fixed;
  }

  .ank-sheet-table th {
    inline-size: 38%;
    overflow-wrap: anywhere;
    vertical-align: top;
  }

  .ank-sheet-value {
    overflow-wrap: anywhere;
    vertical-align: top;
  }
</style>
