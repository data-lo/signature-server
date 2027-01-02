import { SIGNING_SCOPE_ENUM } from '../enum/signing-scope.enum';
import { buildSigningModeEvidence } from './signing-mode-evidence.util';

/**
 * Historia "Preparación del modelo de datos para la firma masiva": sólo hay dos combinaciones
 * válidas de modo y lote, las mismas que admite `CHK_collaborators_signing_mode_batch`.
 */
describe('buildSigningModeEvidence', () => {
  it.each([undefined, null])(
    'sin lote (%s) la firma es INDIVIDUAL y no apunta a ningún lote',
    (batchId) => {
      expect(buildSigningModeEvidence(batchId)).toEqual({
        signingScope: SIGNING_SCOPE_ENUM.INDIVIDUAL,
        signatureBatchId: null,
      });
    },
  );

  it('con lote la firma es BATCH y apunta a ese lote', () => {
    expect(buildSigningModeEvidence('batch-1')).toEqual({
      signingScope: SIGNING_SCOPE_ENUM.BATCH,
      signatureBatchId: 'batch-1',
    });
  });

  it('un lote sin id es un error del llamador, no una firma individual', () => {
    expect(() => buildSigningModeEvidence('  ')).toThrow(
      'Una firma en lote necesita el id de su lote.',
    );
  });
});
