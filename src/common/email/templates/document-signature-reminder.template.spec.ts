import { documentSignatureReminderTemplate } from './email.templates';

const ACCESS_URL =
  'https://app.example.com/access-document?docId=doc-1&collabId=collab-1&email=maria%40correo.com';
const ESCAPED_ACCESS_URL = ACCESS_URL.replace(/&/g, '&amp;');

/** Los botones del correo: enlaces con estilo de botón (`display: inline-block`). */
function buttons(html: string): { href: string; label: string }[] {
  return [
    ...html.matchAll(
      /<a href="([^"]+)" style="display: inline-block;[^"]*">\s*([^<]+?)\s*<\/a>/g,
    ),
  ].map(([, href, label]) => ({ href, label }));
}

const render = (
  overrides: Partial<{
    signerName: string | null;
    documentName: string;
    requesterEmail: string;
    requesterName: string | null;
  }> = {},
) => {
  const values = {
    signerName: 'María',
    documentName: 'Contrato de servicios.pdf',
    requesterEmail: 'juan@empresa.com',
    requesterName: 'Juan' as string | null,
    ...overrides,
  };
  return documentSignatureReminderTemplate(
    values.signerName,
    values.documentName,
    values.requesterEmail,
    ACCESS_URL,
    values.requesterName,
  );
};

describe('documentSignatureReminderTemplate', () => {
  it('lleva el texto propuesto con título, saludo, solicitante y archivo', () => {
    const html = render();

    expect(html).toContain('Tienes un documento pendiente de firma');
    expect(html).toContain('Hola, María.');
    expect(html).toContain(
      'Juan te ha pedido que firmes «Contrato de servicios.pdf».',
    );
    expect(html).toContain(
      'Recibirás un recordatorio cada 24 horas mientras te corresponda firmar. Si ya firmaste, puedes ignorar este correo.',
    );
  });

  it('ofrece un único botón, «Firmar documento», hacia el enlace individual', () => {
    expect(buttons(render())).toEqual([
      { href: ESCAPED_ACCESS_URL, label: 'Firmar documento' },
    ]);
  });

  it.each([null, '', '   '])(
    'sin nombre del solicitante (%p) muestra su correo',
    (requesterName) => {
      expect(render({ requesterName })).toContain(
        'juan@empresa.com te ha pedido que firmes',
      );
    },
  );

  it.each([null, '', '   '])(
    'sin nombre del firmante (%p) conserva un saludo válido',
    (signerName) => {
      const html = render({ signerName });

      expect(html).toContain('>Hola.</p>');
      expect(html).not.toMatch(/Hola,\s*\./);
    },
  );

  it('muestra como texto los nombres con comillas, acentos y HTML', () => {
    const html = render({
      signerName: 'José "Pepe" <b>Núñez</b>',
      documentName: `Acta <script>alert('x')</script> & "anexo".pdf`,
      requesterName: `O'Brien <i>Ávila</i>`,
    });

    expect(html).toContain(
      'Hola, José &quot;Pepe&quot; &lt;b&gt;Núñez&lt;/b&gt;.',
    );
    expect(html).toContain(
      'O&#39;Brien &lt;i&gt;Ávila&lt;/i&gt; te ha pedido que firmes «Acta &lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt; &amp; &quot;anexo&quot;.pdf».',
    );
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>Núñez');
    expect(html).not.toContain('<i>Ávila');
  });

  it('escapa también el correo del solicitante cuando es lo que se muestra', () => {
    expect(
      render({ requesterName: null, requesterEmail: 'a<b>@x.com' }),
    ).toContain('a&lt;b&gt;@x.com te ha pedido');
  });
});
