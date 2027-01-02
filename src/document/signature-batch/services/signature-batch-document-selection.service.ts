import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { In, Repository } from 'typeorm';

import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { DocumentEntity } from '../../entities/document.entity';
import { DocumentReadAccessService } from '../../services/document-read-access.service';

/** Máximo de documentos que admite una solicitud de firma masiva. */
export const MAX_SIGNATURE_BATCH_DOCUMENTS = 100;

/**
 * Mensaje único para "no existe" y "no lo puedes ver": que el rechazo sea idéntico es lo que
 * impide usar la firma masiva para averiguar qué ids existen en otras cuentas.
 */
export const SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE =
  'Uno o más documentos de la solicitud no existen o no están disponibles.';

/**
 * Valida la selección de documentos de una solicitud de firma masiva antes de crear el lote.
 *
 * Para la primera versión, la solicitud se rechaza entera si algún id no existe o no es visible
 * para el usuario, y nunca dice cuál ni por qué: el inexistente y el inaccesible responden con el
 * mismo 404 y el mismo mensaje. Sí se distinguen, con 400, los errores de forma de la propia
 * petición (lista vacía, demasiados ids, ids repetidos o mal formados), que no revelan nada de
 * otros documentos.
 *
 * Que el usuario pueda VER el documento es la misma regla del detalle
 * (`DocumentReadAccessService`); si además puede firmarlo en este momento lo decide cada intento
 * del lote, que queda registrado en su `signature_batch_items`.
 */
@Injectable()
export class SignatureBatchDocumentSelectionService {
  constructor(
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    private readonly readAccess: DocumentReadAccessService,
  ) {}

  /**
   * Comprueba que todos los documentos pedidos existan y sean visibles para el usuario.
   *
   * @param documentIds - Ids de documento de la solicitud, en el orden en que llegaron.
   * @param authorization - Contexto que dejó `PermissionsGuard` para la cuenta activa.
   * @returns Los documentos, en el mismo orden que `documentIds`.
   *
   * @throws {BadRequestException} Si la lista está vacía, pasa de
   *   `MAX_SIGNATURE_BATCH_DOCUMENTS`, repite un id o trae un id que no es UUID.
   * @throws {NotFoundException} Si algún documento no existe o el usuario no puede verlo, siempre
   *   con `SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE`.
   *
   * @example
   * ```ts
   * const documents = await selection.validate(['d-1', 'd-2'], authorization);
   * ```
   */
  async validate(
    documentIds: string[],
    authorization: AuthorizationContext,
  ): Promise<DocumentEntity[]> {
    this.assertWellFormed(documentIds);
    // Postgres compara los UUID sin importar mayúsculas y los devuelve en minúsculas.
    const ids = documentIds.map((id) => id.toLowerCase());

    const documents = await this.documentRepository.find({
      where: { id: In(ids) },
      relations: { collaborators: { account: true } },
    });
    if (documents.length !== ids.length) {
      throw new NotFoundException(
        SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE,
      );
    }

    for (const document of documents) {
      try {
        await this.readAccess.assertCanRead({ document, authorization });
      } catch (error) {
        if (error instanceof ForbiddenException) {
          throw new NotFoundException(
            SIGNATURE_BATCH_SELECTION_UNAVAILABLE_MESSAGE,
          );
        }
        throw error;
      }
    }

    const byId = new Map(documents.map((document) => [document.id, document]));
    return ids.map((id) => byId.get(id)!);
  }

  /**
   * Rechaza los errores de forma de la selección, antes de consultar la base.
   *
   * Los ids se validan como UUID aquí porque Postgres respondería 500 al compararlos con una
   * columna `uuid`.
   *
   * @param documentIds - Ids tal como llegaron.
   * @returns Nada.
   *
   * @throws {BadRequestException} Si la lista está vacía, es demasiado larga, repite ids o trae
   *   uno que no es UUID.
   *
   * @example
   * ```ts
   * this.assertWellFormed(['2be3b9d7-4c5d-4e6f-8a9b-0c1d2e3f4a5b']);
   * ```
   */
  private assertWellFormed(documentIds: string[]): void {
    if (!Array.isArray(documentIds) || documentIds.length === 0) {
      throw new BadRequestException(
        'La solicitud debe incluir al menos un documento.',
      );
    }
    if (documentIds.length > MAX_SIGNATURE_BATCH_DOCUMENTS) {
      throw new BadRequestException(
        `La solicitud admite como máximo ${MAX_SIGNATURE_BATCH_DOCUMENTS} documentos.`,
      );
    }
    if (documentIds.some((id) => typeof id !== 'string' || !isUUID(id))) {
      throw new BadRequestException(
        'Todos los documentos de la solicitud deben identificarse con un UUID.',
      );
    }
    if (
      new Set(documentIds.map((id) => id.toLowerCase())).size !==
      documentIds.length
    ) {
      throw new BadRequestException(
        'Un documento no puede aparecer más de una vez en la misma solicitud.',
      );
    }
  }
}
