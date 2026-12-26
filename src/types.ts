export interface City {
  id: number;
  name: string;
}

export interface SearchResult {
  id?: string;
  name: string;
  url: string;
  imageUrl?: string;
  category?: string;
  region?: string;
  address?: string;
  rating?: string;
  reviewCount?: string;
  averagePrice?: string;
  scores?: Record<string, string>;
}

export interface SearchResponse {
  keyword: string;
  city: City;
  page: number;
  count: number;
  results: SearchResult[];
  sourceUrl: string;
  fetchedAt: string;
}

export interface Review {
  author?: string;
  rating?: string;
  publishedAt?: string;
  content: string;
}

export interface PlaceDetails {
  id?: string;
  name: string;
  url: string;
  imageUrl?: string;
  category?: string;
  address?: string;
  phone?: string;
  openingHours?: string;
  rating?: string;
  reviewCount?: string;
  averagePrice?: string;
  scores?: Record<string, string>;
  reviews: Review[];
  reviewNotice?: string;
  fetchedAt: string;
}

export type SessionState = "ready" | "login_required" | "verification_required" | "unavailable";

export interface SessionStatus {
  state: SessionState;
  message: string;
  currentUrl?: string;
}
