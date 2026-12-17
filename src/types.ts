export type Game = {
  id: string;
  title: string;
  genre: string;
  rating: number;
  year: number;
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
