import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Courier,
  CourierApprovalStatus,
  CourierDocumentStatus,
  CourierDocumentType,
  CourierStatus,
  OrderStatus,
  Prisma,
  VehicleType,
} from '@prisma/client';

import { errorBody } from '../common/http-error';
import { isValidIban, normalizeIban, onlyDigits } from '../common/validators';
import { PrismaService } from '../prisma/prisma.service';
import { CourierDocumentsService } from './courier-documents.service';
import {
  COURIER_PROFILE_INCLUDE,
  COURIER_PUBLIC_SELECT,
  DELIVERY_INCLUDE,
  toCourierProfile,
} from './courier.serializer';
import {
  CreateCourierDto,
  EarningsQueryDto,
  ReviewCourierDocumentDto,
  ReviewCourierDto,
  UpdateCourierDto,
  UpdateCourierStatusDto,
} from './dto/courier';

// Pedidos nestes estados estão prontos para serem recolhidos por um estafeta
const READY_FOR_DELIVERY: OrderStatus[] = [
  OrderStatus.CONFIRMED,
  OrderStatus.PROCESSING,
];

const PAGE_SIZE = 10;
const MAX_EARNINGS_RANGE_MS = 92 * 24 * 60 * 60 * 1000;

const MOTORIZED: VehicleType[] = [VehicleType.MOTORCYCLE, VehicleType.CAR];

