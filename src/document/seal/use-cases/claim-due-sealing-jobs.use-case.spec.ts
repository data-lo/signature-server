import { In } from 'typeorm';

import { DEFAULT_SEALING_WORKER_SETTINGS } from '../config/sealing-worker.config';
import { DocumentEntity } from '../../entities/document.entity';
import { DOCUMENT_STATUS_ENUM } from '../../enum/document-status.enum';
import { SEALING_JOB_STATUS_ENUM } from '../enums/sealing-job-status.enum';
import { ClaimDueSealingJobsUseCase } from './claim-due-sealing-jobs.use-case';

/**
 * El reclamo mueve también el estado de los documentos: los trabajos que agotaron sus intentos
 * dejan el documento en "requiere atención", y uno reclamado lo vuelve "en proceso" (un trabajo
 * detenido que alguien reactivó).
 */
describe('ClaimDueSealingJobsUseCase: estado de los documentos', () => {
  function build(exhausted: string[], claimed: string[]) {
    const manager = {
      query: jest
        .fn()
        // 1. Trabajos sin intentos → DEAD.
        .mockResolvedValueOnce([
          exhausted.map((documentId) => ({ document_id: documentId })),
          exhausted.length,
        ])
        // 2. Trabajos reclamados.
        .mockResolvedValueOnce([
          claimed.map((documentId, index) => ({
            id: `job-${index}`,
            document_id: documentId,
            lease_token: `lease-${index}`,
            attempt_count: 1,
            phase: 'GENERATING_SEAL',
            previous_status: SEALING_JOB_STATUS_ENUM.PENDING,
          })),
          claimed.length,
        ]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const dataSource = {
      transaction: jest.fn(async (work: (m: unknown) => unknown) =>
        work(manager),
      ),
    };
    const useCase = new ClaimDueSealingJobsUseCase(
      dataSource as never,
      { settings: DEFAULT_SEALING_WORKER_SETTINGS } as never,
    );
    return { useCase, manager };
  }

  it('los trabajos sin intentos dejan su documento en CERTIFICATION_FAILED', async () => {
    const { useCase, manager } = build(['doc-dead'], []);

    await useCase.execute(2);

    expect(manager.update).toHaveBeenCalledWith(
      DocumentEntity,
      expect.objectContaining({ id: In(['doc-dead']) }),
      { status: DOCUMENT_STATUS_ENUM.CERTIFICATION_FAILED },
    );
  });

  it('un trabajo reclamado deja su documento en CERTIFICATION_PENDING', async () => {
    const { useCase, manager } = build([], ['doc-1']);

    const jobs = await useCase.execute(2);

    expect(jobs).toHaveLength(1);
    expect(manager.update).toHaveBeenCalledWith(
      DocumentEntity,
      expect.objectContaining({ id: In(['doc-1']) }),
      { status: DOCUMENT_STATUS_ENUM.CERTIFICATION_PENDING },
    );
  });

  it('sin trabajos no toca ningún documento', async () => {
    const { useCase, manager } = build([], []);

    await expect(useCase.execute(2)).resolves.toEqual([]);
    expect(manager.update).not.toHaveBeenCalled();
  });
});
