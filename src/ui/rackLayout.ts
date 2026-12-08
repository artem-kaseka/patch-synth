import { MODULE_CATALOG } from '../core/moduleCatalog';
import { ModuleInstance } from '../core/types';

export const STAGE_WIDTH = 1920;
export const STAGE_HEIGHT = 1080;

export const RACK_UNITS = 20;
export const UNIT_PX = 80; // 20 * 80 = 1600px inner rack bay width
export const ROW_HEIGHT = 402;
export const ROW_GAP = 22;

export const CASE_LEFT = 108;
export const CASE_TOP = 82;
export const CASE_WIDTH = 1704; // 32 wood + 20 bezel + 1600 bay + 20 bezel + 32 wood
export const CASE_HEIGHT = 876;

export const BAY_LEFT = CASE_LEFT + 52; // 160
export const BAY_TOP_ROW0 = CASE_TOP + 25; // 107
export const BAY_TOP_ROW1 = BAY_TOP_ROW0 + ROW_HEIGHT + ROW_GAP; // 531

export interface ModuleRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function getModuleRect(mod: ModuleInstance): ModuleRect {
  const spec = MODULE_CATALOG[mod.type];
  return {
    x: BAY_LEFT + mod.col * UNIT_PX,
    y: mod.row === 0 ? BAY_TOP_ROW0 : BAY_TOP_ROW1,
    w: spec.widthUnits * UNIT_PX,
    h: ROW_HEIGHT,
  };
}

/**
 * Finds the first available slot (row, col) for a module of widthUnits, or null if full.
 */
export function findAvailableSlot(
  modules: ModuleInstance[],
  widthUnits: number,
  excludeId?: string
): { row: 0 | 1; col: number } | null {
  for (const row of [0, 1] as const) {
    const occ = new Array<boolean>(RACK_UNITS).fill(false);
    for (const m of modules) {
      if (m.id === excludeId || m.row !== row) continue;
      const w = MODULE_CATALOG[m.type].widthUnits;
      for (let c = m.col; c < m.col + w; c++) {
        if (c >= 0 && c < RACK_UNITS) occ[c] = true;
      }
    }
    for (let col = 0; col <= RACK_UNITS - widthUnits; col++) {
      let fits = true;
      for (let k = 0; k < widthUnits; k++) {
        if (occ[col + k]) {
          fits = false;
          break;
        }
      }
      if (fits) return { row, col };
    }
  }
  return null;
}

/**
 * Computes a clean, non-overlapping rearrangement when dragging module `dragId`
 * toward target `(targetRow, targetCol)`. Supports sliding neighbors horizontally
 * or swapping cleanly across rows!
 */
export function tryPlaceDraggedModule(
  modules: ModuleInstance[],
  dragId: string,
  targetRow: 0 | 1,
  targetCol: number
): ModuleInstance[] | null {
  const dragged = modules.find((m) => m.id === dragId);
  if (!dragged) return null;
  const dragW = MODULE_CATALOG[dragged.type].widthUnits;
  const clampedCol = Math.max(0, Math.min(RACK_UNITS - dragW, Math.round(targetCol)));

  const othersInTarget = modules
    .filter((m) => m.id !== dragId && m.row === targetRow)
    .sort((a, b) => a.col - b.col);

  // Check if total width in targetRow fits cleanly
  const totalW = othersInTarget.reduce((s, m) => s + MODULE_CATALOG[m.type].widthUnits, 0) + dragW;

  if (totalW <= RACK_UNITS) {
    // Reorder targetRow by desired insertion center
    const dragCenter = clampedCol + dragW * 0.5;
    const ordered: ModuleInstance[] = [];
    let inserted = false;
    for (const m of othersInTarget) {
      const mc = m.col + MODULE_CATALOG[m.type].widthUnits * 0.5;
      if (!inserted && dragCenter < mc) {
        ordered.push({ ...dragged, row: targetRow, col: clampedCol });
        inserted = true;
      }
      ordered.push({ ...m });
    }
    if (!inserted) {
      ordered.push({ ...dragged, row: targetRow, col: clampedCol });
    }

    // Pack gently while preserving target position as closely as possible
    let cursor = 0;
    const packed = ordered.map((m) => {
      const w = MODULE_CATALOG[m.type].widthUnits;
      const desired = m.id === dragId ? clampedCol : m.col;
      const col = Math.max(cursor, desired);
      cursor = col + w;
      return { ...m, col };
    });

    // If last module overflows RACK_UNITS, pack from right backwards
    const lastMod = packed[packed.length - 1];
    if (lastMod && lastMod.col + MODULE_CATALOG[lastMod.type].widthUnits > RACK_UNITS) {
      let rightEdge = RACK_UNITS;
      for (let i = packed.length - 1; i >= 0; i--) {
        const w = MODULE_CATALOG[packed[i].type].widthUnits;
        packed[i].col = Math.min(packed[i].col, rightEdge - w);
        rightEdge = packed[i].col;
      }
    }

    const byId = new Map(packed.map((m) => [m.id, m]));
    return modules.map((m) => byId.get(m.id) ?? m);
  }

  // Cross-row swap when target row is full: find overlapped module of same or fitting width
  const targetCenter = clampedCol + dragW * 0.5;
  const candidate = othersInTarget.find((m) => {
    const w = MODULE_CATALOG[m.type].widthUnits;
    return targetCenter >= m.col && targetCenter <= m.col + w;
  });
  if (!candidate) return null;

  const candW = MODULE_CATALOG[candidate.type].widthUnits;
  const sourceRow = dragged.row;
  const othersInSource = modules.filter((m) => m.id !== dragId && m.row === sourceRow);
  const sourceTotal = othersInSource.reduce((s, m) => s + MODULE_CATALOG[m.type].widthUnits, 0) + candW;
  const targetTotalAfterSwap =
    othersInTarget
      .filter((m) => m.id !== candidate.id)
      .reduce((s, m) => s + MODULE_CATALOG[m.type].widthUnits, 0) + dragW;

  if (sourceTotal > RACK_UNITS || targetTotalAfterSwap > RACK_UNITS) {
    return null;
  }

  // Perform clean row swap and pack both rows
  const repack = (list: ModuleInstance[], row: 0 | 1): ModuleInstance[] => {
    const sorted = [...list].sort((a, b) => a.col - b.col);
    let c = 0;
    return sorted.map((m) => {
      const next = { ...m, row, col: c };
      c += MODULE_CATALOG[m.type].widthUnits;
      return next;
    });
  };

  const nextTarget = repack(
    [...othersInTarget.filter((m) => m.id !== candidate.id), { ...dragged, row: targetRow, col: candidate.col }],
    targetRow
  );
  const nextSource = repack(
    [...othersInSource, { ...candidate, row: sourceRow, col: dragged.col }],
    sourceRow
  );

  const map = new Map([...nextTarget, ...nextSource].map((m) => [m.id, m]));
  return modules.map((m) => map.get(m.id) ?? m);
}
