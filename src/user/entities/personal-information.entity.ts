import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

@Entity('personal_information')
export class PersonalInformationEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'name' })
  name: string;

  @Column({ name: 'last_name' })
  lastName: string;

  /**
   * Identificador nacional de la persona en su país (`country`): en México, la CURP. Columna
   * `national_id` (antes `curp`, migración `RenamePersonalIdentifiersToGeneric`).
   *
   * `null` sólo en usuarios `PROVISIONED`: nacen con su ficha (para guardar la INE que verifica
   * Didit) pero sin identificador. Ver migración `AllowProvisionalPersonalInformation`.
   */
  @Column({ name: 'national_id', type: 'varchar', nullable: true })
  nationalId: string | null;

  /**
   * Identificador fiscal de la persona en su país (`country`): en México, el RFC. Columna `tax_id`
   * (antes `rfc`). Opcional.
   */
  @Column({ name: 'tax_id', type: 'varchar', nullable: true })
  taxId: string | null;

  /**
   * País (ISO 3166-1 alfa-2, en mayúsculas) que emitió `nationalId` y `taxId`. Decide cómo se
   * validan (ver `personal-identifiers.util`). `MX` en todas las fichas anteriores a la columna.
   */
  @Column({ name: 'country', type: 'char', length: 2, default: 'MX' })
  country: string;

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

  /** Igual que `frontImageKey`, para la imagen TRASERA de la INE. */
  @Column({ name: 'back_image_key', nullable: true, select: false })
  backImageKey: string | null;
}