function pagination(page: number, total: number) {
  const totalPages = Math.ceil(total / PAGE_SIZE);
  return {
    page,
    limit: PAGE_SIZE,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
}

const notApproved = () =>
  new ForbiddenException(
    errorBody(
      'not_approved',
      'A tua conta ainda não foi aprovada para fazer entregas.',
    ),
  );

const phoneTaken = () =>
  new ConflictException(
    errorBody('phone_taken', 'Já existe uma conta com este telemóvel.'),
  );

@Injectable()
export class CourierService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly documents: CourierDocumentsService,
  ) {}

  // ============================================
  // PERFIL DO ESTAFETA
  // ============================================

  /** Um utilizador que já tem conta (ex.: cliente) regista-se como estafeta. */
  async createCourier(data: CreateCourierDto, userId: string) {
    const existingCourier = await this.prismaService.courier.findUnique({
      where: {
        user_id: userId,
      },
    });

    if (existingCourier) {
      throw new ConflictException('O usuário já está registado como estafeta');
    }

    const phone = onlyDigits(data.phone);
    await this.assertPhoneFree(phone);

    const courier = await this.prismaService.courier.create({
      data: {
        ...data,
        phone,
        vehicle_plate: data.vehicle_plate?.toUpperCase(),

        user: {
          connect: {
            id: userId,
          },
        },
      },

      include: COURIER_PROFILE_INCLUDE,
    });

    return toCourierProfile(courier);
  }

  async assertPhoneFree(phone: string, exceptCourierId?: string) {
    const owner = await this.prismaService.courier.findUnique({
      where: { phone },
      select: { id: true },
    });

    if (owner && owner.id !== exceptCourierId) {
      throw phoneTaken();
    }
  }

  private async findMyCourier(userId: string): Promise<Courier> {
    const courier = await this.prismaService.courier.findUnique({
      where: {
        user_id: userId,
      },
    });

    if (!courier) {
      throw new NotFoundException(
        errorBody(
          'not_a_courier',
          'Você ainda não está registado como estafeta',
        ),
      );
    }

    return courier;
  }

  private async findApprovedCourier(userId: string): Promise<Courier> {
    const courier = await this.findMyCourier(userId);

    if (courier.approval_status !== CourierApprovalStatus.APPROVED) {
      throw notApproved();
    }

    return courier;
  }

  async getMyProfile(userId: string) {
    const courier = await this.prismaService.courier.findUnique({
      where: {
        user_id: userId,
      },

      include: COURIER_PROFILE_INCLUDE,
    });

    if (!courier) {
      throw new NotFoundException(
        errorBody(
          'not_a_courier',
          'Você ainda não está registado como estafeta',
        ),
      );
    }

    return toCourierProfile(courier);
  }

  async findById(id: string) {
    const courier = await this.prismaService.courier.findUnique({
      where: {
        id,
      },

      select: COURIER_PUBLIC_SELECT,
    });

    if (!courier) {
      throw new NotFoundException('Estafeta não encontrado');
    }

    return courier;
  }

  async findAllCouriers(page = 1, status?: CourierStatus) {
    const skip = (page - 1) * PAGE_SIZE;

    const where = status ? { status } : {};

    const [couriers, total] = await Promise.all([
      this.prismaService.courier.findMany({
        where,
        skip,
        take: PAGE_SIZE,
        orderBy: { created_at: 'desc' },
        select: COURIER_PUBLIC_SELECT,
      }),

      this.prismaService.courier.count({ where }),
    ]);

    return {
      data: couriers,
      pagination: pagination(page, total),
    };
  }

  async updateMyCourier(userId: string, data: UpdateCourierDto) {
    const courier = await this.findMyCourier(userId);

    const update: Prisma.CourierUpdateInput = { ...data };

    if (data.phone !== undefined) {
      update.phone = onlyDigits(data.phone);
      await this.assertPhoneFree(update.phone, courier.id);
    }

    if (data.iban !== undefined) {
      if (!isValidIban(data.iban)) {
        throw new BadRequestException(
          errorBody('invalid_iban', 'IBAN inválido.'),
        );
      }
      update.iban = normalizeIban(data.iban);
    }

    if (data.vehicle_plate !== undefined) {
      update.vehicle_plate = data.vehicle_plate.toUpperCase();
    }

    const updated = await this.prismaService.courier.update({
      where: {
        id: courier.id,
      },
      data: update,
      include: COURIER_PROFILE_INCLUDE,
    });

    return toCourierProfile(updated);
  }

  async updateMyStatus(userId: string, data: UpdateCourierStatusDto) {
    const courier = await this.findMyCourier(userId);

    if (courier.status === CourierStatus.BUSY) {
      throw new BadRequestException(
        errorBody(
          'delivery_in_progress',
          'Conclua a entrega em curso antes de alterar o seu estado',
        ),
      );
    }

    if (
      data.status === CourierStatus.AVAILABLE &&
      courier.approval_status !== CourierApprovalStatus.APPROVED
    ) {
      throw notApproved();
    }

    const updated = await this.prismaService.courier.update({
      where: {
        id: courier.id,
      },
      data: {
        status: data.status,
      },
      include: COURIER_PROFILE_INCLUDE,
    });

    return toCourierProfile(updated);
  }

  /**
   * Envia (ou substitui) a fotografia de um documento. Se a candidatura tinha sido rejeitada,
   * volta a ficar em análise.
   */
  async uploadMyDocument(
    userId: string,
    type: CourierDocumentType,
    file: Express.Multer.File,
  ) {
    const courier = await this.findMyCourier(userId);

    if (
      (type === CourierDocumentType.DRIVING_LICENSE ||
        type === CourierDocumentType.INSURANCE) &&
      !MOTORIZED.includes(courier.vehicle_type)
    ) {
      throw new BadRequestException(
        'Este documento só é pedido para mota ou carro.',
      );
    }

    const uploaded = await this.documents.upload(courier.id, file);

    const previous = await this.prismaService.courierDocument.findUnique({
      where: { courier_id_type: { courier_id: courier.id, type } },
      select: { public_id: true },
    });

    await this.prismaService.$transaction([
      this.prismaService.courierDocument.upsert({
        where: { courier_id_type: { courier_id: courier.id, type } },
        create: { courier_id: courier.id, type, ...uploaded },
        update: {
          ...uploaded,
          status: CourierDocumentStatus.RECEIVED,
          rejection_reason: null,
        },
      }),
      this.prismaService.courier.updateMany({
        where: {
          id: courier.id,
          approval_status: CourierApprovalStatus.REJECTED,
        },
        data: {
          approval_status: CourierApprovalStatus.PENDING,
          rejection_reason: null,
        },
      }),
    ]);

    if (previous && previous.public_id !== uploaded.public_id) {
      await this.documents.remove(previous.public_id);
    }

    return this.getMyProfile(userId);
  }

  // ============================================
  // ENTREGAS
  // ============================================

  async findAvailableDeliveries(userId: string, page = 1) {
    await this.findApprovedCourier(userId);

    const skip = (page - 1) * PAGE_SIZE;

    const where = {
      courier_id: null,
      status: { in: READY_FOR_DELIVERY },
    };

    const [orders, total] = await Promise.all([
      this.prismaService.order.findMany({
        where,
        skip,
        take: PAGE_SIZE,
        orderBy: { created_at: 'asc' },
        include: DELIVERY_INCLUDE,
      }),

      this.prismaService.order.count({ where }),
    ]);

    return {
      data: orders,
      pagination: pagination(page, total),
    };
  }

  /**
   * Histórico de entregas do estafeta autenticado
   */
  async findMyDeliveries(userId: string, page = 1) {
    const courier = await this.findMyCourier(userId);

    const skip = (page - 1) * PAGE_SIZE;

    const where = { courier_id: courier.id };

    const [orders, total] = await Promise.all([
      this.prismaService.order.findMany({
        where,
        skip,
        take: PAGE_SIZE,
        orderBy: { updated_at: 'desc' },
        include: DELIVERY_INCLUDE,
      }),

      this.prismaService.order.count({ where }),
    ]);

    return {
      data: orders,
      pagination: pagination(page, total),
    };
  }

  /** A entrega em curso (se existir): permite à app retomar depois de ser fechada. */
  async findMyActiveDelivery(userId: string) {
    const courier = await this.findMyCourier(userId);

    const order = await this.prismaService.order.findFirst({
      where: { courier_id: courier.id, status: OrderStatus.SHIPPED },
      orderBy: { accepted_at: 'desc' },
      include: DELIVERY_INCLUDE,
    });

    return { data: order };
  }

  async acceptDelivery(userId: string, orderId: string) {
    const courier = await this.findApprovedCourier(userId);

    const order = await this.prismaService.order.findUnique({
      where: { id: orderId },
    });

    if (!order) {
      throw new NotFoundException('Pedido não encontrado');
    }

    return this.prismaService.$transaction(async (tx) => {
      // Só um estafeta disponível pode aceitar, e apenas uma entrega de cada vez
      const lockedCourier = await tx.courier.updateMany({
        where: {
          id: courier.id,
          status: CourierStatus.AVAILABLE,
          approval_status: CourierApprovalStatus.APPROVED,
        },
        data: {
          status: CourierStatus.BUSY,
        },
      });

      if (lockedCourier.count === 0) {
        throw new BadRequestException(
          errorBody(
            'not_available',
            'Precisa estar disponível para aceitar uma entrega',
          ),
        );
      }

      // O filtro por courier_id null evita que dois estafetas aceitem o mesmo pedido
      const assignedOrder = await tx.order.updateMany({
        where: {
          id: orderId,
          courier_id: null,
          status: { in: READY_FOR_DELIVERY },
        },
        data: {
          courier_id: courier.id,
          status: OrderStatus.SHIPPED,
          accepted_at: new Date(),
        },
      });

      if (assignedOrder.count === 0) {
        throw new ConflictException(
          errorBody(
            'order_unavailable',
            'Este pedido já não está disponível para entrega',
          ),
        );
      }

      return tx.order.findUnique({
        where: { id: orderId },
        include: DELIVERY_INCLUDE,
      });
    });
  }

  /** O estafeta recolheu o pedido em todas as lojas e segue para o cliente. */
  async pickupDelivery(userId: string, orderId: string) {
    const courier = await this.findMyCourier(userId);

    const updated = await this.prismaService.order.updateMany({
      where: {
        id: orderId,
        courier_id: courier.id,
        status: OrderStatus.SHIPPED,
        picked_up_at: null,
      },
      data: { picked_up_at: new Date() },
    });

    const order = await this.prismaService.order.findFirst({
      where: {
        id: orderId,
        courier_id: courier.id,
        status: OrderStatus.SHIPPED,
      },
      include: DELIVERY_INCLUDE,
    });

    // Repetir o pedido (ex.: rede instável) não é erro: a recolha já ficou registada
    if (!order || (updated.count === 0 && !order.picked_up_at)) {
      throw new NotFoundException('Entrega não encontrada ou já foi concluída');
    }

    return order;
  }

  async completeDelivery(userId: string, orderId: string) {
    const courier = await this.findMyCourier(userId);

    return this.prismaService.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          id: orderId,
          courier_id: courier.id,
          status: OrderStatus.SHIPPED,
        },
        select: { picked_up_at: true },
      });

      if (!order) {
        throw new NotFoundException(
          'Entrega não encontrada ou já foi concluída',
        );
      }

      if (!order.picked_up_at) {
        throw new BadRequestException(
          errorBody(
            'not_picked_up',
            'Confirma primeiro que recolheste o pedido.',
          ),
        );
      }

      const deliveredOrder = await tx.order.updateMany({
        where: {
          id: orderId,
          courier_id: courier.id,
          status: OrderStatus.SHIPPED,
        },
        data: {
          status: OrderStatus.DELIVERED,
          delivered_at: new Date(),
        },
      });

      if (deliveredOrder.count === 0) {
        throw new NotFoundException(
          'Entrega não encontrada ou já foi concluída',
        );
      }

      await tx.courier.update({
        where: { id: courier.id },
        data: { status: CourierStatus.AVAILABLE },
      });

      return tx.order.findUnique({
        where: { id: orderId },
        include: DELIVERY_INCLUDE,
      });
    });
  }

  /**
   * Entregas concluídas num intervalo (por omissão, as últimas 24 h) e o total ganho.
   * A app envia o início do dia na hora local do telemóvel.
   */
  async getMyEarnings(userId: string, query: EarningsQueryDto) {
    const courier = await this.findMyCourier(userId);

    const to = query.to ? new Date(query.to) : new Date();
    const from = query.from
      ? new Date(query.from)
      : new Date(to.getTime() - 24 * 60 * 60 * 1000);

    if (from >= to || to.getTime() - from.getTime() > MAX_EARNINGS_RANGE_MS) {
      throw new BadRequestException('Intervalo inválido (máximo de 92 dias).');
    }

    const deliveries = await this.prismaService.order.findMany({
      where: {
        courier_id: courier.id,
        status: OrderStatus.DELIVERED,
        delivered_at: { gte: from, lt: to },
      },
      orderBy: { delivered_at: 'desc' },
      select: {
        id: true,
        delivered_at: true,
        delivery_fee_cents: true,
        delivery_address: true,
        user: { select: { first_name: true, last_name: true } },
        order_stores: { select: { store: { select: { name: true } } } },
      },
    });

    return {
      from,
      to,
      count: deliveries.length,
      total_cents: deliveries.reduce((sum, d) => sum + d.delivery_fee_cents, 0),
      deliveries,
    };
  }

  // ============================================
  // BACK-OFFICE
  // ============================================

  async adminListCouriers(page = 1, approvalStatus?: CourierApprovalStatus) {
    const skip = (page - 1) * PAGE_SIZE;
    const where = approvalStatus ? { approval_status: approvalStatus } : {};

    const [couriers, total] = await Promise.all([
      this.prismaService.courier.findMany({
        where,
        skip,
        take: PAGE_SIZE,
        orderBy: { created_at: 'asc' },
        include: {
          ...COURIER_PROFILE_INCLUDE,
          documents: {
            select: {
              type: true,
              status: true,
              rejection_reason: true,
              updated_at: true,
              public_id: true,
              format: true,
            },
            orderBy: { created_at: 'asc' },
          },
        },
      }),

      this.prismaService.courier.count({ where }),
    ]);

    return {
      data: couriers.map((courier) => {
        const { documents, ...profile } = toCourierProfile(courier);
        return {
          ...profile,
          documents: documents.map(({ public_id, format, ...doc }) => ({
            ...doc,
            // URL temporário (15 min) para ver a fotografia
            url: this.documents.signedUrl(public_id, format),
          })),
        };
      }),
      pagination: pagination(page, total),
    };
  }

  async adminReviewCourier(courierId: string, data: ReviewCourierDto) {
    const reason = data.reason?.trim();

    if (data.status === CourierApprovalStatus.REJECTED && !reason) {
      throw new BadRequestException(
        'Indica o motivo da rejeição (é mostrado ao estafeta).',
      );
    }

    const courier = await this.prismaService.courier.findUnique({
      where: { id: courierId },
      select: { id: true, status: true },
    });

    if (!courier) {
      throw new NotFoundException('Estafeta não encontrado');
    }

    const approved = data.status === CourierApprovalStatus.APPROVED;

    await this.prismaService.$transaction([
      this.prismaService.courier.update({
        where: { id: courierId },
        data: {
          approval_status: data.status,
          rejection_reason: approved ? null : reason,
          reviewed_at: new Date(),
          // Um estafeta rejeitado deixa de receber pedidos
          ...(!approved && courier.status === CourierStatus.AVAILABLE
            ? { status: CourierStatus.OFFLINE }
            : {}),
        },
      }),
      // Aprovar a candidatura aprova os documentos que estavam por rever
      ...(approved
        ? [
            this.prismaService.courierDocument.updateMany({
              where: {
                courier_id: courierId,
                status: CourierDocumentStatus.RECEIVED,
              },
              data: { status: CourierDocumentStatus.APPROVED },
            }),
          ]
        : []),
    ]);

    const updated = await this.prismaService.courier.findUniqueOrThrow({
      where: { id: courierId },
      include: COURIER_PROFILE_INCLUDE,
    });

    return toCourierProfile(updated);
  }

  async adminReviewDocument(
    courierId: string,
    type: CourierDocumentType,
    data: ReviewCourierDocumentDto,
  ) {
    const updated = await this.prismaService.courierDocument.updateMany({
      where: { courier_id: courierId, type },
      data: {
        status: data.status,
        rejection_reason:
          data.status === CourierDocumentStatus.REJECTED
            ? (data.reason?.trim() ?? null)
            : null,
      },
    });

    if (updated.count === 0) {
      throw new NotFoundException('Documento não encontrado');
    }

    const courier = await this.prismaService.courier.findUniqueOrThrow({
      where: { id: courierId },
      include: COURIER_PROFILE_INCLUDE,
    });

    return toCourierProfile(courier);
  }
}
