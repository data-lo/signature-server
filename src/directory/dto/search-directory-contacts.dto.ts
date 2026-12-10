import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';

import {
  MAX_CONTACT_EMAIL_LENGTH,
  trimString,
} from './create-directory-contact.dto';

/** Resultados por omisión de una búsqueda. */
export const DEFAULT_CONTACT_SEARCH_LIMIT = 25;

/** Tope de resultados de una búsqueda: es un buscador, no una exportación. */
export const MAX_CONTACT_SEARCH_LIMIT = 100;

/** Largo máximo del texto buscado: alcanza para un correo completo, el campo más largo. */
export const MAX_CONTACT_SEARCH_LENGTH = MAX_CONTACT_EMAIL_LENGTH;

/**
 * Query de `GET /directory-contacts?search=`.
 *
 * `search` es un FRAGMENTO: la búsqueda es parcial y no distingue mayúsculas, y compara contra el
 * nombre completo (`nombre apellidos`) y contra el correo. Así `ana` encuentra a «Ana García» y a
 * `mariana@example.com`, y `ana garcía` encuentra el nombre completo. Por eso no se valida con
 * `IsEmail`.
 *
 * `email` es el parámetro anterior, que sólo buscaba por correo. Se conserva como alias obsoleto
 * del mismo texto para que una app desplegada antes que el servidor siga funcionando; si llegan
 * los dos, manda `search`. Al menos uno es obligatorio.
 */
export class SearchDirectoryContactsDto {
  @ApiPropertyOptional({
    example: 'ana garcía',
    maxLength: MAX_CONTACT_SEARCH_LENGTH,
    description:
      'Fragmento del nombre, de los apellidos, del nombre completo o del correo. Sin distinguir mayúsculas y en cualquier parte del texto. Obligatorio salvo que se mande `email`.',
  })
  @ValidateIf((query: SearchDirectoryContactsDto) => query.email === undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Indica el nombre o el correo a buscar' })
  @MaxLength(MAX_CONTACT_SEARCH_LENGTH)
  search?: string;

  @ApiPropertyOptional({
    deprecated: true,
    example: 'garcia',
    maxLength: MAX_CONTACT_SEARCH_LENGTH,
    description:
      'Obsoleto: usa `search`. Se trata igual que `search` (también encuentra por nombre) y se ignora si llega `search`.',
  })
  @ValidateIf((query: SearchDirectoryContactsDto) => query.search === undefined)
  @Transform(trimString)
  @IsString()
  @IsNotEmpty({ message: 'Indica el nombre o el correo a buscar' })
  @MaxLength(MAX_CONTACT_SEARCH_LENGTH)
  email?: string;

  @ApiPropertyOptional({
    example: DEFAULT_CONTACT_SEARCH_LIMIT,
    minimum: 1,
    maximum: MAX_CONTACT_SEARCH_LIMIT,
    default: DEFAULT_CONTACT_SEARCH_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_CONTACT_SEARCH_LIMIT)
  limit?: number;
}
