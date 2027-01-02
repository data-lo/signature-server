import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import * as sgMail from '@sendgrid/mail';
import { InternalServerErrorException } from '@nestjs/common';
import { EmailService } from './email.service';

describe('EmailService', () => {
  let service: EmailService;
  let configService: ConfigService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmailService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              const config = {
                SENDGRID_API_KEY: 'test-api-key',
                SENDGRID_FROM_EMAIL: 'test@example.com',
                FRONTEND_URL: 'http://localhost:3000',
              };
              return config[key];
            }),
          },
        },
      ],
    }).compile();

    service = module.get<EmailService>(EmailService);
    configService = module.get<ConfigService>(ConfigService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should throw error if SENDGRID_API_KEY is not defined', () => {
    jest.spyOn(configService, 'get').mockReturnValue(undefined);

    expect(() => new EmailService(configService)).toThrow(
      'SENDGRID_API_KEY is not defined',
    );
  });

  /**
   * Historia "Actualizar acciones en correo de invitación a firma": el aviso al firmante lleva un
   * único botón, "Firmar documento", y ya no recibe el enlace al listado.
   */
  describe('sendDocumentPendingNotification', () => {
    const documentUrl =
      'http://localhost:3000/access-document?docId=doc-1&collabId=signer-1&email=ana%40acme.mx';

    it('manda el aviso con "Firmar documento" hacia el flujo de firma y el creador como replyTo', async () => {
      const sendEmail = jest
        .spyOn(service, 'sendEmail')
        .mockResolvedValue(undefined);

      await service.sendDocumentPendingNotification(
        'ana@acme.mx',
        'Ana López',
        'sara@acme.mx',
        'contrato.pdf',
        documentUrl,
      );

      expect(sendEmail).toHaveBeenCalledWith(
        'ana@acme.mx',
        expect.any(String),
        expect.any(String),
        'NOTIFICATION',
        'sara@acme.mx',
      );

      const html = sendEmail.mock.calls[0][2] as string;
      expect(html).toContain('Firmar documento');
      expect(html).toContain(`href="${documentUrl}"`);
      expect(html).not.toContain('Ver todo a firmar');
    });
  });

  /**
   * Historia "Corregir notificación por correo a aprobadores asignados": el correo tiene que decir
   * que hay algo pendiente de APROBAR —no de firmar— e identificar el documento y el camino para
   * llegar a él.
   */
  describe('sendDocumentApprovalRequestedNotification', () => {
    const accessUrl =
      'http://localhost:3000/access-document?docId=doc-1&collabId=reviewer-1&email=ana%40acme.mx';

    it('manda al aprobador el aviso de aprobación pendiente, con el creador como replyTo', async () => {
      const sendEmail = jest
        .spyOn(service, 'sendEmail')
        .mockResolvedValue(undefined);

      await service.sendDocumentApprovalRequestedNotification(
        'ana@acme.mx',
        'Ana López',
        'contrato.pdf',
        'Sara Ramírez',
        'sara@acme.mx',
        accessUrl,
      );

      expect(sendEmail).toHaveBeenCalledWith(
        'ana@acme.mx',
        'Tienes un documento pendiente de aprobación',
        expect.any(String),
        'NOTIFICATION',
        'sara@acme.mx',
      );

      const html = sendEmail.mock.calls[0][2] as string;
      expect(html).toContain('pendiente de aprobación');
      expect(html).toContain('Ana López');
      expect(html).toContain('contrato.pdf');
      expect(html).toContain('Sara Ramírez');
      expect(html).toContain(`href="${accessUrl}"`);
    });

    it('propaga el error de envío para que quien llama lo registre', async () => {
      jest
        .spyOn(service, 'sendEmail')
        .mockRejectedValue(new Error('Failed to send email'));

      await expect(
        service.sendDocumentApprovalRequestedNotification(
          'ana@acme.mx',
          'Ana López',
          'contrato.pdf',
          'Sara Ramírez',
          'sara@acme.mx',
          accessUrl,
        ),
      ).rejects.toThrow('Failed to send email');
    });
  });

  /**
   * Recordatorio diario al firmante. Se espía `sgMail.send` y no `sendEmail` para comprobar el
   * mensaje que de verdad sale: remitente verificado, un solo destinatario, sin copias ni adjuntos.
   */
  describe('sendDocumentSignatureReminderNotification', () => {
    const accessUrl =
      'http://localhost:3000/access-document?docId=doc-1&collabId=collab-1&email=maria%40correo.com';

    // `sgMail` es un módulo compartido: el espía no debe sobrevivir a esta sección.
    afterEach(() => {
      jest.restoreAllMocks();
    });

    const send = () =>
      service.sendDocumentSignatureReminderNotification(
        'maria@correo.com',
        'María',
        'Contrato de servicios.pdf',
        'juan@empresa.com',
        accessUrl,
        'Juan',
      );

    it('manda asunto, destinatario, enlace individual, remitente y replyTo', async () => {
      const sgSend = jest.spyOn(sgMail, 'send').mockResolvedValue([] as never);

      await send();

      expect(sgSend).toHaveBeenCalledTimes(1);
      const message = sgSend.mock.calls[0][0] as sgMail.MailDataRequired;
      expect(message).toEqual(
        expect.objectContaining({
          to: 'maria@correo.com',
          from: 'test@example.com',
          subject: 'Tienes un documento pendiente de firma',
          replyTo: 'juan@empresa.com',
        }),
      );
      expect(message.html).toContain(
        `href="${accessUrl.replace(/&/g, '&amp;')}"`,
      );
      expect(message.html).toContain('Firmar documento');
      expect(message).not.toHaveProperty('cc');
      expect(message).not.toHaveProperty('bcc');
      expect(message).not.toHaveProperty('attachments');
    });

    it('propaga el error de SendGrid, con el original en cause', async () => {
      const sendGridError = Object.assign(new Error('Unauthorized'), {
        code: 401,
      });
      jest.spyOn(sgMail, 'send').mockRejectedValue(sendGridError as never);

      const failure = await send().catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(InternalServerErrorException);
      expect((failure as Error).message).toBe('Failed to send email');
      expect((failure as Error).cause).toBe(sendGridError);
    });
  });
});
