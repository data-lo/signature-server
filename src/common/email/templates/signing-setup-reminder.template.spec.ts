import { signingSetupReminderTemplate } from './email.templates';

const SETUP_URL =
  'https://app.example.com/dashboard/personal-documents/identity';

/** Los botones del correo: enlaces con estilo de botón (`display: inline-block`). */
function buttons(html: string): { href: string; label: string }[] {
  return [
    ...html.matchAll(
      /<a href="([^"]+)" style="display: inline-block;[^"]*">\s*([^<]+?)\s*<\/a>/g,
    ),
  ].map(([, href, label]) => ({ href, label }));
}

describe('signingSetupReminderTemplate', () => {
  it('ofrece un único botón, "Configurar mi firma", hacia la pantalla de identidad y firma', () => {
    expect(
      buttons(signingSetupReminderTemplate('Ana', 'IDENTITY', SETUP_URL)),
    ).toEqual([{ href: SETUP_URL, label: 'Configurar mi firma' }]);
  });

  it('con la identidad pendiente pide verificarla y después registrar la firma', () => {
    const html = signingSetupReminderTemplate('Ana', 'IDENTITY', SETUP_URL);

    expect(html).toContain('<strong>verificar tu identidad</strong>');
    expect(html).toContain('<strong>registrar tu firma</strong>');
  });

  it('con la identidad aprobada sólo pide registrar la firma', () => {
    const html = signingSetupReminderTemplate('Ana', 'SIGNATURE', SETUP_URL);

    expect(html).toContain('Tu identidad ya está verificada');
    expect(html).not.toContain('verificar tu identidad');
  });

  it('avisa que se repite cada dos días mientras siga pendiente', () => {
    expect(
      signingSetupReminderTemplate('Ana', 'IDENTITY', SETUP_URL),
    ).toContain('cada dos días mientras tu firma siga pendiente');
  });

  it('escapa el nombre del usuario', () => {
    const html = signingSetupReminderTemplate(
      '<img src=x onerror=alert(1)>',
      'IDENTITY',
      SETUP_URL,
    );

    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
