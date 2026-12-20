import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import * as Minio from 'minio';
import { MinioFileI } from './interfaces/minio.file.interface';
import { FILE_STATUS_ENUM } from './enums/file-status-enum';
import { v4 as uuid4 } from 'uuid';
import { GetFileResponse } from './interfaces/minio.get-file-response.interface';
import { BUCKET_TYPES_ENUM } from './enums/bucket-types.enum';
import { buildAttachmentDisposition } from './content-disposition.util';

/** Bucket privado de la INE verificada cuando `MINIO_IDENTITY_DOCUMENTS_BUCKET` no está definido. */
export const DEFAULT_IDENTITY_DOCUMENTS_BUCKET = 'identity-documents';

/** Bucket privado de los payloads de sellado cuando `MINIO_SEALING_REQUESTS_BUCKET` no está definido. */
export const DEFAULT_SEALING_REQUESTS_BUCKET = 'sealing-requests';

/**
 * Bucket privado de los XML de auditoría cuando `MINIO_AUDIT_RECORDS_BUCKET` no está definido. El
 * nombre definitivo está pendiente: se fija por entorno sin tocar el código.
 */
export const DEFAULT_AUDIT_RECORDS_BUCKET = 'audit-records';

/**
 * Los metadatos de un objeto viajan como cabeceras HTTP `x-amz-meta-*`, que solo admiten ASCII
 * imprimible. Un nombre como "José Pérez" se enviaría en latin1 y llegaría corrupto, y un
 * carácter fuera de latin1 (una comilla tipográfica pegada desde Word, por ejemplo) haría que
 * Node rechazara la petición con ERR_INVALID_CHAR — es decir, tumbaría la subida del PDF firmado,
 * que es lo último que puede fallar en el flujo de firma. Se codifican solo los caracteres
 * problemáticos, así que el valor sigue siendo legible y se recupera con `decodeURIComponent`.
 */
export function toHeaderSafeValue(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[^\x20-\x7e]/g, (char) => encodeURIComponent(char));
}

@Injectable()
export class MinioService {
  private readonly logger = new Logger(MinioService.name);

  minioPrivateClient: any;
  minioPublicClient: any;

  MINIO_CREATED_DOCUMENTS_BUCKET: any;
  MINIO_SIGNED_DOCUMENTS_BUCKET: any;
  MINIO_FINALIZED_DOCUMENTS_BUCKET: any;
  MINIO_PARTIALLY_SIGNED_DOCUMENTS_BUCKET: any;
  MINIO_CANCELLED_DOCUMENTS_BUCKET: any;
  MINIO_REJECTED_DOCUMENTS_BUCKET: any;
  MINIO_SIGNATURE_IMAGES_BUCKET: any;
  MINIO_IDENTITY_DOCUMENTS_BUCKET: string;
  MINIO_SEALING_REQUESTS_BUCKET: string;
  MINIO_AUDIT_RECORDS_BUCKET: string;

  MINIO_HOST: any;
  MINIO_PORT: any;
  MINIO_API: any;

  constructor() {
    this.setMinioClient();
  }

  private getMinioPrivateClient() {
    if (!this.minioPrivateClient) {
      this.setMinioClient();
      return this.minioPrivateClient;
    }
    return this.minioPrivateClient;
  }

  private getMinioPublicClient() {
    if (!this.minioPublicClient) {
      this.setMinioClient();
      return this.minioPublicClient;
    }
    return this.minioPublicClient;
  }

