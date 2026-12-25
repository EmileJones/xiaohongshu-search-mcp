export interface Batch<T> {
  items: T[];
  end: boolean;
}

export interface NoteTarget {
  id: string;
  originalHref: string;
  keyword: string;
}

export type ImageBlock = {
  type: "image";
  mimeType: string;
  data: string;
};
