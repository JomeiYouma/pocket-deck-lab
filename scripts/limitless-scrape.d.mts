export interface ScrapedDeck {
  name: string;
  share?: number;
  list: string;
}

export function scrapeMeta(limit?: number): Promise<ScrapedDeck[]>;
