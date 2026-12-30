import type { DownloadCategory, DownloadItem } from '../../shared/types';

export type SortKey = 'queue' | 'date' | 'name' | 'size' | 'status' | 'speed' | 'progress';

export const CATEGORY_FILTER_OPTIONS: DownloadCategory[] = [
  'Programs',
  'Compressed',
  'Videos',
  'Audio',
  'Documents',
  'Images',
  'Other',
];

export interface ContextMenuState {
  item: DownloadItem;
  x: number;
  y: number;
}
