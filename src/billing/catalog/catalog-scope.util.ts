import { CatalogItemScopeEntity } from './catalog-item-scope.entity';

type CatalogScope = Pick<CatalogItemScopeEntity, 'subjectType' | 'subjectId'>;

/**
 * Indica si dos ítems de catálogo pueden ofrecerse a una misma cuenta según sus alcances.
 *
 * Un ítem sin alcances es global (se ofrece a todos), así que se cruza con cualquier otro. Dos ítems
 * con alcances se cruzan si comparten al menos un sujeto (`subjectType` + `subjectId`). Es la misma
 * regla que `BillingCatalogService.isAvailableToOwner`, vista entre dos ítems en vez de entre un
 * ítem y un propietario.
 *
 * @param a - Alcances del primer ítem; vacío o ausente = global.
 * @param b - Alcances del segundo ítem; vacío o ausente = global.
 * @returns `true` si alguna cuenta vería los dos ítems.
 *
 * @example
 * ```ts
 * catalogScopesOverlap([], [{ subjectType: 'ORGANIZATION', subjectId: 'org-1' }]); // true
 * catalogScopesOverlap(
 *   [{ subjectType: 'ORGANIZATION', subjectId: 'org-1' }],
 *   [{ subjectType: 'ORGANIZATION', subjectId: 'org-2' }],
 * ); // false
 * ```
 */
export function catalogScopesOverlap(
  a: readonly CatalogScope[] | null | undefined,
  b: readonly CatalogScope[] | null | undefined,
): boolean {
  if (!a?.length || !b?.length) {
    return true;
  }
  return a.some((left) =>
    b.some(
      (right) =>
        left.subjectType === right.subjectType &&
        left.subjectId === right.subjectId,
    ),
  );
}
