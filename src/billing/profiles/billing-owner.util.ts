import type { AuthorizationContext } from 'src/authorization/interfaces/authorization-context.interface';
import { AccountEntity } from 'src/account/entities/account.entity';
import { ACCOUNT_TYPE_ENUM } from 'src/account/enums/account-type.enum';
import { InconsistentOrganizationAccountException } from '../exceptions/billing.exceptions';

/**
 * A quién se le factura: exactamente una de las dos columnas va poblada, nunca ambas ni ninguna
 * (lo garantiza `CHK_billing_profiles_exactly_one_owner` en la tabla).
 */
export interface BillingOwner {
  personalAccountId: string | null;
  organizationId: string | null;
}

/**
 * Traduce una fila de `accounts` al propietario facturable.
 *
 * Vive en su propio archivo, sin dependencias de servicios, porque ahora hay DOS momentos que
 * necesitan esta regla y no comparten módulo: la petición HTTP que resuelve la cuenta activa
 * (`BillingOwnerService.resolveOwner`) y el alta de la cuenta, que aprovisiona su perfil Free
 * (`AccountService`). Tenerla escrita dos veces es como se llega a que un lado facture a la
 * membresía y el otro a la organización.
 *
 * La regla en sí es la que sostiene el módulo de facturación: la fila de `accounts` es una
 * MEMBRESÍA (una por usuario y por contexto), no el dueño del dinero. En PERSONAL las dos cosas
 * coinciden; en ORGANIZATION no, y facturarle a la membresía daría un perfil —y un saldo— por
 * empleado en vez del único que comparte la organización.
 *
 * ```
 * PERSONAL     → personal_account_id = account.id
 * ORGANIZATION → organization_id     = account.organization_id
 * ```
 */
export function toBillingOwner(account: AccountEntity): BillingOwner {
  if (account.accountType === ACCOUNT_TYPE_ENUM.ORGANIZATION) {
    if (!account.organizationId) {
      throw new InconsistentOrganizationAccountException(account.id);
    }

    return { personalAccountId: null, organizationId: account.organizationId };
  }

  return { personalAccountId: account.id, organizationId: null };
}

/**
 * Traduce el contexto ya autorizado de la petición al propietario facturable, sin volver a
 * consultar `accounts`.
 *
 * `PermissionsGuard` ya comprobó que la cuenta del header es una membresía activa del usuario
 * (que una cuenta personal es SUYA, y que en una organización tiene membresía y el permiso
 * pedido). Usar ese contexto, y no algo que venga en el cuerpo, es lo que impide pedir el perfil
 * de otra cuenta: el propietario sale de la membresía autorizada y de nada más.
 *
 * La regla es la misma que `toBillingOwner`. Se apoya en el contrato de `AuthorizationContext`:
 * `organizationId` es `null` si y sólo si la cuenta activa es PERSONAL.
 *
 * @param authorization - Contexto que dejó `PermissionsGuard` en la petición.
 * @returns El propietario facturable de la cuenta activa.
 * @throws Nunca lanza.
 *
 * @example
 * ```ts
 * toBillingOwnerFromAuthorization({ accountId: 'acc-1', organizationId: null, ... });
 * // { personalAccountId: 'acc-1', organizationId: null }
 * ```
 */
export function toBillingOwnerFromAuthorization(
  authorization: Pick<AuthorizationContext, 'accountId' | 'organizationId'>,
): BillingOwner {
  return authorization.organizationId
    ? { personalAccountId: null, organizationId: authorization.organizationId }
    : { personalAccountId: authorization.accountId, organizationId: null };
}
