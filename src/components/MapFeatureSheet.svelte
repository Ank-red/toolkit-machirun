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
  <article class="border no-elevate">
    <div class="row">
      <i class="primary-text">{spec.icon}</i>
      <h6 class="small max ank-sheet-title">{title}</h6>
      {#if onClose}
        <button
          type="button"
          class="transparent circle small"
          aria-label="閉じる"
          onclick={onClose}
        >
          <i>close</i>
        </button>
      {/if}
    </div>

    <div class="row wrap">
      <span class="chip small">{spec.label}</span>
      {#if showTechnicalMeta}
        <span class="chip small border">{hit.geometryType}</span>
        <span class="chip small border">{hit.layerId}</span>
      {/if}
      {#if hit.feature.properties.tags}
        {#each hit.feature.properties.tags as tag (tag)}
          <span class="chip small">{tag}</span>
        {/each}
      {/if}
    </div>

    {#if hit.feature.properties.description}
      <p>{hit.feature.properties.description}</p>
    {/if}

    {#if extraEntries.length > 0}
      <table class="border small">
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
  .ank-sheet-title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-sheet-value {
    overflow-wrap: anywhere;
  }
</style>