  private setMinioClient() {
    if (!process.env.MINIO_ACCESS_KEY || !process.env.MINIO_SECRET_KEY) {
      throw new Error(
        '¡Las API keys del servicio de MinIO no están configuradas!',
      );
    }

    if (!process.env.MINIO_PUBLIC_HOST) {
      throw new Error(
        '¡MINIO_PUBLIC_HOST no está configurado en las variables de entorno!',
      );
    }

    const region = process.env.MINIO_REGION || 'us-east-1';

    const publicUseSSL = process.env.MINIO_PUBLIC_USE_SSL !== 'false';

    this.minioPrivateClient = new Minio.Client({
      endPoint: process.env.MINIO_HOST,
      port: Number(process.env.MINIO_PORT),
      useSSL: false,
      region,
      accessKey: process.env.MINIO_ACCESS_KEY,
      secretKey: process.env.MINIO_SECRET_KEY,
    });

    // `region` explícita, igual que en el cliente privado. Sin ella, el SDK resuelve la región del
    // bucket con una llamada de red real (`getBucketLocation`) en la PRIMERA operación que la
    // necesite, usando el protocolo de ESTE cliente: con useSSL=true contra un MinIO que responde
    // en HTTP plano (cualquier despliegue donde el TLS lo termine un proxy delante), eso revienta
    // con "EPROTO ... packet length too long" y tumba con un 500 toda vista que necesite un
    // secureUrl.
    //
    // Hoy el fallo está disimulado por el orden de las llamadas: en `getFile`, bucketExists y
    // statObject corren antes de firmar y dejan la región cacheada. Es incidental — cualquier
    // reordenamiento, o una firma que sea la primera operación del proceso sobre ese bucket, lo
    // vuelve a exponer.
    //
    // La había agregado el commit 171e43a ("Resolve MinIO region resolution and SSL issues for
    // public client") y la quitó 8649093 junto con sus comentarios; se restaura acá.
    this.minioPublicClient = new Minio.Client({
      endPoint: process.env.MINIO_PUBLIC_HOST,
      port: Number(process.env.MINIO_PUBLIC_PORT),
      useSSL: publicUseSSL,
      region,
      accessKey: process.env.MINIO_ACCESS_KEY,
      secretKey: process.env.MINIO_SECRET_KEY,
    });

    if (
      !process.env.MINIO_CREATED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_SIGNED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_FINALIZED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_PARTIALLY_SIGNED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_CANCELLED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_REJECTED_DOCUMENTS_BUCKET ||
      !process.env.MINIO_SIGNATURE_IMAGES_BUCKET
    ) {
      throw new Error(
        '¡Los buckets de MinIO no están definidos en las variables de entorno!',
      );
    }

    this.MINIO_CREATED_DOCUMENTS_BUCKET =
      process.env.MINIO_CREATED_DOCUMENTS_BUCKET;
    this.MINIO_SIGNED_DOCUMENTS_BUCKET =
      process.env.MINIO_SIGNED_DOCUMENTS_BUCKET;
    this.MINIO_FINALIZED_DOCUMENTS_BUCKET =
      process.env.MINIO_FINALIZED_DOCUMENTS_BUCKET;
    this.MINIO_PARTIALLY_SIGNED_DOCUMENTS_BUCKET =
      process.env.MINIO_PARTIALLY_SIGNED_DOCUMENTS_BUCKET;
    this.MINIO_CANCELLED_DOCUMENTS_BUCKET =
      process.env.MINIO_CANCELLED_DOCUMENTS_BUCKET;
    this.MINIO_REJECTED_DOCUMENTS_BUCKET =
      process.env.MINIO_REJECTED_DOCUMENTS_BUCKET;

    this.MINIO_SIGNATURE_IMAGES_BUCKET =
      process.env.MINIO_SIGNATURE_IMAGES_BUCKET;
    // Con valor por defecto y no en la lista obligatoria de arriba: agregar una variable nueva a
    // esa lista tumbaría el arranque de todo entorno que todavía no la declare.
    this.MINIO_IDENTITY_DOCUMENTS_BUCKET =
      process.env.MINIO_IDENTITY_DOCUMENTS_BUCKET ||
      DEFAULT_IDENTITY_DOCUMENTS_BUCKET;
    this.MINIO_SEALING_REQUESTS_BUCKET =
      process.env.MINIO_SEALING_REQUESTS_BUCKET ||
      DEFAULT_SEALING_REQUESTS_BUCKET;
    this.MINIO_AUDIT_RECORDS_BUCKET =
      process.env.MINIO_AUDIT_RECORDS_BUCKET || DEFAULT_AUDIT_RECORDS_BUCKET;
    this.MINIO_HOST = process.env.MINIO_HOST;
    this.MINIO_PORT = process.env.MINIO_PORT;
    this.MINIO_API = process.env.MINIO_API;
    return;
  }

