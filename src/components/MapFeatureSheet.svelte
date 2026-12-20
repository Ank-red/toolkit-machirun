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
  }

  let {
    hit,
    onClose = undefined,
    onSetRouteStart = undefined,
    onSetRouteGoal = undefined,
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

  const title = $derived(
    hit?.feature.properties.name ??
      String(
        hit?.feature.id ?? hit?.feature.properties.id ?? "名称未設定の地物",
      ),
  );

  const spec = $derived(resolveCategorySpec(hit?.feature.properties.category));

  const extraEntries = $derived.by(() => {
    if (!hit) return [] as Array<{ key: string; value: string }>;
    return Object.entries(hit.feature.properties)
      .filter(
        ([key, value]) =>
          !RESERVED_KEYS.has(key) &&
          value !== undefined &&
          value !== null &&
          value !== "",
      )
      .map(([key, value]) => ({
        key,
        value:
          typeof value === "object" ? JSON.stringify(value) : String(value),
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
      <span class="chip small border">{hit.geometryType}</span>
      <span class="chip small border">{hit.layerId}</span>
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
              <th>{row.key}</th>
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
