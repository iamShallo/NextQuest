export const RECOMMENDATION_BATCH_SIZE = 5;
export const MAX_RECOMMENDATIONS = 15;

export type Game = {
  id: string;
  title: string;
  genre: string;
  rating: number;
  year: number;
  coverUrl?: string;
};

export type Recommendation = {
  title: string;
  genre: string;
  platforms: string[];
  description: string;
  reason: string;
  score: number;
  coverUrl?: string;
  offers?: PriceOffer[];
  pricesCheckedAt?: string;
  priceError?: string;
};

export type PriceOffer = {
  store: string;
  price: number;
  regularPrice: number;
  dealUrl: string;
};
