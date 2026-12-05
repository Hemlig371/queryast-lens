import {installDatagridLabels} from './datagridLabels';

/** Seed default sizes and keep room for data beside the group headers. */
export function installInitialColumnWidths(grid: any) {
  if (typeof grid.addStyleListener !== 'function') return () => {};
  const win = grid.ownerDocument.defaultView;
  let frame = 0, disposed = false;
  const preferred = new Map<number, {width: number; applied: number}>();
  const pending = new Map<number, number>();
  const groupHeaders = new Map<number, number>();
  const unsubscribe = grid.addStyleListener(() => {
    if (!grid.clientWidth) return;
    const sizes = grid.saveColumnSizes();
    const maximum = Math.min(480, Math.max(80, grid.clientWidth * 0.675));
    pending.clear();
    groupHeaders.clear();
    for (const cell of grid.querySelectorAll('th,td')) {
      const meta = grid.getMeta(cell);
      const key = meta?.size_key;
      if (key === undefined || cell.colSpan > 1) continue;
      // Tree labels may have max-width:0 while their content sizes the column.
      if (sizes[key] === undefined && Math.max(cell.offsetWidth, cell.scrollWidth) > maximum) {
        pending.set(key, maximum);
      }
      if (meta.type === 'row_header') {
        groupHeaders.set(key, Math.max(groupHeaders.get(key) ?? 0, cell.offsetWidth));
      }
    }
    const groupWidth = [...groupHeaders].reduce((total, [key, width]) =>
      total + (sizes[key] ?? pending.get(key) ?? width), 0);
    if (frame || (!pending.size && !preferred.size && groupWidth <= grid.clientWidth - 96)) return;
    frame = win.requestAnimationFrame(async () => {
      try {
        // Wait until the SDK has applied the saved plugin widths for this draw.
        await grid.flush();
        if (disposed) return;
        const current = grid.saveColumnSizes();
        let changed = false;
        for (const [key, width] of pending) if (current[key] === undefined) {
          current[key] = width;
          changed = true;
        }

        // Keep the user's chosen widths while the viewport is too narrow to
        // display both the row headers and a numeric column.
        const headers = [...groupHeaders].map(([key, measured]) => {
          const saved = preferred.get(key);
          const actual = current[key] ?? measured;
          return {key, actual, width: saved?.applied === actual ? saved.width : actual};
        });
        const minimum = 20;
        const budget = Math.max(headers.length * minimum, grid.clientWidth - 96);
        const total = headers.reduce((sum, header) => sum + header.width, 0);
        const excess = headers.reduce((sum, header) => sum + Math.max(0, header.width - minimum), 0);
        const ratio = excess ? Math.max(0, 1 - (total - budget) / excess) : 1;
        for (const {key, actual, width} of headers) {
          const applied = ratio < 1 ? Math.floor(width - Math.max(0, width - minimum) * (1 - ratio)) : width;
          if (applied < width) preferred.set(key, {width, applied});
          else preferred.delete(key);
          if (actual !== applied) {
            current[key] = applied;
            changed = true;
          }
        }
        pending.clear();
        if (changed) {
          grid.restoreColumnSizes(current);
          await grid.draw({invalid_viewport:true});
          // Replan horizontal virtualization with the newly measured widths.
          if (!disposed) await grid.draw({invalid_viewport:true});
        }
      } catch (error) {
        pending.clear();
        if (!disposed) console.warn('Analysis column sizing', error);
      } finally {
        frame = 0;
      }
    });
  });
  return () => { disposed = true; pending.clear(); win.cancelAnimationFrame(frame); unsubscribe(); };
}

export function installDatagridViewport(viewer: HTMLElement, language = 'en') {
  const installed = new Map<any, () => void>();
  const refresh = () => {
    const current = new Set<any>();
    for (const child of viewer.children) {
      if (child.tagName !== 'PERSPECTIVE-VIEWER-DATAGRID') continue;
      const grid = (child as any).regular_table;
      if (!grid) continue;
      current.add(grid);
      if (!installed.has(grid)) {
        const widths = installInitialColumnWidths(grid);
        const labels = installDatagridLabels(grid, language);
        installed.set(grid, () => { labels(); widths(); });
      }
    }
    for (const [grid, dispose] of installed) if (!current.has(grid)) { dispose(); installed.delete(grid); }
  };
  const observer = new viewer.ownerDocument.defaultView!.MutationObserver(refresh);
  observer.observe(viewer, {childList: true});
  refresh();
  return () => { observer.disconnect(); for (const dispose of installed.values()) dispose(); installed.clear(); };
}
