import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { AccountMemberService } from 'src/account/account-member.service';
import { MinioService } from 'src/common/minio/minio.service';
import { PERMISSION_SCOPE_ENUM } from 'src/roles/enums/permission-scope.enum';
import { UserService } from 'src/user/user.service';

import {
  GetDocumentsUseCase,
  PENDING_DOCUMENT_STATUSES,
} from './get-documents.use-case';
import { DocumentService } from '../document.service';
import { GetDocumentsQueryDto } from '../dto/get-documents-query.dto';
import { DocumentEntity } from '../entities/document.entity';
import { Brackets } from 'typeorm';
import {
  DOCUMENT_SORT_FIELD_ENUM,
  SORT_DIRECTION_ENUM,
} from '../enum/document-sort-field.enum';
import { DOCUMENT_STATUS_ENUM } from '../enum/document-status.enum';
import { DOCUMENT_VIEW_ENUM } from '../enum/document-view.enum';
import { COLABORATOR_TYPE_ENUM } from '../enum/colaborator-type.enum';
import { COLLABORATOR_STATUS_ENUM } from '../enum/collaborator-status.enum';

/**
 * Query builder de TypeORM doblado: registra cada llamada y se devuelve a sí mismo para que el
 * caso de uso pueda encadenar.
 *
 * @param rows - Documentos que devuelve `getManyAndCount`.
 * @returns El doble con cada método como `jest.fn`.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * const qb = createMockQueryBuilder([]);
 * ```
 */
function createMockQueryBuilder(rows: Partial<DocumentEntity>[] = []) {
  const qb: Record<string, jest.Mock> = {};
  [
    'where',
    'andWhere',
    'orWhere',
    'leftJoin',
    'leftJoinAndSelect',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
  ].forEach((method) => {
    qb[method] = jest.fn().mockReturnValue(qb);
  });
  qb.getManyAndCount = jest.fn().mockResolvedValue([rows, rows.length]);
  return qb;
}

/**
 * Llamadas de `andWhere` con condición en texto plano (las de `Brackets` se omiten).
 *
 * @param qb - El doble del query builder.
 * @returns Pares `[condición, parámetros]`.
 *
 * @throws Nada.
 *
 * @example
 * ```ts
 * plainCalls(qb).find(([condition]) => condition.includes('createdBy'));
 * ```
 */
function plainCalls(qb: ReturnType<typeof createMockQueryBuilder>) {
  return qb.andWhere.mock.calls.filter(
    (call): call is [string, Record<string, unknown> | undefined] =>
      typeof call[0] === 'string',
  );
}

/**
 * Historia "Actualizar la bandeja de documentos": pestañas (`view`), filtro "Creados por mí"
 * combinable y columna "Última actividad" ordenable sobre el conjunto completo.
 */
