import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { AccountEntity } from 'src/account/entities/account.entity';
import { UserEntity } from 'src/user/entities/user.entity';
import { DocumentEntity } from '../entities/document.entity';

/**
 * Lo que UNA persona decide sobre UN documento DESDE UNA de sus cuentas, sin tocar el documento.
 *
 * **Por qué una tabla aparte y no una columna en `documents`.** Un documento lo comparten su
 * creador, sus firmantes y sus observadores; una bandera en la fila del documento sería una
 * decisión de todos ellos a la vez. Que alguien archive un contrato que ya firmó no puede
 * esconderlo de quien todavía tiene que firmarlo — y con un `is_archived` global eso es
 * exactamente lo que pasaría. Por eso la preferencia cuelga del PAR documento-usuario: cada quien
 * ordena su bandeja sin mover la de nadie.
 *
 * **Es la tabla de preferencias, no la tabla de archivado.** `archived_at` es la primera columna
 * que la habita, pero el nombre y la forma están pensados para lo que viene detrás —favoritos,
 * última consulta, etiquetas personales—: todas son datos privados del mismo par, y darle a cada
 * una su propia tabla acabaría en cuatro `LEFT JOIN` para pintar una fila de la bandeja. Cada
 * preferencia nueva es una columna nullable acá, y `null` significa siempre "esta persona no ha
 * dicho nada al respecto".
 *
 * **La fila puede no existir, y eso es un estado válido**: la mayoría de los documentos no tienen
 * preferencia de nadie. Quien consulte tiene que tratar "sin fila" igual que "todos los campos en
 * null", y por eso las lecturas van por `LEFT JOIN` y no por `INNER JOIN`. Crear la fila al abrir
 * un documento —para "tenerla ya"— llenaría la tabla de filas vacías, una por cada documento que
 * alguien sólo miró.
 *
 * **Y del contexto desde el que se decide (migración 107).** Un mismo documento puede estar en
 * dos bandejas de la misma persona —el de su organización en el que también firma aparece en la
 * organización y en su cuenta personal— y el listado ya se aísla por cuenta activa. Archivarlo en
 * una de ellas no puede esconderlo en la otra: por eso la fila lleva también `account_id`, y la
 * unicidad es por par documento-CUENTA. Antes colgaba sólo del usuario y archivar en una cuenta
 * lo sacaba de todas (bug "documentos visibles en dos cuentas y archivo compartido").
 *
 * Hoy la escriben `ArchiveCompletedDocumentUseCase` (archivar un documento firmado) y
 * `RestoreArchivedDocumentUseCase` (recuperarlo: vuelve `archived_at` a `NULL`), y la lee el
 * listado de documentos, que excluye los que la cuenta activa archivó o, con el filtro
 * "Archivados", muestra sólo esos.
 */
@Entity('document_user_preferences')
/**
 * Una sola preferencia por par documento-cuenta.
 *
 * Es lo que convierte "no dupliques" en una garantía del motor: sin ella, dos peticiones
 * simultáneas —dos pestañas, un doble clic en "Archivar"— insertarían dos filas y la lectura
 * siguiente tendría que decidir cuál de las dos manda. Es la clave del `upsert` al archivar.
 *
 * Por cuenta y no por usuario: una cuenta pertenece a un solo usuario, así que sigue habiendo una
 * preferencia por persona y contexto, y la misma persona puede archivar en su organización sin
 * tocar su cuenta personal.
 */
@Unique('UQ_document_user_preferences_document_account', [
  'documentId',
  'accountId',
])
/**
 * La bandeja de una cuenta: sus documentos archivados, o los que no lo están.
 *
 * `account_id` primero porque es la igualdad del listado; `archived_at`, después, porque es el
 * filtro. Con un índice sólo por cuenta, Postgres tendría que leer todas sus filas para descartar
 * las demás.
 */
@Index('IDX_document_user_preferences_account_archived', [
  'accountId',
  'archivedAt',
])
/**
 * El camino inverso: todas las preferencias de un documento.
 *
 * No lo cubre el índice único —que empieza por `documentId` y serviría igual— pero ése existe
 * para garantizar unicidad, y apoyarse en su forma ataría una consulta a una restricción que
 * podría cambiar de columnas. Es además el índice que usa el `ON DELETE CASCADE` al borrar un
 * documento con muchas preferencias.
 */
@Index('IDX_document_user_preferences_document', ['documentId'])
export class DocumentUserPreferenceEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'document_id' })
  documentId: string;

  /**
   * `CASCADE`: la preferencia no sobrevive al documento. No hay nada que conservar —no es
   * evidencia de nada, es cómo alguien tenía ordenada su bandeja— y una fila apuntando a un
   * documento borrado sólo puede estorbar a la consulta que la encuentre.
   */
  @ManyToOne(() => DocumentEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'document_id' })
  document: DocumentEntity;

  @Column({ name: 'user_id' })
  userId: string;

  /**
   * La persona dueña de la preferencia. Redundante con `account.userId`, y se conserva a
   * propósito: la preferencia es de alguien, y su `CASCADE` la borra con el usuario aunque la
   * cuenta sobreviviera.
   */
  @ManyToOne(() => UserEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: UserEntity;

  /**
   * Cuenta activa (`X-Account-Id`) desde la que se tomó la decisión: la personal o una membresía
   * de organización.
   *
   * Es lo que hace que archivar sea una decisión de UNA bandeja. Al contrario que
   * `CollaboratorEntity`, que se ancla siempre a la cuenta personal del participante, aquí se
   * guarda la cuenta en la que la persona estaba trabajando: es la bandeja que quiso ordenar.
   * `CASCADE`: al borrar la cuenta desaparece su bandeja y no queda nada que ordenar.
   */
  @Column({ name: 'account_id' })
  accountId: string;

  @ManyToOne(() => AccountEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'account_id' })
  account: AccountEntity;

  /**
   * Cuándo se archivó el documento en esta cuenta, o `null` si no se ha archivado en ella.
   *
   * **Fecha y no booleano.** Cuesta lo mismo y responde una pregunta más —desde cuándo—, que es
   * la que hace falta para ordenar la vista de archivados y para explicar qué pasó cuando alguien
   * no encuentra un documento. Desarchivar es volver a `null`: se pierde la fecha anterior, y eso
   * es correcto mientras nadie pida el historial de archivado; el día que se pida, será su propia
   * tabla y no un segundo campo acá.
   */
  @Column({ name: 'archived_at', type: 'timestamptz', nullable: true })
  archivedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
