import { In } from 'typeorm';

import { DocumentEntity } from '../../entities/document.entity';
import { DOCUMENT_STATUS_ENUM } from '../../enum/document-status.enum';
import { SEALING_JOB_STATUS_ENUM } from '../enums/sealing-job-status.enum';
import {
  documentStatusForSealingJob,
  syncDocumentStatusWithSealingJob,
} from './document-status-for-sealing-job.util';

describe('documentStatusForSealingJob', () => {
  it.each([
    [
      SEALING_JOB_STATUS_ENUM.PENDING,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
    ],
    [
      SEALING_JOB_STATUS_ENUM.PROCESSING,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
    ],
    // Un reintento automático sigue siendo "Certificación en proceso".
    [
      SEALING_JOB_STATUS_ENUM.RETRY_SCHEDULED,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
    ],
    [SEALING_JOB_STATUS_ENUM.DEAD, DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED],
    [
      SEALING_JOB_STATUS_ENUM.RECONCILIATION_REQUIRED,
      DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
    ],
    [SEALING_JOB_STATUS_ENUM.COMPLETED, DOCUMENT_STATUS_ENUM.COMPLETED],
  ])('un trabajo en %s deja el documento en %s', (jobStatus, expected) => {
    expect(documentStatusForSealingJob(jobStatus)).toBe(expected);
  });
});

describe('syncDocumentStatusWithSealingJob', () => {
  function manager(affected = 1) {
    return { update: jest.fn().mockResolvedValue({ affected }) };
  }

  it('sólo mueve documentos que siguen en certificación', async () => {
    const em = manager();

    const updated = await syncDocumentStatusWithSealingJob(
      em as never,
      ['doc-1', 'doc-2'],
      SEALING_JOB_STATUS_ENUM.DEAD,
    );

    expect(updated).toBe(1);
    expect(em.update).toHaveBeenCalledWith(
      DocumentEntity,
      {
        id: In(['doc-1', 'doc-2']),
        status: In([
          DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING,
          DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED,
        ]),
      },
      { status: DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED },
    );
  });

  it('sin documentos no escribe nada', async () => {
    const em = manager();

    await expect(
      syncDocumentStatusWithSealingJob(
        em as never,
        [],
        SEALING_JOB_STATUS_ENUM.COMPLETED,
      ),
    ).resolves.toBe(0);
    expect(em.update).not.toHaveBeenCalled();
  });
});
