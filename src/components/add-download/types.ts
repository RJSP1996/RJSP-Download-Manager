export type AddDownloadMode = 'single' | 'playlist' | 'batch';

export interface GrabCandidate {
  url: string;
  filename: string;
  protocol: string;
  category: string;
}
