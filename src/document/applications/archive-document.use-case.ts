import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { BaseResponse } from 'src/interfaces/api-response.dto';

import { DocumentEntity } from '../entities/document.entity';
import {
  FULLY_SIGNED_DOCUMENT_STATUSES,
  isFullySignedDocumentStatus,
} from '../enum/document-status.enum';
import { DocumentUserPreferenceEntity } from '../preferences/document-user-preference.entity';
import { DocumentService } from '../document.service';
import { DocumentReadAccessService } from '../services/document-read-access.service';

/** Lo que el endpoint devuelve al archivar: el documento y desde cuándo quedó archivado. */
export interface ArchivedDocumentData {
  documentId: string;
  archived: true;
  archivedAt: Date;
}

/**
 * `POST /document/:id/archive`: quien ya terminó con un documento firmado se lo quita de encima.
 *
 * **Archivar es una decisión personal, no un cambio en el documento.** El documento no cambia de
 * estatus, no se borra y no se mueve: lo único que ocurre es que se escribe una fecha en la
 * preferencia del par documento-cuenta (ver `DocumentUserPreferenceEntity`). Un contrato que su
 * creador archiva sigue apareciendo, intacto, en la bandeja de cada uno de sus firmantes.
 *
 * **Y afecta sólo a la cuenta activa.** La misma persona puede ver un documento en dos bandejas
 * —el de su organización en el que también firma está en la organización y en su cuenta
 * personal—, y archivarlo en una lo deja intacto en la otra. Antes la preferencia se guardaba por
 * usuario y archivar en una cuenta lo sacaba de todas (bug "documentos visibles en dos cuentas y
 * archivo compartido"); el listado ya se aísla por `X-Account-Id`, y el archivo ahora también.
 *
 * **Se archiva lo que se puede ver.** La autorización es la misma que la del detalle y la del
 * listado: `DOCUMENT + READ`, confrontado con ESTE documento por `DocumentReadAccessService`. Con
 * `DOCUMENT.READ_ORGANIZATION` alcanza cualquier documento de la organización, lo haya creado
 * quien lo haya creado; con `DOCUMENT.READ_OWN`, sólo los propios o aquéllos donde se participa.
 * Antes se exigía ser creador o participante (`DocumentService.assertUserHasAccess`) sin mirar
 * los permisos, así que un administrador veía en su listado un documento ajeno ya firmado, le
 * ofrecían "Archivar" y recibía 403. Como archivar sólo esconde el documento de la bandeja de
 * quien lo pide, no hace falta un permiso más fuerte que el que ya le deja verlo ahí.
 *
 * **Sólo se archiva lo que ya firmaron todos** (`CERTIFICATION_PENDING`, `CERTIFICATION_FAILED`
 * o `COMPLETED`). La certificación corre en segundo plano y no le pide nada a nadie, así que no
 * hace falta esperarla para archivar: esconder un documento que todavía espera una
 * firma dejaría a su firmante sin la lista donde iba a encontrarlo, y el flujo no tiene otra
 * manera de recordárselo. Los estados terminales por la vía negativa (rechazado, cancelado,
 * expirado) quedan fuera de esta historia a propósito.
 *
 * Lo archivado se lista con el filtro "Archivados" (`GET /document?archived=true`) y se recupera
 * con `DELETE /document/:id/archive` (`RestoreArchivedDocumentUseCase`). Se guarda una fecha y no
 * un booleano porque es la que explica qué pasó cuando alguien no encuentra un documento.
 */
@Injectable()
export class ArchiveCompletedDocumentUseCase {
  constructor(
    @InjectRepository(DocumentUserPreferenceEntity)
    private readonly preferenceRepository: Repository<DocumentUserPreferenceEntity>,
    @InjectRepository(DocumentEntity)
    private readonly documentRepository: Repository<DocumentEntity>,
    private readonly documentService: DocumentService,
    private readonly readAccess: DocumentReadAccessService,
  ) {}

  /**
   * Archiva un documento firmado en la cuenta activa del usuario autorizado, sin importar quién
   * lo creó. Sus otras cuentas no se enteran.
   *
   * Primero autoriza y después valida el estatus: a quien no puede ver el documento no se le
   * cuenta en qué estado está.
   *
   * @param params.documentId - Documento pedido en la ruta.
   * @param params.authorization - Contexto que dejó `PermissionsGuard` (usuario, cuenta y
   *   organización activas, y alcances concedidos para `DOCUMENT + READ`). `accountId` es la
   *   bandeja en la que queda archivado.
   * @returns El documento archivado y la fecha con la que quedó registrado.
   *
   * @throws {NotFoundException} (404) Si el documento no existe.
   * @throws {ForbiddenException} (403) Si ningún alcance de lectura concedido cubre a este
   *   documento — ni en la organización activa ni en la del documento.
   * @throws {BadRequestException} (400) Si al documento le falta alguna firma (no está en
   *   `FULLY_SIGNED_DOCUMENT_STATUSES`).
   *
   * @example
   * ```ts
   * await archiveCompletedDocument.execute({ documentId: 'doc-1', authorization });
   * ```
   */
  async execute(params: {
    documentId: string;
    authorization: AuthorizationContext;
  }): Promise<BaseResponse<ArchivedDocumentData>> {
    const { documentId, authorization } = params;

    const document = await this.documentRepository.findOne({
      where: { id: documentId },
      relations: { collaborators: { account: true } },
    });

    if (!document) {
      throw new NotFoundException(
        `El documento con id ${documentId} no se encuentra`,
      );
    }

    /**
     * Se resuelve antes de autorizar por lo mismo que en `GetDocumentUseCase`: con sólo
     * `READ_OWN`, un invitado por correo que todavía no vinculó su cuenta sólo se reconoce
     * yendo a la base, y esa consulta es del caso de uso, no de la Policy.
     */
    const participant = await this.documentService.resolveMyCollaborator(
      document.collaborators,
      authorization.userId,
    );

    await this.readAccess.assertCanRead({
      document,
      authorization,
      participant: participant ?? null,
    });

    if (!isFullySignedDocumentStatus(document.status)) {
      throw new BadRequestException(
        `El documento no puede archivarse. Solo se permiten documentos firmados por todos (${FULLY_SIGNED_DOCUMENT_STATUSES.join(', ')}), el estatus actual es '${document.status}'`,
      );
    }

    const archivedAt = new Date();

    /**
     * `upsert` y no "buscar, y crear o actualizar": las dos consultas separadas dejan una ventana
     * entre la lectura y la escritura, y un doble clic en "Archivar" —o la misma persona con dos
     * pestañas abiertas— entra dos veces con el mismo resultado de la lectura ("no existe") y la
     * segunda inserción choca contra `UQ_document_user_preferences_document_account` con un 500.
     *
     * Con un solo `INSERT ... ON CONFLICT DO UPDATE` la carrera la resuelve Postgres: la fila se
     * crea si no estaba y se actualiza si estaba, siempre una sola, sin importar cuántas
     * peticiones simultáneas lleguen. Eso es exactamente lo que pide la idempotencia de esta
     * historia — archivar dos veces no falla ni duplica; sólo mueve la fecha.
     */
    await this.preferenceRepository.upsert(
      {
        documentId,
        userId: authorization.userId,
        accountId: authorization.accountId,
        archivedAt,
      },
      { conflictPaths: ['documentId', 'accountId'] },
    );

    return {
      success: true,
      message: 'Documento archivado correctamente',
      data: { documentId, archived: true, archivedAt },
    };
  }
}