describe('GetDocumentsUseCase — bandeja', () => {
  let useCase: GetDocumentsUseCase;
  let documentRepository: { createQueryBuilder: jest.Mock };

  beforeEach(async () => {
    documentRepository = { createQueryBuilder: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GetDocumentsUseCase,
        {
          provide: getRepositoryToken(DocumentEntity),
          useValue: documentRepository,
        },
        { provide: MinioService, useValue: { getFile: jest.fn() } },
        {
          provide: AccountMemberService,
          useValue: {
            assertIsActiveMember: jest
              .fn()
              .mockResolvedValue({ id: 'account-1', organizationId: null }),
          },
        },
        {
          provide: UserService,
          useValue: {
            findOne: jest
              .fn()
              .mockResolvedValue({ id: 'user-1', email: 'ana@correo.com' }),
          },
        },
        {
          provide: DocumentService,
          useValue: { resolveDocumentSignatureType: jest.fn(() => null) },
        },
      ],
    }).compile();

    useCase = module.get(GetDocumentsUseCase);
  });

  function list(
    filters: Partial<GetDocumentsQueryDto> = {},
    rows: Partial<DocumentEntity>[] = [],
  ) {
    const qb = createMockQueryBuilder(rows);
    documentRepository.createQueryBuilder.mockReturnValue(qb);
    const response = useCase.execute({
      userId: 'user-1',
      accountId: 'account-1',
      scopes: [PERMISSION_SCOPE_ENUM.OWN],
      filters: { page: 1, limit: 25, ...filters } as GetDocumentsQueryDto,
    });
    return { qb, response };
  }

  /**
   * Condiciones de un `Brackets`: lo ejecuta contra un constructor doblado y devuelve cada
   * `where`/`orWhere` con sus parámetros.
   */
  function bracketConditions(brackets: Brackets) {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const where = {
      where: (condition: string, params?: Record<string, unknown>) => {
        calls.push([condition, params]);
        return where;
      },
      orWhere: (condition: string, params?: Record<string, unknown>) => {
        calls.push([condition, params]);
        return where;
      },
    };
    (
      brackets as unknown as { whereFactory: (w: unknown) => void }
    ).whereFactory(where);
    return calls;
  }

  describe('vista "Pendientes de mi firma"', () => {
    /** Sólo firmantes: revisores y testigos no tienen una firma pendiente. */
    it('exige ser FIRMANTE con la firma pendiente y el documento abierto a firma', async () => {
      const { qb, response } = list({
        view: DOCUMENT_VIEW_ENUM.REQUIRES_MY_SIGNATURE,
      });
      await response;

      const conditions = plainCalls(qb);
      expect(conditions).toContainEqual([
        'document.status = :pendingStatus',
        { pendingStatus: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE },
      ]);
      const collaborator = conditions.find(([condition]) =>
        condition.includes('FROM collaborators c'),
      );
      expect(collaborator?.[0]).toContain('c.status = :pendingSigneeStatus');
      expect(collaborator?.[1]).toMatchObject({
        actingTypes: [COLABORATOR_TYPE_ENUM.SIGNER],
        pendingSigneeStatus: COLLABORATOR_STATUS_ENUM.PENDING,
        userId: 'user-1',
        callerEmail: 'ana@correo.com',
      });
    });
  });

  describe('vista "Pendientes"', () => {
    it('lista sólo documentos pendientes', async () => {
      const { qb, response } = list({ view: DOCUMENT_VIEW_ENUM.PENDING });
      await response;

      const call = plainCalls(qb).find(([condition]) =>
        condition.includes(':...pendingStatuses'),
      );
      expect(call?.[1]).toEqual({
        pendingStatuses: PENDING_DOCUMENT_STATUSES,
      });
    });

    it('deja fuera borradores y estados finales', () => {
      expect([...PENDING_DOCUMENT_STATUSES].sort()).toEqual(
        [
          DOCUMENT_STATUS_ENUM.CANCELLATION_PENDING,
          DOCUMENT_STATUS_ENUM.PENDING_APPROVAL,
          DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
        ].sort(),
      );
    });

    /**
     * Participo si lo creé o soy colaborador, sin mirar el estado de mi colaborador: lo que ya
     * firmé y sigue pendiente se queda aquí aunque salga de "Pendientes de mi firma".
     */
    it('exige que el usuario participe, sin importar si ya firmó', async () => {
      const { qb, response } = list({ view: DOCUMENT_VIEW_ENUM.PENDING });
      await response;

      const brackets = qb.andWhere.mock.calls
        .map(([condition]) => condition)
        .filter(
          (condition): condition is Brackets => condition instanceof Brackets,
        );
      const participation = brackets
        .map(bracketConditions)
        .find((calls) =>
          calls.some(([condition]) => condition.includes(':pendingCreatorId')),
        );

      expect(participation).toBeDefined();
      const [creator, collaborator] = participation!;
      expect(creator).toEqual([
        'document.createdBy = :pendingCreatorId',
        { pendingCreatorId: 'user-1' },
      ]);
      expect(collaborator[0]).toContain('FROM collaborators c');
      expect(collaborator[0]).not.toContain('c.status');
      expect(collaborator[0]).not.toContain('colaborator_type');
      expect(collaborator[1]).toEqual({
        pendingParticipantId: 'user-1',
        pendingParticipantEmail: 'ana@correo.com',
      });
    });

    it('se combina con estados, búsqueda y "Creados por mí"', async () => {
      const { qb, response } = list({
        view: DOCUMENT_VIEW_ENUM.PENDING,
        statuses: [DOCUMENT_STATUS_ENUM.PENDING_APPROVAL],
        createdByMe: true,
        search: 'contrato',
      });
      await response;

      const conditions = plainCalls(qb).map(([condition]) => condition);
      expect(conditions).toContain('document.status IN (:...pendingStatuses)');
      expect(conditions).toContain('document.status IN (:...statuses)');
      expect(conditions).toContain('document.createdBy = :creatorUserId');
      expect(
        qb.andWhere.mock.calls.some(
          ([, parameters]) =>
            (parameters as Record<string, unknown> | undefined)?.search ===
            '%contrato%',
        ),
      ).toBe(true);
    });
  });

  describe('filtro "Creados por mí"', () => {
    it('sin el filtro no recorta por creador', async () => {
      const { qb, response } = list({ view: DOCUMENT_VIEW_ENUM.ALL });
      await response;

      expect(
        plainCalls(qb).some(([condition]) => condition.includes('createdBy')),
      ).toBe(false);
    });

    it('con el filtro liga su propio parámetro', async () => {
      const { qb, response } = list({
        view: DOCUMENT_VIEW_ENUM.COMPLETED,
        createdByMe: true,
      });
      await response;

      const call = plainCalls(qb).find(
        ([condition]) => condition === 'document.createdBy = :creatorUserId',
      );
      expect(call?.[1]).toEqual({ creatorUserId: 'user-1' });
      expect(plainCalls(qb).map(([condition]) => condition)).toContain(
        'document.status = :signedStatus',
      );
    });
  });

  describe('"Última actividad"', () => {
    it('ordena por updated_at en la consulta, antes de paginar', async () => {
      const { qb, response } = list({
        sortBy: DOCUMENT_SORT_FIELD_ENUM.LAST_ACTIVITY,
        sortDirection: SORT_DIRECTION_ENUM.DESC,
        page: 2,
        limit: 10,
      });
      await response;

      expect(qb.orderBy).toHaveBeenCalledWith('document.updatedAt', 'DESC');
      expect(qb.addOrderBy).toHaveBeenCalledWith('document.id', 'DESC');
      expect(qb.skip).toHaveBeenCalledWith(10);
      expect(qb.take).toHaveBeenCalledWith(10);
    });

    it('cada fila trae lastActivityAt desde updatedAt', async () => {
      const updatedAt = new Date('2026-12-07T16:42:00.000Z');
      const { response } = list({}, [
        {
          id: 'doc-1',
          fileName: 'Contrato.pdf',
          fileType: 'application/pdf',
          totalPages: 1,
          status: DOCUMENT_STATUS_ENUM.PENDING_SIGNATURE,
          createdAt: new Date('2026-12-01T10:00:00.000Z'),
          updatedAt,
          createdBy: 'user-2',
          requestedBy: { firstName: 'Isaay', lastName: 'Sosa' },
          collaborators: [],
        } as unknown as Partial<DocumentEntity>,
      ]);

      const { items } = await response;
      expect(items[0]).toMatchObject({
        id: 'doc-1',
        lastActivityAt: updatedAt,
        signedAt: null,
      });
    });
  });
});

