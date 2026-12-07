import {
  biometricReservationKey,
  collaboratorBiometricReservationKey,
} from './reserve-biometric-signature-credits.use-case';
import { documentReservationKey } from './reserve-document-credit.use-case';

/**
 * Las claves `reserve:` ya escritas en `credit_ledger_entries` (inmutable) se vuelven a buscar para
 * reconocer reintentos. Renombrar `CREDIT_TYPE_ENUM` (migración 109) no puede cambiarlas: si lo
 * hiciera, un reintento sobre una reserva previa no la encontraría.
 */
describe('claves de reserva del ledger', () => {
  it('la documental conserva el segmento DOCUMENT_SIGNATURE', () => {
    expect(documentReservationKey('doc-1')).toBe(
      'reserve:DOCUMENT_SIGNATURE:doc-1',
    );
  });

  it('la biométrica por intento conserva el segmento BIOMETRIC_SIGNATURE', () => {
    expect(biometricReservationKey('att-1')).toBe(
      'reserve:BIOMETRIC_SIGNATURE:att-1',
    );
  });

  it('la biométrica por colaborador conserva el segmento BIOMETRIC_SIGNATURE', () => {
    expect(collaboratorBiometricReservationKey('doc-1', 'col-1')).toBe(
      'reserve:BIOMETRIC_SIGNATURE:document:doc-1:collaborator:col-1',
    );
  });
});
