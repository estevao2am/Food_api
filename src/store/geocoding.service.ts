import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type Coords = { latitude: number; longitude: number };

// Uma morada → as coordenadas, para o mapa da loja (onde levantar). Usa o
// Nominatim (OpenStreetMap, o mesmo mapa da web): grátis e sem chave, com
// regras: no máximo um pedido por segundo, um User-Agent que identifique a
// app e guardar as respostas. A loja guarda as coordenadas que encontrar
// (StoreLocationService); aqui ficam também em memória, as encontradas e as
// que não se encontraram (essas, por uma hora).
// https://operations.osmfoundation.org/policies/nominatim/

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const MIN_INTERVAL_MS = 1100;
const TIMEOUT_MS = 6000;
const MISS_TTL_MS = 60 * 60 * 1000;
const DEFAULT_USER_AGENT = 'marketplace-api/1.0';

type NominatimPlace = { lat: string; lon: string };

@Injectable()
export class GeocodingService {
  private readonly found = new Map<string, Coords>();
  private readonly missed = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;

  constructor(private readonly config: ConfigService) {}

  /**
   * As coordenadas de uma morada em Portugal, ou null se não a encontrar.
   * Falha (lança) se o serviço não responder.
   */
  async geocode(address: string, now = Date.now()): Promise<Coords | null> {
    const query = address.trim().replace(/\s+/g, ' ');
    const key = query.toLowerCase();
    if (!key) return null;
    const known = this.found.get(key);
    if (known) return known;
    const missedAt = this.missed.get(key);
    if (missedAt !== undefined && now - missedAt < MISS_TTL_MS) return null;

    // Um pedido de cada vez, com um segundo entre eles
    const result = this.queue.then(() => this.request(query));
    this.queue = result.catch(() => undefined);
    const coords = await result;
    if (coords) this.found.set(key, coords);
    else this.missed.set(key, now);
    return coords;
  }

  private async request(query: string): Promise<Coords | null> {
    const wait = this.lastRequestAt + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastRequestAt = Date.now();

    const url = new URL(NOMINATIM_URL);
    url.search = new URLSearchParams({
      q: query,
      format: 'jsonv2',
      limit: '1',
      countrycodes: 'pt',
    }).toString();
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          this.config.get<string>('GEOCODER_USER_AGENT') || DEFAULT_USER_AGENT,
        'Accept-Language': 'pt-PT',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`O Nominatim respondeu ${response.status}.`);
    }
    const [place] = (await response.json()) as NominatimPlace[];
    if (!place) return null;
    const coords = {
      latitude: Number(place.lat),
      longitude: Number(place.lon),
    };
    return Number.isFinite(coords.latitude) && Number.isFinite(coords.longitude)
      ? coords
      : null;
  }
}
