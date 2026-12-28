<script lang="ts">
  import { resolveCategorySpec } from "../core/layers.ts";
  import { isDarkColor } from "../core/mapCanvasRenderer.ts";
  import {
    formatDistanceM,
    formatDurationSec,
  } from "../core/navigationMonitor.ts";
  import type { MapRoutePanelProps } from "../core/svelteComponentProps.ts";
  import type {
    RouteEndpointOption,
    RouteGuidanceManeuver,
    TravelMode,
  } from "../core/types.ts";

  let {
    nodes = [],
    startId = $bindable(""),
    goalId = $bindable(""),
    travelMode = $bindable<TravelMode>("driving"),
    hasCurrentPosition = false,
    currentPositionId = "__current_position__",
    routePlan,
    progress = null,
    onFindRoute = undefined,
    onClearRoute = undefined,
    onSelectStep = undefined,
    onChangeTravelMode = undefined,
  }: MapRoutePanelProps = $props();

  const uid = $props.id();
  let endpointQuery = $state("");

  const TRAVEL_MODE_SPECS: readonly {
    readonly mode: TravelMode;
    readonly label: string;
    readonly icon: string;
  }[] = [
    { mode: "driving", label: "自動車", icon: "directions_car" },
    { mode: "transit", label: "交通機関", icon: "directions_bus" },
    { mode: "walking", label: "徒歩", icon: "directions_walk" },
  ];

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
    "board-transit": "directions_bus",
    "alight-transit": "hail",
    "transfer-transit": "transfer_within_a_station",
    arrive: "flag",
  };

  const SAFE_CSS_COLOR_RE =
    /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([0-9.,%\s/+-]+\)|[a-zA-Z]{3,24})$/;

  function sanitizeCssColor(raw?: string): string | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    return SAFE_CSS_COLOR_RE.test(trimmed) ? trimmed : undefined;
  }

  function resolveBadgeStyle(bgColor?: string): string | undefined {
    const safeColor = sanitizeCssColor(bgColor);
    if (!safeColor) return undefined;
    const textColor = isDarkColor(safeColor) ? "#ffffff" : "#111827";
    return `background-color: ${safeColor}; color: ${textColor};`;
  }

  function resolveLegChipStyle(
    mode: TravelMode,
    rawColor?: string,
  ): string | undefined {
    if (mode !== "transit") return undefined;
    const safeColor = sanitizeCssColor(rawColor);
    return safeColor ? `border-color: ${safeColor};` : undefined;
  }

  function resolveStepIconStyle(rawColor?: string): string | undefined {
    const safeColor = sanitizeCssColor(rawColor);
    return safeColor ? `color: ${safeColor};` : undefined;
  }

  function selectTravelMode(mode: TravelMode): void {
    if (travelMode === mode) return;
    travelMode = mode;
    onChangeTravelMode?.(mode);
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

<article class="border no-elevate ank-route-panel">
  <h6 class="small">経路探索</h6>

  <nav class="row no-wrap ank-travel-modes" aria-label="移動手段">
    {#each TRAVEL_MODE_SPECS as spec (spec.mode)}
      <button
        type="button"
        class={[
          "chip small ank-mode-btn",
          travelMode === spec.mode ? "fill primary" : "border",
        ]}
        aria-pressed={travelMode === spec.mode}
        onclick={() => selectTravelMode(spec.mode)}
      >
        <i aria-hidden="true">{spec.icon}</i>
        <span>{spec.label}</span>
      </button>
    {/each}
  </nav>

  {#if showFilter}
    <div class="field prefix border small">
      <i aria-hidden="true">search</i>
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
      {#if hasCurrentPosition}
        <option value={currentPositionId}>現在地</option>
      {/if}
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
    <i aria-hidden="true">arrow_drop_down</i>
  </div>

  <div class="field label suffix border small">
    <select id={`${uid}-goal`} bind:value={goalId}>
      <option value="">目的地を選択</option>
      {#if hasCurrentPosition}
        <option value={currentPositionId}>現在地</option>
      {/if}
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
    <i aria-hidden="true">arrow_drop_down</i>
  </div>

  <nav class="row wrap">
    <button
      type="button"
      class="small"
      disabled={!canSearch}
      onclick={() => onFindRoute?.(startId, goalId)}
    >
      <i aria-hidden="true">directions</i>
      <span>経路を検索</span>
    </button>
    {#if routePlan && onClearRoute}
      <button type="button" class="border small" onclick={onClearRoute}>
        <i aria-hidden="true">clear</i>
        <span>クリア</span>
      </button>
    {/if}
  </nav>

  {#if routePlan}
    <div class="space"></div>
    <div class="row wrap ank-chip-row">
      <span class="chip small primary-container ank-summary-chip">
        <i aria-hidden="true">straighten</i>
        <span>{formatDistanceM(routePlan.totalDistanceM)}</span>
      </span>
      {#if routePlan.estimatedDurationSec !== undefined}
        <span class="chip small border ank-summary-chip">
          <i aria-hidden="true">schedule</i>
          <span>{formatDurationSec(routePlan.estimatedDurationSec)}</span>
        </span>
      {/if}
      {#if progress?.isOffRoute}
        <span class="chip small error-container ank-summary-chip">
          <i aria-hidden="true">warning</i>
          <span>ルート逸脱 ({formatDistanceM(progress.deviationM)})</span>
        </span>
      {:else if progress?.isArrived}
        <span class="chip small primary-container ank-summary-chip">
          <i aria-hidden="true">check_circle</i>
          <span>目的地付近</span>
        </span>
      {:else if progress}
        <span class="chip small border ank-summary-chip">
          <span>残り {formatDistanceM(progress.remainingDistanceM)}</span>
        </span>
      {/if}
    </div>

    {#if routePlan.legs && routePlan.legs.length > 1}
      <div class="row wrap ank-chip-row">
        {#each routePlan.legs as leg, idx (idx)}
          <span
            class="chip small border ank-summary-chip"
            style={resolveLegChipStyle(leg.mode, leg.color)}
          >
            <i aria-hidden="true">
              {leg.mode === "transit"
                ? "directions_bus"
                : leg.mode === "walking"
                  ? "directions_walk"
                  : "directions_car"}
            </i>
            <span>
              {leg.mode === "transit"
                ? (leg.lineName ?? "路線")
                : formatDistanceM(leg.distanceM)}
            </span>
          </span>
        {/each}
      </div>
    {/if}

    <div class="list border ank-step-list">
      {#each routePlan.steps as step (step.index)}
        <button
          type="button"
          class={[
            "transparent row ank-step-btn",
            progress?.nextStepIndex === step.index && "primary-container",
          ]}
          onclick={() => onSelectStep?.(step)}
        >
          <i
            aria-hidden="true"
            class="small ank-step-icon"
            style={resolveStepIconStyle(step.transitColor)}
          >
            {MANEUVER_ICONS[step.maneuver]}
          </i>
          <span class="max left-align ank-step-text">
            {#if step.transitLineName}
              <span
                class="ank-line-badge"
                style={resolveBadgeStyle(step.transitColor)}
              >
                {step.transitLineName}
              </span>
            {/if}
            {step.instruction}
          </span>
          {#if progress?.nextStepIndex === step.index && progress.distanceToNextStepM > 0}
            <span class="small-text ank-step-dist">
              あと {formatDistanceM(progress.distanceToNextStepM)}
            </span>
          {:else if step.distanceM > 0}
            <span class="small-text ank-step-dist"
              >{formatDistanceM(step.distanceM)}</span
            >
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</article>

<style>
  .ank-route-panel {
    box-sizing: border-box;
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-route-panel :global(.field),
  .ank-route-panel select,
  .ank-step-list {
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-travel-modes {
    gap: 0.25rem;
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-mode-btn {
    flex: 1 1 0;
    justify-content: center;
    gap: 0.25rem;
    min-inline-size: 0;
    margin: 0;
    padding-inline: 0.4rem;
    white-space: nowrap;
  }

  .ank-mode-btn > i {
    flex-shrink: 0;
    font-size: 1rem;
  }

  .ank-mode-btn > span {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-chip-row {
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-summary-chip {
    min-inline-size: 0;
    max-inline-size: 100%;
  }

  .ank-summary-chip > i {
    flex-shrink: 0;
  }

  .ank-summary-chip > span {
    min-inline-size: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ank-step-btn {
    align-items: flex-start;
    gap: 0.5rem;
    inline-size: 100%;
    min-inline-size: 0;
    block-size: auto;
    min-block-size: 2.5rem;
    margin: 0;
    padding-block: 0.55rem;
    padding-inline: 0.75rem;
    text-align: start;
    white-space: normal;
    border-radius: 0;
  }

  .ank-step-icon {
    flex-shrink: 0;
    margin-block-start: 0.1rem;
    white-space: nowrap;
  }

  .ank-step-text {
    flex: 1 1 auto;
    min-inline-size: 0;
    line-height: 1.4;
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .ank-step-dist {
    flex-shrink: 0;
    margin-block-start: 0.1rem;
    white-space: nowrap;
  }

  .ank-line-badge {
    display: inline-block;
    max-inline-size: min(100%, 10rem);
    margin-inline-end: 0.35rem;
    padding: 0.05rem 0.35rem;
    overflow: hidden;
    font-size: 0.72rem;
    font-weight: 600;
    text-overflow: ellipsis;
    vertical-align: middle;
    white-space: nowrap;
    color: var(--on-primary, #ffffff);
    background-color: var(--primary);
    border-radius: 0.25rem;
  }
</style>