  /**
   * Garantiza que el bucket exista antes de escribir en él, creándolo si hace falta.
   *
   * Bug corregido: acá se llamaba `bucketExists(bucket, callback)`. minio-js devuelve una promesa
   * y no invoca ese callback, así que el `throw` de adentro era código muerto: un bucket
   * inexistente no se detectaba y el flujo seguía hasta reventar en `putObject` con un
   * `NoSuchBucket` crudo. Se notaba justo al agregar un bucket nuevo (`finalized_documents`),
   * porque este proyecto no provisiona buckets en ningún lado —no hay job de `mc mb` en el
   * docker-compose— y el error aparecía en el último paso del flujo de firma.
   *
   * Crear el bucket es idempotente y tolera la carrera entre dos finalizaciones simultáneas:
   * MinIO responde `BucketAlreadyOwnedByYou` y eso se trata como éxito. Si las credenciales no
   * tienen permiso para crearlo (típico en producción, donde los buckets los aprovisiona
   * infraestructura), el error lo dice explícitamente en vez de dejar un `NoSuchBucket` suelto.
   */
  private async ensureBucketExists(
    client: any,
    bucketName: string,
  ): Promise<void> {
    const exists = await client.bucketExists(bucketName);
    if (exists) {
      return;
    }

    this.logger.warn(
      `El bucket ${bucketName} no existe en MinIO; se crea automáticamente.`,
    );

    try {
      await client.makeBucket(bucketName, process.env.MINIO_REGION);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (
        code === 'BucketAlreadyOwnedByYou' ||
        code === 'BucketAlreadyExists'
      ) {
        return;
      }
      throw new Error(
        `El bucket ${bucketName} no existe y no se pudo crear (${code ?? error}). ` +
          'Créalo en MinIO o dale permiso de creación a las credenciales del servicio.',
      );
    }
  }

  private getBucketByType(type: BUCKET_TYPES_ENUM) {
    switch (type) {
      case BUCKET_TYPES_ENUM.CREATED_DOCUMENTS:
        return this.MINIO_CREATED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS:
        return this.MINIO_SIGNED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS:
        return this.MINIO_FINALIZED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS:
        return this.MINIO_PARTIALLY_SIGNED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.CANCELLED_DOCUMENTS:
        return this.MINIO_CANCELLED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS:
        return this.MINIO_REJECTED_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.SIGNATURE_IMAGES:
        return this.MINIO_SIGNATURE_IMAGES_BUCKET;
      case BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS:
        return this.MINIO_IDENTITY_DOCUMENTS_BUCKET;
      case BUCKET_TYPES_ENUM.SEALING_REQUESTS:
        return this.MINIO_SEALING_REQUESTS_BUCKET;
      case BUCKET_TYPES_ENUM.AUDIT_RECORDS:
        return this.MINIO_AUDIT_RECORDS_BUCKET;
      default:
        throw new Error('Tipo de bucket no reconocido');
    }
  }

  /**
   * Guarda un objeto con datos personales sensibles —la INE verificada— sin dejar rastro de su
   * llave ni de su contenido en los logs.
   *
   * Existe aparte de `uploadObject` porque aquél registra el nombre y la llave de cada objeto que
   * sube, y eso no puede pasar con un documento de identidad. El bucket se crea si no existe
   * (`ensureBucketExists`) y MinIO lo crea PRIVADO: sin política de acceso anónimo, sólo se lee con
   * las credenciales del servicio. Tampoco se ofrece ningún método que firme URLs sobre él.
   *
   * @param bucketType - Bucket privado de destino: `IDENTITY_DOCUMENTS` o `SEALING_REQUESTS`.
   * @param objectKey - Llave interna del objeto (UUIDs, sin datos del titular).
   * @param content - Bytes del objeto.
   * @param contentType - Tipo MIME ya validado del contenido.
   * @returns Nada; si regresa, el objeto quedó guardado.
   *
   * @throws {Error} Con un mensaje genérico y el código de MinIO, sin la llave, si no se pudo guardar.
   *
   * @example
   * ```ts
   * await minioService.putSensitiveObject(BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS, key, buffer, 'image/jpeg');
   * ```
   */
  async putSensitiveObject(
    bucketType: BUCKET_TYPES_ENUM,
    objectKey: string,
    content: Buffer,
    contentType: string,
  ): Promise<void> {
    const minioPrivateClient = this.getMinioPrivateClient();
    const bucketName = this.getBucketByType(bucketType);

    try {
      await this.ensureBucketExists(minioPrivateClient, bucketName);
      await minioPrivateClient.putObject(
        bucketName,
        objectKey,
        content,
        content.length,
        { 'Content-Type': contentType },
      );
    } catch (error) {
      throw new Error(
        `No se pudo almacenar un objeto sensible en MinIO (${this.describeMinioError(error)}).`,
      );
    }
  }

