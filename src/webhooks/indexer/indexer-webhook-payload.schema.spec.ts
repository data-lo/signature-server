import {
  INDEXER_EVENT_TYPE_ENUM,
  validateIndexerWebhookEvent,
} from './indexer-webhook-payload.schema';

const CONTRACT = { schemaVersion: '1.0', source: 'document-indexer' };

const VALID = {
  schemaVersion: '1.0',
  eventId: '0b8e7d52-4f1a-4c3e-9a57-6d2f1e8c9b10',
  eventType: 'INDEXING_ENQUEUED',
  emittedAt: '2026-10-30T12:00:00.000Z',
  source: 'document-indexer',
  payload: {
    jobId: 'job_01JBX7K2N3',
    documentId: '3f2c9a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b',
    clientDocumentId: '7f0e2a8c-1111-4a2b-9c3d-000000000001',
    state: 'RECEIVED',
    duplicate: false,
  },
};

function withPayload(changes: Record<string, unknown>) {
  return { ...VALID, payload: { ...VALID.payload, ...changes } };
}

describe('validateIndexerWebhookEvent', () => {
  it('acepta el sobre de INDEXING_ENQUEUED y lo devuelve completo', () => {
    expect(validateIndexerWebhookEvent(VALID, CONTRACT)).toEqual({
      event: VALID,
      reason: null,
    });
    expect(VALID.eventType).toBe(INDEXER_EVENT_TYPE_ENUM.INDEXING_ENQUEUED);
  });

  it.each([true, false])('acepta duplicate: %s', (duplicate) => {
    expect(
      validateIndexerWebhookEvent(withPayload({ duplicate }), CONTRACT).reason,
    ).toBeNull();
  });

  it.each<[string, unknown, string]>([
    ['un cuerpo que no es objeto', [], 'no es un objeto JSON'],
    ['null', null, 'no es un objeto JSON'],
    [
      'sin campos del sobre',
      { payload: VALID.payload },
      'Faltan campos obligatorios del sobre o no son cadenas: schemaVersion, eventId, eventType, emittedAt, source',
    ],
    [
      'otra versión del esquema',
      { ...VALID, schemaVersion: '2.0' },
      'schemaVersion',
    ],
    ['otro origen', { ...VALID, source: 'otro-servicio' }, 'source'],
    ['un eventId que no es UUID', { ...VALID, eventId: 'evt-1' }, 'eventId'],
    [
      'un emittedAt que no es ISO 8601',
      { ...VALID, emittedAt: '30/10/2026' },
      'emittedAt',
    ],
    [
      'un eventType desconocido',
      { ...VALID, eventType: 'INDEXING_COMPLETED' },
      'eventType',
    ],
    [
      'sin payload',
      { ...VALID, payload: undefined },
      'payload no es un objeto',
    ],
    [
      'el cuerpo plano anterior',
      { ...VALID.payload, state: 'received' },
      'Faltan campos obligatorios del sobre',
    ],
    [
      'sin jobId ni documentId',
      withPayload({ jobId: '', documentId: 3 }),
      'Faltan campos obligatorios de payload o no son cadenas: jobId, documentId',
    ],
    [
      'un clientDocumentId que no es UUID',
      withPayload({ clientDocumentId: 'doc-1' }),
      'clientDocumentId',
    ],
    [
      'un state que no corresponde al evento',
      withPayload({ state: 'INDEXED' }),
      'payload.state no corresponde al evento INDEXING_ENQUEUED',
    ],
    [
      'el state en minúsculas',
      withPayload({ state: 'received' }),
      'payload.state',
    ],
    [
      'sin duplicate',
      withPayload({ duplicate: undefined }),
      'payload.duplicate',
    ],
    [
      'un duplicate que no es booleano',
      withPayload({ duplicate: 'false' }),
      'payload.duplicate',
    ],
  ])('rechaza %s', (_case, body, expected) => {
    const result = validateIndexerWebhookEvent(body, CONTRACT);

    expect(result.event).toBeNull();
    expect(result.reason).toContain(expected);
  });

  it('no incluye valores del cuerpo en el motivo', () => {
    const { reason } = validateIndexerWebhookEvent(
      { ...VALID, schemaVersion: 'version-secreta' },
      CONTRACT,
    );

    expect(reason).not.toContain('version-secreta');
    expect(reason).not.toContain(CONTRACT.schemaVersion);
  });
});
