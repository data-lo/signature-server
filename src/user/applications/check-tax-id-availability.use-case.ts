import { Injectable } from '@nestjs/common';

import { BaseResponse } from 'src/interfaces/api-response.dto';

import { UserService } from '../user.service';

/**
 * `GET /api/v1/users/check-tax-id` (y su alias obsoleto `GET /api/v1/users/check-rfc`): dice si
 * un identificador fiscal (en México, el RFC) ya tiene cuenta.
 *
 * Es público (sin JWT) y lo consumen `/join` y `/signup` de signature-app para bifurcar el flujo
 * de invitación a una organización: si ya existe, al usuario se le ofrece "unirse con su cuenta";
 * si no, se le manda a registrarse.
 *
 * Sólo devuelve un booleano, nunca a quién pertenece: el RFC de una empresa es público y no
 * debería servir para averiguar el correo ni el nombre de quien ya está registrado.
 */
@Injectable()
export class CheckTaxIdAvailabilityUseCase {
  constructor(private readonly userService: UserService) {}

  /**
   * Consulta si el identificador fiscal ya pertenece a una ficha.
   *
   * @param taxId - Identificador fiscal tal como se capturó; se compara en mayúsculas.
   * @returns `{ exists }`.
   *
   * @example
   * ```ts
   * const { data } = await checkTaxIdAvailability.execute('XAXX010101000');
   * ```
   */
  async execute(taxId: string): Promise<BaseResponse<{ exists: boolean }>> {
    return {
      success: true,
      message:
        'Disponibilidad del identificador fiscal consultada correctamente',
      data: { exists: await this.userService.isTaxIdRegistered(taxId) },
    };
  }
}
