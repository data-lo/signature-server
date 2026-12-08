import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { IDENTITY_DOCUMENT_TYPE_ENUM } from '../enums/identity-document-type.enum';

@Entity('personal_information')
export class PersonalInformationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'name' })
  name: string;

  @Column({ name: 'last_name' })
  lastName: string;

  /**
   * `null` sólo en usuarios `PROVISIONED`: nacen con su ficha (para guardar la INE que verifica
   * Didit) pero sin CURP. Ver migración `AllowProvisionalPersonalInformation`.
   */
  @Column({ name: 'curp', type: 'varchar', nullable: true })
  curp: string | null;

  @Column({ nullable: true, name: 'rfc' })
  rfc: string | null;

  @Column({ nullable: true, name: 'phone_number' })
  phoneNumber: string | null;

  @Column({ nullable: true, name: 'secondary_email' })
  secondaryEmail: string | null;

  /**
   * Llave interna, en el bucket privado `identity-documents` de MinIO, de la imagen FRONTAL de la
   * INE que verificó Didit. Nunca la URL del proveedor ni la imagen: sólo dónde la guardamos.
   *
   * **`select: false`**: es un dato personal sensible y no debe salir por accidente en ninguna
   * respuesta, relación ni caché que cargue esta entidad (p. ej. `PUT /users/me/personal-information`
   * devuelve la fila completa). Sólo lo leen quienes lo piden explícitamente: el guardado de las
   * imágenes tras el webhook de Didit, el envío de la firma simple a Seal Service y el XML de
   * auditoría de firma simple.
   *
   * `null` en la información personal anterior a esta historia o si la verificación no se completó.
   */
  @Column({ name: 'front_image_key', nullable: true, select: false })
  frontImageKey: string | null;

  /**
   * Igual que `frontImageKey`, para la imagen TRASERA de la INE. `null` también cuando el
   * documento verificado es un pasaporte, que sólo tiene página de datos.
   */
  @Column({ name: 'back_image_key', nullable: true, select: false })
  backImageKey: string | null;

  /**
   * Tipo del documento cuyas imágenes guardan `frontImageKey` y `backImageKey`. Lo fija el guardado
   * de las imágenes tras el webhook de Didit; el sellado de firma simple decide con él qué imágenes
   * exige. `select: false` por el mismo motivo que las llaves: sólo lo leen quienes las leen.
   *
   * `null` sin verificación con imágenes o si Didit reportó un tipo que no reconocemos.
   */
  @Column({
    name: 'identity_document_type',
    type: 'varchar',
    length: 20,
    nullable: true,
    select: false,
  })
  identityDocumentType: IDENTITY_DOCUMENT_TYPE_ENUM | null;
}
