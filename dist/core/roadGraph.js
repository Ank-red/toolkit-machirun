import {
  extractPolylines,
  intersectSegments2D,
  pushEdgeIfValid,
} from "./roadGraphExtract.js";
import { SpatialBoxGrid } from "./roadGraphSpatial.js";
export const DEFAULT_SNAP_TOLERANCE_M = 1.5;
export const DEFAULT_GRADE_SEPARATION_M = 2.5;
export const ROUTING_EPSILON = 0.000001;
export function buildRoadGraphFromGeoJson(inputs, options = {}) {
  const snapToleranceM = Math.max(
    0.01,
    options.snapToleranceM ?? DEFAULT_SNAP_TOLERANCE_M,
  );
  const gradeSeparationM = Math.max(
    0.01,
    options.gradeSeparationM ?? DEFAULT_GRADE_SEPARATION_M,
  );
  const defaultOneWay = options.defaultOneWay ?? false;
  const polylines = extractPolylines(inputs, options, defaultOneWay);
  const nodeGrid = new SpatialBoxGrid(Math.max(16, snapToleranceM * 8));
  const nodes = [];
  const getOrCreateNode = (p, layerId, allowedNodeIds) => {
    let best = null;
    let bestDist = snapToleranceM;
    const candidateIds = nodeGrid.query(
      p.x - snapToleranceM,
      p.x + snapToleranceM,
      p.z - snapToleranceM,
      p.z + snapToleranceM,
    );
    for (const idx of candidateIds) {
      const node = nodes[idx];
      if (allowedNodeIds && !allowedNodeIds.has(node.id)) continue;
      if (Math.abs(node.y - p.y) > gradeSeparationM) continue;
      const d = Math.hypot(node.x - p.x, node.z - p.z);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }
    if (best) return best;
    const createdIdx = nodes.length;
    const created = {
      id: `n${createdIdx}`,
      x: p.x,
      y: p.y,
      z: p.z,
      layerId,
    };
    nodes.push(created);
    nodeGrid.insert(createdIdx, { minX: p.x, maxX: p.x, minZ: p.z, maxZ: p.z });
    allowedNodeIds?.add(created.id);
    return created;
  };
  const polylineSplits = new Map();
  const addSplit = (polyIdx, segIndex, t, nodeId) => {
    const list = polylineSplits.get(polyIdx) ?? [];
    if (
      !list.some(
        (item) =>
          item.segIndex === segIndex &&
          (item.nodeId === nodeId || Math.abs(item.t - t) < ROUTING_EPSILON),
      )
    ) {
      list.push({ segIndex, t, nodeId });
      polylineSplits.set(polyIdx, list);
    }
  };
  const tunnelNodeIds = new Set();
  const nonTunnelNodeIds = new Set();
  const endpointNodeIds = polylines.map((poly) => {
    const start = getOrCreateNode(poly.points[0], poly.layerId).id;
    const end = getOrCreateNode(
      poly.points[poly.points.length - 1],
      poly.layerId,
    ).id;
    const bucket = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    bucket.add(start);
    bucket.add(end);
    return { start, end };
  });
  const { segEntries, segGrid } = buildIndexedSegments(
    polylines,
    snapToleranceM,
  );
  const splitCtx = {
    polylines,
    nodes,
    nodeGrid,
    segEntries,
    segGrid,
    endpointNodeIds,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    getOrCreateScopedNode: getOrCreateNode,
    addSplit,
  };
  collectTJunctionSplits(splitCtx);
  collectCrossingSplits(splitCtx);
  collectIntermediateVertexSnaps(splitCtx);
  const nodeMap = new Map();
  for (const n of nodes) nodeMap.set(n.id, n);
  const edges = buildEdgesFromPolylines(
    polylines,
    endpointNodeIds,
    polylineSplits,
    nodeMap,
  );
  return {
    schemaVersion: 1,
    nodes: nodes.map((n) => ({
      id: n.id,
      x: n.x,
      z: n.z,
      y: n.y,
      layerId: n.layerId,
    })),
    edges,
  };
}
export function distance3D(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
}
export function computePolylineLength3D(points) {
  let len = 0;
  for (let i = 1; i < points.length; i += 1) {
    len += distance3D(points[i - 1], points[i]);
  }
  return len;
}
export function nodeToPoint(node) {
  return { x: node.x, y: node.y, z: node.z };
}
export function getEdgePoints(edge, nodeMap) {
  if (edge.points && edge.points.length >= 2) {
    return edge.points;
  }
  const from = nodeMap.get(edge.from);
  const to = nodeMap.get(edge.to);
  if (!from || !to) return [];
  return [nodeToPoint(from), nodeToPoint(to)];
}
export function projectPointToSegment2D(p, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dz * dz;
  if (lenSq <= ROUTING_EPSILON) {
    return {
      x: a.x,
      z: a.z,
      t: 0,
      distanceM: Math.hypot(p.x - a.x, p.z - a.z),
    };
  }
  const rawT = ((p.x - a.x) * dx + (p.z - a.z) * dz) / lenSq;
  const t = Math.min(1, Math.max(0, rawT));
  const x = a.x + t * dx;
  const z = a.z + t * dz;
  return { x, z, t, distanceM: Math.hypot(p.x - x, p.z - z) };
}
function buildIndexedSegments(polylines, snapToleranceM) {
  const segEntries = [];
  const segGrid = new SpatialBoxGrid(Math.max(32, snapToleranceM * 16));
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx];
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const a = poly.points[s];
      const b = poly.points[s + 1];
      const entryId = segEntries.length;
      segEntries.push({
        polyIdx: pIdx,
        segIdx: s,
        a,
        b,
        isTunnel: poly.isTunnel,
      });
      segGrid.insert(entryId, {
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minZ: Math.min(a.z, b.z),
        maxZ: Math.max(a.z, b.z),
      });
    }
  }
  return { segEntries, segGrid };
}
function collectTJunctionSplits(ctx) {
  const {
    polylines,
    nodes,
    nodeGrid,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    addSplit,
  } = ctx;
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx];
    const allowedNodeIds = poly.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const a = poly.points[s];
      const b = poly.points[s + 1];
      const candIds = nodeGrid.query(
        Math.min(a.x, b.x) - snapToleranceM,
        Math.max(a.x, b.x) + snapToleranceM,
        Math.min(a.z, b.z) - snapToleranceM,
        Math.max(a.z, b.z) + snapToleranceM,
      );
      for (const nIdx of candIds) {
        const node = nodes[nIdx];
        if (!allowedNodeIds.has(node.id)) continue;
        const proj = projectPointToSegment2D(node, a, b);
        const normalized = normalizePolylineSplit(
          s,
          proj.t,
          poly.points.length,
        );
        if (!normalized) continue;
        const interpY = a.y + (b.y - a.y) * proj.t;
        if (
          Math.abs(node.y - interpY) <= gradeSeparationM &&
          proj.distanceM <= snapToleranceM
        ) {
          addSplit(pIdx, normalized.segIndex, normalized.t, node.id);
        }
      }
    }
  }
}
function collectCrossingSplits(ctx) {
  const {
    polylines,
    segEntries,
    segGrid,
    tunnelNodeIds,
    nonTunnelNodeIds,
    gradeSeparationM,
    getOrCreateScopedNode,
    addSplit,
  } = ctx;
  for (let ea = 0; ea < segEntries.length; ea += 1) {
    const segA = segEntries[ea];
    const polyA = polylines[segA.polyIdx];
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    const candIds = segGrid.query(
      Math.min(segA.a.x, segA.b.x) - ROUTING_EPSILON,
      Math.max(segA.a.x, segA.b.x) + ROUTING_EPSILON,
      Math.min(segA.a.z, segA.b.z) - ROUTING_EPSILON,
      Math.max(segA.a.z, segA.b.z) + ROUTING_EPSILON,
    );
    for (const eb of candIds) {
      if (eb <= ea) continue;
      const segB = segEntries[eb];
      if (segB.polyIdx === segA.polyIdx || segA.isTunnel !== segB.isTunnel) {
        continue;
      }
      const hit = intersectSegments2D(segA.a, segA.b, segB.a, segB.b);
      if (!hit) continue;
      const yA = segA.a.y + (segA.b.y - segA.a.y) * hit.ta;
      const yB = segB.a.y + (segB.b.y - segB.a.y) * hit.tb;
      if (Math.abs(yA - yB) > gradeSeparationM) continue;
      const polyB = polylines[segB.polyIdx];
      const normA = normalizePolylineSplit(
        segA.segIdx,
        hit.ta,
        polyA.points.length,
      );
      const normB = normalizePolylineSplit(
        segB.segIdx,
        hit.tb,
        polyB.points.length,
      );
      if (!normA && !normB) continue;
      const node = getOrCreateScopedNode(
        { x: hit.x, y: (yA + yB) * 0.5, z: hit.z },
        polyA.layerId,
        allowedNodeIds,
      );
      if (normA) addSplit(segA.polyIdx, normA.segIndex, normA.t, node.id);
      if (normB) addSplit(segB.polyIdx, normB.segIndex, normB.t, node.id);
    }
  }
}
function collectIntermediateVertexSnaps(ctx) {
  const {
    polylines,
    segEntries,
    segGrid,
    endpointNodeIds,
    tunnelNodeIds,
    nonTunnelNodeIds,
    snapToleranceM,
    gradeSeparationM,
    getOrCreateScopedNode,
    addSplit,
  } = ctx;
  for (let i = 0; i < polylines.length; i += 1) {
    const polyA = polylines[i];
    if (polyA.points.length < 3) continue;
    const allowedNodeIds = polyA.isTunnel ? tunnelNodeIds : nonTunnelNodeIds;
    for (let va = 1; va < polyA.points.length - 1; va += 1) {
      const pt = polyA.points[va];
      const candIds = segGrid.query(
        pt.x - snapToleranceM,
        pt.x + snapToleranceM,
        pt.z - snapToleranceM,
        pt.z + snapToleranceM,
      );
      for (const eb of candIds) {
        const segB = segEntries[eb];
        if (segB.polyIdx === i || polyA.isTunnel !== segB.isTunnel) continue;
        const proj = projectPointToSegment2D(pt, segB.a, segB.b);
        if (proj.distanceM > snapToleranceM) continue;
        const interpY = segB.a.y + (segB.b.y - segB.a.y) * proj.t;
        if (Math.abs(pt.y - interpY) > gradeSeparationM) continue;
        const polyB = polylines[segB.polyIdx];
        const normB = normalizePolylineSplit(
          segB.segIdx,
          proj.t,
          polyB.points.length,
        );
        if (!normB) {
          const endNodeId =
            segB.segIdx === 0 && proj.t <= ROUTING_EPSILON
              ? endpointNodeIds[segB.polyIdx].start
              : endpointNodeIds[segB.polyIdx].end;
          addSplit(i, va - 1, 1, endNodeId);
          continue;
        }
        const node = getOrCreateScopedNode(pt, polyA.layerId, allowedNodeIds);
        addSplit(i, va - 1, 1, node.id);
        addSplit(segB.polyIdx, normB.segIndex, normB.t, node.id);
      }
    }
  }
}
function normalizePolylineSplit(segIndex, t, pointCount) {
  const lastSegIndex = pointCount - 2;
  if (segIndex === 0 && t <= ROUTING_EPSILON) return null;
  if (segIndex === lastSegIndex && t >= 1 - ROUTING_EPSILON) return null;
  if (segIndex > 0 && t <= ROUTING_EPSILON) {
    return { segIndex: segIndex - 1, t: 1 };
  }
  if (segIndex < lastSegIndex && t >= 1 - ROUTING_EPSILON) {
    return { segIndex, t: 1 };
  }
  return { segIndex, t };
}
function buildEdgesFromPolylines(
  polylines,
  endpointNodeIds,
  polylineSplits,
  nodeMap,
) {
  const edges = [];
  for (let pIdx = 0; pIdx < polylines.length; pIdx += 1) {
    const poly = polylines[pIdx];
    const endpoints = endpointNodeIds[pIdx];
    const splits = (polylineSplits.get(pIdx) ?? []).sort((a, b) =>
      a.segIndex !== b.segIndex ? a.segIndex - b.segIndex : a.t - b.t,
    );
    const startNode = nodeMap.get(endpoints.start);
    let currentFromId = startNode.id;
    let currentPoints = [nodeToPoint(startNode)];
    let splitCursor = 0;
    for (let s = 0; s < poly.points.length - 1; s += 1) {
      const b = poly.points[s + 1];
      let splitReachedSegmentEnd = false;
      while (
        splitCursor < splits.length &&
        splits[splitCursor].segIndex === s
      ) {
        const split = splits[splitCursor];
        splitCursor += 1;
        if (split.t >= 1 - ROUTING_EPSILON) {
          splitReachedSegmentEnd = true;
        }
        if (split.nodeId === currentFromId) continue;
        const targetNode = nodeMap.get(split.nodeId);
        const targetPt = nodeToPoint(targetNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1], targetPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(targetPt);
        }
        pushEdgeIfValid({
          edges,
          fromId: currentFromId,
          toId: targetNode.id,
          points: currentPoints,
          poly,
          computeLength: computePolylineLength3D,
        });
        currentFromId = targetNode.id;
        currentPoints = [targetPt];
      }
      if (s < poly.points.length - 2) {
        if (
          !splitReachedSegmentEnd &&
          distance3D(currentPoints[currentPoints.length - 1], b) >
            ROUTING_EPSILON
        ) {
          currentPoints.push(b);
        }
      } else {
        const endNode = nodeMap.get(endpoints.end);
        const endPt = nodeToPoint(endNode);
        if (
          distance3D(currentPoints[currentPoints.length - 1], endPt) >
          ROUTING_EPSILON
        ) {
          currentPoints.push(endPt);
        }
        pushEdgeIfValid({
          edges,
          fromId: currentFromId,
          toId: endNode.id,
          points: currentPoints,
          poly,
          computeLength: computePolylineLength3D,
        });
      }
    }
  }
  return edges;
}