  /**
   * Lee completo un objeto con datos personales sensibles, sin registrar su llave ni su contenido.
   *
   * Es la lectura hermana de `putSensitiveObject`: `getFileInBytesFormat` escribe en el log los
   * metadatos del objeto y, al fallar, su llave dentro del mensaje de error.
   *
   * @param bucketType - Bucket privado de origen: `IDENTITY_DOCUMENTS` o `SEALING_REQUESTS`.
   * @param objectKey - Llave interna del objeto.
   * @returns Los bytes del objeto. Quien lo recibe es responsable de no conservarlos más de lo necesario.
   *
   * @throws {Error} Con un mensaje genérico y el código de MinIO (p. ej. `NoSuchKey`), sin la llave.
   *
   * @example
   * ```ts
   * const image = await minioService.getSensitiveObject(BUCKET_TYPES_ENUM.IDENTITY_DOCUMENTS, key);
   * ```
   */
  async getSensitiveObject(
    bucketType: BUCKET_TYPES_ENUM,
    objectKey: string,
  ): Promise<Buffer> {
    const minioPrivateClient = this.getMinioPrivateClient();
    const bucketName = this.getBucketByType(bucketType);

    try {
      const dataStream = await minioPrivateClient.getObject(
        bucketName,
        objectKey,
      );

      return await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        dataStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        dataStream.on('end', () => resolve(Buffer.concat(chunks)));
        dataStream.on('error', reject);
      });
    } catch (error) {
      throw new Error(
        `No se pudo leer un objeto sensible de MinIO (${this.describeMinioError(error)}).`,
      );
    }
  }

  /**
   * Como `getSensitiveObject`, pero un objeto (o un bucket) que no existe no es un error: responde
   * `null`. Lo usa quien tiene que decidir entre servir lo guardado o generarlo —la descarga del XML
   * de auditoría y su reintento en el sellado—, donde «todavía no se guardó» es un caso normal y
   * cualquier otro fallo de MinIO sí debe propagarse.
   *
   * @param bucketType - Bucket privado de origen.
   * @param objectKey - Llave interna del objeto.
   * @returns Los bytes del objeto, o `null` si no existe.
   *
   * @throws {Error} Con un mensaje genérico y el código de MinIO, sin la llave, ante cualquier otro fallo.
   *
   * @example
   * ```ts
   * const xml = await minioService.findSensitiveObject(BUCKET_TYPES_ENUM.AUDIT_RECORDS, key);
   * if (!xml) { ... }
   * ```
   */
  async findSensitiveObject(
    bucketType: BUCKET_TYPES_ENUM,
    objectKey: string,
  ): Promise<Buffer | null> {
    const minioPrivateClient = this.getMinioPrivateClient();
    const bucketName = this.getBucketByType(bucketType);

    try {
      const dataStream = await minioPrivateClient.getObject(
        bucketName,
        objectKey,
      );

      return await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        dataStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        dataStream.on('end', () => resolve(Buffer.concat(chunks)));
        dataStream.on('error', reject);
      });
    } catch (error) {
      const code = this.describeMinioError(error);
      if (code === 'NoSuchKey' || code === 'NoSuchBucket') {
        return null;
      }
      throw new Error(`No se pudo leer un objeto sensible de MinIO (${code}).`);
    }
  }

  /**
   * Borra un objeto sensible sin registrar su llave. Tolera que ya no exista: se usa para limpiar
   * objetos huérfanos, y un segundo intento de limpieza no es un error.
   *
   * @param bucketType - Bucket privado: `IDENTITY_DOCUMENTS` o `SEALING_REQUESTS`.
   * @param objectKey - Llave interna del objeto.
   * @returns Nada; si regresa, el objeto ya no existe.
   *
   * @throws {Error} Con un mensaje genérico y el código de MinIO, sin la llave, si no se pudo borrar.
   *
   * @example
   * ```ts
   * await minioService.removeSensitiveObject(BUCKET_TYPES_ENUM.SEALING_REQUESTS, key);
   * ```
   */
  async removeSensitiveObject(
    bucketType: BUCKET_TYPES_ENUM,
    objectKey: string,
  ): Promise<void> {
    const minioPrivateClient = this.getMinioPrivateClient();
    const bucketName = this.getBucketByType(bucketType);

    try {
      await minioPrivateClient.removeObject(bucketName, objectKey);
    } catch (error) {
      if ((error as { code?: string })?.code === 'NoSuchKey') {
        return;
      }
      throw new Error(
        `No se pudo borrar un objeto sensible de MinIO (${this.describeMinioError(error)}).`,
      );
    }
  }

  /**
   * Reduce un error de MinIO a su código, que es lo único que se puede registrar de él sin arriesgar
   * la llave del objeto (los mensajes del SDK la incluyen).
   *
   * @param error - Lo que lanzó el SDK.
   * @returns El código (`NoSuchKey`, `AccessDenied`...) o una descripción genérica.
   *
   * @example
   * ```ts
   * this.describeMinioError({ code: 'NoSuchKey' }); // 'NoSuchKey'
   * ```
   */
  private describeMinioError(error: unknown): string {
    const code = (error as { code?: unknown })?.code;
    return typeof code === 'string' && code ? code : 'error desconocido';
  }

  checkSignatureFileObjects(files: Array<Express.Multer.File>) {
    let signatureFile;
    let oficialCardPdfFile;
    try {
      signatureFile = files.find((f) => f.mimetype === 'image/png');
    } catch (error) {
      console.log('Signature file not found in the uploaded files.');
    }

    try {
      oficialCardPdfFile = files.find((f) => f.mimetype == 'application/pdf');
    } catch (error) {
      console.log('Official card PDF file not found in the uploaded files.');
    }

    return {
      signatureFile,
      oficialCardPdfFile,
    };
  }

  checkSignatureFileObject(file: Express.Multer.File) {
    try {
      switch (file.mimetype) {
        case 'image/png':
          return BUCKET_TYPES_ENUM.SIGNATURE_IMAGES;
        case 'application/pdf':
          return BUCKET_TYPES_ENUM.OFICIAL_CARDS;
        default:
          throw new Error('Formato de archivo no esperado');
      }
    } catch (error) {
      throw new Error('El archivo no corresponde al formato');
    }
  }

  async uploadPdfAObject(
    file: MinioFileI,
    type: BUCKET_TYPES_ENUM,
    signerFullName: string,
    objectKey?: string,
  ): Promise<{
    status: FILE_STATUS_ENUM;
    fileId: string;
    bucket: string;
    fileType: string;
  }> {
    try {
      const minioPrivateClient = this.getMinioPrivateClient();
      const bucketName = await this.getBucketByType(type);

      await this.ensureBucketExists(minioPrivateClient, bucketName);

      this.logger.log(file.name);
      const extension = file.name.split('.').pop()?.toLowerCase();
      this.logger.log(`Extension Document ${extension}`);

      if (!objectKey) {
        objectKey = `${uuid4()}.${extension}`;
      }

      this.logger.log(`Nombre Documento ${objectKey}`);
      const { buffer: fileBuffer, mimetype } = this.resolveFileData(file);
      if (!fileBuffer) {
        throw new Error('El archivo no contiene datos válidos');
      }

      // Bug corregido: la llamada pasaba `mimetype` como 5º argumento y los metadatos como 6º,
      // pero la firma de minio-js es `putObject(bucket, objeto, stream, size?, metaData?)` — solo
      // recibe cinco. El resultado era que el string 'application/pdf' se guardaba deletreado
      // (`{"0":"a","1":"p","2":"p",...}`), los metadatos reales se descartaban en silencio y el
      // objeto quedaba almacenado como `binary/octet-stream`: cada PDF firmado, rechazado o
      // cancelado se servía con ese Content-Type (el navegador lo descarga en vez de mostrarlo)
      // y sin la evidencia de quién firmó y cuándo.
      await minioPrivateClient.putObject(
        bucketName,
        objectKey,
        fileBuffer,
        fileBuffer.length,
        {
          'Content-Type': mimetype,
          'x-amz-meta-pdfa-conformance': 'PDF/A-2B',
          'x-amz-meta-signed-at': new Date().toISOString(),
          'x-amz-meta-signer': toHeaderSafeValue(signerFullName),
        },
      );

      return {
        fileType: mimetype,
        bucket: bucketName,
        status: FILE_STATUS_ENUM.FILE_CREATED,
        fileId: objectKey,
      };
    } catch (error) {
      throw new InternalServerErrorException(
        `Error cargano PDF/A en minio ${error}`,
      );
    }
  }

  async uploadObject(
    file: MinioFileI,
    type: BUCKET_TYPES_ENUM,
    objectKey?: string,
  ): Promise<{
    status: FILE_STATUS_ENUM;
    fileId: string;
    bucket: string;
    fileType: string;
  }> {
    try {
      const minioPrivateClient = this.getMinioPrivateClient();
      const bucketName = await this.getBucketByType(type);

      await this.ensureBucketExists(minioPrivateClient, bucketName);

      this.logger.log(file.name);
      const extension = file.name.split('.').pop()?.toLowerCase();
      this.logger.log(`Extension Document ${extension}`);

      if (!objectKey) {
        objectKey = `${uuid4()}.${extension}`;
      }

      this.logger.log(`Nombre Documento ${objectKey}`);
      const { buffer: fileBuffer, mimetype } = this.resolveFileData(file);
      if (!fileBuffer) {
        throw new Error('El archivo no contiene datos válidos');
      }

      await minioPrivateClient.putObject(bucketName, objectKey, fileBuffer, {
        'Content-Type': mimetype,
      });

      return {
        fileType: mimetype,
        bucket: bucketName,
        status: FILE_STATUS_ENUM.FILE_CREATED,
        fileId: objectKey,
      };
    } catch (error) {
      throw new Error(`Error al subir archivos a MinIO: ${error}`);
    }
  }

  /**
   * URL prefirmada de lectura.
   *
   * `downloadFileName` cambia el nombre con el que el navegador guarda el archivo: sin él, el
   * nombre que ve el usuario es el del objeto en el bucket —un UUID—, que no le dice nada y expone
   * un identificador interno. Se manda como `response-content-disposition`, un parámetro que S3
   * (y MinIO) permite sobreescribir en la propia URL firmada y que viaja DENTRO de la firma, así
   * que nadie puede alterarlo después.
   *
   * Sin el parámetro la URL sale exactamente como antes. Eso importa porque el visor usa esta
   * misma ruta: forzar `attachment` para todos haría que el PDF se descargue en vez de mostrarse
   * dentro de la pantalla de detalle.
   */
  async getFile(
    fileId: string, // OBJECT KEY,
    bucketType: BUCKET_TYPES_ENUM,
    expiresIn: number = 24 * 60 * 60,
    downloadFileName?: string,
  ): Promise<GetFileResponse> {
    try {
      let fileName = fileId;

      const minioPublicClient = this.getMinioPublicClient();
      const bucketName = await this.getBucketByType(bucketType);
      const exists = await minioPublicClient.bucketExists(bucketName);

      if (!exists) {
        throw new Error(`El bucket ${bucketName} no existe en MinIO`);
      }

      if (!fileName.includes('.')) {
        fileName = this.addFileExtension(fileId, bucketType);
      }

      try {
        this.logger.log(
          `Consulta del file en Minio ${await minioPublicClient.statObject(bucketName, fileName)}`,
        );
      } catch (error) {
        throw new Error(
          `El archivo con ID ${fileId} no existe en el bucket ${bucketName}`,
        );
      }

      const secureUrl = await minioPublicClient.presignedGetObject(
        bucketName,
        fileName,
        expiresIn,
        downloadFileName
          ? {
              'response-content-disposition':
                buildAttachmentDisposition(downloadFileName),
            }
          : undefined,
      );

      this.logger.log(`Presigned URL: ${secureUrl}`);

      return {
        fileId,
        secureUrl,
        expiresIn,
      };
    } catch (error) {
      throw new Error(`Error al obtener el archivo de MinIO: ${error}`);
    }
  }

  async replaceFile(
    fileName: string,
    file: MinioFileI,
    type: BUCKET_TYPES_ENUM,
  ): Promise<{
    status: FILE_STATUS_ENUM;
    fileId: string;
    bucket: string;
    fileType: string;
  }> {
    try {
      const minioPrivateClient = this.getMinioPrivateClient();
      this.logger.debug(fileName);

      const bucketName = this.getBucketByType(type);
      this.logger.debug(bucketName);
      try {
        const fileData = await minioPrivateClient.statObject(
          bucketName,
          fileName,
        );
        this.logger.log(fileData);
      } catch (error) {
        throw new Error(
          `El archivo con ID ${fileName} no existe en el bucket ${bucketName}`,
        );
      }

      await minioPrivateClient.removeObject(bucketName, fileName);
      this.logger.debug(
        `Archivo ${fileName} eliminado del bucket ${bucketName}`,
      );
      const { buffer: fileBuffer, mimetype } = this.resolveFileData(file);
      if (!fileBuffer) {
        throw new Error('El archivo no contiene datos válidos');
      }

      try {
        await minioPrivateClient.putObject(bucketName, fileName, fileBuffer, {
          'Content-Type': mimetype,
        });
      } catch (error) {
        this.logger.error(`Error al subir el nuevo archivo a MinIO: ${error}`);
        throw new Error(`Error al subir el nuevo archivo a MinIO: ${error}`);
      }

      this.logger.log(
        `Archivo ${fileName} subido al bucket ${bucketName} con éxito`,
      );

      return {
        fileType: mimetype,
        bucket: bucketName,
        status: FILE_STATUS_ENUM.FILE_OVERWRITTEN,
        fileId: fileName,
      };
    } catch (error) {
      throw new Error(`Error al reemplazar el archivo en MinIO: ${error}`);
    }
  }

  async deleteFile(fileName, bucketType: BUCKET_TYPES_ENUM) {
    try {
      const minioPrivateClient = this.getMinioPrivateClient();
      this.logger.debug(fileName);

      this.logger.warn(
        'SOLO SE DEBERÍA PODER BORRAR ARCHIVOS EN STATUS CREATED',
      );
      const bucketName = this.getBucketByType(bucketType);
      this.logger.debug(bucketName);
      try {
        const fileData = await minioPrivateClient.statObject(
          bucketName,
          fileName,
        );
        this.logger.log(fileData);
      } catch (error) {
        throw new Error(
          `El archivo con ID ${fileName} no existe en el bucket ${bucketName}`,
        );
      }

      await minioPrivateClient.removeObject(bucketName, fileName);
      this.logger.warn(
        `Archivo ${fileName} eliminado del bucket ${bucketName}`,
      );
      return {
        message: {
          status: FILE_STATUS_ENUM.FILE_DELETED,
          fileId: fileName,
        },
      };
    } catch (error) {
      throw new Error(`Error eliminando un documento del bucket ${error}`);
    }
  }

  async getFileInBytesFormat(
    fileName: string,
    bucketType: BUCKET_TYPES_ENUM,
  ): Promise<Buffer<ArrayBufferLike>> {
    try {
      const minioPrivateClient = this.getMinioPrivateClient();
      const bucketName = this.getBucketByType(bucketType);
      try {
        const fileData = await minioPrivateClient.statObject(
          bucketName,
          fileName,
        );
        this.logger.log(fileData);
      } catch (error) {
        throw new Error(
          `El archivo con ID ${fileName} no existe en el bucket ${bucketName}`,
        );
      }

      const dataStream = await minioPrivateClient.getObject(
        bucketName,
        fileName,
      );

      return new Promise((resolve, reject) => {
        const chunks: any[] = [];
        dataStream.on('data', (chunk) => chunks.push(chunk));
        dataStream.on('end', () => resolve(Buffer.concat(chunks)));
        dataStream.on('error', (error) => reject(error));
      });
    } catch (error) {
      throw new Error(`Error obteniendo Bytes de Archivo desde Minio ${error}`);
    }
  }

  private addFileExtension(
    fileId: string,
    bucketType: BUCKET_TYPES_ENUM,
  ): string {
    switch (bucketType) {
      case BUCKET_TYPES_ENUM.CREATED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.SIGNED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.FINALIZED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.PARTIALLY_SIGNED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.CANCELLED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.REJECTED_DOCUMENTS:
      case BUCKET_TYPES_ENUM.OFICIAL_CARDS:
        return `${fileId}.pdf`;
      case BUCKET_TYPES_ENUM.SIGNATURE_IMAGES:
        return `${fileId}.png`;
      default:
        throw new Error('Tipo de bucket no reconocido');
    }
  }

  private resolveFileData(file: MinioFileI): {
    buffer: Buffer;
    mimetype: string;
  } {
    if (Buffer.isBuffer(file.file)) {
      if (!file.mimetype) {
        throw new Error('mimetype necesarry cuando se pasa un Buffer');
      }
      return { buffer: file.file, mimetype: file.mimetype };
    }
    return { buffer: file.file.buffer, mimetype: file.file.mimetype };
  }
}
