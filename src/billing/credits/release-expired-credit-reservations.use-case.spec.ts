import { DOCUMENT_CLOSURE_REASON_ENUM } from '../enums/document-closure-reason.enum';
import { ReleaseExpiredCreditReservationsUseCase } from './release-expired-credit-reservations.use-case';

/**
 * Tercer barrido: biométricas de documentos cerrados. El motivo de cierre sale del estado del
 * documento, y los tres estados con todas las firmas cuentan como `DOCUMENT_SIGNED` (antes había
 * una sola clave, `SIGNED`).
 */
describe('ReleaseExpiredCreditReservationsUseCase: motivo de cierre de las biométricas', () => {
  function build(closedDocuments: { document_id: string; status: string }[]) {
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce([]) // vencidas
        .mockResolvedValueOnce([]) // documentales de documentos cerrados
        .mockResolvedValueOnce(closedDocuments),
    };
    const closeBiometricReservations = {
      execute: jest.fn().mockResolvedValue({ consumed: 1 }),
    };
    const useCase = new ReleaseExpiredCreditReservationsUseCase(
      dataSource as never,
      {} as never,
      closeBiometricReservations as never,
    );
    return { useCase, closeBiometricReservations };
  }

  it.each([
    ['CERTIFICATION_PENDING', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_SIGNED],
    ['CERTIFICATION_FAILED', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_SIGNED],
    ['COMPLETED', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_SIGNED],
    ['REJECTED', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_REJECTED],
    ['CANCELLED', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_CANCELLED],
    ['EXPIRED', DOCUMENT_CLOSURE_REASON_ENUM.DOCUMENT_EXPIRED],
  ])('un documento en %s se cierra con %s', async (status, closureReason) => {
    const { useCase, closeBiometricReservations } = build([
      { document_id: 'doc-1', status },
    ]);

    const result = await useCase.execute();

    expect(closeBiometricReservations.execute).toHaveBeenCalledWith({
      documentId: 'doc-1',
      closureReason,
    });
    expect(result.consumed).toBe(1);
  });
});
