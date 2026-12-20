import type { Studio } from "@/theme/palettes";
import type { GridItem } from "@/components/PhotoTile";

export const layouts = ["tiles", "cards", "justified", "masonry"] as const;
export type Layout = typeof layouts[number];
export type Density = 2 | 3 | 4;
export type Cell = { item: GridItem; x: number; y: number; width: number; height: number };
export type PhotoBlock = { kind: "block"; key: string; cells: Cell[]; height: number };
export type DayBlock = { kind: "header"; key: string; day: string; items: GridItem[] };

const gap = 2;
const ratio = (item: GridItem) => {
  const r = item.aspectRatio;
  return r && Number.isFinite(r) && r > 0 ? Math.max(0.4, Math.min(2.8, r)) : 1;
};

function block(cells: Cell[], height: number): PhotoBlock {
  return { kind: "block", key: "row-" + cells[0].item.key, cells, height };
}

// Keep the last, incomplete row at its natural height instead of blowing up a lone photo.
function justified(items: GridItem[], width: number, columns: number): PhotoBlock[] {
  const rows: PhotoBlock[] = [];
  const target = width / columns;
  let first = 0;
  while (first < items.length) {
    let end = first;
    let total = 0;
    while (end < items.length && total * target < width) total += ratio(items[end++]);
    const available = width - gap * (end - first - 1);
    const h = Math.min(available / total, end === items.length ? target : Infinity);
    let x = 0;
    const cells = items.slice(first, end).map(item => {
      const cell = { item, x, y: 0, width: ratio(item) * h, height: h };
      x += cell.width + gap;
      return cell;
    });
    rows.push(block(cells, h + gap));
    first = end;
  }
  return rows;
}

// Bound each recyclable block. Shortest-column placement keeps portrait and
// landscape neighbours in reading order and doesn't require measuring images.
function masonry(items: GridItem[], width: number, columns: number): PhotoBlock[] {
  const rows: PhotoBlock[] = [];
  const size = (width - (columns - 1) * gap) / columns;
  const batch = 4 * columns;
  for (let start = 0; start < items.length; start += batch) {
    const bottom = Array<number>(columns).fill(0);
    const cells = items.slice(start, start + batch).map(item => {
      const col = bottom.indexOf(Math.min(...bottom));
      const cell = { item, x: col * (size + gap), y: bottom[col], width: size, height: size / ratio(item) };
      bottom[col] += cell.height + gap;
      return cell;
    });
    // Align the seam between full blocks without stretching the final partial block.
    if (cells.length === batch) {
      const mean = bottom.reduce((a, b) => a + b, 0) / columns;
      for (const cell of cells) {
        const col = Math.round(cell.x / (size + gap));
        const scale = (mean - gap) / (bottom[col] - gap);
        cell.y *= scale;
        cell.height *= scale;
      }
      rows.push(block(cells, mean));
    } else rows.push(block(cells, Math.max(...bottom)));
  }
  return rows;
}

function standardBlocks(items: GridItem[], width: number, layout: Layout, density: Density): PhotoBlock[] {
  const columns = Math.max(1, Math.min(8, density + Math.floor(Math.max(0, width - 420) / 160)));
  if (layout === "justified") return justified(items, width, columns);
  if (layout === "masonry") return masonry(items, width, columns);
  const cards = layout === "cards";
  const count = cards ? Math.max(1, columns - 1) : columns;
  const gutter = cards ? 10 : gap;
  const margin = cards ? 12 : 0;
  const size = (width - 2 * margin - gutter * (count - 1)) / count;
  const height = cards ? size * 0.79 : size;
  const rows: PhotoBlock[] = [];
  for (let i = 0; i < items.length; i += count) {
    const cells = items.slice(i, i + count).map((item, j) => ({
      item, x: margin + j * (size + gutter), y: 0, width: size, height,
    }));
    rows.push(block(cells, height + gutter));
  }
  return rows;
}

export const filmHeight = 18;

export function photoBlocks(
  items: GridItem[], width: number, layout: Layout, density: Density, studio?: Studio,
): PhotoBlock[] {
  if (!studio) return standardBlocks(items, width, layout, density);
  if (layout === "cards") {
    const rows = standardBlocks(items, width, layout, density);
    if (studio === "apricot") for (const row of rows) row.height += 7;
    return rows;
  }
  const inset = studio === "tide" ? 4 : 12;
  const inner = width - inset * 2;
  const gutter = studio === "celadon" ? 9 : studio === "tide" ? 2 : 6;
  const rows: PhotoBlock[] = [];
  // A lead print with two small companions. Only the opening trio changes,
  // so loading another page never moves earlier prints into a new group.
  if (studio === "celadon" && layout === "tiles" && density === 3 && width < 580 && items.length >= 3) {
    const side = (inner - 2 * gutter) / 3;
    const lead = side * 2 + gutter;
    rows.push(block([
      { item: items[0], width: lead, height: lead, x: inset, y: 0 },
      { item: items[1], width: side, height: side, x: inset + lead + gutter, y: 0 },
      { item: items[2], width: side, height: side, x: inset + lead + gutter, y: side + gutter },
    ], lead + gutter));
    items = items.slice(3);
  }
  const extra = gutter - gap;
  for (const row of standardBlocks(items, inner + extra, layout, density)) {
    for (const cell of row.cells) {
      cell.x += inset;
      cell.width = Math.max(1, cell.width - extra);
      cell.height = Math.max(1, cell.height - extra);
    }
    if (studio === "tide" && layout === "justified") row.height += filmHeight;
    rows.push(row);
  }
  return rows;
}
