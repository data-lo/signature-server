import { catalogScopesOverlap } from './catalog-scope.util';
import { CATALOG_SCOPE_SUBJECT_TYPE_ENUM } from '../enums/catalog-scope-subject-type.enum';

const org = (subjectId: string) => ({
  subjectType: CATALOG_SCOPE_SUBJECT_TYPE_ENUM.ORGANIZATION,
  subjectId,
});
const personal = (subjectId: string) => ({
  subjectType: CATALOG_SCOPE_SUBJECT_TYPE_ENUM.PERSONAL_ACCOUNT,
  subjectId,
});

describe('catalogScopesOverlap', () => {
  it('un ítem global se cruza con cualquiera', () => {
    expect(catalogScopesOverlap([], [org('org-1')])).toBe(true);
    expect(catalogScopesOverlap(undefined, null)).toBe(true);
  });

  it('dos ítems con un sujeto en común se cruzan', () => {
    expect(
      catalogScopesOverlap([org('org-1'), org('org-2')], [org('org-2')]),
    ).toBe(true);
  });

  it('sujetos distintos no se cruzan, aunque coincida el id con otro tipo', () => {
    expect(catalogScopesOverlap([org('org-1')], [org('org-2')])).toBe(false);
    expect(catalogScopesOverlap([org('x')], [personal('x')])).toBe(false);
  });
});
