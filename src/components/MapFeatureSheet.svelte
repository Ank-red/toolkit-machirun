<script lang="ts">
  import { resolveCategorySpec } from "../core/layers.ts";
  import type { MapFeatureSheetProps } from "../core/svelteComponentProps.ts";

  let {
    hit,
    onClose,
    onSetRouteStart,
    onSetRouteGoal,
    showTechnicalMeta = false,
  }: MapFeatureSheetProps = $props();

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
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (
      typeof value === "number" ||
      typeof value === "boolean" ||
      typeof value === "bigint"
    ) {
      return String(value);
    }
    return JSON.stringify(value) ?? "";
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
      <i aria-hidden="true" class="primary-text ank-sheet-icon">{spec.icon}</i>
      <h6 class="small max ank-sheet-title">{title}</h6>
      {#if onClose}
        <button
          type="button"
          class="transparent circle small ank-sheet-close"
          aria-label="閉じる"
          onclick={onClose}
        >
          <i aria-hidden="true">close</i>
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
            <i aria-hidden="true">trip_origin</i>
            <span>出発地に指定</span>
          </button>
        {/if}
        {#if onSetRouteGoal}
          <button
            type="button"
            class="small"
            onclick={() => onSetRouteGoal(hit)}
          >
            <i aria-hidden="true">flag</i>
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
    min-inline-size: 0;
    max-inline-size: 100%;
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
    min-inline-size: 0;
    line-height: 1.35;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .ank-sheet-chips {
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-sheet-chip {
    min-inline-size: 0;
    max-inline-size: 100%;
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
    vertical-align: top;
    overflow-wrap: anywhere;
  }

  .ank-sheet-value {
    vertical-align: top;
    overflow-wrap: anywhere;
  }
</style>
