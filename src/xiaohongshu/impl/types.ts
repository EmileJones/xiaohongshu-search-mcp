export interface Batch<T> {
  items: T[];
  end: boolean;
  advanced?: boolean;
}

export interface NoteTarget {
  id: string;
  originalHref: string;
  keyword: string;
}
