/**
 * Tipo de contribuyente del receptor de la factura, tal como lo declara quien captura sus datos
 * fiscales.
 *
 * **No se deduce del tipo de cuenta.** Una cuenta personal puede facturarle a una empresa (la del
 * propio usuario) y una organización puede estar dada de alta como persona física con actividad
 * empresarial. Lo que manda es el RFC capturado: 13 caracteres para `NATURAL_PERSON` y 12 para
 * `LEGAL_PERSON`.
 *
 * ```
 * NATURAL_PERSON  persona física  RFC de 13 (4 letras + fecha + homoclave)
 * LEGAL_PERSON    persona moral   RFC de 12 (3 letras + fecha + homoclave)
 * ```
 */
export enum TAX_PERSON_TYPE_ENUM {
  NATURAL_PERSON = 'NATURAL_PERSON',
  LEGAL_PERSON = 'LEGAL_PERSON',
}
