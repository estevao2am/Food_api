import {
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { errorBody } from '../common/http-error';
import { PrismaService } from '../prisma/prisma.service';
import { GeocodingService } from './geocoding.service';

export type StoreLocation = {
  latitude: number;
  longitude: number;
  /** Só a localidade (a morada exata não se encontrou no mapa). */
  approximate: boolean;
};

/** "Rua X, 25, Almada" → "Almada" (o que vem depois da última vírgula). */
export const localityOf = (address: string) => {
  const parts = address.split(',').map((part) => part.trim());
  return parts.length > 1 ? (parts.at(-1) ?? '') : '';
};

// Onde fica a loja, para o mapa (ex.: "Levantar na loja" no checkout). As
// coordenadas guardam-se na loja na primeira vez que se procuram (e apagam-se
// quando a morada muda: ver StoresService.updateMyStore). Se a morada exata
// não aparece no mapa, mostra a localidade, como aproximada (essa não fica
// guardada: a loja pode corrigir a morada).
@Injectable()
export class StoreLocationService {
  private readonly logger = new Logger(StoreLocationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly geocoding: GeocodingService,
  ) {}

  async findLocation(storeId: string): Promise<StoreLocation> {
    const store = await this.prisma.store.findFirst({
      where: { id: storeId, deleted_at: null },
      select: { id: true, address: true, latitude: true, longitude: true },
    });
    if (!store) {
      throw new NotFoundException(
        errorBody('store_not_found', 'Loja não encontrada.'),
      );
    }
    if (store.latitude !== null && store.longitude !== null) {
      return {
        latitude: store.latitude,
        longitude: store.longitude,
        approximate: false,
      };
    }
    const address = store.address?.trim();
    if (!address) {
      throw new NotFoundException(
        errorBody('store_has_no_address', 'A loja ainda não indicou a morada.'),
      );
    }

    try {
      const exact = await this.geocoding.geocode(address);
      if (exact) {
        await this.prisma.store.update({
          where: { id: store.id },
          data: exact,
        });
        return { ...exact, approximate: false };
      }
      const locality = localityOf(address);
      const near = locality ? await this.geocoding.geocode(locality) : null;
      if (near) return { ...near, approximate: true };
    } catch (error) {
      this.logger.warn(
        `Loja ${store.id}: não foi possível procurar a morada no mapa (${error instanceof Error ? error.message : String(error)}).`,
      );
      throw new ServiceUnavailableException(
        errorBody(
          'map_unavailable',
          'Não foi possível abrir o mapa agora. Tente outra vez.',
        ),
      );
    }

    throw new NotFoundException(
      errorBody('address_not_found', 'Não encontrámos esta morada no mapa.'),
    );
  }
}
