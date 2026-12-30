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
      { ...VALID, eventType: 'INDEXING_FAILED' },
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

  describe('INDEXING_COMPLETED', () => {
    const COMPLETED = {
      schemaVersion: '1.0',
      eventId: '5d1f0c3a-8e2b-4b7a-9c6d-1e2f3a4b5c6d',
      eventType: 'INDEXING_COMPLETED',
      emittedAt: '2026-10-30T12:03:10.000Z',
      source: 'document-indexer',
      payload: {
        jobId: 'job_01JBX7K2N3',
        documentId: '3f2c9a4e-5b6d-4e7f-8a9b-0c1d2e3f4a5b',
        clientDocumentId: '7f0e2a8c-1111-4a2b-9c3d-000000000001',
        organization: 'data-lo',
        origin: 'FIRMALO',
        originType: 'DIGITAL_NATIVE',
        originReference: 'created-documents/2026/10/contrato-0045.pdf',
        state: 'INDEXED',
        totalPages: 12,
        indexedPages: 12,
        failedPages: 0,
      },
    };

    function completedWith(changes: Record<string, unknown>) {
      return { ...COMPLETED, payload: { ...COMPLETED.payload, ...changes } };
    }

    it('acepta el sobre y lo devuelve completo', () => {
      expect(validateIndexerWebhookEvent(COMPLETED, CONTRACT)).toEqual({
        event: COMPLETED,
        reason: null,
      });
    });

    it.each<[string, Record<string, unknown>]>([
      ['un documento personal (organization null)', { organization: null }],
      ['páginas fallidas', { indexedPages: 10, failedPages: 2 }],
      ['un documento sin páginas', { totalPages: 0, indexedPages: 0 }],
    ])('acepta %s', (_case, changes) => {
      expect(
        validateIndexerWebhookEvent(completedWith(changes), CONTRACT).reason,
      ).toBeNull();
    });

    it('no exige duplicate', () => {
      expect(COMPLETED.payload).not.toHaveProperty('duplicate');
      expect(
        validateIndexerWebhookEvent(COMPLETED, CONTRACT).event,
      ).not.toBeNull();
    });

    it.each<[string, Record<string, unknown>, string]>([
      [
        'un state que no corresponde al evento',
        { state: 'RECEIVED' },
        'payload.state no corresponde al evento INDEXING_COMPLETED',
      ],
      [
        'sin datos de origen',
        { origin: '', originType: undefined, originReference: 7 },
        'Faltan campos obligatorios de payload o no son cadenas: origin, originType, originReference',
      ],
      ['una organization vacía', { organization: '' }, 'payload.organization'],
      [
        'una organization que no es cadena',
        { organization: 5 },
        'payload.organization',
      ],
      [
        'conteos negativos o no enteros',
        { totalPages: -1, indexedPages: 1.5, failedPages: '0' },
        'Los conteos de páginas no son enteros no negativos: totalPages, indexedPages, failedPages',
      ],
      [
        'más páginas procesadas que totales',
        { totalPages: 3, indexedPages: 3, failedPages: 1 },
        'suman más que payload.totalPages',
      ],
    ])('rechaza %s', (_case, changes, expected) => {
      const result = validateIndexerWebhookEvent(
        completedWith(changes),
        CONTRACT,
      );

      expect(result.event).toBeNull();
      expect(result.reason).toContain(expected);
    });
  });
});