describe('GetDocumentsQueryDto — bandeja', () => {
  async function parse(query: Record<string, unknown>) {
    const dto = plainToInstance(GetDocumentsQueryDto, query);
    const errors = await validate(dto);
    return { dto, errors };
  }

  it('acepta view=pending', async () => {
    const { dto, errors } = await parse({ view: 'pending' });

    expect(errors).toHaveLength(0);
    expect(dto.view).toBe(DOCUMENT_VIEW_ENUM.PENDING);
  });

  it('ya no acepta view=in_progress', async () => {
    const { errors } = await parse({ view: 'in_progress' });

    expect(errors).not.toHaveLength(0);
  });

  it('acepta sortBy=lastActivityAt', async () => {
    const { dto, errors } = await parse({
      sortBy: 'lastActivityAt',
      sortDirection: 'asc',
    });

    expect(errors).toHaveLength(0);
    expect(dto.sortBy).toBe(DOCUMENT_SORT_FIELD_ENUM.LAST_ACTIVITY);
    expect(dto.sortDirection).toBe(SORT_DIRECTION_ENUM.ASC);
  });

  it.each([
    [{ createdByMe: 'true' }, true],
    [{ createdByMe: 'false' }, false],
    [{}, false],
  ])('createdByMe de %j queda en %s', async (query, expected) => {
    const { dto, errors } = await parse(query);

    expect(errors).toHaveLength(0);
    expect(dto.createdByMe).toBe(expected);
  });
});
