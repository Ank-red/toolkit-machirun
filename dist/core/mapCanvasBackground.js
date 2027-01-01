import {
  computeViewportMetersPerPixel,
  computeVisibleXyzTiles,
  expandTileUrlTemplate,
  projectGeoToScreen,
} from "./geo.js";
import { MAP_FONT_FAMILY } from "./mapCanvasLabels.js";
const SCALE_BAR_CANDIDATES_M = [50, 100, 200, 500, 1000];
const DEG_TO_RAD = Math.PI / 180;
const MAX_IMAGE_LATITUDE_STRIPS = 32;
const DEFAULT_CANVAS_THEME_FALLBACK = {
  bgSurface: "#1d1b20",
  outlineColor: "#49454f",
  primaryColor: "#6750a4",
  onSurfaceColor: "#e6e1e5",
};
function splitTopLevelLightDarkArgs(inner) {
  let depth = 0;
  let commaIdx = -1;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      if (depth === 0) return null;
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      if (commaIdx !== -1) return null;
      commaIdx = i;
    }
  }
  if (depth !== 0 || commaIdx === -1) return null;
  const lightPart = inner.slice(0, commaIdx).trim();
  const darkPart = inner.slice(commaIdx + 1).trim();
  return lightPart && darkPart ? [lightPart, darkPart] : null;
}
export function resolveCanvasCssColor(rawColor, fallback, preferDark = true) {
  const trimmed = rawColor?.trim() ?? "";
  if (
    !trimmed ||
    trimmed === "transparent" ||
    trimmed === "rgba(0, 0, 0, 0)" ||
    trimmed === "rgba(0,0,0,0)"
  ) {
    return fallback;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("light-dark(") && trimmed.endsWith(")")) {
    const inner = trimmed.slice("light-dark(".length, -1);
    const pair = splitTopLevelLightDarkArgs(inner);
    if (!pair) return fallback;
    return resolveCanvasCssColor(
      preferDark ? pair[1] : pair[0],
      fallback,
      preferDark,
    );
  }
  if (lower.includes("var(") || lower.includes("light-dark(")) {
    return fallback;
  }
  return trimmed;
}
export function resolveCanvasThemeColors(
  input,
  fallback = DEFAULT_CANVAS_THEME_FALLBACK,
  preferDark = true,
) {
  return {
    bgSurface: resolveCanvasCssColor(
      input.bgSurface,
      fallback.bgSurface,
      preferDark,
    ),
    outlineColor: resolveCanvasCssColor(
      input.outlineColor,
      fallback.outlineColor,
      preferDark,
    ),
    primaryColor: resolveCanvasCssColor(
      input.primaryColor,
      fallback.primaryColor,
      preferDark,
    ),
    onSurfaceColor: resolveCanvasCssColor(
      input.onSurfaceColor,
      fallback.onSurfaceColor,
      preferDark,
    ),
  };
}
export function getParentTileCoord(tile, parentZoom) {
  const safeParentZ = Math.floor(parentZoom);
  if (
    !Number.isFinite(safeParentZ) ||
    safeParentZ < 0 ||
    safeParentZ > tile.z
  ) {
    return null;
  }
  if (safeParentZ === tile.z) {
    return { z: tile.z, x: tile.x, y: tile.y };
  }
  const scale = 2 ** (tile.z - safeParentZ);
  return {
    z: safeParentZ,
    x: Math.floor(tile.x / scale),
    y: Math.floor(tile.y / scale),
  };
}
export function computeOverzoomTileCrop(
  target,
  parent,
  sourceWidthPx,
  sourceHeightPx = sourceWidthPx,
) {
  if (
    parent.z > target.z ||
    parent.z < 0 ||
    !Number.isFinite(sourceWidthPx) ||
    !Number.isFinite(sourceHeightPx) ||
    sourceWidthPx <= 0 ||
    sourceHeightPx <= 0
  ) {
    return null;
  }
  const scale = 2 ** (target.z - parent.z);
  const expectedParentX = Math.floor(target.x / scale);
  const expectedParentY = Math.floor(target.y / scale);
  if (expectedParentX !== parent.x || expectedParentY !== parent.y) {
    return null;
  }
  const offsetX = target.x - parent.x * scale;
  const offsetY = target.y - parent.y * scale;
  const sw = sourceWidthPx / scale;
  const sh = sourceHeightPx / scale;
  return {
    sx: offsetX * sw,
    sy: offsetY * sh,
    sw,
    sh,
  };
}
export function getBearingDeg(vp) {
  return vp.bearingDeg !== undefined && Number.isFinite(vp.bearingDeg)
    ? vp.bearingDeg
    : 0;
}
export function drawMapBackground(params) {
  const { ctx, viewport, background, theme } = params;
  if (background.kind === "none") {
    drawFallbackGrid(ctx, viewport, theme.outlineColor);
    return;
  }
  if (background.kind === "image") {
    const entry = params.getBackgroundImage(background.imageUrl);
    const isRotated = getBearingDeg(viewport) !== 0;
    withCanvasRotation(ctx, viewport, (unrotatedVp) => {
      const rect = boundsToScreenRect(background.bounds, unrotatedVp);
      if (entry?.status === "loaded" && rect.w > 0 && rect.h > 0) {
        const drawn = drawMercatorImageStrips({
          ctx,
          image: entry.image,
          bounds: background.bounds,
          rect,
          unrotatedVp,
          alpha: Math.max(0, Math.min(1, background.opacity ?? 1)),
          isRotated,
        });
        if (drawn) return;
      }
      drawPlaceholderRect({
        ctx,
        rect,
        outlineColor: theme.outlineColor,
        labelColor: theme.onSurfaceColor,
        label: entry?.status === "error" ? "画像読込失敗" : "背景画像読込中",
      });
    });
    return;
  }
  const safeMinZoom = Math.max(0, Math.min(22, Math.floor(background.minZoom)));
  const safeMaxZoom = Math.max(
    safeMinZoom,
    Math.min(22, Math.floor(background.maxZoom)),
  );
  const nativeMaxZoom =
    background.maxNativeZoom !== undefined &&
    Number.isFinite(background.maxNativeZoom)
      ? Math.max(
          safeMinZoom,
          Math.min(safeMaxZoom, Math.floor(background.maxNativeZoom)),
        )
      : safeMaxZoom;
  const tileSize = background.tileSize ?? 256;
  const tiles = computeVisibleXyzTiles(viewport, {
    tileUrlTemplate: background.tileUrlTemplate,
    minZoom: safeMinZoom,
    maxZoom: safeMaxZoom,
    ...(background.bounds ? { bounds: background.bounds } : {}),
    ...(background.tileSize ? { tileSize: background.tileSize } : {}),
    maxTiles: 64,
  });
  const alpha = Math.max(0, Math.min(1, background.opacity ?? 1));
  withCanvasRotation(ctx, viewport, (unrotatedVp) => {
    for (const tile of tiles) {
      const rect = boundsToScreenRect(tile.bounds, unrotatedVp);
      if (rect.w <= 0 || rect.h <= 0) continue;
      const requestedCoord =
        tile.z > nativeMaxZoom
          ? (getParentTileCoord(tile, nativeMaxZoom) ?? tile)
          : tile;
      const requestedUrl =
        requestedCoord.z === tile.z
          ? tile.url
          : expandTileUrlTemplate(
              background.tileUrlTemplate,
              requestedCoord.z,
              requestedCoord.x,
              requestedCoord.y,
            );
      const entry = params.getTileImage(requestedUrl);
      if (entry?.status === "loaded") {
        drawTileWithCrop({
          ctx,
          image: entry.image,
          targetCoord: tile,
          sourceCoord: requestedCoord,
          fallbackTileSize: tileSize,
          rect,
          alpha,
        });
        continue;
      }
      const fallback = params.peekTileImage
        ? findLoadedAncestorTile({
            target: tile,
            startZoom: requestedCoord.z - 1,
            minZoom: safeMinZoom,
            tileUrlTemplate: background.tileUrlTemplate,
            peekTileImage: params.peekTileImage,
          })
        : null;
      if (fallback) {
        drawTileWithCrop({
          ctx,
          image: fallback.entry.image,
          targetCoord: tile,
          sourceCoord: fallback.coord,
          fallbackTileSize: tileSize,
          rect,
          alpha,
        });
        continue;
      }
      drawPlaceholderRect({
        ctx,
        rect,
        outlineColor: theme.outlineColor,
        labelColor: theme.onSurfaceColor,
        label:
          entry?.status === "error"
            ? `${requestedCoord.z}/${requestedCoord.x}/${requestedCoord.y} (エラー)`
            : `${requestedCoord.z}/${requestedCoord.x}/${requestedCoord.y}`,
      });
    }
  });
}
export function drawMapScaleBar(ctx, vp, theme) {
  if (vp.widthPx < 180 || vp.heightPx < 120) return;
  const metersPerPx = computeViewportMetersPerPixel(vp);
  if (!Number.isFinite(metersPerPx) || metersPerPx <= 0) return;
  let chosenM = SCALE_BAR_CANDIDATES_M[0];
  let barWidthPx = chosenM / metersPerPx;
  for (const candidate of SCALE_BAR_CANDIDATES_M) {
    const px = candidate / metersPerPx;
    if (px <= 150) {
      chosenM = candidate;
      barWidthPx = px;
    }
  }
  if (barWidthPx < 24) return;
  const x = 16;
  const y = vp.heightPx - 16;
  const label = chosenM >= 1000 ? `${chosenM / 1000} km` : `${chosenM} m`;
  ctx.save();
  ctx.lineCap = "square";
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(x, y - 6);
    ctx.lineTo(x, y);
    ctx.lineTo(x + barWidthPx, y);
    ctx.lineTo(x + barWidthPx, y - 6);
    ctx.stroke();
  };
  ctx.strokeStyle = theme.bgSurface;
  ctx.lineWidth = 4;
  trace();
  ctx.strokeStyle = theme.onSurfaceColor;
  ctx.lineWidth = 1.5;
  trace();
  ctx.font = `11px ${MAP_FONT_FAMILY}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.bgSurface;
  ctx.strokeText(label, x, y - 5);
  ctx.fillStyle = theme.onSurfaceColor;
  ctx.fillText(label, x, y - 5);
  ctx.restore();
}
function withCanvasRotation(ctx, vp, drawFn) {
  const bearing = getBearingDeg(vp);
  if (bearing === 0) {
    drawFn(vp);
    return;
  }
  const cx = vp.widthPx * 0.5;
  const cy = vp.heightPx * 0.5;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-bearing * DEG_TO_RAD);
  ctx.translate(-cx, -cy);
  drawFn({ ...vp, bearingDeg: 0 });
  ctx.restore();
}
function drawFallbackGrid(ctx, vp, outlineColor) {
  const frac = vp.zoom - Math.floor(vp.zoom);
  const majorStep = Math.round(64 + frac * 64);
  const minorStep = majorStep * 0.5;
  const cx = vp.widthPx * 0.5;
  const cy = vp.heightPx * 0.5;
  const halfSpan = Math.hypot(vp.widthPx, vp.heightPx) * 0.5 + majorStep;
  withCanvasRotation(ctx, vp, () => {
    const startX = cx - Math.ceil(halfSpan / minorStep) * minorStep;
    const endX = cx + halfSpan;
    const startY = cy - Math.ceil(halfSpan / minorStep) * minorStep;
    const endY = cy + halfSpan;
    ctx.save();
    ctx.strokeStyle = outlineColor;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.08;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += minorStep) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY; y += minorStep) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
    const startMajX = cx - Math.ceil(halfSpan / majorStep) * majorStep;
    const startMajY = cy - Math.ceil(halfSpan / majorStep) * majorStep;
    ctx.globalAlpha = 0.16;
    ctx.beginPath();
    for (let x = startMajX; x <= endX; x += majorStep) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }
    for (let y = startMajY; y <= endY; y += majorStep) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }
    ctx.stroke();
    ctx.restore();
  });
}
function drawPlaceholderRect(params) {
  const { ctx, rect, outlineColor, labelColor, label } = params;
  const { x, y, w, h } = rect;
  if (w <= 2 || h <= 2) return;
  ctx.save();
  ctx.strokeStyle = outlineColor;
  ctx.globalAlpha = 0.45;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
  ctx.setLineDash([]);
  if (w >= 64 && h >= 28) {
    ctx.fillStyle = labelColor;
    ctx.globalAlpha = 0.55;
    ctx.font = `11px ${MAP_FONT_FAMILY}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + w * 0.5, y + h * 0.5);
  }
  ctx.restore();
}
function boundsToScreenRect(bounds, vp) {
  const nw = projectGeoToScreen({ lon: bounds.minLon, lat: bounds.maxLat }, vp);
  const se = projectGeoToScreen({ lon: bounds.maxLon, lat: bounds.minLat }, vp);
  return { x: nw.x, y: nw.y, w: se.x - nw.x, h: se.y - nw.y };
}
function getImageDimension(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : 0;
}
function drawMercatorImageStrips(params) {
  const { ctx, image, bounds, rect, unrotatedVp, alpha, isRotated } = params;
  const imgW =
    getImageDimension(image.naturalWidth) || getImageDimension(image.width);
  const imgH =
    getImageDimension(image.naturalHeight) || getImageDimension(image.height);
  const latSpanDeg = bounds.maxLat - bounds.minLat;
  if (imgW <= 0 || imgH <= 0 || latSpanDeg <= 0) {
    return false;
  }
  const stripCount = Math.max(
    1,
    Math.min(
      MAX_IMAGE_LATITUDE_STRIPS,
      Math.floor(imgH),
      Math.ceil(latSpanDeg * 200 - 1e-9),
    ),
  );
  const lonCenter = (bounds.minLon + bounds.maxLon) * 0.5;
  const halfDiag = isRotated
    ? Math.hypot(unrotatedVp.widthPx, unrotatedVp.heightPx) * 0.5
    : 0;
  const minVisY = isRotated ? unrotatedVp.heightPx * 0.5 - halfDiag : 0;
  const maxVisY = isRotated
    ? unrotatedVp.heightPx * 0.5 + halfDiag
    : unrotatedVp.heightPx;
  let prevDy = projectGeoToScreen(
    { lon: lonCenter, lat: bounds.maxLat },
    unrotatedVp,
  ).y;
  ctx.save();
  ctx.globalAlpha = alpha;
  for (let i = 0; i < stripCount; i += 1) {
    const sy = (imgH * i) / stripCount;
    const syNext = (imgH * (i + 1)) / stripCount;
    const sh = syNext - sy;
    const latBottom = bounds.maxLat - latSpanDeg * (syNext / imgH);
    const dyTop = prevDy;
    const dyBottom = projectGeoToScreen(
      { lon: lonCenter, lat: latBottom },
      unrotatedVp,
    ).y;
    prevDy = dyBottom;
    const dh = dyBottom - dyTop;
    if (sh <= 0 || dh <= 0) continue;
    if (dyBottom < minVisY || dyTop > maxVisY) continue;
    const drawH = i < stripCount - 1 ? dh + 0.65 : dh;
    ctx.drawImage(image, 0, sy, imgW, sh, rect.x, dyTop, rect.w, drawH);
  }
  ctx.restore();
  return true;
}
function resolvePositiveDimension(primary, secondary, fallback) {
  if (primary > 0) return primary;
  if (secondary > 0) return secondary;
  return fallback;
}
function drawTileWithCrop(params) {
  const {
    ctx,
    image,
    targetCoord,
    sourceCoord,
    fallbackTileSize,
    rect,
    alpha,
  } = params;
  ctx.save();
  ctx.globalAlpha = alpha;
  if (sourceCoord.z < targetCoord.z) {
    const imgW = resolvePositiveDimension(
      image.naturalWidth,
      image.width,
      fallbackTileSize,
    );
    const imgH = resolvePositiveDimension(
      image.naturalHeight,
      image.height,
      fallbackTileSize,
    );
    const crop = computeOverzoomTileCrop(targetCoord, sourceCoord, imgW, imgH);
    if (crop) {
      ctx.drawImage(
        image,
        crop.sx,
        crop.sy,
        crop.sw,
        crop.sh,
        rect.x,
        rect.y,
        rect.w,
        rect.h,
      );
      ctx.restore();
      return;
    }
  }
  ctx.drawImage(image, rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}
function findLoadedAncestorTile(params) {
  const { target, startZoom, minZoom, tileUrlTemplate, peekTileImage } = params;
  for (let z = startZoom; z >= minZoom; z -= 1) {
    const coord = getParentTileCoord(target, z);
    if (!coord) continue;
    const url = expandTileUrlTemplate(
      tileUrlTemplate,
      coord.z,
      coord.x,
      coord.y,
    );
    const entry = peekTileImage(url);
    if (entry?.status === "loaded") {
      return { coord, entry };
    }
  }
  return null;
}
