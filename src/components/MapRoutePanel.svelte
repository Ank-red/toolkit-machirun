<script lang="ts">
  import { resolveCategorySpec } from "../core/layers.ts";
  import type {
    RouteEndpointOption,
    RouteGuidanceManeuver,
    RouteGuidanceStep,
    RoutePlan,
    RouteProgress,
  } from "../core/types.ts";

  interface Props {
    /** 出発地／目的地候補一覧 */
    nodes?: readonly RouteEndpointOption[];
    /** 選択中の出発地 ID（`$bindable`） */
    startId?: string;
    /** 選択中の目的地 ID（`$bindable`） */
    goalId?: string;
    /** 探索結果の経路計画（未探索時は `null`） */
    routePlan: RoutePlan | null;
    /** 現在地の進行状況（省略可） */
    progress?: RouteProgress | null;
    /** 経路探索ボタン押下時のコールバック */
    onFindRoute?: (startId: string, goalId: string) => void;
    /** 経路クリア時のコールバック */
    onClearRoute?: () => void;
    /** 案内ステップ選択時のコールバック */
    onSelectStep?: (step: RouteGuidanceStep) => void;
  }

  let {
    nodes = [],
    startId = $bindable(""),
    goalId = $bindable(""),
    routePlan,
    progress = null,
    onFindRoute = undefined,
    onClearRoute = undefined,
    onSelectStep = undefined,
  }: Props = $props();

  const uid = $props.id();
  let endpointQuery = $state("");

  const MANEUVER_ICONS: Record<RouteGuidanceManeuver, string> = {
    depart: "trip_origin",
    straight: "straight",
    "slight-right": "turn_slight_right",
    right: "turn_right",
    "sharp-right": "turn_sharp_right",
    uturn: "u_turn_right",
    "sharp-left": "turn_sharp_left",
    left: "turn_left",
    "slight-left": "turn_slight_left",
    arrive: "flag",
  };

  function formatDistance(distanceM: number): string {
    if (!Number.isFinite(distanceM)) return "-";
    if (distanceM >= 1000) {
      return `${(distanceM / 1000).toFixed(2)} km`;
    }
    return `${Math.round(distanceM)} m`;
  }

  function formatDuration(sec: number): string {
    const minutes = Math.max(1, Math.round(sec / 60));
    return `約 ${minutes} 分`;
  }

  const showFilter = $derived(nodes.length > 12);
  const hasCategories = $derived(nodes.some((n) => n.category !== undefined));

  const filteredNodes = $derived.by(() => {
    const q = endpointQuery.trim().toLowerCase();
    if (!showFilter || !q) return nodes;
    return nodes.filter(
      (n) =>
        n.label.toLowerCase().includes(q) ||
        n.id === startId ||
        n.id === goalId,
    );
  });

  const groupedNodes = $derived.by(() => {
    if (!hasCategories) {
      return [] as Array<{ label: string; items: RouteEndpointOption[] }>;
    }
    const groups = new Map<string, RouteEndpointOption[]>();
    for (const node of filteredNodes) {
      const label = resolveCategorySpec(node.category).label;
      const list = groups.get(label);
      if (list) list.push(node);
      else groups.set(label, [node]);
    }
    return [...groups.entries()].map(([label, items]) => ({ label, items }));
  });

  const canSearch = $derived(
    startId.trim().length > 0 && goalId.trim().length > 0 && startId !== goalId,
  );
</script>

<article class="border no-elevate">
  <h6 class="small">経路探索</h6>

  {#if showFilter}
    <div class="field prefix border small">
      <i>search</i>
      <input
        type="search"
        placeholder="スポット名で絞り込み"
        bind:value={endpointQuery}
      />
    </div>
  {/if}

  <div class="field label suffix border small">
    <select id={`${uid}-start`} bind:value={startId}>
      <option value="">出発地を選択</option>
      {#if hasCategories}
        {#each groupedNodes as group (group.label)}
          <optgroup label={group.label}>
            {#each group.items as node (node.id)}
              <option value={node.id}>{node.label}</option>
            {/each}
          </optgroup>
        {/each}
      {:else}
        {#each filteredNodes as node (node.id)}
          <option value={node.id}>{node.label}</option>
        {/each}
      {/if}
    </select>
    <label for={`${uid}-start`}>出発地</label>
    <i>arrow_drop_down</i>
  </div>

  <div class="field label suffix border small">
    <select id={`${uid}-goal`} bind:value={goalId}>
      <option value="">目的地を選択</option>
      {#if hasCategories}
        {#each groupedNodes as group (group.label)}
          <optgroup label={group.label}>
            {#each group.items as node (node.id)}
              <option value={node.id}>{node.label}</option>
            {/each}
          </optgroup>
        {/each}
      {:else}
        {#each filteredNodes as node (node.id)}
          <option value={node.id}>{node.label}</option>
        {/each}
      {/if}
    </select>
    <label for={`${uid}-goal`}>目的地</label>
    <i>arrow_drop_down</i>
  </div>

  <nav class="row wrap">
    <button
      type="button"
      class="small"
      disabled={!canSearch}
      onclick={() => onFindRoute?.(startId, goalId)}
    >
      <i>directions</i>
      <span>経路を検索</span>
    </button>
    {#if routePlan && onClearRoute}
      <button type="button" class="border small" onclick={onClearRoute}>
        <i>clear</i>
        <span>クリア</span>
      </button>
    {/if}
  </nav>

  {#if routePlan}
    <div class="space"></div>
    <div class="row wrap">
      <span class="chip small primary-container">
        <i>straighten</i>
        <span>{formatDistance(routePlan.totalDistanceM)}</span>
      </span>
      {#if routePlan.estimatedDurationSec !== undefined}
        <span class="chip small border">
          <i>schedule</i>
          <span>{formatDuration(routePlan.estimatedDurationSec)}</span>
        </span>
      {/if}
      {#if progress?.isOffRoute}
        <span class="chip small error-container">
          <i>warning</i>
          <span>ルート逸脱 ({formatDistance(progress.deviationM)})</span>
        </span>
      {:else if progress?.isArrived}
        <span class="chip small primary-container">
          <i>check_circle</i>
          <span>目的地付近</span>
        </span>
      {:else if progress}
        <span class="chip small border">
          <span>残り {formatDistance(progress.remainingDistanceM)}</span>
        </span>
      {/if}
    </div>

    <div class="list border">
      {#each routePlan.steps as step (step.index)}
        <button
          type="button"
          class={[
            "transparent row padding ank-step-btn",
            progress?.nextStepIndex === step.index && "primary-container",
          ]}
          onclick={() => onSelectStep?.(step)}
        >
          <i class="small">{MANEUVER_ICONS[step.maneuver]}</i>
          <span class="max left-align ank-step-text">{step.instruction}</span>
          {#if step.distanceM > 0}
            <span class="small-text">{formatDistance(step.distanceM)}</span>
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</article>

<style>
  .ank-step-btn {
    border-radius: 0;
    inline-size: 100%;
    margin: 0;
    min-inline-size: 0;
  }

  .ank-step-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
